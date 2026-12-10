const { createHmac, timingSafeEqual } = require('node:crypto');
const { LambdaClient, InvokeCommand } = require('@aws-sdk/client-lambda');
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const { createSubmissionsHandler } = require('../services/claimsSubmissions.cjs');
const { createPriceLookup, parseProcedureCodes } = require('./priceLookup.cjs');
const { createOpenSearchRequest } = require('./openSearch.cjs');
const { createPriceMap, isStateId } = require('./priceMap.cjs');
const { analyticsFilters } = require('./claimAnalytics.cjs');
const { dynamoContracts } = require('./dynamoContracts.cjs');
const { InvalidContract } = require('./contractRegistry.cjs');
const { claimsIntake } = require('./claimsIntake.cjs');
const { claimsStorage } = require('./claimsStorage.cjs');

const invocation = new LambdaClient();
const manager = new SecretsManagerClient();
const intake = claimsIntake(claimsStorage(process.env.CLAIMS_BUCKET, process.env.TRANSACTION_TABLE));
const contracts = process.env.CONTRACT_TABLE && process.env.CONTRACT_HISTORY_TABLE
  ? dynamoContracts(process.env.CONTRACT_TABLE, process.env.CONTRACT_HISTORY_TABLE) : null;
const openSearch = process.env.PRICING_SEARCH_URL && process.env.PRICING_SEARCH_SECRET
  ? createOpenSearchRequest({
      endpoint: process.env.PRICING_SEARCH_URL,
      getCredentials: async () => {
        const response = await manager.send(
          new GetSecretValueCommand({ SecretId: process.env.PRICING_SEARCH_SECRET }),
          { abortSignal: AbortSignal.timeout(4000) },
        );
        const { username, password } = JSON.parse(response.SecretString);
        if (!username || !password) throw new Error('Invalid staging pricing credential');
        return { username, password };
      },
    })
  : null;
const pricingSearch = openSearch && createPriceLookup(openSearch);
const priceMap = openSearch && createPriceMap(openSearch);
const subjects = [
  { key: 'a', email: 'operator-a@example.invalid', secretId: process.env.IDENTITY_A_SECRET,
    id: 'a'.repeat(24), organizationId: '1'.repeat(24), clientId: process.env.FIXTURE_CLIENT_A },
  { key: 'b', email: 'operator-b@example.invalid', secretId: process.env.IDENTITY_B_SECRET,
    id: 'b'.repeat(24), organizationId: '2'.repeat(24), clientId: process.env.FIXTURE_CLIENT_B },
];
const organizationClients = new Map(subjects.map(s => [s.organizationId, s.clientId]));
let secrets;

async function credentials() {
  if (!secrets) {
    secrets = Promise.all(subjects.map(async s => {
      const result = await manager.send(new GetSecretValueCommand({ SecretId: s.secretId }));
      const record = JSON.parse(result.SecretString);
      if (typeof record.password !== 'string' || record.password.length < 32) throw new Error('Invalid staging secret');
      return record.password;
    })).catch(error => { secrets = undefined; throw error; });
  }
  const [first, second] = await secrets;
  return { first, second, signingKey: createHmac('sha256', first).update(second).digest() };
}

function safeEqual(first, second) {
  if (typeof first !== 'string' || typeof second !== 'string') return false;
  const left = Buffer.from(first), right = Buffer.from(second);
  return left.length === right.length && timingSafeEqual(left, right);
}
function signature(payload, key) {
  return createHmac('sha256', key).update(payload).digest('base64url');
}
function sign(subject, key) {
  const payload = Buffer.from(JSON.stringify({
    identity: subject.key, exp: Math.floor(Date.now() / 1000) + 2700,
  })).toString('base64url');
  return payload + '.' + signature(payload, key);
}
function verify(authorization, key) {
  const match = /^Bearer ([A-Za-z0-9_-]{1,256})\.([A-Za-z0-9_-]{43})$/.exec(authorization ?? '');
  if (!match || !safeEqual(match[2], signature(match[1], key))) return null;
  try {
    const { identity, exp } = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8'));
    if (!Number.isInteger(exp) || exp <= Math.floor(Date.now() / 1000)) return null;
    return subjects.find(s => s.key === identity) ?? null;
  } catch { return null; }
}
function user(subject) {
  const letter = subject.key.toUpperCase();
  return {
    _id: subject.id, username: 'Staging operator ' + letter, firstname: 'Staging', lastname: 'Operator ' + letter,
    roles: ['user'], accountId: [],
    organization: { _id: subject.organizationId, name: 'Synthetic organization ' + letter },
  };
}

