const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ObjectId } = require('mongodb');
const bcrypt = require('bcryptjs');
const { mongoAccountMembershipDirectory, resolveAccountSession } = require('../mongoAccountMembership.cjs');
const { createHandler } = require('../stagingMongoMembership.cjs');
const { isPilotAccountEmail, pilotAccountClients, switcherEmail } = require('../pilotMongoMembership.cjs');

const a = '1'.repeat(24);
const b = '2'.repeat(24);
const uid = '3'.repeat(24);
const accounts = [
  { _id: new ObjectId(a), name: 'Synthetic A' },
  { _id: new ObjectId(b), name: 'Synthetic B' },
];
const mapping = new Map([[a, 'fixture-a'], [b, 'fixture-b']]);
const email = 'mongo-switcher@staging-fixture.fiducia360.invalid';
const user = {
  _id: new ObjectId(uid), email, username: 'Synthetic Switcher', active: true,
  accountId: [new ObjectId(a), new ObjectId(b)], defaultAccountId: new ObjectId(b), roles: ['settings'],
  accountGrants: [
    { accountId: new ObjectId(a), active: true, role: 'operator', roles: ['dashboard', 'employer-group', 'settings'] },
    { accountId: new ObjectId(b), active: true, role: 'reader', roles: ['dashboard', 'employer-group'] },
  ],
};

test('account-aware membership uses the approved default and per-account grants', () => {
  const profile = resolveAccountSession(user, accounts, mapping);
  assert.deepEqual(profile.memberships.map(m => [m.organizationId, m.clientId, m.role, m.roles]), [
    [b, 'fixture-b', 'reader', ['dashboard', 'employer-group']],
    [a, 'fixture-a', 'operator', ['dashboard', 'employer-group', 'settings']],
  ]);
  assert.deepEqual(resolveAccountSession({ ...user, accountId: null }, accounts, mapping).memberships, []);
  assert.deepEqual(resolveAccountSession({ ...user, accountId: 'legacy-scalar' }, accounts, mapping).memberships, []);
});

test('missing, duplicate, revoked, and unmapped grants do not grant access', () => {
  const grant = user.accountGrants[0];
  const expected = scenarios => scenarios.forEach(({ profile, directories = accounts, clientMap = mapping }) =>
    assert.deepEqual(resolveAccountSession(profile, directories, clientMap).memberships.map(m => m.organizationId), [b]));
  expected([
    { profile: { ...user, accountGrants: [user.accountGrants[1]] } },
    { profile: { ...user, accountGrants: [...user.accountGrants, grant] } },
    { profile: { ...user, accountGrants: [{ ...grant, active: false }, user.accountGrants[1]] } },
    { profile: { ...user, accountGrants: [{ ...grant, roles: undefined }, user.accountGrants[1]] } },
    { profile: { ...user, accountId: [new ObjectId(b)] } },
    { profile: user, directories: [{ ...accounts[0], active: false }, accounts[1]] },
    { profile: user, clientMap: new Map([[b, 'fixture-b']]) },
  ]);
  assert.equal(resolveAccountSession({ ...user, active: false }, accounts, mapping), null);
});

test('MongoDB lookup binds verified sessions to the user ID and reads only the active account roster', async () => {
  const calls = [];
  const db = { collection(collection) {
    return {
      async findOne(filter, options) {
        calls.push({ collection, filter, options });
        return collection === 'users' ? user : accounts[0];
      },
      find(filter, options) {
        calls.push({ collection, filter, options });
        return { async toArray() { return collection === 'users' ? [user] : accounts; } };
      },
    };
  } };
  const directory = mongoAccountMembershipDirectory({
    loadConnection: async () => ({}), connect: async () => ({ db }), accountClients: mapping,
  });
  assert.equal(await directory.getUser('outside@example.invalid'), null);
  assert.equal((await directory.getUser(email, { subjectId: uid })).id, uid);
  assert.equal(calls[0].filter._id.toHexString(), uid);
  assert.equal(calls[0].options.projection.password, undefined);
  assert.deepEqual(await directory.listMembers(a), [{ id: uid, email, name: user.username, role: 'Admin' }]);
  assert.deepEqual(await directory.listMembers('4'.repeat(24)), []);
  const teamQuery = calls.find(call => call.collection === 'users' && call.filter.accountId);
  assert.equal(teamQuery.filter.accountId.toHexString(), a);
  assert.equal(teamQuery.options.projection.password, undefined);
});

test('private resolver validates credentials and removes password hashes from responses', async () => {
  const password = 'synthetic-fixture-password';
  const passwordHash = await bcrypt.hash(password, 4);
  const profile = { ...resolveAccountSession(user, accounts, mapping), passwordHash };
  const handler = createHandler({ getUser: async () => profile, listMembers: async () => [] });
  const { record } = await handler({ action: 'login', identifier: email, password });
  assert.equal(record.id, uid);
  assert.equal(record.passwordHash, undefined);
  assert.equal((await handler({ action: 'lookup', identifier: email, subjectId: uid })).record.passwordHash, undefined);
  assert.deepEqual(await handler({ action: 'login', identifier: email, password: 'wrong' }), { record: null });
  assert.deepEqual(await handler({ action: 'login', identifier: 'outside@example.invalid', password }), { record: null });
});

test('the isolated pilot uses an explicit identity set and two distinct client partitions', () => {
  const pilotMap = pilotAccountClients(JSON.stringify({
    [a]: 'onboard-harbor-inbox-example1', [b]: 'onboard-cedar-inbox-example1',
  }));
  assert.equal(resolveAccountSession(user, accounts, pilotMap, isPilotAccountEmail), null);
  const profile = resolveAccountSession({ ...user, email: switcherEmail }, accounts, pilotMap, isPilotAccountEmail);
  assert.deepEqual(profile.memberships.map(member => [member.organizationId, member.role]), [[b, 'reader'], [a, 'operator']]);
  assert.throws(() => pilotAccountClients(JSON.stringify({
    [a]: 'onboard-harbor-inbox-example1', [b]: 'production-client',
  })));
});
