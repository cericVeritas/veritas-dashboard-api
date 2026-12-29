const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createScopedContracts } = require('../scopedContracts.cjs');

const role = name => 'arn:aws:iam::788082721267:role/' + name;
const bindings = {
  'pilot-a': { read: role('AReader'), write: role('AWriter') },
  'pilot-b': { read: role('BReader'), write: role('BWriter') },
};

test('uses a distinct STS credential provider for each client and access level', async () => {
  const calls = [];
  const expected = { AccessKeyId: 'test-id', SecretAccessKey: 'test-key', SessionToken: 'test-token',
    Expiration: new Date(Date.now() + 60000) };
  const client = createScopedContracts('contracts', 'history', JSON.stringify(bindings), {
    sts: { async send(command) { calls.push(command.input); return { Credentials: expected }; } },
    createRegistry: (table, history, options) => ({ table, history, ...options }),
  });
  assert.equal(client('unknown', 'read'), null);
  assert.equal(client('pilot-a', 'other'), null);
  for (const [clientId, roles] of Object.entries(bindings)) {
    for (const access of ['read', 'write']) {
      const registry = client(clientId, access);
      assert.equal(registry.table, 'contracts');
      assert.equal(registry.history, 'history');
      assert.equal((await registry.credentials()).expiration, expected.Expiration);
      assert.equal(calls.at(-1).RoleArn, roles[access]);
      assert.equal(calls.at(-1).DurationSeconds, 900);
    }
  }
  assert.equal(calls.length, 4);
});

test('fails closed when role mappings are reused or credentials are incomplete', async () => {
  const duplicate = { ...bindings, 'pilot-b': { ...bindings['pilot-b'], read: bindings['pilot-a'].read } };
  const options = { sts: { async send() { return { Credentials: {} }; } },
    createRegistry: (_table, _history, client) => client };
  assert.throws(() => createScopedContracts('contracts', 'history', JSON.stringify(duplicate), options),
    /Invalid Contract Portal role bindings/);
  const registry = createScopedContracts('contracts', 'history', JSON.stringify(bindings), options);
  await assert.rejects(() => registry('pilot-b', 'write').credentials(), /credentials unavailable/);
});
