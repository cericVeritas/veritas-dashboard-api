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

function fixture(getSigningKey) {
  const key = randomBytes(32);
  const membership = { active: true, organizationId: orgA, organizationName: 'Org A', role: 'operator', clientId: 'fixture-a' };
  const record = { id: 'a'.repeat(24), name: 'Operator A', active: true, passwordHash, memberships: [membership] };
  const sessions = createExpressSessions({
    getSigningKey: getSigningKey ?? (async () => key),
    getUser: async address => address === email ? record : null,
    stagingClients: new Set(['fixture-a', 'fixture-b']),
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

test('sign-in denies a different organization and invalid credentials', async () => {
  const { request } = fixture();
  assert.equal((await request('/api/login', { email, password, org: orgB })).status, 403);
  assert.equal((await request('/api/login', { email, password: 'wrong', org: orgA })).status, 401);
  assert.equal((await request('/api/login', { email: 'unknown@example.invalid', password })).status, 401);
});

test('live membership changes remove write permission and then revoke an existing session', async () => {
  const { authenticate, membership, request } = fixture();
  const { data } = await request('/api/login', { email, password });
  const authorization = 'Bearer ' + data.token;
  assert.equal((await authenticate(authorization)).canWrite, true);
  membership.role = 'reader';
  assert.equal((await authenticate(authorization)).canWrite, false);
  assert.deepEqual((await request('/api/verifyToken', {}, data.token)).data.user.permissions, {
    manageContracts: false, submitClaims: false,
  });
  membership.active = false;
  assert.equal(await authenticate(authorization), null);
  assert.equal((await request('/api/verifyToken', {}, data.token)).status, 401);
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
