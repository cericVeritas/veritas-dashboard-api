const assert = require('node:assert/strict');
const { test } = require('node:test');
const { pilotAccountProvisioner } = require('../pilotAccountProvisioner.cjs');
const { pilotMembershipWrites, collectionName } = require('../pilotMembershipWrites.cjs');
const { pilotDirectoryIdentity, pilotProvisioningSlots } = require('../pilotMongoMembership.cjs');
const { acceptsProductionIdentity, productionClientMap, productionEnrollment } = require('../productionAccountMembership.cjs');
const { FEATURE_ROLES } = require('../../services/featureRoles.cjs');

const staffId = 'a'.repeat(24);
const harbor = {
  accountId: 'b'.repeat(24), email: 'harbor-provisioning-admin@pilot-inbox.staging-mail.fiducia360.io',
  clientId: 'onboard-harbor-provisioning-test123',
};
const cedar = {
  accountId: 'c'.repeat(24), email: 'cedar-provisioning-admin@pilot-inbox.staging-mail.fiducia360.io',
  clientId: 'onboard-cedar-provisioning-test123',
};
const slots = pilotProvisioningSlots(JSON.stringify([harbor, cedar]));

test('the pre-release rehearsals use distinct accounts, clients, and inboxes', () => {
  const chromeHarbor = {
    accountId: 'd'.repeat(24), email: 'harbor-chrome-provisioning-admin@pilot-inbox.staging-mail.fiducia360.io',
    clientId: 'onboard-harbor-provisioning-chrome1',
  };
  const chromeCedar = {
    accountId: 'e'.repeat(24), email: 'cedar-chrome-provisioning-admin@pilot-inbox.staging-mail.fiducia360.io',
    clientId: 'onboard-cedar-provisioning-chrome1',
  };
  const driverHarbor = {
    accountId: 'f'.repeat(24), email: 'harbor-driver-provisioning-admin@pilot-inbox.staging-mail.fiducia360.io',
    clientId: 'onboard-harbor-provisioning-driver1',
  };
  const driverCedar = {
    accountId: '1'.repeat(24), email: 'cedar-driver-provisioning-admin@pilot-inbox.staging-mail.fiducia360.io',
    clientId: 'onboard-cedar-provisioning-driver1',
  };
  const parse = (...entries) => pilotProvisioningSlots(JSON.stringify([harbor, cedar, ...entries]));
  assert.deepEqual([...parse(chromeHarbor, chromeCedar).values()], [harbor, cedar, chromeHarbor, chromeCedar]);
  assert.deepEqual([...parse(chromeHarbor, chromeCedar, driverHarbor, driverCedar).values()],
    [harbor, cedar, chromeHarbor, chromeCedar, driverHarbor, driverCedar]);
  const workspaces = [
    { accountId: '2'.repeat(24), email: 'harbor-workspace-provisioning-admin@pilot-inbox.staging-mail.fiducia360.io',
      clientId: 'onboard-harbor-provisioning-workspace1' },
    { accountId: '3'.repeat(24), email: 'cedar-workspace-provisioning-admin@pilot-inbox.staging-mail.fiducia360.io',
      clientId: 'onboard-cedar-provisioning-workspace1' },
  ];
  const scoped = parse(chromeHarbor, chromeCedar, driverHarbor, driverCedar, ...workspaces);
  const permits = pilotDirectoryIdentity(scoped);
  for (const [index, pilot] of ['harbor', 'cedar'].entries()) {
    const slot = scoped.get(workspaces[index].accountId);
    assert.equal(slot.analystEmail, pilot + '-workspace-analyst@pilot-inbox.staging-mail.fiducia360.io');
    assert.equal(permits(slot.analystEmail), true);
  }
  assert.equal(permits('other-workspace-analyst@pilot-inbox.staging-mail.fiducia360.io'), false);
  assert.throws(() => parse(chromeHarbor), /Invalid pilot provisioning slots/);
  assert.throws(() => parse(chromeHarbor, chromeCedar, driverHarbor), /Invalid pilot provisioning slots/);
  assert.throws(() => parse({ ...chromeHarbor, clientId: harbor.clientId }, chromeCedar), /Invalid pilot provisioning slot/);
  assert.throws(() => parse(chromeHarbor, { ...chromeCedar, accountId: chromeHarbor.accountId }), /Invalid pilot provisioning slot/);
});

