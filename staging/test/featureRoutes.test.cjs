const assert = require('node:assert/strict');
const Module = require('node:module');
const { test } = require('node:test');

test('claims endpoints independently enforce page roles and organization scope', async t => {
  const organizationId = 'a'.repeat(24);
  const clientId = 'fixture-client';
  const subject = { id: 'b'.repeat(24), organizationId, clientId, canWrite: false, user: { id: 'b'.repeat(24), roles: ['dashboard'] } };
  const resourceCalls = [];
  const totals = { claims: 1, billedCents: 10000, savingsCents: 7000 };
  class StubCommand {
    constructor(input) { this.input = input; }
  }
  class StubClient {
    async send(request) {
      if (request.input.SecretId !== undefined) return { SecretString: JSON.stringify({ key: 'k'.repeat(32) }) };
      const data = JSON.parse(request.input.Payload.toString());
      resourceCalls.push(data);
      return { Payload: Buffer.from(JSON.stringify(data.memberKey
        ? { clientId, totals, options: { groups: ['internal-test-group'] }, rankings: { codes: ['internal-test-code'] } }
        : { items: [{ clientId, submissionId: '1'.repeat(64) }] })) };
    }
  }
  const replacements = {
    '@aws-sdk/client-dynamodb': { DynamoDBClient: StubClient },
    '@aws-sdk/client-lambda': { LambdaClient: StubClient, InvokeCommand: StubCommand },
    '@aws-sdk/client-secrets-manager': { SecretsManagerClient: StubClient, GetSecretValueCommand: StubCommand },
    './claimsStorage.cjs': { claimsStorage: () => ({}) },
    './expressSessions.cjs': { createExpressSessions: () => ({ authenticate: async () => subject }) },
  };
  const original = Module._load;
  const hook = t.mock.method(Module, '_load', function (name, ...rest) {
    return Object.hasOwn(replacements, name) ? replacements[name] : original.call(this, name, ...rest);
  });
  const previous = Object.fromEntries(['SESSION_DIRECTORY_TABLE', 'CLAIMS_ANALYTICS_ARN', 'SESSION_SIGNING_SECRET']
    .map(key => [key, process.env[key]]));
  process.env.SESSION_DIRECTORY_TABLE = 'synthetic-directory';
  process.env.CLAIMS_ANALYTICS_ARN = 'synthetic-analytics';
  process.env.SESSION_SIGNING_SECRET = 'synthetic-signing-key';
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let handler;
  try {
    ({ handler } = require('../handler.cjs'));
  } finally {
    hook.mock.restore();
  }
  const send = async (method, rawPath, queryStringParameters) => {
    const result = await handler({ rawPath, queryStringParameters, requestContext: { http: { method } } });
    return { status: result.statusCode, body: JSON.parse(result.body) };
  };
  const get = (path, query) => send('GET', path, query);
  const submissions = `/api/claims-engine/organizations/${organizationId}/submissions`;
  const dates = { start: '2026-12-17', end: '2026-12-18', codeType: 'ALL' };

  assert.deepEqual(await get('/api/claims-engine/dashboard/totals', { ...dates, group: 'hidden-group' }), {
    status: 200, body: { totals },
  });
  assert.equal(resourceCalls[0].filters.group, undefined);
  assert.equal((await get('/api/claims-engine/analytics', dates)).status, 403);
  assert.equal((await get(submissions)).status, 200);
  assert.equal((await get(`${submissions}/${'1'.repeat(64)}/artifacts/837`)).status, 403);
  assert.equal((await get('/api/contracts')).status, 403);
  assert.equal((await get('/api/pricing/map', { code: '99213' })).status, 403);

  subject.user.roles = ['analytics'];
  assert.equal((await get('/api/claims-engine/analytics', dates)).status, 200);
  assert.equal((await get('/api/claims-engine/dashboard/totals', dates)).status, 403);
  subject.user.roles = ['dashboard', 'analytics', 'contract-portal'];
  subject.organizationId = null;
  subject.clientId = null;
  assert.equal((await get('/api/claims-engine/dashboard/totals', dates)).status, 403);
  assert.equal((await get('/api/claims-engine/analytics', dates)).status, 403);
  assert.equal((await get(submissions)).status, 403);
  assert.equal((await get('/api/contracts')).status, 403);
  const contract = '/api/contracts/1f360001-c001-4000-8000-000000000001';
  assert.equal((await get(contract)).status, 403);
  assert.equal((await get(contract + '/history')).status, 403);
  assert.equal((await send('POST', '/api/contracts')).status, 403);
  assert.equal((await send('PUT', contract)).status, 403);
  assert.equal((await send('POST', contract + '/deactivate')).status, 403);
  assert.equal(resourceCalls.length, 3);
});
