const { createHash, randomBytes } = require('node:crypto');
const { ObjectId } = require('mongodb');
const bcrypt = require('bcryptjs');
const { FEATURE_ROLES } = require('../services/featureRoles.cjs');
const { verifyPassword } = require('../services/verifyPassword.cjs');
const { openMembershipConnection } = require('./mongoMembership.cjs');
const { pilotDirectoryIdentity, pilotDirectoryClients, pilotAnalystEmails, pilotConnection, writerName,
  pilotProvisioningSlots, pilotProvisioningStaff } = require('./pilotMongoMembership.cjs');

const collectionName = 'analystInvitations';
const lifetime = 7 * 24 * 60 * 60 * 1000;
const sendWindow = 30_000;
const objectIdPattern = /^[a-f0-9]{24}$/;
const tokenPattern = /^[a-f0-9]{64}$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const defaultRoles = [FEATURE_ROLES.dashboard, FEATURE_ROLES.auditAndReprice, FEATURE_ROLES.analytics,
  FEATURE_ROLES.contractPortal, FEATURE_ROLES.employerGroup];
const analystRoles = new Set([...defaultRoles, FEATURE_ROLES.mapView]);
const okay = (body, statusCode = 200) => ({ statusCode, body });
const fail = (statusCode, error) => okay({ error }, statusCode);
const invalid = () => fail(400, 'This invitation is invalid or has expired.');
const conflict = () => fail(409, 'This record changed. Reload and try again.');
const unavailable = () => fail(404, 'Analyst unavailable.');
const forbidden = () => fail(403, 'An account admin is required for this action.');

function invitationView(record, now) {
  const grant = record.ready ?? record.pending;
  const sending = record.pending && now - record.pending.createdAt < sendWindow;
  return {
    email: record.email, createdAt: grant?.createdAt ?? record.updatedAt, expiresAt: grant?.expiresAt ?? record.updatedAt,
    status: record.acceptedAt ? 'Accepted' : !record.ready ? 'Awaiting email'
      : record.ready.expiresAt <= now ? 'Expired' : 'Pending',
    emailStatus: sending ? 'Sending' : record.emailStatus === 'Sending' ? 'Failed' : record.emailStatus,
  };
}

