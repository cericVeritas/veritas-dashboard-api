const { createHash } = require('node:crypto');
const { CLIENT_ID } = require('./membership.cjs');

const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const UPLOAD_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SUBMISSION = /^[a-f0-9]{64}$/;
const ARTIFACTS = {
  '837': { result: 'REPRICED', suffix: '.837' },
  '999': { result: 'ACKNOWLEDGMENT', suffix: '.999' },
  exceptions: { result: 'EXCEPTIONS', suffix: '-exceptions.csv' },
};
const failed = new Set(['FAILED', 'TIMED_OUT', 'ABORTED']);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const reply = (statusCode, body) => ({ statusCode, body });
const notFound = () => reply(404, { error: 'Submission or file not found.' });

function publishedKey(client, id, job, type) {
  const artifact = ARTIFACTS[type];
  const root = 'outbound/' + client;
  const prefix = job.settings?.artifactPrefixes?.[type] ?? job.settings?.outboundPrefix ?? root;
  const stem = job.outputStem;
  if (typeof prefix !== 'string' || (prefix !== root && !prefix.startsWith(root + '/'))
    || !prefix.split('/').every(part => /^[A-Za-z0-9._-]{1,128}$/.test(part) && part !== '.' && part !== '..')
    || typeof stem !== 'string' || !/^[A-Za-z0-9._-]{1,165}$/.test(stem) || !stem.endsWith('-' + id)) {
    throw new Error('Unexpected claims output location');
  }
  return prefix + '/' + stem + artifact.suffix;
}

function claimsIntake(storage) {
  async function upload(client, event) {
    const { filename, uploadId } = event.queryStringParameters ?? {};
    if (typeof filename !== 'string' || typeof uploadId !== 'string' || !UPLOAD_ID.test(uploadId)
      || Buffer.byteLength(filename) > 255 || !/^.+\.(837|edi|x12|txt)$/i.test(filename)
      || /[/\\\p{Cc}]/u.test(filename)) {
      return reply(400, { error: 'Choose an 837 file with a valid filename.' });
    }
    if (typeof event.body !== 'string' || !event.body.length) {
      return reply(400, { error: 'Choose a non-empty 837 file.' });
    }
    const maxEncoded = event.isBase64Encoded ? Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 : MAX_UPLOAD_BYTES;
    if (event.body.length > maxEncoded) return reply(413, { error: 'The file exceeds 4 MiB.' });
    const bytes = Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8');
    if (!bytes.length) return reply(400, { error: 'Choose a non-empty 837 file.' });
    if (bytes.length > MAX_UPLOAD_BYTES) return reply(413, { error: 'The file exceeds 4 MiB.' });
    const key = 'intake/' + client + '/' + uploadId + '/' + filename;
    const fileHash = sha256(bytes);
    const version = await storage.stage(key, bytes, fileHash);
    if (version === false) return reply(409, { error: 'This upload ID already belongs to a different file.' });
    if (!version || version === 'null') throw new Error('Staging intake bucket requires versioning');
    return reply(202, { submissionId: sha256(key + '\0' + version), filename, status: 'INTAKE_PENDING' });
  }

  async function detail(client, id, type) {
    const summary = await storage.summary(id);
    if (summary?.clientId?.S !== client) return notFound();
    const job = await storage.job(id);
    if (job.client !== client) return notFound();

    if (type) {
      if (!Object.hasOwn(ARTIFACTS, type)) return notFound();
      const key = publishedKey(client, id, job, type);
      if (!await storage.published(key)) return notFound();
      return reply(200, { url: await storage.download(key), filename: key.split('/').pop() });
    }

    const keys = Object.keys(ARTIFACTS).map(kind => [kind, publishedKey(client, id, job, kind)]);
    const [plan, available] = await Promise.all([
      storage.plan(id),
      Promise.all(keys.map(async ([kind, key]) => await storage.published(key) ? kind : null)),
    ]);
    const artifacts = available.filter(Boolean);
    const workflowStatus = summary.workflowStatus?.S;
    const expected = plan?.map(item => Object.keys(ARTIFACTS).find(kind => ARTIFACTS[kind].result === item));
    const ackReady = !job.settings?.expect999 || artifacts.includes('999');
    const outputsReady = ackReady && Boolean(expected?.every(kind => artifacts.includes(kind)));
    const done = failed.has(workflowStatus) || workflowStatus === 'SUCCEEDED' || outputsReady;
    let status = 'PROCESSING';
    if (failed.has(workflowStatus)) status = 'FAILED';
    else if (done && artifacts.includes('exceptions')) status = artifacts.includes('837') ? 'WITH_EXCEPTIONS' : 'HELD';
    else if (done) status = artifacts.length ? 'READY' : 'COMPLETE';
    return reply(200, { submissionId: id, filename: job.filename, status, done, artifacts });
  }

  return async function handle(subject, organizationId, method, id, type, event) {
    if (subject.organizationId !== organizationId || !CLIENT_ID.test(subject.clientId ?? '')) {
      return reply(403, { error: 'Claims submissions are unavailable for this organization.' });
    }
    if (method === 'POST' && !id) return upload(subject.clientId, event);
    if (method === 'GET' && SUBMISSION.test(id ?? '')) return detail(subject.clientId, id, type);
    return notFound();
  };
}

module.exports = { claimsIntake, MAX_UPLOAD_BYTES };
