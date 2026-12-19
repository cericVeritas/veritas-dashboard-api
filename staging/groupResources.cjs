const { createHash } = require('node:crypto');
const { FEATURE_ROLES, featureAccess } = require('../services/featureRoles.cjs');
const { CLIENT_ID } = require('./membership.cjs');

const UUID = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const DOCUMENT_ID = new RegExp('^' + UUID + '$');
const GROUP_ROUTE = new RegExp('^/api/accounts/([a-f0-9]{24})/groups/(' + UUID + ')/(claims|claim-candidates|documents)(?:/(' + UUID + ')/download)?$');
const LIBRARY_ROUTE = /^\/api\/accounts\/([a-f0-9]{24})\/documents$/;
const SUBMISSION_ID = /^[a-f0-9]{64}$/;
const MAX_BYTES = 4 * 1024 * 1024;
const TYPES = /\.(pdf|docx?|xlsx?|csv|txt|png|jpe?g|tiff?)$/i;
const reply = (statusCode, body) => ({ statusCode, body });
const error = (statusCode, message) => reply(statusCode, { error: message });
const unavailable = () => error(404, 'This group, claim, or document is unavailable.');
const denied = () => error(403, 'Your active account and roles do not allow this action.');
const validOrdinal = ordinal => Number.isSafeInteger(ordinal) && ordinal >= 0 && ordinal <= 2147483647;
const documentKey = id => 'DOCUMENT#' + id;
const documentObject = (client, id) => 'portal-documents/' + client + '/' + id;
const documentView = ({ id, name, size }) => ({ id, name, size });
const claimView = (claim, submission, filename) => ({
  submissionId: submission, filename,
  ordinal: Number(claim.claimOrdinal.N),
  reference: claim.claimReference?.S ?? '',
  serviceType: claim.serviceType?.S ?? '',
});