function pilotMembershipWrites({ loadConnection, accountClients, slots = new Map(), staffId,
  acceptsIdentity = pilotDirectoryIdentity(slots),
  canInviteAnalyst = (email, slot) => slot?.analystEmail ? email === slot.analystEmail : pilotAnalystEmails.includes(email),
  enforceAccountClient = false, connect = openMembershipConnection, now = Date.now }) {
  let connection;
  const database = () => {
    connection ??= loadConnection().then(connect).catch(error => { connection = undefined; throw error; });
    return connection;
  };

  return async function handle(event = {}) {
    const { action, accountId, actorId, email, token, password, name, analystId, active, roles, messageId, role } = event;
    if (!accountClients.has(accountId)) return forbidden();
    const account = new ObjectId(accountId);
    const { db, client } = await database();
    const users = db.collection('users');
    const invites = db.collection(collectionName);
    const accountRecord = await db.collection('accounts').findOne({ _id: account, active: true },
      { projection: { name: 1, clientId: 1, createdBy: 1, firstAdminEmail: 1 }, maxTimeMS: 3000 });
    if (!accountRecord || (enforceAccountClient && accountRecord.clientId !== accountClients.get(accountId))) return forbidden();
    const slot = slots.get(accountId);
    const firstAdmin = Boolean(slot && staffId && email === slot.email && accountRecord.clientId === slot.clientId &&
      accountRecord.firstAdminEmail === email && accountRecord.createdBy === staffId);
    const staffInvite = role === 'operator';

    if (staffInvite) {
      if (!firstAdmin || actorId !== staffId || !['list', 'reserve', 'sent', 'failed'].includes(action)) return forbidden();
    } else if (action !== 'accept') {
      const actor = objectIdPattern.test(actorId ?? '') && await users.findOne({
        _id: new ObjectId(actorId), active: true, accountId: account,
      }, { projection: { email: 1, accountGrants: 1 }, maxTimeMS: 3000 });
      const grants = actor?.accountGrants?.filter(grant => accountId === String(grant.accountId));
      const grant = grants?.length === 1 && grants[0];
      if (!acceptsIdentity(actor?.email) || grant?.active !== true || grant.role !== 'operator' ||
          !grant.roles?.includes(FEATURE_ROLES.employerGroup)) return forbidden();
    }

    if (action === 'list') {
      const records = await invites.find({ accountId: account, ...(staffInvite ? { email } : {}) },
        { maxTimeMS: 3000 }).toArray();
      return okay({ records: records.map(record => invitationView(record, now())) });
    }

    if (action === 'update') {
      if (!objectIdPattern.test(analystId ?? '') || typeof active !== 'boolean' || !Array.isArray(roles) ||
          roles.length > analystRoles.size || roles.some(role => !analystRoles.has(role))) {
        return fail(400, 'Invalid analyst access.');
      }
      const target = await users.findOne({ _id: new ObjectId(analystId), active: true, accountId: account },
        { projection: { email: 1, accountGrants: 1 }, maxTimeMS: 3000 });
      const grants = target?.accountGrants?.filter(grant => accountId === String(grant.accountId));
      if (!acceptsIdentity(target?.email) || grants?.length !== 1 || grants[0].role !== 'reader') return unavailable();
      const changed = await users.updateOne({
        _id: target._id, active: true, accountId: account, accountGrants: { $elemMatch: { accountId: account, role: 'reader' } },
      }, { $set: { 'accountGrants.$.roles': [...new Set(roles)], 'accountGrants.$.active': active } });
      return changed.matchedCount ? okay({ updated: true }) : unavailable();
    }

    if (!staffInvite && !(action === 'accept' && firstAdmin) && !canInviteAnalyst(email, slot)) {
      return action === 'accept' ? invalid() : fail(400, 'Enter an approved analyst email.');
    }
    const id = accountId + ':' + email;

    async function save(before, changes, session) {
      const version = (before?.version ?? 0) + 1;
      const record = {
        _id: id, accountId: account, email, ...before, ...changes, version, updatedAt: now(),
      };
      if (before) {
        return (await invites.replaceOne({ _id: id, version: before.version }, record, { session })).matchedCount
          ? record : null;
      }
      try {
        await invites.insertOne(record, { session });
        return record;
      } catch (error) {
        if (error.code === 11000 && !session) return null;
        throw error;
      }
    }

    if (action === 'reserve') {
      const before = await invites.findOne({ _id: id });
      const existing = await users.findOne({ email, 'accountGrants.accountId': account }, { projection: { _id: 1 } });
      if (existing || before?.acceptedAt) return fail(409, 'This user already belongs to the account.');
      const createdAt = now();
      if (before?.pending && createdAt - before.pending.createdAt < sendWindow) {
        return fail(409, 'An invitation email is already being sent for this address.');
      }
      const linkToken = randomBytes(32).toString('hex');
      const expiresAt = createdAt + lifetime;
      const pending = { tokenHash: hash(linkToken), createdAt, expiresAt, invitedBy: actorId,
        role: staffInvite ? 'operator' : 'reader' };
      const record = await save(before, { pending, emailStatus: 'Sending' });
      return record ? okay({ token: linkToken, accountName: accountRecord.name, expiresAt }) : conflict();
    }

    if (!['sent', 'failed', 'accept'].includes(action) || typeof token !== 'string' || !tokenPattern.test(token)) {
      return invalid();
    }
    const tokenHash = hash(token);
    if (action === 'sent' || action === 'failed') {
      const before = await invites.findOne({ _id: id });
      const sent = action === 'sent' && typeof messageId === 'string' && messageId.length > 0 && messageId.length <= 256;
      if (action === 'sent' && !sent) return conflict();
      if (before?.acceptedAt && before.ready?.tokenHash === tokenHash) {
        if (!sent) return okay({ invitation: invitationView(before, now()) });
        const record = await save(before, { messageId, emailStatus: 'Sent' });
        return record ? okay({ invitation: invitationView(record, now()) }) : conflict();
      }
      if (before?.pending?.tokenHash !== tokenHash || before.pending.invitedBy !== actorId) return conflict();
      const record = await save(before, {
        pending: null, emailStatus: sent ? 'Sent' : 'Failed',
        ...(sent ? { ready: before.pending, messageId } : {}),
      });
      return record ? okay({ invitation: invitationView(record, now()) }) : conflict();
    }

    if (typeof password !== 'string' || !password || Buffer.byteLength(password) > 72) return invalid();
    const matched = record => !record?.acceptedAt && [record?.ready, record?.pending]
      .find(grant => grant?.tokenHash === tokenHash && grant.expiresAt > now() &&
        (firstAdmin ? grant.role === 'operator' && grant.invitedBy === staffId : (grant.role ?? 'reader') === 'reader'));
    const before = await invites.findOne({ _id: id });
    if (!matched(before)) return invalid();
    const existing = await users.findOne({ email }, { projection: { password: 1, active: 1 } });
    if (existing && (!existing.active || !await verifyPassword(password, existing.password, bcrypt.compare))) {
      return fail(401, 'Enter your existing Fiducia360 password.');
    }
    const display = typeof name === 'string' ? name.trim() : '';
    if (!existing && (password.length < 12 || !display || display.length > 100)) {
      return fail(400, 'Enter your name and a new password of at least 12 characters.');
    }
    const passwordHash = existing ? null : await bcrypt.hash(password, 12);
    const session = client.startSession({ causalConsistency: false });
    try {
      return await session.withTransaction(async () => {
        const current = await invites.findOne({ _id: id }, { session });
        const confirmed = matched(current);
        if (!confirmed) return invalid();
        const grant = { accountId: account, role: firstAdmin ? 'operator' : 'reader', active: true,
          roles: firstAdmin ? Object.values(FEATURE_ROLES) : defaultRoles };
        if (existing) {
          const updated = await users.updateOne({
            _id: existing._id, active: true, password: existing.password,
            'accountGrants.accountId': { $ne: account },
          }, { $addToSet: { accountId: account }, $push: { accountGrants: grant } }, { session });
          if (!updated.matchedCount) return fail(409, 'This user already belongs to the account.');
        } else {
          await users.insertOne({
            email, username: display, firstname: display.split(/\s+/)[0], active: true, isVerified: true, password: passwordHash,
            roles: [], defaultAccountId: account, accountId: [account], accountGrants: [grant],
          }, { session });
        }
        const accepted = await save(current, { ready: confirmed, pending: null, acceptedAt: now(),
          emailStatus: 'Sent' }, session);
        if (!accepted) throw new Error('Invitation changed during redemption.');
        return okay({ accepted: true });
      });
    } catch (error) {
      if (error.code === 11000) return conflict();
      throw error;
    } finally {
      await session.endSession();
    }
  };
}