function accountStore() {
  const rows = new Map();
  return {
    rows,
    find(query) {
      return { toArray: async () => query._id.$in.map(id => rows.get(String(id))).filter(row =>
        row && row.active === query.active && row.createdBy === query.createdBy) };
    },
    async findOne(query) { return rows.get(String(query._id)); },
    async insertOne(row) {
      const id = String(row._id);
      if (rows.has(id)) throw Object.assign(new Error('Duplicate account'), { code: 11000 });
      rows.set(id, row);
    },
  };
}

test('only the designated staff identity can reserve the two account and client pairs', async () => {
  const accounts = accountStore();
  const provision = pilotAccountProvisioner({ slots, staffId, now: () => 100,
    loadConnection: async () => ({}), connect: async () => ({ db: { collection(name) {
      assert.equal(name, 'accounts');
      return accounts;
    } } }) });
  const request = { action: 'create', actorId: staffId, name: 'Synthetic Harbor', email: harbor.email, clientId: harbor.clientId };
  assert.equal((await provision({ ...request, actorId: cedar.accountId })).statusCode, 403);
  assert.equal((await provision({ ...request, email: cedar.email })).statusCode, 400);
  assert.equal(accounts.rows.size, 0);

  const concurrent = await Promise.all([provision(request), provision(request)]);
  assert.deepEqual(concurrent.map(row => row.statusCode).sort(), [200, 201]);
  assert.ok(concurrent.every(row => row.body.account.accountId === harbor.accountId));
  assert.equal((await provision({ ...request, name: 'Different name' })).statusCode, 409);
  assert.equal((await provision({ ...request, name: 'Synthetic Cedar', email: cedar.email,
    clientId: cedar.clientId })).statusCode, 201);
  const listed = await provision({ action: 'list', actorId: staffId });
  assert.deepEqual(listed.body.accounts.map(row => row.accountId), [harbor.accountId, cedar.accountId]);
  assert.deepEqual(listed.body.availableClients, []);
});

test('the membership writer redeems a first-admin invitation only for its reserved staff, account and inbox', async () => {
  const accounts = accountStore();
  const users = [];
  const records = new Map();
  const invites = {
    async findOne(query) { return records.get(query._id); },
    async insertOne(value) { records.set(value._id, value); },
    async replaceOne(query, value) {
      if (records.get(query._id)?.version !== query.version) return { matchedCount: 0 };
      records.set(value._id, value);
      return { matchedCount: 1 };
    },
  };
  const provision = pilotAccountProvisioner({ slots, staffId, loadConnection: async () => ({}),
    connect: async () => ({ db: { collection: () => accounts } }) });
  for (const slot of [harbor, cedar]) {
    assert.equal((await provision({ action: 'create', actorId: staffId, name: slot.clientId,
      email: slot.email, clientId: slot.clientId })).statusCode, 201);
  }
  const writer = pilotMembershipWrites({ slots, staffId, accountClients: new Map([...slots].map(([id, slot]) => [id, slot.clientId])),
    loadConnection: async () => ({}), connect: async () => ({
      db: { collection: name => ({ accounts, users: { findOne: async () => null,
        insertOne: async row => users.push(row) }, [collectionName]: invites })[name] },
      client: { startSession: () => ({ withTransaction: callback => callback(), endSession: async () => {} }) },
    }) });
  const invite = { action: 'reserve', role: 'operator', actorId: staffId, accountId: harbor.accountId, email: harbor.email };
  assert.equal((await writer({ ...invite, actorId: cedar.accountId })).statusCode, 403);
  assert.equal((await writer({ ...invite, email: cedar.email })).statusCode, 403);
  const { body: { token } } = await writer(invite);
  const form = { action: 'accept', accountId: harbor.accountId, email: harbor.email, token, name: 'Synthetic First Admin',
    password: 'synthetic-first-admin-password' };
  assert.equal((await writer({ ...form, accountId: cedar.accountId })).statusCode, 400);
  assert.equal((await writer({ ...form, email: cedar.email })).statusCode, 400);
  assert.equal((await writer(form)).body.accepted, true);
  assert.equal((await writer(form)).statusCode, 400);
  assert.equal(users.length, 1);
  assert.equal(users[0].accountId.length, 1);
  assert.equal(String(users[0].accountId[0]), harbor.accountId);
  assert.equal(users[0].accountGrants[0].role, 'operator');
  assert.deepEqual(users[0].accountGrants[0].roles, Object.values(FEATURE_ROLES));
  assert.equal((await writer({ ...invite, action: 'sent', token, messageId: 'synthetic-test-message' })).body.invitation.status, 'Accepted');
});

