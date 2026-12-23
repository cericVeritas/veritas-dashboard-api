const { randomBytes, randomUUID, createHash } = require('node:crypto');
const bcrypt = require('bcryptjs');
const {
  GetItemCommand, PutItemCommand, QueryCommand, ScanCommand, TransactWriteItemsCommand,
} = require('@aws-sdk/client-dynamodb');
const { FEATURE_ROLES, featureAccess } = require('../services/featureRoles.cjs');
const { verifyPassword } = require('../services/verifyPassword.cjs');
const { createGroupResources } = require('./groupResources.cjs');

const ACCOUNT_ID = /^[a-f0-9]{24}$/;
const ROUTE = /^\/api\/accounts\/([a-f0-9]{24})\/(groups|team|invitations)(?:\/([a-f0-9-]{24,36}))?$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ANALYST_ROLES = [
  FEATURE_ROLES.dashboard, FEATURE_ROLES.auditAndReprice, FEATURE_ROLES.analytics,
  FEATURE_ROLES.mapView, FEATURE_ROLES.contractPortal, FEATURE_ROLES.employerGroup,
];
const PILOT_ANALYST_ROLES = ANALYST_ROLES.filter(role => role !== FEATURE_ROLES.mapView);
const ONBOARDING_PATH = '/api/customer-onboarding';
const ONBOARDING_PARTITION = 'CUSTOMER_ONBOARDING';
const INVITE_LIFETIME = 7 * 24 * 60 * 60 * 1000;
const SEND_RESERVATION_MS = 30_000;

const str = value => ({ S: value });
const recordOf = item => item ? JSON.parse(item.record.S) : null;
const result = (statusCode, body) => ({ statusCode, body });
const failure = (statusCode, error) => result(statusCode, { error });
const conflict = () => failure(409, 'This record changed. Reload and try again.');
const digest = token => createHash('sha256').update(token).digest('hex');
const emailOf = input => typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
const validEmail = email => email.length <= 254 && EMAIL.test(email);
const memberOf = (record, accountId) => record?.active &&
  record.memberships?.find(entry => entry.active && entry.organizationId === accountId);

