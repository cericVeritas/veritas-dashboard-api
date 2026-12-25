const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { legacyFlatFileUpload } = require('../legacyFlatFileUpload.cjs');

async function multipart(filename, content, accountSelected = 'untrusted') {
  const form = new FormData();
  form.append('accountSelected', accountSelected);
  form.append('file', new File([content], filename));
  const request = new Request('http://localhost', { method: 'POST', body: form });
  return {
    headers: { 'content-type': request.headers.get('content-type') },
    body: Buffer.from(await request.arrayBuffer()).toString('base64'),
    isBase64Encoded: true,
  };
}

test('the legacy path preserves bytes and derives storage ownership from the session', async () => {
  const writes = [];
  const upload = legacyFlatFileUpload({ async stage(...args) { writes.push(args); return 'version'; } });
  const content = 'procedure|billed\r\n99213|150.00\r\n';
  const response = await upload('fiducia-prerelease-b', await multipart('synthetic.txt', content, 'fixture-a'));
  assert.deepEqual(response, { statusCode: 201, body: { filename: 'synthetic.txt', status: 'UPLOADED' } });
  assert.equal(writes.length, 1);
  const [key, bytes, digest, mediaType] = writes[0];
  assert.match(key, /^legacy-flat-files\/fiducia-prerelease-b\/[a-f0-9-]+\/synthetic\.txt$/);
  assert.deepEqual(bytes, Buffer.from(content));
  assert.equal(digest, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(mediaType, 'text/plain');
});

test('the legacy route rejects X12 content and invalid multipart requests without writing', async () => {
  const upload = legacyFlatFileUpload({ stage: () => assert.fail('Unexpected upload') });
  assert.equal((await upload('fiducia-prerelease-a', await multipart('claim.txt', 'ISA*00*~ST*837*1~'))).statusCode, 400);
  assert.equal((await upload('fiducia-prerelease-a', await multipart('claim.837', 'not a flat file'))).statusCode, 400);
  assert.equal((await upload('fiducia-prerelease-a', { headers: { 'content-type': 'application/json' }, body: '{}' })).statusCode, 400);
});
