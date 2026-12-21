const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const Module = require('node:module');
const { test } = require('node:test');
const bcrypt = require('bcryptjs');

const onboarding = '/api/customer-onboarding';
const accept = '/api/account-invitations/accept';
const staffId = '1'.repeat(24);
const password = randomBytes(18).toString('hex');
const signingKey = randomBytes(32).toString('hex');
const clientSubmissions = new Map([['onboarding-a', 'a'.repeat(64)], ['onboarding-b', 'b'.repeat(64)]]);

function isolatedServices() {
  const items = new Map();
  const messages = [];
  let rejectNextEmail = false;
  const contracts = new Map();
  const key = (table, entry) => table === 'users'
    ? [table, entry.email.S].join('/') : [table, entry.accountId.S, entry.recordKey.S].join('/');
  const command = name => class { constructor(input) { this.name = name; this.input = input; } };
  const check = put => {
    const id = key(put.TableName, put.Item);
    if (items.get(id)?.record.S !== put.ExpressionAttributeValues?.[':before']?.S) {
      throw Object.assign(new Error('Conditional write failed'), { name: 'ConditionalCheckFailedException' });
    }
    return [id, put.Item];
  };
  class Dynamo {
    async send({ name, input }) {
      if (name === 'GetItemCommand') return { Item: items.get(key(input.TableName, input.Key)) };
      if (name === 'PutItemCommand') items.set(...check(input));
      if (name === 'TransactWriteItemsCommand') {
        const writes = input.TransactItems.map(({ Put }) => check(Put));
        writes.forEach(write => items.set(...write));
      }
      if (name === 'QueryCommand') {
        const params = input.ExpressionAttributeValues;
        const prefix = ['workspace', params[':account'].S, params[':prefix'].S].join('/');
        return { Items: [...items].filter(([id]) => id.startsWith(prefix)).map(([, item]) => item) };
      }
      if (name === 'ScanCommand') return { Items: [...items].filter(([id]) => id.startsWith('users/')).map(([, item]) => item) };
      return {};
    }
  }
  const replacements = {
    '@aws-sdk/client-dynamodb': { DynamoDBClient: Dynamo, ...Object.fromEntries(
      ['GetItemCommand', 'PutItemCommand', 'QueryCommand', 'ScanCommand', 'TransactWriteItemsCommand']
        .map(name => [name, command(name)]),
    ) },
    '@aws-sdk/client-lambda': {
      LambdaClient: class {
        async send({ input }) {
          const { clientId } = JSON.parse(input.Payload.toString());
          return { Payload: Buffer.from(JSON.stringify({
            items: [{ submissionId: clientSubmissions.get(clientId), clientId }],
          })) };
        }
      },
      InvokeCommand: command('InvokeCommand'),
    },
    '@aws-sdk/client-secrets-manager': {
      SecretsManagerClient: class {
        async send() { return { SecretString: JSON.stringify({ key: signingKey }) }; }
      },
      GetSecretValueCommand: command('GetSecretValueCommand'),
    },
    '@aws-sdk/client-sesv2': {
      SESv2Client: class {
        async send({ input }) {
          if (rejectNextEmail) {
            rejectNextEmail = false;
            throw new Error('Synthetic email rejection');
          }
          messages.push(input);
          return { MessageId: randomUUID() };
        }
      },
      SendEmailCommand: command('SendEmailCommand'),
    },
    './claimsStorage.cjs': { claimsStorage: () => {
      const owners = new Map([...clientSubmissions].map(([client, submission]) => [submission, client]));
      return {
        summary: async id => ({ clientId: { S: owners.get(id) } }),
        job: async id => ({ client: owners.get(id), outputStem: 'synthetic-' + id }),
        published: async () => true,
        download: async key => 'https://artifacts.example.invalid/' + key,
      };
    } },
    './dynamoContracts.cjs': { dynamoContracts: () => ({
      async search(clientId) { return contracts.get(clientId) ?? []; },
      async create(clientId, input) {
        contracts.set(clientId, [...(contracts.get(clientId) ?? []), { name: input.name }]);
        return { statusCode: 201, body: { created: true } };
      },
    }) },
  };
  items.set('users/staff@example.invalid', {
    email: { S: 'staff@example.invalid' },
    record: { S: JSON.stringify({ id: staffId, name: 'Fiducia360 Staff', active: true, passwordHash: bcrypt.hashSync(password, 4) }) },
  });
  function signup(email) {
    const message = messages.find(mail => mail.Destination.ToAddresses[0] === email);
    assert.ok(message, 'a signup email was generated for the invited recipient');
    const text = message.Content.Simple.Body.Text.Data;
    const uri = new URL(text.match(/^Accept your invitation: (\S+)$/m)[1]);
    assert.equal(uri.pathname, '/accept-invitation');
    const params = new URLSearchParams(uri.hash.slice(1));
    return { accountId: params.get('account'), token: params.get('token'), email, password };
  }
  return { replacements, messages, signup, rejectEmail: () => { rejectNextEmail = true; } };
}

