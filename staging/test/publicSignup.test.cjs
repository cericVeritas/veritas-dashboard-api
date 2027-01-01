const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createPublicSignupDirectory } = require('../publicSignup.cjs');
const { createProductionResolver } = require('../productionAccountMembership.cjs');
const { createPublicSignupApi } = require('../publicSignupApi.cjs');

const email = 'accountless@example.invalid';
const password = 'Test signup password 123';
const origin = 'https://pilot.fiducia360.io';
const profile = { email: ' Accountless@Example.Invalid ', firstname: 'Casey', lastname: 'Tester' };
const signupEvent = (input, path = '/api/user/signup') => ({
  rawPath: path, headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
});
const verifyEvent = input => signupEvent(input, '/api/user/verify-email');

function fixture() {
  const usersByEmail = new Map();
  let time = new Date('2026-01-01T00:00:00Z').getTime();
  const messages = [];
  const get = (record, key) => key.split('.').reduce((value, part) => value?.[part], record);
  const find = filter => [...usersByEmail.values()].find(record =>
    Object.entries(filter).every(([key, value]) => {
      const actual = get(record, key);
      if (value?.$gt) return actual > value.$gt;
      if (value?.$lte) return actual <= value.$lte;
      if (typeof value?.equals === 'function') return value.equals(actual);
      return actual === value;
    }));
  const users = {
    async insertOne(record) {
      if (usersByEmail.has(record.email)) throw Object.assign(new Error('duplicate'), { code: 11000 });
      usersByEmail.set(record.email, record);
    },
    async findOne(filter, options) {
      const result = find(filter);
      if (result && !options.projection.password) {
        const { password, ...record } = result;
        return record;
      }
      return result ?? null;
    },
    async findOneAndUpdate(filter, update) {
      const result = find(filter);
      if (!result) return null;
      Object.assign(result, update.$set);
      return { _id: result._id };
    },
    async updateOne(filter, update) {
      const result = find(filter);
      if (!result) return { modifiedCount: 0 };
      Object.assign(result, update.$set);
      for (const key of Object.keys(update.$unset)) delete result[key];
      return { modifiedCount: 1 };
    },
  };
  const directory = createPublicSignupDirectory({ getUsers: async () => users, now: () => new Date(time) });
  const resolver = createProductionResolver({
    accountClients: new Map(),
    loadConnection: async () => ({}),
    connect: async () => ({ db: { collection(name) {
      assert.equal(name, 'users');
      return users;
    } } }),
  });
  const invoke = event => directory[event.action](event.input);
  const signupApi = createPublicSignupApi({
    invoke, from: 'invitations@example.invalid', portalOrigin: origin,
    async send(message) {
      messages.push(message);
      return { MessageId: 'local-fixture' };
    },
  });
  return { signupApi, resolver, usersByEmail, messages, invoke, advance: delta => { time += delta; } };
}

function verificationFrom(message) {
  const text = message.Content.Simple.Body.Text.Data;
  const url = new URL(text.split('\n').find(line => line.startsWith(origin)));
  assert.equal(url.pathname, '/verify-email');
  assert.equal(url.search, '');
  const fragment = new URLSearchParams(url.hash.slice(1));
  return { userId: fragment.get('user'), token: fragment.get('token') };
}

