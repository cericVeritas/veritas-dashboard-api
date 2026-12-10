const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { claimsIntake, MAX_UPLOAD_BYTES } = require('../staging/claimsIntake.cjs');

const org = '1'.repeat(24);
const clientId = 'f360-smoke-a';
const subject = { organizationId: org, clientId };
const uploadId = '64af55e1-dea9-43ce-b63b-f5ac96d5dd6e';
const filename = 'synthetic file.837';
const id = 'a'.repeat(64);
const event = {
  queryStringParameters: { filename, uploadId },
  isBase64Encoded: true,
  body: Buffer.from('ISA*synthetic~').toString('base64'),
};
const job = { client: clientId, filename, outputStem: 'synthetic_file-' + id, settings: {} };

test('stages raw bytes once per retry key and uses the engine submission ID', async () => {
  const handle = claimsIntake({
    async stage(key, bytes, fileHash) {
      assert.equal(key, `intake/${clientId}/${uploadId}/${filename}`);
      assert.equal(bytes.toString(), 'ISA*synthetic~');
      assert.equal(fileHash, createHash('sha256').update(bytes).digest('hex'));
      return 's3-version';
    },
  });
  const { statusCode, body } = await handle(subject, org, 'POST', null, null, event);
  assert.equal(statusCode, 202);
  assert.equal(body.submissionId, createHash('sha256')
    .update(`intake/${clientId}/${uploadId}/${filename}\0s3-version`).digest('hex'));
  assert.equal(body.status, 'INTAKE_PENDING');
});

test('rejects cross-organization requests, path traversal, and oversized uploads before storage', async () => {
  const handle = claimsIntake({});
  assert.equal((await handle(subject, '2'.repeat(24), 'POST', null, null, event)).statusCode, 403);
  assert.equal((await handle(subject, org, 'POST', null, null, {
    ...event, queryStringParameters: { filename: '../unsafe.837', uploadId },
  })).statusCode, 400);
  assert.equal((await handle(subject, org, 'POST', null, null, {
    ...event, body: Buffer.alloc(MAX_UPLOAD_BYTES + 1).toString('base64'),
  })).statusCode, 413);
});

test('checks transaction ownership before accessing manifests or files', async () => {
  const handle = claimsIntake({
    summary: async () => ({ clientId: { S: 'f360-smoke-b' } }),
    job: async () => assert.fail('Foreign manifest read'),
  });
  assert.equal((await handle(subject, org, 'GET', id)).statusCode, 404);
  assert.equal((await handle(subject, org, 'GET', id, '837')).statusCode, 404);
});

test('reports processing and exposes only the actual published files at configured destinations', async () => {
  const files = new Set();
  let plan = null;
  const handle = claimsIntake({
    summary: async () => ({ clientId: { S: clientId }, workflowStatus: { S: 'RUNNING' } }),
    job: async () => ({ ...job, settings: { artifactPrefixes: { '999': `outbound/${clientId}/ack` } } }),
    plan: async () => plan,
    published: async key => files.has(key),
    download: async key => 'signed:' + key,
  });
  assert.deepEqual((await handle(subject, org, 'GET', id)).body, {
    submissionId: id, filename, status: 'PROCESSING', done: false, artifacts: [],
  });
  const key999 = `outbound/${clientId}/ack/${job.outputStem}.999`;
  files.add(key999);
  files.add(`outbound/${clientId}/${job.outputStem}.837`);
  files.add(`outbound/${clientId}/${job.outputStem}-exceptions.csv`);
  plan = ['REPRICED', 'EXCEPTIONS'];
  assert.deepEqual((await handle(subject, org, 'GET', id)).body.artifacts, ['837', '999', 'exceptions']);
  assert.equal((await handle(subject, org, 'GET', id)).body.status, 'WITH_EXCEPTIONS');
  assert.equal((await handle(subject, org, 'GET', id, '999')).body.url, 'signed:' + key999);
  files.delete(key999);
  assert.equal((await handle(subject, org, 'GET', id, '999')).statusCode, 404);
});