test('staff onboards two customers, each with an isolated admin and read-only analyst', async t => {
  const { replacements, messages, signup, rejectEmail } = isolatedServices();
  const config = {
    FIDUCIA360_MEMBERSHIP_SOURCE: 'synthetic', FIDUCIA360_SESSION_ENVIRONMENT: 'pre-release',
    CLAIMS_INTAKE_DISABLED: 'true', SESSION_DIRECTORY_TABLE: 'users', ACCOUNT_WORKSPACE_TABLE: 'workspace',
    SESSION_SIGNING_SECRET: 'isolated-key', CUSTOMER_ONBOARDING_STAFF_IDS: staffId,
    CUSTOMER_ONBOARDING_CLIENT_IDS: 'onboarding-a,onboarding-b', INVITATION_MAIL_FROM: 'onboarding@example.invalid',
    INVITATION_PORTAL_ORIGIN: 'https://portal.example.invalid', SUBMISSION_LIST_ARN: 'isolated-submissions',
    CONTRACT_TABLE: 'isolated-contracts', CONTRACT_HISTORY_TABLE: 'isolated-contract-history',
  };
  for (const [name, value] of Object.entries(config)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => previous === undefined ? delete process.env[name] : process.env[name] = previous);
  }
  const load = Module._load;
  const hook = t.mock.method(Module, '_load', function (name, ...args) {
    return Object.hasOwn(replacements, name) ? replacements[name] : load.call(this, name, ...args);
  });
  let handler;
  try {
    ({ handler } = require('../handler.cjs'));
  } finally {
    hook.mock.restore();
  }
  async function request(method, path, token, body) {
    const response = await handler({
      version: '2.0', rawPath: path, rawQueryString: '',
      requestContext: { http: { method, path, sourceIp: '127.0.0.1' } },
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, {});
    return { status: response.statusCode, data: JSON.parse(response.body) };
  }
  async function login(email, org) {
    const signedIn = await request('POST', '/api/login', null, { email, password, org });
    assert.equal(signedIn.status, 200);
    return signedIn.data;
  }
  const staff = await login('staff@example.invalid');
  assert.equal(staff.user.organization, null);
  assert.equal(staff.user.permissions.onboardCustomers, true);
  const verifiedStaff = await request('POST', '/api/verifyToken', staff.token);
  assert.equal(verifiedStaff.data.user.permissions.onboardCustomers, true);
  assert.equal((await request('GET', onboarding)).status, 401);
  assert.deepEqual((await request('GET', onboarding, staff.token)).data.availableClients, ['onboarding-a', 'onboarding-b']);
  const customers = [
    { name: 'Harbor Benefits TPA', email: 'harbor-admin@example.invalid', clientId: 'onboarding-a' },
    { name: 'Cedar Claims TPA', email: 'cedar-admin@example.invalid', clientId: 'onboarding-b' },
  ];
  rejectEmail();
  assert.equal((await request('POST', onboarding, staff.token, customers[0])).status, 502);
  const interrupted = (await request('GET', onboarding, staff.token)).data.accounts[0];
  assert.equal(interrupted.invitation.emailStatus, 'Failed');

  const provisioned = [];
  for (const customer of customers) {
    const { status, data } = await request('POST', onboarding, staff.token, customer);
    assert.equal(status, customer.clientId === interrupted.clientId ? 200 : 201);
    assert.equal(data.invitation.emailStatus, 'Sent');
    assert.equal(data.token, undefined);
    assert.match(messages.at(-1).Content.Simple.Subject.Data, /administrator/);
    assert.equal(data.account.clientId, customer.clientId);
    provisioned.push(data.account.accountId);
  }
  const [a, b] = provisioned;
  assert.equal(a, interrupted.accountId);
  assert.notEqual(a, b);
  assert.equal((await request('POST', onboarding, staff.token, { ...customers[0], name: 'Other TPA' })).status, 409);
  assert.equal((await request('POST', onboarding, staff.token, { ...customers[0], clientId: 'unapproved' })).status, 400);
  for (const [index, customer] of customers.entries()) {
    const account = provisioned[index];
    const other = provisioned[1 - index];
    const administrator = signup(customer.email);
    assert.equal((await request('POST', accept, null, { ...administrator, accountId: other, name: 'Wrong account' })).status, 400);
    assert.equal((await request('POST', accept, null, { ...administrator, email: 'wrong@example.invalid', name: 'Wrong email' })).status, 400);
    assert.equal((await request('POST', accept, null, { ...administrator, name: customer.name + ' Admin', role: 'reader' })).status, 200);
    assert.equal((await request('POST', accept, null, { ...administrator, name: 'Retry' })).status, 400);
    const admin = await login(customer.email);
    assert.equal(admin.user.username, customer.name + ' Admin');
    assert.deepEqual(admin.user.accountId, [account]);
    assert.equal(admin.user.permissions.manageAccount, true);
    assert.equal(admin.user.permissions.onboardCustomers, undefined);
    assert.equal(admin.user.permissions.submitClaims, false);
    assert.equal(admin.user.roles.includes('settings'), true);
    assert.equal((await request('GET', onboarding, admin.token)).status, 403);
    assert.equal((await request('POST', onboarding, admin.token, customer)).status, 403);
    assert.equal((await request('POST', '/api/session/account', admin.token, { accountId: other })).status, 403);
    const groups = '/api/accounts/' + account + '/groups';
    const otherGroups = '/api/accounts/' + other + '/groups';
    assert.equal((await request('POST', groups, admin.token, { name: customer.name + ' Employer', lives: 10 })).status, 201);
    assert.equal((await request('GET', otherGroups, admin.token)).status, 403);
    assert.equal((await request('POST', '/api/contracts', admin.token, { name: customer.name + ' Contract' })).status, 201);

    const analystEmail = customer.clientId + '-analyst@example.invalid';
    const analystInvites = '/api/accounts/' + account + '/invitations';
    assert.equal((await request('POST', analystInvites, admin.token, { email: analystEmail, role: 'operator' })).status, 201);
    assert.match(messages.at(-1).Content.Simple.Subject.Data, /analyst/);
    assert.equal((await request('POST', accept, null, { ...signup(analystEmail), name: customer.name + ' Analyst', role: 'operator' })).status, 200);
    const analyst = await login(analystEmail);
    assert.deepEqual(analyst.user.accountId, [account]);
    assert.deepEqual(analyst.user.roles, ['dashboard', 'audit-and-reprice', 'analytics', 'contract-portal', 'employer-group']);
    assert.equal(analyst.user.permissions.manageAccount, false);
    assert.equal(analyst.user.permissions.manageContracts, false);
    assert.equal(analyst.user.permissions.onboardCustomers, undefined);
    assert.equal((await request('GET', onboarding, analyst.token)).status, 403);
    assert.equal((await request('GET', groups, analyst.token)).data.records[0].lives, 10);
    assert.equal((await request('POST', groups, analyst.token, { name: 'Disallowed', lives: 10 })).status, 403);
    assert.equal((await request('POST', analystInvites, analyst.token, { email: 'disallowed@example.invalid' })).status, 403);
    assert.equal((await request('POST', '/api/contracts', analyst.token, { name: 'Disallowed' })).status, 403);
    assert.deepEqual((await request('GET', '/api/contracts', analyst.token)).data.records, [{ name: customer.name + ' Contract' }]);
    const submissions = id => '/api/claims-engine/organizations/' + id + '/submissions';
    const own = await request('GET', submissions(account), analyst.token);
    assert.equal(own.status, 200);
    assert.deepEqual(own.data.items.map(item => item.clientId), [customer.clientId]);
    assert.equal((await request('GET', submissions(other), analyst.token)).status, 403);
    const artifact = (organization, submission) => submissions(organization) + '/' + submission + '/artifacts/837';
    const file = await request('GET', artifact(account, clientSubmissions.get(customer.clientId)), analyst.token);
    assert.equal(file.status, 200);
    assert.ok(file.data.url.startsWith('https://artifacts.example.invalid/outbound/' + customer.clientId + '/'));
    const foreignSubmission = clientSubmissions.get(customers[1 - index].clientId);
    assert.equal((await request('GET', artifact(other, foreignSubmission), analyst.token)).status, 403);
    assert.equal((await request('GET', artifact(account, foreignSubmission), analyst.token)).status, 404);
    assert.equal((await request('POST', '/api/login', null, { email: analystEmail, password, org: other })).status, 401);
  }
  const { data: completed } = await request('GET', onboarding, staff.token);
  assert.deepEqual(completed.availableClients, []);
  assert.equal(completed.accounts.length, 2);
  assert.ok(completed.accounts.every(account => account.invitation.status === 'Accepted'));
  assert.equal((await request('POST', onboarding, staff.token, customers[0])).status, 409);
  assert.equal(messages.length, 4);
});