test('public signup creates an inactive contract-only profile and needs email proof before sign-in', async () => {
  const { signupApi, resolver, usersByEmail, messages } = fixture();
  const result = await signupApi(signupEvent({
    ...profile, id: 'injected', role: 'operator', roles: ['superadmin'],
    accountId: ['650000000000000000000061'], accountGrants: [{ active: true }],
    isVerified: true, active: true, password,
  }));
  assert.deepEqual(result, { statusCode: 202, body: { verificationRequired: true } });
  const pending = usersByEmail.get(email);
  assert.ok(pending);
  assert.equal(pending.active, false);
  assert.equal(pending.isVerified, false);
  assert.equal(pending.password, undefined);
  assert.deepEqual(pending.roles, ['contract-portal']);
  assert.deepEqual(pending.accountId, []);
  assert.deepEqual(pending.accountGrants, []);
  assert.deepEqual(await resolver({ action: 'login', identifier: email, password }), { record: null });
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].Destination.ToAddresses, [email]);
  const link = verificationFrom(messages[0]);
  assert.notEqual(pending.publicSignup.digest, link.token);
  assert.equal((await signupApi(verifyEvent({ ...link, password: 'short' }))).statusCode, 400);
  assert.equal((await signupApi(verifyEvent({ ...link, token: 'a'.repeat(43), password }))).statusCode, 400);
  const attempts = await Promise.all([
    signupApi(verifyEvent({ ...link, password })),
    signupApi(verifyEvent({ ...link, password })),
  ]);
  assert.deepEqual(attempts.map(response => response.statusCode).sort(), [200, 400]);
  assert.deepEqual(attempts.find(response => response.statusCode === 200).body, { verified: true });
  assert.equal(pending.isVerified, true);
  assert.equal(pending.active, true);
  assert.equal(pending.publicSignup, undefined);
  assert.notEqual(pending.password, password);
  assert.equal((await signupApi(verifyEvent({ ...link, password }))).statusCode, 400);
  const { record } = await resolver({ action: 'login', identifier: email, password });
  assert.deepEqual(record.roles, ['contract-portal']);
  assert.deepEqual(record.memberships, []);
  assert.equal(record.passwordHash, undefined);
  assert.equal((await signupApi(signupEvent(profile))).statusCode, 202);
  assert.equal(messages.length, 1);
  assert.equal(usersByEmail.size, 1);
});

test('signup retries respect a resend delay and expire old verification links', async () => {
  const { signupApi, messages, usersByEmail, advance } = fixture();
  const responses = await Promise.all([signupApi(signupEvent(profile)), signupApi(signupEvent(profile))]);
  assert.deepEqual(responses.map(response => response.statusCode), [202, 202]);
  assert.equal(messages.length, 1);
  advance(24 * 60 * 60 * 1000);
  const expired = verificationFrom(messages[0]);
  assert.equal((await signupApi(verifyEvent({ ...expired, password }))).statusCode, 400);
  assert.equal((await signupApi(signupEvent(profile))).statusCode, 202);
  assert.equal(messages.length, 2);
  const newLink = verificationFrom(messages[1]);
  assert.equal(newLink.userId, expired.userId);
  assert.notEqual(newLink.token, expired.token);
  assert.equal((await signupApi(verifyEvent({ ...newLink, password }))).statusCode, 200);
  assert.equal(usersByEmail.size, 1);
});

test('invalid JSON and invitation signup cannot create a public profile', async () => {
  const { signupApi, messages, usersByEmail } = fixture();
  assert.equal((await signupApi({ ...signupEvent(profile), body: '!' })).statusCode, 400);
  assert.equal((await signupApi(signupEvent({ ...profile, ic: 'invite' }))).statusCode, 400);
  assert.equal(usersByEmail.size, 0);
  assert.deepEqual(messages, []);
});

test('failed email keeps the profile inactive and a later retry can send a new link', async () => {
  const { signupApi, usersByEmail, messages, invoke, advance } = fixture();
  const withMailFailure = createPublicSignupApi({
    invoke, from: 'invitations@example.invalid', portalOrigin: origin,
    send: async () => { throw new Error('Mock SES failure'); },
  });
  assert.equal((await withMailFailure(signupEvent(profile))).statusCode, 503);
  assert.equal(usersByEmail.get(email).active, false);
  assert.equal(usersByEmail.get(email).password, undefined);
  advance(60 * 1000);
  assert.equal((await signupApi(signupEvent(profile))).statusCode, 202);
  assert.equal(messages.length, 1);
});

