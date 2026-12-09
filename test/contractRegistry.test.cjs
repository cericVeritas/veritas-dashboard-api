const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createContractRegistry, InvalidContract } = require('../staging/contractRegistry.cjs');
const actor = { id: 'operator-a', name: 'Operator A' };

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
  const history = new Map();
  const queries = [];
  let rejectUpdate = false;
  const backend = createContractRegistry({
    now: () => new Date('2026-12-09T00:00:00Z'),
    async put(record, event) {
      const key = record.clientId + ':' + record.contractId;
      if (records.has(key)) return records.get(key);
      records.set(key, record);
      history.set(key, [event]);
      return null;
    },
    async get(clientId, id) {
      return records.get(clientId + ':' + id);
    },
    async update(clientId, id, revision, changes, event) {
      const key = clientId + ':' + id;
      const current = records.get(key);
      if (rejectUpdate || !current || (current.revision ?? 0) !== revision) return false;
      records.set(key, { ...current, ...changes });
      history.set(key, [event, ...(history.get(key) ?? [])]);
      return true;
    },
    async readHistory(clientId, id) {
      return history.get(clientId + ':' + id) ?? [];
    },
    async query(clientId, cursor = 0) {
      queries.push({ clientId, cursor });
      const own = [...records.values()].filter(record => record.clientId === clientId);
      return { records: own.slice(cursor, cursor + 1), cursor: cursor + 1 < own.length ? cursor + 1 : undefined };
    },
  });
  const service = {
    ...backend,
    create: (clientId, data, operator = actor) => backend.create(clientId, data, operator),
    edit: (clientId, id, data, operator = actor) => backend.edit(clientId, id, data, operator),
    deactivate: (clientId, id, data, operator = actor) => backend.deactivate(clientId, id, data, operator),
  };
  return { records, queries, history, service, rejectUpdate: () => { rejectUpdate = true; } };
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

test('loads only owned details and edits an existing contract without changing its identity', async () => {
  const { service, records } = registry();
  const { body: { record } } = await service.create('a', member);
  const stored = records.get('a:' + member.contractId);
  delete stored.revision;
  const detail = await service.detail('a', member.contractId);
  assert.equal(detail.body.record.subjectId, member.subjectId);
  assert.equal(detail.body.record.revision, 0);
  assert.equal((await service.detail('b', member.contractId)).statusCode, 404);
  assert.equal((await service.edit('b', member.contractId, { ...member, revision: 0 })).statusCode, 404);
  const edited = await service.edit('a', member.contractId, {
    ...member, contractId: provider.contractId, clientId: 'b', name: 'Edited member rate', rate: '110.50', revision: 0,
  });
  assert.equal(edited.statusCode, 200);
  assert.equal(edited.body.record.contractId, member.contractId);
  assert.equal(edited.body.record.createdAt, record.createdAt);
  assert.equal(edited.body.record.rateHundredths, 11050);
  assert.equal(edited.body.record.revision, 1);
  assert.equal(edited.body.record.subjectId, undefined);
  assert.equal((await service.edit('a', member.contractId, { ...member, revision: 0 })).statusCode, 409);
  assert.equal((await service.search('a', {}))[0].name, 'Edited member rate');
});

test('deactivates only the authorized record and safely repeats the operation', async () => {
  const { service } = registry();
  await service.create('a', member);
  await service.edit('a', member.contractId, { ...member, rate: '110', revision: 0 });
  assert.equal((await service.deactivate('b', member.contractId, { revision: 1 })).statusCode, 404);
  assert.equal((await service.deactivate('a', member.contractId, { revision: 0 })).statusCode, 409);
  const deactivated = await service.deactivate('a', member.contractId, { revision: 1 });
  assert.equal(deactivated.body.record.status, 'INACTIVE');
  assert.equal(deactivated.body.record.revision, 2);
  assert.equal(deactivated.body.record.rateHundredths, 11000);
  assert.deepEqual(await service.deactivate('a', member.contractId, { revision: 1 }), deactivated);
  assert.deepEqual(await service.search('a', { status: 'ACTIVE' }), []);
  assert.equal((await service.search('a', { status: 'INACTIVE' })).length, 1);
});

test('rejects an invalid revision or edited rate before updating', async () => {
  const { service } = registry();
  await service.create('a', member);
  await assert.rejects(service.edit('a', member.contractId, { ...member, rate: '0', revision: 0 }), InvalidContract);
  await assert.rejects(service.deactivate('a', member.contractId, { revision: '0' }), InvalidContract);
  assert.equal((await service.detail('a', member.contractId)).body.record.revision, 0);
});

test('records creation, before-and-after edits, and one deactivation for the authenticated operators', async () => {
  const { service } = registry();
  const editor = { id: 'operator-b', name: 'Operator B' };
  await service.create('a', { ...member, actor: { id: 'forged', name: 'Forged' } });
  await service.create('a', member);
  await service.edit('a', member.contractId, { ...member, revision: 0 });
  await service.edit('a', member.contractId, {
    ...member, revision: 0, description: 'Revised terms', rate: '130', subjectId: 'REVISED-SYNTHETIC-ID',
  }, editor);
  await service.deactivate('a', member.contractId, { revision: 1 }, editor);
  await service.deactivate('a', member.contractId, { revision: 1 }, editor);
  const { body: { createdAt, events } } = await service.history('a', member.contractId);
  assert.equal(createdAt, '2026-12-09T00:00:00.000Z');
  assert.deepEqual(events.map(e => [e.action, e.actor, e.revision, e.at]), [
    ['DEACTIVATED', editor, 2, createdAt], ['EDITED', editor, 1, createdAt], ['CREATED', actor, 0, createdAt],
  ]);
  assert.deepEqual(events[0].changes, [{ field: 'status', before: 'ACTIVE', after: 'INACTIVE' }]);
  assert.deepEqual(events[1].changes, [
    { field: 'subjectId', redacted: true },
    { field: 'description', before: member.description, after: 'Revised terms' },
    { field: 'rate', before: { type: 'FIXED', hundredths: 12505 }, after: { type: 'FIXED', hundredths: 13000 } },
  ]);
  assert.ok(events[2].changes.some(entry => entry.field === 'name' && entry.before === null && entry.after === member.name));
  assert.equal(JSON.stringify(events).includes(member.subjectId), false);
  assert.equal(JSON.stringify(events).includes('REVISED-SYNTHETIC-ID'), false);
  assert.equal((await service.history('b', member.contractId)).statusCode, 404);
});

test('keeps legacy creation metadata and leaves history unchanged on a conflicting update', async () => {
  const { service, records, history, rejectUpdate } = registry();
  await service.create('a', member);
  const key = 'a:' + member.contractId;
  history.delete(key);
  delete records.get(key).revision;
  const historical = await service.history('a', member.contractId);
  assert.deepEqual(historical.body, { createdAt: '2026-12-09T00:00:00.000Z', events: [] });
  await service.edit('a', member.contractId, { ...member, rate: '130', revision: 0 });
  rejectUpdate();
  assert.equal((await service.deactivate('a', member.contractId, { revision: 1 })).statusCode, 409);
  assert.equal((await service.detail('a', member.contractId)).body.record.status, 'ACTIVE');
  assert.deepEqual((await service.history('a', member.contractId)).body.events.map(e => e.action), ['EDITED']);
});
