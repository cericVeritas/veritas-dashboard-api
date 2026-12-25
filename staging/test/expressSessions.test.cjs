const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { test } = require('node:test');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { createExpressSessions } = require('../expressSessions.cjs');

const orgA = '1'.repeat(24);
const orgB = '2'.repeat(24);
const email = 'operator-a@example.invalid';
const password = randomBytes(20).toString('hex');
const passwordHash = bcrypt.hashSync(password, 4);

function fixture(getSigningKey, enableAccounts = false, claimIntakeEnabled = true, syntheticUploadClients = new Set()) {
  const key = randomBytes(32);
  const membership = { active: true, organizationId: orgA, organizationName: 'Org A', role: 'operator', clientId: 'fixture-a' };
  const record = {
    id: 'a'.repeat(24), name: 'Operator A', active: true, passwordHash, memberships: [membership],
    roles: ['dashboard', 'audit-and-reprice', 'contract-portal'],
  };
  const sessions = createExpressSessions({
    getSigningKey: getSigningKey ?? (async () => key),
    getUser: async address => address === email ? record : null,
    allowedClients: new Set(['fixture-a', 'fixture-b']),
    enableAccounts, claimIntakeEnabled, syntheticUploadClients,
  });
  const request = async (path, body, token) => {
    const response = await sessions.handle({
      version: '2.0', rawPath: path, rawQueryString: '',
      requestContext: { http: { method: 'POST', path, sourceIp: '127.0.0.1' } },
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body),
    }, {});
    return { status: response.statusCode, data: JSON.parse(response.body) };
  };
  return { membership, record, request, key, authenticate: sessions.authenticate };
}

test('account switching authorizes the target membership and re-evaluates its roles', async () => {
  const { record, request, authenticate } = fixture(undefined, true);
  record.roles.push('employer-group');
  const signedIn = await request('/api/login', { email, password });
  assert.equal(signedIn.data.user.permissions.manageAccount, true);
  assert.deepEqual(signedIn.data.user.accountId, [orgA]);
  assert.equal((await request('/api/session/account', { accountId: orgB }, signedIn.data.token)).status, 403);
  const reader = { active: true, organizationId: orgB, organizationName: 'Org B', role: 'reader',
    clientId: 'fixture-b', roles: ['dashboard', 'employer-group'] };
  record.memberships.push(reader);
  const switched = await request('/api/session/account', { accountId: orgB }, signedIn.data.token);
  assert.equal(switched.status, 200);
  assert.equal(switched.data.user.organization._id, orgB);
  assert.equal(switched.data.user.permissions.manageAccount, false);
  assert.equal(switched.data.user.permissions.manageContracts, false);
  assert.deepEqual(switched.data.user.roles, reader.roles);
  assert.equal((await authenticate('Bearer ' + signedIn.data.token)).organizationId, orgA);
  reader.active = false;
  assert.equal(await authenticate('Bearer ' + switched.data.token), null);
});

test('the isolated pilot disables intake while retaining account administration', async () => {
  const { request, authenticate, record } = fixture(undefined, true, false);
  record.roles.push('employer-group');
  const result = await request('/api/login', { email, password });
  const { token, user } = result.data;
  assert.equal(result.status, 200);
  assert.equal(user.permissions.manageAccount, true);
  assert.equal(user.permissions.submitClaims, false);
  assert.equal((await authenticate('Bearer ' + token)).user.permissions.submitClaims, false);
});

test('isolated intake permission follows the selected fixture client and operator grant', async () => {
  const { record, request, authenticate } = fixture(undefined, true, false, new Set(['fixture-a']));
  const secondary = { active: true, organizationId: orgB, organizationName: 'Org B', role: 'operator', clientId: 'fixture-b' };
  record.memberships.push(secondary);
  const login = await request('/api/login', { email, password });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.permissions.submitClaims, true);
  const switched = await request('/api/session/account', { accountId: orgB }, login.data.token);
  assert.equal(switched.status, 200);
  assert.equal(switched.data.user.permissions.submitClaims, false);
  record.memberships[0].role = 'reader';
  assert.equal((await authenticate('Bearer ' + login.data.token)).user.permissions.submitClaims, false);
});

test('account workspace keeps assigned page roles and the default Contract Portal grant for an unscoped session', async () => {
  const { record, request } = fixture(undefined, true);
  record.memberships = [];
  record.roles = ['map-view'];
  const signIn = await request('/api/login', { email, password });
  assert.equal(signIn.status, 200);
  assert.equal(signIn.data.user.organization, null);
  assert.deepEqual(signIn.data.user.accounts, []);
  assert.deepEqual(signIn.data.user.roles, ['map-view', 'contract-portal']);
  assert.equal(signIn.data.user.permissions.manageAccount, false);
});

