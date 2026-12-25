const { createHash, randomUUID } = require('node:crypto');
const { MAX_UPLOAD_BYTES } = require('./claimsIntake.cjs');

const reply = (statusCode, body) => ({ statusCode, body });

function legacyFlatFileUpload(storage) {
  return async function upload(clientId, event) {
    const contentType = event.headers?.['content-type'];
    if (typeof contentType !== 'string' || !/^multipart\/form-data\s*;/i.test(contentType)
        || typeof event.body !== 'string') {
      return reply(400, { error: 'Choose one CSV or text flat file.' });
    }
    const maxBodyBytes = MAX_UPLOAD_BYTES + 8192;
    const maxEncodedBytes = event.isBase64Encoded ? Math.ceil(maxBodyBytes / 3) * 4 : maxBodyBytes;
    if (event.body.length > maxEncodedBytes) return reply(413, { error: 'The file exceeds 4 MiB.' });
    const body = Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8');
    if (body.length > maxBodyBytes) return reply(413, { error: 'The file exceeds 4 MiB.' });

    let files;
    try {
      const request = new Request('http://localhost', { method: 'POST', headers: { 'content-type': contentType }, body });
      files = (await request.formData()).getAll('file');
    } catch {
      return reply(400, { error: 'The flat-file upload could not be read.' });
    }
    const file = files[0];
    if (files.length !== 1 || !(file instanceof File) || !file.size
        || Buffer.byteLength(file.name) > 255 || !/^.+\.(csv|txt)$/i.test(file.name)
        || /[/\\\p{Cc}]/u.test(file.name)) {
      return reply(400, { error: 'Choose one CSV or text flat file.' });
    }
    if (file.size > MAX_UPLOAD_BYTES) return reply(413, { error: 'The file exceeds 4 MiB.' });

    const bytes = Buffer.from(await file.arrayBuffer());
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return reply(400, { error: 'Choose a UTF-8 flat file.' });
    }
    if (text.includes('\0') || /^ISA[^A-Za-z0-9\s]/.test(text.trimStart())) {
      return reply(400, { error: 'Use Audit and Reprice for X12 claims.' });
    }
    const key = 'legacy-flat-files/' + clientId + '/' + randomUUID() + '/' + file.name;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const version = await storage.stage(key, bytes, sha256, /\.csv$/i.test(file.name) ? 'text/csv' : 'text/plain');
    if (!version || version === 'null') throw new Error('Synthetic upload bucket requires versioning');
    return reply(201, { filename: file.name, status: 'UPLOADED' });
  };
}

module.exports = { legacyFlatFileUpload };