function createGroupResources({ records, assets }) {
  async function ownedClaim(client, submission, ordinal, summaries = new Map()) {
    if (!summaries.has(submission)) summaries.set(submission, assets.summary(submission));
    const summary = await summaries.get(submission);
    if (summary?.clientId?.S !== client) return null;
    const claim = await assets.claim(submission, ordinal);
    return claim ? claimView(claim, submission, summary.filename?.S ?? '') : null;
  }

  async function ownedDocument(accountId, client, documentId) {
    const doc = await records.get(accountId, documentKey(documentId));
    return doc?.clientId === client ? doc : undefined;
  }

  async function createLink(account, key, link) {
    try {
      await records.create(account, key, link);
      return 201;
    } catch (failure) {
      if (failure.name !== 'ConditionalCheckFailedException') throw failure;
      return 200;
    }
  }

  async function uploadDocument(event, subject, account) {
    const { filename, documentId } = event.queryStringParameters ?? {};
    if (!DOCUMENT_ID.test(documentId ?? '') || typeof filename !== 'string' ||
        Buffer.byteLength(filename) > 180 || /[/\\\p{Cc}]/u.test(filename) || !TYPES.test(filename.trim())) {
      return error(400, 'Choose a supported PDF, Office, text, CSV, or image document.');
    }
    if (typeof event.body !== 'string' || !event.body.length) return error(400, 'Choose a non-empty document.');
    if (event.body.length > (event.isBase64Encoded ? Math.ceil(MAX_BYTES / 3) * 4 : MAX_BYTES)) {
      return error(413, 'The document exceeds 4 MiB.');
    }
    const bytes = Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8');
    if (!bytes.length) return error(400, 'Choose a non-empty document.');
    if (bytes.length > MAX_BYTES) return error(413, 'The document exceeds 4 MiB.');
    const name = filename.trim();
    const hash = createHash('sha256').update(name).update('\0').update(bytes).digest('hex');
    const record = { id: documentId, name, size: bytes.length, hash, clientId: subject.clientId };
    const sameUpload = previous => previous?.clientId === record.clientId &&
      previous.hash === hash && previous.name === record.name && previous.size === record.size;
    const conflict = () => error(409, 'This document upload ID was used for a different file.');
    const previous = await records.get(account, documentKey(documentId));
    if (previous) return sameUpload(previous) ? reply(200, { record: documentView(previous) }) : conflict();
    const uploaded = await assets.stage(documentObject(subject.clientId, documentId), bytes, hash, 'application/octet-stream');
    if (uploaded === false) return conflict();
    const status = await createLink(account, documentKey(documentId), record);
    if (status === 200 && !sameUpload(await records.get(account, documentKey(documentId)))) return conflict();
    return reply(status, { record: documentView(record) });
  }

  return async function handle(event, subject) {
    const group = GROUP_ROUTE.exec(event.rawPath);
    const library = LIBRARY_ROUTE.exec(event.rawPath);
    if (!group && !library) return null;
    const [ , account, groupId, resource, downloadId ] = group ?? library;
    const method = event.requestContext?.http?.method;
    if (account !== subject?.organizationId || !CLIENT_ID.test(subject.clientId ?? '') ||
        !featureAccess(subject.user.roles, FEATURE_ROLES.employerGroup)) return denied();
    if ((library || method !== 'GET' || resource === 'claim-candidates') && !subject.canWrite) return denied();
    if (resource?.startsWith('claim') &&
        !featureAccess(subject.user.roles, FEATURE_ROLES.dashboard, FEATURE_ROLES.auditAndReprice)) return denied();

    const query = event.queryStringParameters ?? {};
    const { clientId } = subject;
    const prefix = resource === 'claims' ? 'CLAIM#' : 'DOCUMENT#';
    const cursor = query.cursor;
    if (cursor !== undefined &&
        (typeof cursor !== 'string' || !(resource === 'claims'
          ? /^[a-f0-9]{64}#[0-9]{10}$/.test(cursor) : DOCUMENT_ID.test(cursor)))) {
      return error(400, 'Invalid page cursor.');
    }
    if (library) {
      if (method === 'POST') return uploadDocument(event, subject, account);
      if (method !== 'GET') return null;
      const page = await records.page(account, prefix, cursor);
      return reply(200, { records: page.records.filter(doc => doc.clientId === clientId).map(documentView),
        nextCursor: page.nextCursor });
    }

    if (!await records.get(account, 'GROUP#' + groupId)) return unavailable();
    const linkPrefix = 'LINK#' + groupId + '#' + prefix;
    if (resource === 'claim-candidates' && method === 'GET' && !downloadId) {
      const { submissionId, after } = query;
      if (!SUBMISSION_ID.test(submissionId ?? '') || (after !== undefined &&
          (typeof after !== 'string' || !/^[0-9]{1,10}$/.test(after) || !validOrdinal(Number(after))))) return error(400, 'Invalid submission or claim cursor.');
      const summary = await assets.summary(submissionId);
      if (summary?.clientId?.S !== clientId) return unavailable();
      const page = await assets.claims(submissionId, after === undefined ? undefined : Number(after));
      return reply(200, {
        records: page.records.map(item => claimView(item, submissionId, summary.filename?.S ?? '')),
        nextCursor: page.nextCursor,
      });
    }
    if (resource === 'documents' && method === 'GET' && downloadId) {
      if (!await records.get(account, linkPrefix + downloadId)) return unavailable();
      const doc = await ownedDocument(account, clientId, downloadId);
      if (!doc) return unavailable();
      return reply(200, { url: await assets.download(documentObject(clientId, downloadId), doc.name), filename: doc.name });
    }
    if (downloadId || !['claims', 'documents'].includes(resource)) return null;

    if (method === 'GET') {
      const page = await records.page(account, linkPrefix, cursor);
      const summaries = new Map();
      const linked = await Promise.all(page.records.map(link => resource === 'claims'
        ? ownedClaim(clientId, link.submissionId, link.ordinal, summaries)
        : ownedDocument(account, clientId, link.documentId)));
      return reply(200, {
        records: linked.filter(Boolean).map(item => resource === 'documents' ? documentView(item) : item),
        nextCursor: page.nextCursor,
      });
    }
    if (method !== 'POST') return null;
    let input;
    try {
      input = typeof event.body === 'string' && event.body.length <= 4096
        ? JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body) : null;
    } catch {
      return error(400, 'Invalid link.');
    }
    if (resource === 'claims') {
      const { submissionId, ordinal } = input ?? {};
      if (typeof submissionId !== 'string' || !SUBMISSION_ID.test(submissionId) || !validOrdinal(ordinal)) {
        return error(400, 'Select a claim from an account submission.');
      }
      const claim = await ownedClaim(clientId, submissionId, ordinal);
      if (!claim) return unavailable();
      const key = linkPrefix + submissionId + '#' + String(ordinal).padStart(10, '0');
      return reply(await createLink(account, key, { submissionId, ordinal }), { record: claim });
    }
    const { documentId } = input ?? {};
    if (typeof documentId !== 'string' || !DOCUMENT_ID.test(documentId)) return error(400, 'Select an account document.');
    const doc = await ownedDocument(account, clientId, documentId);
    if (!doc) return unavailable();
    return reply(await createLink(account, linkPrefix + documentId, { documentId }), { record: documentView(doc) });
  };
}

module.exports = { createGroupResources };
