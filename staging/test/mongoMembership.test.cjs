const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { test } = require('node:test');
const bcrypt = require('bcryptjs');
const { MongoClient, ObjectId } = require('mongodb');
const { organizationClientMap } = require('../membership.cjs');
const { mongoMembershipDirectory } = require('../mongoMembership.cjs');
const { createExpressSessions } = require('../expressSessions.cjs');

const orgA = '1'.repeat(24);
const orgB = '2'.repeat(24);
const userId = new ObjectId('a'.repeat(24));
const email = 'membership@example.invalid';
const password = randomBytes(20).toString('hex');
const passwordHash = bcrypt.hashSync(password, 4);
const organizationClients = organizationClientMap(JSON.stringify({ [orgA]: 'claims-a', [orgB]: 'claims-b' }));

test('tenant mapping rejects equivalent organization IDs and shared client partitions', () => {
  const id = 'a'.repeat(24);
  assert.throws(() => organizationClientMap(JSON.stringify({ [id]: 'claims-a', [id.toUpperCase()]: 'claims-b' })));
  assert.throws(() => organizationClientMap(JSON.stringify({ [orgA]: 'claims-a', [orgB]: 'claims-a' })));
  assert.throws(() => organizationClientMap(JSON.stringify({ [orgA]: 'outbound/claims-a' })));
});

test('Mongo-backed sessions keep one organization and recheck admin access and membership', async t => {
  const account = { _id: userId, username: 'SyntheticOperator', roles: ['contract-portal'], password: passwordHash };
  const own = { _id: new ObjectId(orgA), name: 'A', _users: [userId], _admins: [userId] };
  const other = { _id: new ObjectId(orgB), name: 'B', _users: [], _admins: [userId] };
  const userQueries = [];
  const users = {
    async findOne(filter, { projection }) {
      assert.ok(filter.email === email || filter.username === account.username);
      if (filter._id) assert.ok(filter._id.equals(userId));
      assert.equal(projection.roles, 1);
      userQueries.push({ subjectBound: Boolean(filter._id), passwordRead: Boolean(projection.password) });
      return projection.password ? account : { _id: userId, username: account.username, roles: account.roles };
    },
  };
  const employerGroup = {
    find(filter, { projection }) {
      assert.ok(filter._users.equals(userId));
      assert.deepEqual(filter._id.$in.map(id => id.toHexString()), [orgA, orgB]);
      assert.deepEqual(projection, { name: 1, _users: 1, _admins: 1 });
      return { toArray: async () => [own, other].filter(org => org._users.some(id => id.equals(userId))) };
    },
  };
  const connect = t.mock.method(MongoClient.prototype, 'connect', async function () {
    assert.equal(this.options.tls, true);
    assert.equal(this.options.readPreference.mode, 'primary');
    return this;
  });
  t.mock.method(MongoClient.prototype, 'db', function (name) {
    assert.equal(name, 'membership_fixture');
    return { collection: collection => ({ users, employerGroup })[collection] };
  });

  const getUser = mongoMembershipDirectory({ organizationClients,
    loadConnection: async () => ({ uri: 'mongodb://example.invalid', database: 'membership_fixture' }),
  });
  const key = randomBytes(32);
  const sessions = createExpressSessions({
    getUser, getSigningKey: async () => key, allowedClients: new Set(organizationClients.values()),
    session: { issuer: 'fiducia360-production', audience: 'fiducia360-production-api' },
  });
  const request = async (path, input, token) => {
    const response = await sessions.handle({
      version: '2.0', rawPath: path, rawQueryString: '',
      requestContext: { http: { method: 'POST', path, sourceIp: '127.0.0.1' } },
      headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
      body: JSON.stringify(input),
    }, {});
    return { status: response.statusCode, body: JSON.parse(response.body) };
  };
  const denied = await request('/api/login', { email, password, org: orgB });
  assert.equal(denied.status, 200);
  assert.equal(denied.body.user.organization, null);
  const login = await request('/api/login', { email: account.username, password, org: orgA });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.organization._id, orgA);
  assert.deepEqual(login.body.user.roles, ['contract-portal']);
  assert.equal(login.body.user.permissions.manageContracts, true);
  assert.equal(login.body.user.permissions.submitClaims, false);
  assert.ok(!Object.hasOwn(login.body.user, 'password'));
  const token = login.body.token;
  const subject = await sessions.authenticate('Bearer ' + token);
  assert.equal(subject.clientId, 'claims-a');

  own._admins = [];
  const demoted = await request('/api/verifyToken', {}, token);
  assert.equal(demoted.status, 200);
  assert.deepEqual(demoted.body.user.permissions, { manageContracts: false, submitClaims: false });

  own._users = [];
  other._users = [userId];
  const unscoped = await request('/api/verifyToken', {}, token);
  assert.equal(unscoped.status, 200);
  assert.equal(unscoped.body.user.organization, null);
  assert.equal(connect.mock.callCount(), 1);
  assert.deepEqual(userQueries, [
    { subjectBound: false, passwordRead: true },
    { subjectBound: false, passwordRead: true },
    { subjectBound: true, passwordRead: false },
    { subjectBound: true, passwordRead: false },
    { subjectBound: true, passwordRead: false },
  ]);
});
