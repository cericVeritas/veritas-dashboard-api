const test = require('node:test');
const assert = require('node:assert/strict');
const { createVerificationHandler, createMongoClient } = require('../productionPilotDocumentDb.cjs');

const cluster = 'docdb-2025-07-17-18-51-07.cluster-cirsyg08y5te.us-east-1.docdb.amazonaws.com';
const endpoint = 'https://vpce-018e746480afdacdc-y1xfv2s6.secretsmanager.us-east-1.vpce.amazonaws.com';
const prefix = 'arn:aws:secretsmanager:us-east-1:788082721267:secret:fiducia360/production/pilot-membership/';

const fixtures = {
  resolver: ['PILOT_MONGO_READER_SECRET', 'resolver-oSWAFB', 'membership_resolver', ['accounts', 'users'], ['analystInvitations']],
  writer: ['PILOT_MONGO_WRITER_SECRET', 'writer-ZZX9XG', 'membership_writer', ['accounts', 'users', 'analystInvitations'], ['fiducia360PilotAuthenticationCheck']],
  provisioner: ['PILOT_MONGO_PROVISIONER_SECRET', 'provisioner-vdb5nM', 'account_provisioner', ['accounts'], ['users', 'analystInvitations']],
};

function setup(name, overrides = {}) {
  const [variable, suffix, username, allowed, denied] = fixtures[name];
  const arn = prefix + suffix;
  let closed = false;
  const queries = [];
  const secrets = [];
  const environment = {
    [variable]: arn, PILOT_MONGO_ENDPOINT: cluster, PILOT_MONGO_SECRETS_ENDPOINT: endpoint,
  };
  const handler = createVerificationHandler(name, {
    environment,
    checkTls: async () => 'TLSv1.3',
    async readSecret(id) {
      secrets.push(id);
      if (id !== arn) throw Object.assign(new Error(), { name: 'AccessDeniedException' });
      return {
        ARN: id, VersionId: 'synthetic-v1', VersionStages: ['AWSCURRENT'],
        SecretString: JSON.stringify({
          username: 'fiducia360_production_pilot_' + username, database: 'veritas', password: 'synthetic-password',
        }),
      };
    },
    mongoClient: () => ({
      async connect() {},
      async close() { closed = true; },
      db(database) {
        assert.equal(database, 'veritas');
        return { collection: collection => ({
          async findOne(filter, options) {
            queries.push(collection);
            assert.deepEqual(Object.keys(filter), ['_id']);
            assert.deepEqual(options.projection, { _id: 1 });
            if (denied.includes(collection)) throw Object.assign(new Error(), { code: 13 });
            return { _id: 'do-not-return-a-record' };
          },
        }) };
      },
    }),
    ...overrides,
  });
  return { handler, environment, queries, secrets, allowed, denied, closed: () => closed };
}

const request = { action: 'verifyDocumentDb' };
for (const name of Object.keys(fixtures)) {
  test(name + ' verifies its current secret and reads, and denies other secrets and collections', async () => {
    const target = setup(name);
    const result = await target.handler(request);
    assert.deepEqual(result, {
      statusCode: 200, tlsProtocol: 'TLSv1.3', untrustedCaRejected: true, versionId: 'synthetic-v1',
      otherSecretsDenied: true, databaseAuthenticated: true, readsAllowed: target.allowed, readsDenied: target.denied,
    });
    assert.equal(target.secrets.length, 3);
    assert.deepEqual(target.queries, [...target.allowed, ...target.denied]);
    assert.equal(target.closed(), true);
  });
}

test('rejects application and caller-supplied configuration before AWS access', async () => {
  const { handler, secrets } = setup('resolver');
  assert.equal((await handler({ action: 'create' })).statusCode, 400);
  assert.equal((await handler({ ...request, host: 'wrong.example' })).statusCode, 400);
  assert.deepEqual(secrets, []);
});

test('refuses a mismatched binding before retrieving a secret', async () => {
  const target = setup('writer');
  target.environment.PILOT_MONGO_WRITER_SECRET = prefix + 'resolver-oSWAFB';
  assert.deepEqual(await target.handler(request), {
    statusCode: 503, phase: 'configuration', error: 'Pilot verification failed.',
  });
  assert.deepEqual(target.secrets, []);
});

test('redacts TLS and AWS errors in the response', async () => {
  for (const [key, phase] of [['checkTls', 'tls'], ['readSecret', 'secret-access']]) {
    const { handler } = setup('provisioner', { [key]: async () => { throw new Error('sensitive detail'); } });
    assert.deepEqual(await handler(request), { statusCode: 503, phase, error: 'Pilot verification failed.' });
  }
});

test('restricts the Mongo client to strict TLS and the admin authentication database', async () => {
  const client = createMongoClient({ username: 'synthetic', password: 'a+&/:password' }, []);
  try {
    assert.equal(client.options.tls, true);
    assert.equal(client.options.tlsInsecure, undefined);
    assert.equal(client.options.tlsAllowInvalidCertificates, undefined);
    assert.equal(client.options.tlsAllowInvalidHostnames, undefined);
    assert.equal(client.options.credentials.source, 'admin');
    assert.equal(client.options.credentials.password, 'a+&/:password');
    assert.equal(client.options.replicaSet, 'rs0');
    assert.equal(client.options.retryWrites, false);
  } finally {
    await client.close();
  }
});