const list = createSubmissionsHandler({
  organizationClients,
  findMembership: async (userId, organizationId) => subjects.some(
    s => s.id === userId && s.organizationId === organizationId),
  invokeList: async params => {
    const response = await invocation.send(new InvokeCommand({
      FunctionName: process.env.SUBMISSION_LIST_ARN, Payload: Buffer.from(JSON.stringify(params)),
    }), { abortSignal: AbortSignal.timeout(15000) });
    if (response.FunctionError || !response.Payload) throw new Error('Submission lookup failed');
    return JSON.parse(Buffer.from(response.Payload).toString('utf8'));
  },
});

exports.handler = async event => {
  const headers = { 'content-type': 'application/json', 'cache-control': 'private, no-store' };
  const send = (statusCode, value) => ({ statusCode, headers, body: JSON.stringify(value) });
  const method = event.requestContext?.http?.method;
  const path = event.rawPath;
  // API Gateway supplies the configured CORS headers. Preflight requests
  // are sent before the browser includes the authentication token.
  if (method === 'OPTIONS') return { statusCode: 204, headers, body: '' };
  try {
    if (path === '/api/login' && method === 'POST') {
      if (!event.body || event.body.length > 4096) return send(400, { error: 'Invalid sign-in.' });
      let credentialsInput;
      try {
        credentialsInput = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body);
      } catch { return send(400, { error: 'Invalid sign-in.' }); }
      const subject = subjects.find(s => s.email === credentialsInput?.email);
      const { first, second, signingKey } = await credentials();
      const password = subject?.key === 'b' ? second : first;
      if (!safeEqual(credentialsInput?.password, password) || !subject) return send(401, { error: 'Invalid sign-in.' });
      return send(200, { user: user(subject), token: sign(subject, signingKey) });
    }

    if (!event.headers?.authorization) return send(401, { error: 'Sign in to continue.' });
    const { signingKey } = await credentials();
    const subject = verify(event.headers.authorization, signingKey);
    if (!subject) return send(401, { error: 'Sign in to continue.' });

    if (path === '/api/verifyToken' && method === 'POST') return send(200, { user: user(subject) });
    if (path === '/api/account/all' && method === 'GET') return send(200, []);
    const contractPath = /^\/api\/contracts\/([^/]+)(?:\/(deactivate|history))?$/.exec(path);
    const listsContracts = path === '/api/contracts' && method === 'GET';
    const createsContract = path === '/api/contracts' && method === 'POST';
    const readsContract = contractPath && !contractPath[2] && method === 'GET';
    const editsContract = contractPath && !contractPath[2] && method === 'PUT';
    const deactivatesContract = contractPath?.[2] === 'deactivate' && method === 'POST';
    const readsContractHistory = contractPath?.[2] === 'history' && method === 'GET';
    if (listsContracts || createsContract || readsContract || editsContract || deactivatesContract || readsContractHistory) {
      if (!contracts || !subject.clientId) return send(503, { error: 'Contract Portal is unavailable.' });
      if (listsContracts) {
        return send(200, { records: await contracts.search(subject.clientId, event.queryStringParameters ?? {}) });
      }
      if (readsContract || readsContractHistory) {
        const { statusCode, body } = readsContractHistory
          ? await contracts.history(subject.clientId, contractPath[1])
          : await contracts.detail(subject.clientId, contractPath[1]);
        return send(statusCode, body);
      }
      if (typeof event.body !== 'string' || event.body.length > 4096) {
        return send(400, { error: 'Invalid contract details.' });
      }
      let input;
      try {
        input = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body);
      } catch { return send(400, { error: 'Invalid contract details.' }); }
      const actor = { id: subject.id, name: user(subject).username };
      let result;
      if (createsContract) result = await contracts.create(subject.clientId, input, actor);
      else if (editsContract) result = await contracts.edit(subject.clientId, contractPath[1], input, actor);
      else result = await contracts.deactivate(subject.clientId, contractPath[1], input, actor);
      const { statusCode, body } = result;
      return send(statusCode, body);
    }
    if (path === '/api/claims-engine/analytics' && method === 'GET') {
      const filters = analyticsFilters(event.queryStringParameters ?? {});
      if (!filters) return send(400, { error: 'Select a valid date range of up to 90 days.' });
      if (!process.env.CLAIMS_ANALYTICS_ARN) return send(503, { error: 'Analytics is unavailable.' });
      const memberKey = createHmac('sha256', signingKey).update('analytics:' + subject.clientId).digest('hex');
      const response = await invocation.send(new InvokeCommand({
        FunctionName: process.env.CLAIMS_ANALYTICS_ARN,
        Payload: Buffer.from(JSON.stringify({ clientId: subject.clientId, filters, memberKey })),
      }), { abortSignal: AbortSignal.timeout(18000) });
      if (response.FunctionError || !response.Payload) throw new Error('Analytics invocation failed');
      const result = JSON.parse(Buffer.from(response.Payload).toString('utf8'));
      if (result.error === 'ANALYTICS_RANGE_TOO_LARGE') {
        return send(422, { error: 'Too many claims for this view. Choose a shorter date range.' });
      }
      if (result.clientId !== subject.clientId) throw new Error('Unexpected analytics response');
      return send(200, { totals: result.totals, options: result.options, rankings: result.rankings });
    }
    if (path === '/api/pricing/lookup' && method === 'GET') {
      const codes = parseProcedureCodes(event.queryStringParameters?.codes);
      if (!codes) return send(400, { error: 'Enter up to 20 valid five-character CPT or HCPCS codes.' });
      if (!pricingSearch) return send(503, { error: 'Pricing lookup is unavailable.' });
      return send(200, await pricingSearch(codes));
    }
    if (path === '/api/pricing/map' && method === 'GET') {
      const { code, state } = event.queryStringParameters ?? {};
      const codes = parseProcedureCodes(code);
      if (!codes || codes.length !== 1 || (state !== undefined && !isStateId(state))) {
        return send(400, { error: 'Enter one valid CPT or HCPCS code and an optional state.' });
      }
      if (!priceMap) return send(503, { error: 'Geographic pricing is unavailable.' });
      return send(200, await priceMap(codes[0], state));
    }
    const match = /^\/api\/claims-engine\/organizations\/([a-f0-9]{24})\/submissions(?:\/([a-f0-9]{64})(?:\/artifacts\/([a-z0-9]+))?)?$/.exec(path);
    if (method === 'GET' && match && !match[2]) {
      const response = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        set(key, value) { headers[key.toLowerCase()] = value; },
        json(value) { return send(this.statusCode, value); },
      };
      return list({ params: { organizationId: match[1] }, query: event.queryStringParameters ?? {},
        user: user(subject) }, response);
    }
    if (match) {
      const { statusCode, body } = await intake(subject, match[1], method, match[2], match[3], event);
      return send(statusCode, body);
    }
    return send(404, { error: 'Endpoint unavailable in the staging preview.' });
  } catch (error) {
    if (error instanceof InvalidContract) return send(400, { error: error.message });
    console.error('Fiducia360 staging request failed', { name: error.name });
    return send(502, { error: 'The staging service could not complete this request.' });
  }
};