function inputOf(event) {
  if (typeof event.body !== 'string' || event.body.length > 4096) return null;
  try {
    const body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body);
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

function createAccountWorkspace({ directory, directoryTable, workspaceTable, sendInvitation, assets,
  managedMembership, onboardingClients = new Set(), canOnboard = () => false, now = Date.now }) {
  const send = command => directory.send(command, { abortSignal: AbortSignal.timeout(5000) });
  const key = (accountId, recordKey) => ({ accountId: str(accountId), recordKey: str(recordKey) });
  const get = async (TableName, Key) => (await send(new GetItemCommand({ TableName, Key, ConsistentRead: true }))).Item;
  const conditionalPut = (TableName, Key, record, previous) => ({
    TableName,
    Item: { ...Key, record: str(JSON.stringify(record)) },
    ConditionExpression: previous ? '#record = :before' : 'attribute_not_exists(#record)',
    ExpressionAttributeNames: { '#record': 'record' },
    ...(previous ? { ExpressionAttributeValues: { ':before': previous.record } } : {}),
  });
  const put = (...args) => send(new PutItemCommand(conditionalPut(...args)));

  async function collect(Command, params) {
    const records = [];
    let cursor;
    do {
      const page = await send(new Command({ ...params, ConsistentRead: true, ExclusiveStartKey: cursor }));
      records.push(...page.Items);
      cursor = page.LastEvaluatedKey;
    } while (cursor);
    return records;
  }

  const list = (accountId, prefix) => collect(QueryCommand, {
    TableName: workspaceTable, KeyConditionExpression: 'accountId = :account AND begins_with(recordKey, :prefix)',
    ExpressionAttributeValues: { ':account': str(accountId), ':prefix': str(prefix) },
  });

  const groupResources = assets && createGroupResources({ assets, records: {
    get: async (account, recordKey) => recordOf(await get(workspaceTable, key(account, recordKey))),
    create: (account, recordKey, record) => put(workspaceTable, key(account, recordKey), record),
    async page(account, prefix, after) {
      const page = await send(new QueryCommand({
        TableName: workspaceTable, ConsistentRead: true, Limit: 25,
        KeyConditionExpression: 'accountId = :account AND begins_with(recordKey, :prefix)',
        ExpressionAttributeValues: { ':account': str(account), ':prefix': str(prefix) },
        ...(after ? { ExclusiveStartKey: key(account, prefix + after) } : {}),
      }));
      return {
        records: page.Items.map(recordOf),
        nextCursor: page.LastEvaluatedKey?.recordKey.S.slice(prefix.length) ?? null,
      };
    },
  } });

  // The staging directory contains synthetic users. Never return directory records to callers.
  const team = () => collect(ScanCommand, { TableName: directoryTable });
  const managedFixture = () => failure(409, 'This test identity is managed by the membership directory.');
  const managedAccount = accountId => managedMembership?.ownsAccount?.(accountId) === true;
  const managedAccountChange = () => failure(409, 'This account’s team is managed by the pilot membership directory.');
  const memberView = (item, accountId) => {
    const user = recordOf(item);
    const membership = memberOf(user, accountId);
    return membership && {
      id: user.id, email: item.email.S, name: user.name,
      role: membership.role === 'operator' ? 'Admin' : 'Analyst',
      ...(membership.role === 'reader' ? { roles: membership.roles ?? user.roles ?? ANALYST_ROLES } : {}),
    };
  };
  function inviteView(invite) {
    const { email, createdAt, expiresAt, acceptedAt, tokenHash, emailStatus, sendingSince } = invite;
    return {
      email, createdAt, expiresAt,
      status: acceptedAt ? 'Accepted' : !tokenHash ? 'Awaiting email' : expiresAt <= now() ? 'Expired' : 'Pending',
      emailStatus: emailStatus === 'Sending' && now() - sendingSince >= SEND_RESERVATION_MS
        ? 'Failed' : emailStatus ?? 'Not sent',
    };
  }

  async function accept(input) {
    const { accountId, token, password } = input ?? {};
    const email = emailOf(input);
    if (typeof accountId !== 'string' || !ACCOUNT_ID.test(accountId) || !validEmail(email) ||
        typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
        typeof password !== 'string' || !password || Buffer.byteLength(password) > 72) {
      return failure(400, 'Enter the invited email and a valid password.');
    }
    if (managedAccount(accountId)) {
      return managedMembership.write?.({ action: 'accept', accountId, email, token, password, name: input.name })
        ?? managedAccountChange();
    }
    if (managedMembership?.owns(email)) return managedFixture();
    const inviteKey = key(accountId, 'INVITE#' + email);
    const emailKey = { email: str(email) };
    const [inviteItem, userItem] = await Promise.all([get(workspaceTable, inviteKey), get(directoryTable, emailKey)]);
    const record = recordOf(inviteItem);
    const tokenHash = digest(token);
    const matches = grant => grant?.tokenHash === tokenHash && grant.expiresAt > now();
    const invite = matches(record) ? record : matches(record?.pendingGrant) ? record.pendingGrant : null;
    if (!invite || record.acceptedAt || (invite.role === 'operator' && !onboardingClients.has(invite.clientId))) {
      return failure(400, 'This invitation is invalid or has expired.');
    }
    const user = recordOf(userItem);
    if (user && (!user.active || !await verifyPassword(password, user.passwordHash, bcrypt.compare))) {
      return failure(401, 'Enter your existing Fiducia360 password.');
    }
    if (memberOf(user, accountId)) return failure(409, 'You already have access to this account.');
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!user && (password.length < 12 || !name || name.length > 100)) {
      return failure(400, 'Enter your name and a new password of at least 12 characters.');
    }
    const profile = user ?? {
      id: randomBytes(12).toString('hex'), active: true, name, firstname: name.split(/\s+/)[0],
      roles: ['user'], passwordHash: await bcrypt.hash(password, 12),
    };
    const membership = {
      organizationId: accountId, organizationName: invite.accountName, clientId: invite.clientId,
      role: invite.role === 'operator' ? 'operator' : 'reader', active: true,
      roles: invite.role === 'operator' ? Object.values(FEATURE_ROLES)
        : onboardingClients.has(invite.clientId) ? PILOT_ANALYST_ROLES : ANALYST_ROLES,
    };
    const memberships = [...(profile.memberships ?? []).filter(entry => entry.organizationId !== accountId), membership];
    await send(new TransactWriteItemsCommand({
      TransactItems: [
        { Put: conditionalPut(workspaceTable, inviteKey, {
          ...invite, pendingGrant: undefined, acceptedAt: now(),
          ...(invite !== record ? { emailStatus: 'Sent' } : {}),
        }, inviteItem) },
        { Put: conditionalPut(directoryTable, emailKey, { ...profile, memberships }, userItem) },
      ],
    }));
    return result(200, { accepted: true });
  }

  async function saveGroup(accountId, id, input) {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const lives = input?.lives;
    if (!name || name.length > 160 || !Number.isSafeInteger(lives) || lives < 0) {
      return failure(400, 'Enter a group name and a whole number of covered lives.');
    }
    const groupId = id ?? randomUUID();
    const groupKey = key(accountId, 'GROUP#' + groupId);
    const previous = id && await get(workspaceTable, groupKey);
    if (id && !previous) return failure(404, 'Employer group unavailable.');
    const before = recordOf(previous);
    if (before && before.revision !== input.revision) return conflict();
    const record = { id: groupId, name, lives, revision: (before?.revision ?? 0) + 1 };
    await put(workspaceTable, groupKey, record, previous);
    return result(id ? 200 : 201, { record });
  }

  async function issueInvitation({ accountId, email, accountName, clientId, role, invitedBy }) {
    if (managedAccount(accountId)) return managedAccountChange();
    if (!validEmail(email)) return failure(400, 'Enter a valid email address.');
    if (managedMembership?.owns(email)) return managedFixture();
    const inviteKey = key(accountId, 'INVITE#' + email);
    const [previous, userItem] = await Promise.all([
      get(workspaceTable, inviteKey), get(directoryTable, { email: str(email) }),
    ]);
    if (memberOf(recordOf(userItem), accountId)) return failure(409, 'This user already belongs to the account.');
    const prior = recordOf(previous);
    if (role === 'operator' && prior?.acceptedAt) return failure(409, 'The first administrator has already signed up.');
    const createdAt = now();
    const expiresAt = createdAt + INVITE_LIFETIME;
    const token = randomBytes(32).toString('hex');
    const newGrant = { email, tokenHash: digest(token), createdAt, expiresAt, clientId, accountName, role, invitedBy };
    if (!sendInvitation) {
      if (role === 'operator' && !email.endsWith('.invalid')) {
        return failure(503, 'Configure invitation email before using an administrator address outside the test domain.');
      }
      // Existing staging deployments can still issue copyable invitations without a configured sender.
      await put(workspaceTable, inviteKey, newGrant, previous);
      return result(201, { invitation: inviteView(newGrant), token });
    }
    if (prior?.emailStatus === 'Sending' && createdAt - prior.sendingSince < SEND_RESERVATION_MS) {
      return failure(409, 'An invitation email is already being sent for this address.');
    }
    const beforeSend = prior ? { ...prior, pendingGrant: undefined } : { email, createdAt, expiresAt };
    const reservation = conditionalPut(workspaceTable, inviteKey,
      { ...beforeSend, pendingGrant: newGrant, emailStatus: 'Sending', sendingSince: createdAt }, previous);
    await send(new PutItemCommand(reservation));
    let delivery;
    try {
      delivery = await sendInvitation({ email, accountId, accountName, token, expiresAt, role });
    } catch {
      await put(workspaceTable, inviteKey, { ...beforeSend, emailStatus: 'Failed' }, reservation.Item);
      console.warn('Fiducia360 staging invitation email could not be sent');
      return failure(502, 'The invitation email could not be sent. Check the address and try again.');
    }
    let invite = { ...newGrant, emailStatus: 'Sent', messageId: delivery.messageId };
    try {
      await put(workspaceTable, inviteKey, invite, reservation.Item);
    } catch (error) {
      if (error.name !== 'ConditionalCheckFailedException') throw error;
      // A recipient can redeem the emailed link while SES finishes acknowledging the send.
      const acceptedItem = await get(workspaceTable, inviteKey);
      const accepted = recordOf(acceptedItem);
      if (!accepted?.acceptedAt || accepted.tokenHash !== invite.tokenHash) throw error;
      invite = { ...invite, acceptedAt: accepted.acceptedAt };
      await put(workspaceTable, inviteKey, invite, acceptedItem);
    }
    return result(201, {
      invitation: inviteView(invite),
      ...(delivery.simulatorSignupUrl ? { simulatorSignupUrl: delivery.simulatorSignupUrl } : {}),
    });
  }

  async function issueManagedInvitation(accountId, email, actorId, role = 'reader') {
    if (!managedMembership.write) return managedAccountChange();
    if (!sendInvitation) return failure(503, 'Invitation email is unavailable.');
    const scope = { accountId, email, actorId, role };
    const reserve = await managedMembership.write({ action: 'reserve', ...scope });
    if (reserve.statusCode !== 200) return reserve;
    const { accountName, expiresAt, token } = reserve.body;
    let delivery;
    try {
      delivery = await sendInvitation({ email, accountId, accountName, token, expiresAt, role });
    } catch {
      await managedMembership.write({ action: 'failed', ...scope, token });
      console.warn('Fiducia360 staging invitation email could not be sent');
      return failure(502, 'The invitation email could not be sent. Check the address and try again.');
    }
    const receipt = await managedMembership.write({
      action: 'sent', ...scope, token, messageId: delivery.messageId,
    });
    return receipt.statusCode === 200 ? result(201, receipt.body) : receipt;
  }

  async function onboardManaged(method, input, actorId) {
    if (method === 'GET') {
      const reply = await managedMembership.provision({ action: 'list', actorId });
      if (reply.statusCode !== 200) return reply;
      const accounts = await Promise.all(reply.body.accounts.map(async account => {
        const status = await managedMembership.write({ action: 'list', accountId: account.accountId,
          email: account.email, actorId, role: 'operator' });
        if (status.statusCode !== 200) throw new Error('Pilot first-administrator invitation lookup failed.');
        return { ...account, invitation: status.body.records[0] ?? null };
      }));
      return result(200, { accounts, availableClients: reply.body.availableClients });
    }
    if (method !== 'POST') return failure(405, 'Method unavailable.');
    if (!sendInvitation) return failure(503, 'Invitation email is unavailable.');
    const created = await managedMembership.provision({ action: 'create', actorId,
      name: input?.name, clientId: input?.clientId, email: emailOf(input) });
    if (![200, 201].includes(created.statusCode)) return created;
    const { account } = created.body;
    const invitation = await issueManagedInvitation(account.accountId, account.email, actorId, 'operator');
    return invitation.statusCode === 201 ? result(created.statusCode, { account, ...invitation.body }) : invitation;
  }

  async function onboard(event, subject) {
    if (managedMembership?.canProvision?.(subject?.id)) {
      return onboardManaged(event.requestContext.http.method, inputOf(event), subject.id);
    }
    if (!onboardingClients.size) return failure(404, 'Customer onboarding is unavailable.');
    if (!canOnboard(subject?.id)) return failure(403, 'Fiducia360 staff access is required.');
    const method = event.requestContext.http.method;
    if (method === 'GET') {
      const rows = (await list(ONBOARDING_PARTITION, 'CLIENT#')).map(recordOf);
      const accounts = await Promise.all(rows.filter(row => onboardingClients.has(row.clientId)).map(async row => {
        const invitation = recordOf(await get(workspaceTable, key(row.accountId, 'INVITE#' + row.email)));
        return { ...row, invitation: invitation ? inviteView(invitation) : null };
      }));
      return result(200, { accounts, availableClients: [...onboardingClients].filter(
        clientId => !accounts.some(account => account.clientId === clientId),
      ) });
    }
    if (method !== 'POST') return failure(405, 'Method unavailable.');

    const input = inputOf(event);
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const email = emailOf(input);
    const clientId = input?.clientId;
    if (!name || name.length > 160 || /[\u0000-\u001f\u007f]/.test(name) ||
        !validEmail(email) || !onboardingClients.has(clientId)) {
      return failure(400, 'Enter a customer name, an administrator email, and an approved claims client.');
    }
    if (managedMembership?.owns(email)) return managedFixture();
    if (!sendInvitation && !email.endsWith('.invalid')) {
      return failure(503, 'Configure invitation email before using an administrator address outside the test domain.');
    }

    const reservationKey = key(ONBOARDING_PARTITION, 'CLIENT#' + clientId);
    const previous = recordOf(await get(workspaceTable, reservationKey));
    if (previous && (previous.name !== name || previous.email !== email)) {
      return failure(409, 'This claims client has already been assigned to a customer.');
    }
    const account = previous ?? {
      accountId: randomBytes(12).toString('hex'), name, email, clientId, createdAt: now(), createdBy: subject.id,
    };
    if (!previous) await put(workspaceTable, reservationKey, account);

    const invitation = await issueInvitation({
      accountId: account.accountId, email, accountName: name, clientId, role: 'operator', invitedBy: subject.id,
    });
    return invitation.statusCode === 201
      ? result(previous ? 200 : 201, { account, ...invitation.body })
      : invitation;
  }

  async function updateAnalyst(accountId, id, input) {
    if (managedAccount(accountId)) return managedAccountChange();
    const { active, roles } = input ?? {};
    if (typeof active !== 'boolean' || !Array.isArray(roles) ||
        roles.some(role => !ANALYST_ROLES.includes(role))) return failure(400, 'Invalid analyst access.');
    const item = (await team()).find(candidate => recordOf(candidate).id === id);
    const record = recordOf(item);
    const membership = memberOf(record, accountId);
    if (!membership || membership.role !== 'reader') return failure(404, 'Analyst unavailable.');
    if (managedMembership?.owns(item.email.S)) return managedFixture();
    const memberships = record.memberships.map(entry => entry === membership ? { ...entry, active, roles: [...new Set(roles)] } : entry);
    await put(directoryTable, { email: item.email }, { ...record, memberships }, item);
    return result(200, { updated: true });
  }

  async function handle(event, subject) {
    const method = event.requestContext?.http?.method;
    const path = event.rawPath;
    try {
      if (method === 'POST' && path === '/api/account-invitations/accept') return await accept(inputOf(event));
      if (path === ONBOARDING_PATH) return await onboard(event, subject);
      const linked = await groupResources?.(event, subject);
      if (linked) return linked;
      const match = ROUTE.exec(path);
      if (!match) return null;
      const [, accountId, resource, id] = match;
      if (accountId !== subject?.organizationId || !featureAccess(subject.user.roles, FEATURE_ROLES.employerGroup)) {
        return failure(403, 'Your current account and roles do not allow this action.');
      }
      if (method === 'GET' && resource === 'groups' && !id) {
        const records = (await list(accountId, 'GROUP#')).map(recordOf);
        return result(200, { records: records.sort((a, b) => a.name.localeCompare(b.name)) });
      }
      if (!subject.canWrite) return failure(403, 'An account admin is required for this action.');
      if (method === 'GET' && resource === 'team' && !id) {
        if (managedAccount(accountId)) {
          return result(200, { records: await managedMembership.listMembers(accountId), directoryManaged: true,
            ...(managedMembership.write ? { teamWriteEnabled: true } : {}) });
        }
        const [items, managed] = await Promise.all([team(), managedMembership?.listMembers(accountId) ?? []]);
        const records = items.filter(item => !managedMembership?.owns(item.email.S))
          .map(item => memberView(item, accountId)).filter(Boolean);
        return result(200, { records: [...records, ...managed] });
      }
      if (method === 'GET' && resource === 'invitations' && !id) {
        if (managedAccount(accountId) && managedMembership.write) {
          const response = await managedMembership.write({ action: 'list', accountId, actorId: subject.id });
          return response.statusCode === 200
            ? result(200, { ...response.body, emailEnabled: Boolean(sendInvitation) }) : response;
        }
        return result(200, {
          emailEnabled: Boolean(sendInvitation),
          records: (await list(accountId, 'INVITE#')).map(item => inviteView(recordOf(item))),
        });
      }
      if (resource === 'groups' && ((method === 'POST' && !id) || (method === 'PUT' && id))) {
        return await saveGroup(accountId, id, inputOf(event));
      }
      if (resource === 'invitations' && method === 'POST' && !id) {
        const email = emailOf(inputOf(event));
        if (managedAccount(accountId)) return await issueManagedInvitation(accountId, email, subject.id);
        return await issueInvitation({ accountId, email,
          accountName: subject.user.organization.name, clientId: subject.clientId, role: 'reader', invitedBy: subject.id });
      }
      if (resource === 'team' && method === 'PUT' && id) {
        const input = inputOf(event);
        if (managedAccount(accountId) && managedMembership.write) {
          return await managedMembership.write({ action: 'update', accountId, actorId: subject.id, analystId: id,
            active: input?.active, roles: input?.roles });
        }
        return await updateAnalyst(accountId, id, input);
      }
      return null;
    } catch (error) {
      if (['ConditionalCheckFailedException', 'TransactionCanceledException'].includes(error.name)) return conflict();
      throw error;
    }
  }

  return { handle };
}

module.exports = { createAccountWorkspace };