test('production enrollment reserves a mapped customer slot and redeems only the emailed account and role', async () => {
  const slot = { accountId: harbor.accountId, clientId: 'f360-pilot-a', email: 'first-admin@example.invalid' };
  const accountClients = productionClientMap(JSON.stringify({ [slot.accountId]: slot.clientId }));
  const environment = {
    PRODUCTION_ACCOUNT_PROVISIONER_STAFF_ID: staffId,
    PRODUCTION_ACCOUNT_PROVISIONING_SLOTS: JSON.stringify([slot]),
  };
  assert.throws(() => productionEnrollment(environment, new Map()), /Invalid production onboarding slot/);
  const enrollment = productionEnrollment(environment, accountClients);
  const accounts = accountStore();
  const records = new Map(), users = [];
  const collections = {
    accounts,
    users: { findOne: async () => null, insertOne: async row => users.push(row) },
    [collectionName]: {
      async findOne({ _id }) { return records.get(_id); },
      async insertOne(row) { records.set(row._id, row); },
      async replaceOne({ _id, version }, row) {
        if (records.get(_id)?.version !== version) return { matchedCount: 0 };
        records.set(_id, row);
        return { matchedCount: 1 };
      },
    },
  };
  const connection = {
    loadConnection: async () => ({}),
    connect: async () => ({
      db: { collection: name => collections[name] },
      client: { startSession: () => ({ withTransaction: run => run(), endSession: async () => {} }) },
    }),
  };
  const provision = pilotAccountProvisioner({ ...enrollment, ...connection });
  const request = { action: 'create', actorId: staffId, clientId: slot.clientId, email: slot.email, name: 'Fixture A' };
  assert.equal((await provision({ ...request, actorId: cedar.accountId })).statusCode, 403);
  assert.equal((await provision(request)).statusCode, 201);
  const write = pilotMembershipWrites({ ...enrollment, ...connection, accountClients, enforceAccountClient: true,
    acceptsIdentity: acceptsProductionIdentity, canInviteAnalyst: acceptsProductionIdentity });
  const invite = { action: 'reserve', role: 'operator', actorId: staffId, accountId: slot.accountId, email: slot.email };
  assert.equal((await write({ ...invite, email: 'other@example.invalid' })).statusCode, 403);
  const reserved = await write(invite);
  const accept = { action: 'accept', accountId: slot.accountId, email: slot.email,
    token: reserved.body.token, name: 'First Admin', password: 'isolated-invitation-test' };
  assert.equal((await write({ ...accept, accountId: cedar.accountId })).statusCode, 403);
  assert.equal((await write(accept)).statusCode, 200);
  assert.equal((await write(accept)).statusCode, 400);
  assert.equal(users[0].isVerified, true);
  assert.equal(String(users[0].defaultAccountId), slot.accountId);
  assert.equal(users[0].accountGrants[0].role, 'operator');
});