test('Express sign-in issues a staging JWT and returns only the active organization and its permissions', async () => {
  const { request } = fixture();
  const result = await request('/api/login', { email: ' Operator-A@example.invalid ', password, org: orgA });
  assert.equal(result.status, 200);
  assert.equal(result.data.user.organization._id, orgA);
  assert.equal(result.data.user.permissions.manageContracts, true);
  assert.equal(result.data.user.passwordHash, undefined);
  assert.equal(result.data.token.split('.').length, 3);
  assert.deepEqual(await request('/api/verifyToken', {}, result.data.token), {
    status: 200, data: { user: result.data.user },
  });
});

test('sign-in issues an unscoped token for a different organization and denies invalid credentials', async () => {
  const { request, key } = fixture();
  const signIn = await request('/api/login', { email, password, org: orgB });
  assert.equal(signIn.status, 200);
  assert.equal(signIn.data.user.organization, null);
  assert.deepEqual(signIn.data.user.roles, ['dashboard', 'audit-and-reprice', 'contract-portal']);
  assert.equal(signIn.data.user.permissions.manageContracts, false);
  assert.equal(jwt.verify(signIn.data.token, key).org, null);
  assert.equal((await request('/api/login', { email, password: 'wrong', org: orgA })).status, 401);
  assert.equal((await request('/api/login', { email: 'unknown@example.invalid', password })).status, 401);
});

test('live membership changes remove organization access while keeping the application session', async () => {
  const { authenticate, membership, record, request } = fixture();
  const { data } = await request('/api/login', { email, password });
  const authorization = 'Bearer ' + data.token;
  assert.equal((await authenticate(authorization)).canWrite, true);
  membership.role = 'reader';
  assert.equal((await authenticate(authorization)).canWrite, false);
  assert.deepEqual((await request('/api/verifyToken', {}, data.token)).data.user.permissions, {
    manageContracts: false, submitClaims: false,
  });
  membership.active = false;
  const verified = await request('/api/verifyToken', {}, data.token);
  assert.equal(verified.status, 200);
  assert.equal(verified.data.user.organization, null);
  assert.equal((await authenticate(authorization)).clientId, null);
  record.active = false;
  assert.equal(await authenticate(authorization), null);
});

test('an unscoped session adds Contract Portal to live feature roles without storing the grant', async () => {
  const { record, request } = fixture();
  delete record.memberships;
  record.roles = ['settings'];
  const signIn = await request('/api/login', { email, password });
  assert.equal(signIn.status, 200);
  assert.equal(signIn.data.user.organization, null);
  assert.deepEqual(signIn.data.user.roles, ['settings', 'contract-portal']);
  assert.deepEqual(record.roles, ['settings']);
  record.roles = ['map-view'];
  const updated = await request('/api/verifyToken', {}, signIn.data.token);
  assert.deepEqual(updated.data.user.roles, ['map-view', 'contract-portal']);
  assert.deepEqual(updated.data.user.permissions, { manageContracts: false, submitClaims: false });
});

test('an organization session requires an assigned Contract Portal role', async () => {
  const { record, request } = fixture();
  record.roles = ['dashboard'];
  const signIn = await request('/api/login', { email, password });
  assert.equal(signIn.status, 200);
  assert.equal(signIn.data.user.organization._id, orgA);
  assert.deepEqual(signIn.data.user.roles, ['dashboard']);
  assert.equal(signIn.data.user.permissions.manageContracts, false);
});

test('session verification rejects a valid signature with the wrong audience or an expired token', async () => {
  const { authenticate, key, record } = fixture();
  const options = { issuer: 'fiducia360-staging', audience: 'fiducia360-staging-api', subject: record.id };
  for (const overrides of [{ audience: 'another-service' }, { expiresIn: -1 }]) {
    const token = jwt.sign({ email, org: orgA }, key, { ...options, ...overrides });
    assert.equal(await authenticate('Bearer ' + token), null);
  }
});

test('session failures return a generic response and log a fixed diagnostic', async t => {
  const logs = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    t.mock.method(console, level, (...values) => { logs.push(values); });
  }

  const failure = new Error('Signing failed for ' + email);
  failure.name = 'UnsafeError-' + password;
  const { request } = fixture(async () => { throw failure; });
  const login = await request('/api/login', { email, password });

  assert.deepEqual(login, {
    status: 502, data: { error: 'The staging service could not complete this request.' },
  });
  assert.deepEqual(logs, [['Fiducia360 staging session request failed']]);
});