let handler;
exports.handler = async event => {
  try {
    if (!handler) {
      const slots = pilotProvisioningSlots(process.env.PILOT_MONGO_PROVISIONING_SLOTS);
      handler = pilotMembershipWrites({
          accountClients: pilotDirectoryClients(process.env.PILOT_MONGO_ACCOUNT_CLIENTS, slots),
          slots,
          staffId: pilotProvisioningStaff(process.env.PILOT_MONGO_STAFF_ID, slots),
          async loadConnection() {
            const arn = process.env.PILOT_MONGO_WRITER_SECRET;
            if (!/^arn:aws:secretsmanager:us-east-1:[0-9]{12}:secret:fiducia360-pre-release-account-membership\/writer-[A-Za-z0-9]+$/.test(arn ?? '')) {
              throw new Error('The isolated membership writer secret is required.');
            }
            const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
            const response = await new SecretsManagerClient().send(new GetSecretValueCommand({ SecretId: arn }),
              { abortSignal: AbortSignal.timeout(4000) });
            return pilotConnection(JSON.parse(response.SecretString), process.env.PILOT_MONGO_ENDPOINT, writerName);
          },
      });
    }
    return await handler(event);
  } catch {
    console.error('Fiducia360 isolated pilot membership write failed');
    throw new Error('Isolated pilot membership update unavailable.');
  }
};
exports.collectionName = collectionName;
exports.pilotMembershipWrites = pilotMembershipWrites;