test('the portal exposes signup without a session and restricts the new session to Contract Portal', async t => {
  const writer = 'arn:aws:lambda:us-east-1:788082721267:function:fiducia360-prod-pilot-membership-writer:2';
  const enrollmentWriter = 'arn:aws:lambda:us-east-1:788082721267:function:fiducia360-prod-pilot-membership-writer:3';
  const reader = 'arn:aws:lambda:us-east-1:788082721267:function:fiducia360-prod-pilot-membership-resolver:1';
  const account = 'a'.repeat(24);
  const foreignAccount = 'b'.repeat(24);
  const adminId = 'c'.repeat(24);
  const analystId = 'd'.repeat(24);
  const adminEmail = 'admin@example.invalid';
  const analystEmail = 'analyst@example.invalid';
  const invitationToken = 'e'.repeat(64);
  const accountRoles = ['contract-portal', 'audit-and-reprice', 'employer-group'];
  const secret = 'test-signing-secret';
  const settings = {
    FIDUCIA360_MEMBERSHIP_SOURCE: 'production-accounts', FIDUCIA360_SESSION_ENVIRONMENT: 'production',
    PRODUCTION_ACCOUNT_RESOLVER_ARN: reader, PRODUCTION_ACCOUNT_CLIENTS: JSON.stringify({ [account]: 'f360-pilot-a' }),
    PRODUCTION_ACCOUNT_MEMBERSHIP_WRITER_ARN: enrollmentWriter,
    PUBLIC_SIGNUP_WRITER_ARN: writer, PUBLIC_SIGNUP_PORTAL_ORIGIN: origin,
    PUBLIC_SIGNUP_EMAIL_FROM: 'invitations@example.invalid', SESSION_SIGNING_SECRET: secret,
    ACCOUNT_WORKSPACE_TABLE: 'signup-test-workspace', WORKSPACE_DOCUMENTS_BUCKET: 'signup-test-documents',
    CLAIMS_BUCKET: 'signup-test-claims', TRANSACTION_TABLE: 'signup-test-transactions',
    CLAIMS_INTAKE_DISABLED: 'true', CONTRACT_WRITES_ENABLED: 'false',
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const { invoke, resolver, messages } = fixture();
  const { LambdaClient } = require('@aws-sdk/client-lambda');
  const { SecretsManagerClient } = require('@aws-sdk/client-secrets-manager');
  const { SESv2Client } = require('@aws-sdk/client-sesv2');
  let invitationAccepted = false;
  t.mock.method(LambdaClient.prototype, 'send', async command => {
    const { FunctionName, Payload } = command.input;
    const payload = JSON.parse(Buffer.from(Payload).toString('utf8'));
    assert.ok([writer, reader, enrollmentWriter].includes(FunctionName));
    let result;
    if (FunctionName === enrollmentWriter) {
      assert.equal(payload.accountId, account);
      assert.equal(payload.email, analystEmail);
      if (payload.action === 'reserve') {
        assert.equal(payload.actorId, adminId);
        result = { statusCode: 200, body: { accountName: 'Fixture A', token: invitationToken, expiresAt: Date.now() + 60000 } };
      } else if (payload.action === 'sent') {
        result = { statusCode: 200, body: { invitation: { status: 'Pending' } } };
      } else {
        assert.equal(payload.action, 'accept');
        assert.equal(payload.token, invitationToken);
        invitationAccepted = true;
        result = { statusCode: 200, body: { accepted: true } };
      }
    } else if (FunctionName === reader && (payload.identifier === adminEmail ||
        (invitationAccepted && payload.identifier === analystEmail))) {
      const isAdmin = payload.identifier === adminEmail;
      result = { record: { id: isAdmin ? adminId : analystId, active: true, memberships: [{
        active: true, organizationId: account, organizationName: 'Fixture A',
        clientId: 'f360-pilot-a', role: isAdmin ? 'operator' : 'reader', roles: accountRoles,
      }] } };
    } else result = await (FunctionName === writer ? invoke(payload) : resolver(payload));
    return { Payload: Buffer.from(JSON.stringify(result)) };
  });
  const key = 'isolated-test-signing-key-only-never-deployed';
  t.mock.method(SecretsManagerClient.prototype, 'send', async command => {
    assert.equal(command.input.SecretId, secret);
    return { SecretString: JSON.stringify({ key }) };
  });
  t.mock.method(SESv2Client.prototype, 'send', async command => {
    messages.push(command.input);
    return { MessageId: 'mock-ses' };
  });
  const { handler } = require('../handler.cjs');
  async function http(path, { method = 'POST', input, token } = {}) {
    const result = await handler({
      version: '2.0', rawPath: path, rawQueryString: '',
      headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
      requestContext: { http: { method, path, sourceIp: '192.0.2.14' } },
      isBase64Encoded: false, body: input && JSON.stringify(input),
    }, {});
    return { status: result.statusCode, body: JSON.parse(result.body) };
  }

  assert.deepEqual(await http('/api/user/signup', { input: profile }),
    { status: 202, body: { verificationRequired: true } });
  const credentials = { email, password };
  assert.equal((await http('/api/login', { input: credentials })).status, 401);
  const link = verificationFrom(messages[0]);
  assert.deepEqual(await http('/api/user/verify-email', { input: { ...link, password } }),
    { status: 200, body: { verified: true } });
  const login = await http('/api/login', { input: credentials });
  assert.equal(login.status, 200);
  assert.deepEqual(login.body.user.roles, ['contract-portal']);
  assert.equal(login.body.user.organization, null);
  assert.equal(login.body.user.permissions.manageContracts, false);
  const token = login.body.token;
  assert.equal((await http('/api/verifyToken', { token })).status, 200);
  for (const path of ['/api/contracts', '/api/pricing/lookup']) {
    assert.equal((await http(path, { method: 'GET', token })).status, 403);
  }
  assert.equal((await http('/api/contracts', { method: 'GET' })).status, 401);

  const admin = await http('/api/login', { input: { email: adminEmail, password } });
  assert.equal(admin.body.user.permissions.manageContracts, true);
  assert.equal(admin.body.user.permissions.submitClaims, true);
  assert.equal(admin.body.user.permissions.manageAccount, true);
  const invitePath = '/api/accounts/' + account + '/invitations';
  const invite = { email: analystEmail };
  assert.equal((await http(invitePath, { input: invite, token })).status, 403);
  assert.equal((await http('/api/accounts/' + foreignAccount + '/invitations', {
    input: invite, token: admin.body.token,
  })).status, 403);
  assert.equal((await http(invitePath, { input: invite, token: admin.body.token })).status, 201);
  assert.equal(messages[1].Destination.ToAddresses[0], analystEmail);
  assert.equal(messages[1].Content.Simple.Subject.Data, 'Your Fiducia360 analyst invitation');
  assert.equal((await http('/api/account-invitations/accept', {
    input: { ...invite, accountId: account, token: invitationToken, password },
  })).status, 200);
  const analyst = await http('/api/login', { input: { email: analystEmail, password } });
  assert.equal(analyst.body.user.organization._id, account);
  assert.deepEqual(analyst.body.user.roles, accountRoles);
  assert.equal(analyst.body.user.permissions.manageContracts, false);
  assert.equal(analyst.body.user.permissions.submitClaims, false);
  assert.equal((await http(invitePath, { input: invite, token: analyst.body.token })).status, 403);
  assert.equal((await http('/api/contracts', { input: {}, token: analyst.body.token })).status, 403);
  const uploads = '/api/claims-engine/organizations/' + account + '/submissions';
  assert.equal((await http(uploads, { token: analyst.body.token })).status, 403);
  assert.equal((await http(uploads, { token: admin.body.token })).status, 400);
});
