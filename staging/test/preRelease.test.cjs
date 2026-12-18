const assert = require('node:assert/strict');
const { test } = require('node:test');
const portal = require('../preRelease.cjs');
const membership = require('../preReleaseMembershipCheck.cjs');

const request = (method, rawPath) => portal.handler({ rawPath, requestContext: { http: { method } } });

test('pre-release health works and sign-in fails closed until both inputs are present', async t => {
  const oldSecret = process.env.MEMBERSHIP_MONGO_SECRET;
  const oldMap = process.env.CLAIMS_ENGINE_ORGANIZATION_CLIENTS;
  t.after(() => {
    if (oldSecret === undefined) delete process.env.MEMBERSHIP_MONGO_SECRET;
    else process.env.MEMBERSHIP_MONGO_SECRET = oldSecret;
    if (oldMap === undefined) delete process.env.CLAIMS_ENGINE_ORGANIZATION_CLIENTS;
    else process.env.CLAIMS_ENGINE_ORGANIZATION_CLIENTS = oldMap;
  });
  delete process.env.MEMBERSHIP_MONGO_SECRET;
  delete process.env.CLAIMS_ENGINE_ORGANIZATION_CLIENTS;
  const health = await request('GET', '/health');
  assert.equal(health.statusCode, 200);
  assert.deepEqual(JSON.parse(health.body), { environment: 'pre-release', membershipConfigured: false });
  assert.equal((await request('POST', '/api/login')).statusCode, 503);
  assert.deepEqual(await membership.handler(), { status: 'PENDING_CONFIGURATION' });

  process.env.MEMBERSHIP_MONGO_SECRET = 'fixture-secret';
  assert.equal((await request('POST', '/api/login')).statusCode, 503);
  process.env.CLAIMS_ENGINE_ORGANIZATION_CLIENTS = '{}';
  assert.deepEqual(await membership.handler(), { status: 'INVALID_PILOT_MAPPING' });
  assert.equal((await request('POST', '/api/claims-engine/organizations/' + 'a'.repeat(24) + '/submissions')).statusCode, 503);
});

test('membership verification requires effective read-only privileges on both collections', () => {
  const database = 'membership_fixture';
  const auth = {
    authenticatedUsers: [{ db: database }],
    authenticatedUserPrivileges: [
      { resource: { db: database, collection: 'users' }, actions: ['find'] },
      { resource: { db: database, collection: 'employerGroup' }, actions: ['find', 'listIndexes', 'changeStreams'] },
    ],
  };
  assert.equal(membership.readOnlyMembershipPrivileges(auth, database), true);
  assert.equal(membership.readOnlyMembershipPrivileges(auth, 'different_database'), false);
  auth.authenticatedUserPrivileges[1].actions = ['find', 'update'];
  assert.equal(membership.readOnlyMembershipPrivileges(auth, database), false);
  auth.authenticatedUserPrivileges.pop();
  assert.equal(membership.readOnlyMembershipPrivileges(auth, database), false);
});

test('membership probes require the employerGroup catalog entry even when an empty read could succeed', async () => {
  const existing = new Set(['users', 'employerGroup']);
  const readCollections = [];
  const db = {
    listCollections({ name }, options) {
      assert.equal(options.nameOnly, true);
      assert.equal(options.authorizedCollections, true);
      return { hasNext: async () => existing.has(name) };
    },
    collection(name) {
      return { findOne: async () => { readCollections.push(name); return null; } };
    },
  };
  assert.deepEqual(await membership.probeMembershipCollections(db, 'probe'), []);
  assert.deepEqual(readCollections.sort(), ['employerGroup', 'users']);
  existing.delete('employerGroup');
  readCollections.length = 0;
  assert.deepEqual(await membership.probeMembershipCollections(db, 'probe'), ['employerGroup']);
  assert.deepEqual(readCollections, ['users']);
});

test('DocumentDB diagnostics restore the encoded credential delimiter alone', () => {
  const endpoint = '@cluster.us-east-1.docdb.amazonaws.com:27017/?retryWrites=false';
  const input = 'mongodb://reader%3Asecret%3Fpart%3Aend' + endpoint;
  const repaired = 'mongodb://reader:secret%3Fpart%3Aend' + endpoint;
  assert.equal(membership.restoreEncodedSeparator(input), repaired);
  assert.equal(membership.restoreEncodedSeparator(repaired), repaired);
  const unrelated = input.replace('cluster.us-east-1.docdb.amazonaws.com', 'example.invalid');
  assert.equal(membership.restoreEncodedSeparator(unrelated), unrelated);
});

test('DocumentDB diagnostics can restore a single malformed delimiter at a verified offset', () => {
  const endpoint = '@cluster.us-east-1.docdb.amazonaws.com:27017/?retryWrites=false';
  const input = 'mongodb://reader%secret%3Fpart' + endpoint;
  const repaired = 'mongodb://reader:secret%3Fpart' + endpoint;
  assert.equal(membership.restoreEncodedSeparator(input, 'reader'.length), repaired);
  assert.equal(membership.restoreEncodedSeparator(input, 'read'.length), input);
  assert.equal(membership.restoreEncodedSeparator(input), input);
  const ambiguous = input.replace('%3F', '%part');
  assert.equal(membership.restoreEncodedSeparator(ambiguous, 'reader'.length), ambiguous);
});

test('DocumentDB role evidence accepts only one read role on the configured database', () => {
  const database = 'membership_fixture';
  const auth = { authenticatedUsers: [{ db: 'admin' }], authenticatedUserRoles: [{ role: 'read', db: database }] };
  assert.equal(membership.isScopedDocumentDbReadRole(auth, database), true);
  assert.equal(membership.isScopedDocumentDbReadRole(auth, 'other'), false);
  auth.authenticatedUserRoles.push({ role: 'readWrite', db: database });
  assert.equal(membership.isScopedDocumentDbReadRole(auth, database), false);
});

test('DocumentDB asks only for the signed-in account when connection status omits roles', async () => {
  const database = 'membership_fixture';
  const authenticatedUsers = [{ user: 'reader', db: 'admin' }];
  const auth = { authenticatedUsers, authenticatedUserRoles: [] };
  const client = {
    options: { credentials: { username: 'reader' } },
    db(name) {
      assert.equal(name, 'admin');
      return {
        command(query) {
          assert.deepEqual(query, { usersInfo: { user: 'reader', db: 'admin' } });
          return { users: [{ user: 'reader', roles: [{ role: 'read', db: database }] }] };
        },
      };
    },
  };
  const access = await membership.documentDbUserAccess(client, auth);
  assert.equal(membership.isScopedDocumentDbReadRole(access, database), true);
  client.db = () => { throw new Error('complete connection evidence should be used directly'); };
  assert.equal(await membership.documentDbUserAccess(client, access), access);
});
