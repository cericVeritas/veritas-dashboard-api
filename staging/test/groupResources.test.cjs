const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { createGroupResources } = require('../groupResources.cjs');

const accounts = { a: 'a'.repeat(24), b: 'b'.repeat(24) };
const groupA = randomUUID();
const sibling = randomUUID();
const groupB = randomUUID();
const submissionA = 'a'.repeat(64);
const submissionB = 'b'.repeat(64);
const submission = (clientId, filename) => ({ clientId: { S: clientId }, filename: { S: filename } });
const indexed = (ordinal, name) => ({ claimOrdinal: { N: String(ordinal) },
  serviceType: { S: 'PROFESSIONAL' }, claimReference: { S: name } });
const groupPath = (account, group, type) => '/api/accounts/' + accounts[account] + '/groups/' + group + '/' + type;
const libraryPath = account => '/api/accounts/' + accounts[account] + '/documents';

function fixture() {
  const map = new Map([
    [accounts.a + '/GROUP#' + groupA, { id: groupA }],
    [accounts.a + '/GROUP#' + sibling, { id: sibling }],
    [accounts.b + '/GROUP#' + groupB, { id: groupB }],
  ]);
  const operations = [];
  const uploaded = new Map();
  const handle = createGroupResources({
    records: {
      get: async (account, key) => map.get(account + '/' + key),
      async create(account, key, row) {
        if (map.has(account + '/' + key)) {
          const fail = new Error('Already exists');
          fail.name = 'ConditionalCheckFailedException';
          throw fail;
        }
        map.set(account + '/' + key, row);
      },
      async page(account, prefix) {
        return { records: Array.from(map).filter(([key]) => key.startsWith(account + '/' + prefix)).map(([, row]) => row),
          nextCursor: null };
      },
    },
    assets: {
      async summary(id) {
        operations.push(['summary', id]);
        return id === submissionA ? submission('client-a', 'client-a.837') : submission('client-b', 'client-b.837');
      },
      async claim(id, ordinal) {
        operations.push(['claim', id, ordinal]);
        return ordinal === 0 ? indexed(0, id === submissionA ? 'A-CLAIM' : 'B-CLAIM') : undefined;
      },
      async claims(id, after) {
        operations.push(['claims', id, after]);
        return { records: [indexed(0, 'A-CLAIM')], nextCursor: '0' };
      },
      async stage(key, bytes, hash, contentType) {
        operations.push(['stage', key, contentType]);
        if (uploaded.has(key) && uploaded.get(key).hash !== hash) return false;
        uploaded.set(key, { hash, contents: bytes.toString('utf8') });
        return 'version';
      },
      async download(key, filename) {
        operations.push(['download', key, filename]);
        return 'https://downloads.example.invalid/document';
      },
    },
  });
  async function request(method, path, { account = 'a', admin = true, body, query,
    roles = ['employer-group', 'audit-and-reprice'] } = {}) {
    return handle({ rawPath: path, requestContext: { http: { method } }, queryStringParameters: query,
      ...(typeof body === 'string' ? { body } : body !== undefined ? { body: JSON.stringify(body) } : {}) },
    { organizationId: accounts[account], clientId: 'client-' + account, canWrite: admin, user: { roles } });
  }
  return { request, operations, uploaded };
}

