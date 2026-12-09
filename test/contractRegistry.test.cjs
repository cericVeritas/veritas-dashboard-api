const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createContractRegistry, InvalidContract } = require('../staging/contractRegistry.cjs');

const member = {
  contractId: 'cafc95a8-36b5-441b-ae0f-c3d1d0e0ce72', name: 'Member office visit', appliesTo: 'MEMBER',
  subjectId: 'SYN-MEMBER', state: 'GA', procedureCode: '99213', description: 'Synthetic office visit',
  status: 'ACTIVE', effectiveFrom: '2026-01-01', effectiveThrough: '2026-12-31',
  rateType: 'FIXED', rate: '125.05',
};
const provider = {
  contractId: '13544101-76f1-4af7-a28d-0a77ab3d4748', name: 'Provider preventive visit',
  appliesTo: 'PROVIDER', subjectId: '00-0000001', state: 'TX', procedureCode: 'g0402',
  description: 'Synthetic preventive visit', status: 'INACTIVE', rateType: 'PERCENT', rate: '165',
};

function registry() {
  const records = new Map();
  const queries = [];
  const service = createContractRegistry({
    now: () => new Date('2026-12-09T00:00:00Z'),
    async put(record) {
      const key = record.clientId + ':' + record.contractId;
      if (records.has(key)) return records.get(key);
      records.set(key, record);
      return null;
    },
    async query(clientId, cursor = 0) {
      queries.push({ clientId, cursor });
      const own = [...records.values()].filter(record => record.clientId === clientId);
      return { records: own.slice(cursor, cursor + 1), cursor: cursor + 1 < own.length ? cursor + 1 : undefined };
    },
  });
  return { records, queries, service };
}

test('filters across every data page and scopes results to the authenticated client', async () => {
  const { service, queries } = registry();
  await service.create('client-a', member);
  await service.create('client-a', provider);
  await service.create('client-b', provider);
  const results = await service.search('client-a', {
    state: 'tx', procedureCode: 'g0402', description: 'PREVENTIVE', status: 'inactive', clientId: 'client-b',
  });
  assert.deepEqual(results.map(record => record.contractId), [provider.contractId]);
  assert.equal(results[0].procedureCode, 'G0402');
  assert.equal(results[0].subjectId, undefined);
  assert.deepEqual(queries, [{ clientId: 'client-a', cursor: 0 }, { clientId: 'client-a', cursor: 1 }]);
  assert.deepEqual(await service.search('client-b', { status: 'ACTIVE' }), []);
  assert.deepEqual(await service.search('client-a', { state: 'GA', procedureCode: 'G0402' }), []);
});

test('persists normalized rates and provider IDs and safely handles retried requests', async () => {
  const { service, records } = registry();
  const created = await service.create('a', { ...member, clientId: 'b' });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.record.rateHundredths, 12505);
  assert.equal(created.body.record.subjectId, undefined);
  assert.equal(records.has('b:' + member.contractId), false);
  const replay = await service.create('a', member);
  assert.deepEqual(replay, { ...created, statusCode: 200 });
  assert.equal((await service.create('a', { ...member, rate: '150' })).statusCode, 409);
  const createdProvider = await service.create('a', provider);
  assert.equal(createdProvider.body.record.rateHundredths, 16500);
  assert.equal(createdProvider.body.record.effectiveFrom, '');
  assert.equal(records.get('a:' + provider.contractId).subjectId, '000000001');
});

test('rejects zero rates, invalid dates and malformed subjects or filters', async () => {
  const { service, records } = registry();
  for (const change of [
    { rate: '0.00' }, { rate: '1e2' }, { effectiveFrom: '2026-02-30' },
    { effectiveFrom: '2026-12-31', effectiveThrough: '2026-12-30' },
    { appliesTo: 'PROVIDER' }, { state: 'XX' }, { procedureCode: 'Z' }, { status: 'OTHER' },
  ]) {
    await assert.rejects(service.create('a', { ...member, ...change }), InvalidContract);
  }
  await assert.rejects(service.search('a', { state: 'XX' }), InvalidContract);
  assert.equal(records.size, 0);
});