test('links the actual indexed claim, keeps links group-specific, and checks its submission owner before reading claim data', async () => {
  const { request, operations } = fixture();
  const link = groupPath('a', groupA, 'claims');
  const candidates = groupPath('a', groupA, 'claim-candidates');
  const own = await request('GET', candidates, { query: { submissionId: submissionA } });
  assert.equal(own.body.records[0].reference, 'A-CLAIM');
  assert.equal(own.body.nextCursor, '0');
  const linked = await request('POST', link, { body: { submissionId: submissionA, ordinal: 0 } });
  assert.equal(linked.statusCode, 201);
  assert.equal((await request('POST', link, { body: { submissionId: submissionA, ordinal: 0 } })).statusCode, 200);
  assert.deepEqual((await request('GET', link, { admin: false })).body.records, [linked.body.record]);
  assert.deepEqual((await request('GET', groupPath('a', sibling, 'claims'))).body.records, []);
  assert.equal((await request('POST', link, { admin: false, body: { submissionId: submissionA, ordinal: 0 } })).statusCode, 403);
  assert.equal((await request('GET', link, { roles: ['employer-group'] })).statusCode, 403);
  assert.equal((await request('GET', link, { account: 'b' })).statusCode, 403);
  assert.equal((await request('GET', groupPath('b', groupA, 'claims'), { account: 'b' })).statusCode, 404);
  assert.equal((await request('POST', groupPath('b', groupB, 'claims'),
    { account: 'b', body: { submissionId: submissionA, ordinal: 0 } })).statusCode, 404);
  assert.equal((await request('GET', candidates, { query: { submissionId: submissionB } })).statusCode, 404);
  assert.equal((await request('POST', link, { body: { submissionId: submissionB, ordinal: 0 } })).statusCode, 404);
  assert.equal((await request('POST', link, { body: { submissionId: submissionA, ordinal: 88 } })).statusCode, 404);
  assert.equal(operations.some(([op, id]) => ['claim', 'claims'].includes(op) && id === submissionB), false);
});

test('uploads idempotently, links a private account document, and requires the actual group link before signing a download', async () => {
  const { request, operations, uploaded } = fixture();
  const id = randomUUID();
  const body = 'Synthetic employer-group document';
  const query = { documentId: id, filename: 'Adroit summary.txt' };
  const upload = await request('POST', libraryPath('a'), { query, body });
  assert.equal(upload.statusCode, 201);
  assert.deepEqual(upload.body.record, { id, name: 'Adroit summary.txt', size: Buffer.byteLength(body) });
  assert.equal((await request('POST', libraryPath('a'), { query, body })).statusCode, 200);
  assert.equal((await request('POST', libraryPath('a'), { query, body: 'Other bytes' })).statusCode, 409);
  assert.equal((await request('POST', libraryPath('a'), { query: { ...query, filename: '../outside.txt' }, body })).statusCode, 400);
  assert.equal((await request('POST', libraryPath('a'), { admin: false, query, body })).statusCode, 403);
  assert.equal(uploaded.get('portal-documents/client-a/' + id).contents, body);

  const link = groupPath('a', groupA, 'documents');
  const download = link + '/' + id + '/download';
  assert.equal((await request('GET', download)).statusCode, 404);
  assert.equal((await request('POST', link, { body: { documentId: id } })).statusCode, 201);
  assert.equal((await request('POST', link, { body: { documentId: id } })).statusCode, 200);
  assert.deepEqual((await request('GET', link, { admin: false })).body.records, [upload.body.record]);
  assert.equal((await request('GET', download, { admin: false })).statusCode, 200);
  assert.equal((await request('GET', groupPath('a', sibling, 'documents') + '/' + id + '/download')).statusCode, 404);
  assert.equal((await request('GET', download, { account: 'b' })).statusCode, 403);
  assert.equal((await request('GET', groupPath('b', groupA, 'documents') + '/' + id + '/download', { account: 'b' })).statusCode, 404);
  assert.equal((await request('POST', groupPath('b', groupB, 'documents'), { account: 'b', body: { documentId: id } })).statusCode, 404);
  assert.equal((await request('GET', groupPath('b', groupB, 'documents') + '/' + id + '/download', { account: 'b' })).statusCode, 404);
  assert.deepEqual((await request('GET', libraryPath('b'), { account: 'b' })).body.records, []);
  assert.deepEqual(operations.filter(([op]) => op === 'download'), [
    ['download', 'portal-documents/client-a/' + id, 'Adroit summary.txt'],
  ]);
});
