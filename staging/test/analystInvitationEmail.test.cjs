const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const Module = require('node:module');
const { test } = require('node:test');
const { createAnalystInvitationEmail } = require('../analystInvitationEmail.cjs');

const originalLoad = Module._load;
const fakeCommands = Object.fromEntries(
  ['GetItemCommand', 'PutItemCommand', 'QueryCommand', 'ScanCommand', 'TransactWriteItemsCommand']
    .map(name => [name, class { constructor(input) { this.input = input; this.name = name; } }]),
);
let createAccountWorkspace;
try {
  Module._load = function (name, ...args) {
    return name === '@aws-sdk/client-dynamodb' ? fakeCommands : originalLoad.call(this, name, ...args);
  };
  ({ createAccountWorkspace } = require('../accountWorkspace.cjs'));
} finally {
  Module._load = originalLoad;
}

const portalOrigin = 'https://staging.d14ehiegu4hr4c.amplifyapp.com';
const accountA = 'a'.repeat(24);
const accountB = 'b'.repeat(24);
const recipient = 'analyst@example.invalid';
const subject = {
  organizationId: accountA, clientId: 'fixture-a', canWrite: true,
  user: { roles: ['employer-group'], organization: { name: 'TPA A' } },
};
const linkFrom = message => new URL(message.Content.Simple.Body.Text.Data.match(/^Accept your invitation: (https:\/\/\S+)$/m)[1]);

function memoryDirectory() {
  const data = new Map();
  function lookupKey(table, item) {
    return table === 'workspace' ? table + '/' + item.accountId.S + '/' + item.recordKey.S : table + '/' + item.email.S;
  }
  function checkWrite(put) {
    const key = lookupKey(put.TableName, put.Item);
    const previous = data.get(key);
    if (previous?.record.S !== put.ExpressionAttributeValues?.[':before']?.S) {
      const conflict = new Error('The stored invitation changed');
      conflict.name = 'ConditionalCheckFailedException';
      throw conflict;
    }
    return [key, put.Item];
  }
  return {
    data,
    async send({ name, input }) {
      switch (name) {
        case 'GetItemCommand':
          return { Item: data.get(lookupKey(input.TableName, input.Key)) };
        case 'PutItemCommand': {
          const [key, item] = checkWrite(input);
          data.set(key, item);
          return {};
        }
        case 'TransactWriteItemsCommand':
          for (const [key, item] of input.TransactItems.map(({ Put }) => checkWrite(Put))) data.set(key, item);
          return {};
        default:
          throw new Error('Unexpected ' + name);
      }
    },
  };
}

function fixture(send) {
  const directory = memoryDirectory();
  const messages = [];
  const sendInvitation = createAnalystInvitationEmail({
    from: 'invitations@staging-mail.fiducia360.io', portalOrigin,
    send: async message => {
      messages.push(message);
      return send ? send(message) : { MessageId: 'accepted-by-ses' };
    },
  });
  const workspace = createAccountWorkspace({ directory, directoryTable: 'directory', workspaceTable: 'workspace', sendInvitation });
  const request = (path, body, caller) => workspace.handle({
    requestContext: { http: { method: 'POST' } }, rawPath: path, body: JSON.stringify(body),
  }, caller);
  const invite = (email = recipient, accountId = accountA, caller = subject) =>
    request('/api/accounts/' + accountId + '/invitations', { email }, caller);
  const redeem = (url, email = recipient, accountId) => {
    const values = new URLSearchParams(url.hash.slice(1));
    return request('/api/account-invitations/accept', {
      accountId: accountId ?? values.get('account'), token: values.get('token'), email,
      name: 'Synthetic Analyst', password: 'synthetic-password-for-only-this-test',
    });
  };
  return { messages, invite, redeem, directory };
}

test('emails the account-specific single-use link and issues a read-only membership only to the invited address', async () => {
  const { invite, redeem, directory, messages } = fixture();
  const mailed = await invite();
  assert.equal(mailed.statusCode, 201);
  assert.equal(mailed.body.invitation.emailStatus, 'Sent');
  assert.equal(mailed.body.token, undefined);
  assert.equal(mailed.body.simulatorSignupUrl, undefined);
  const message = messages[0];
  assert.deepEqual(message.Destination.ToAddresses, [recipient]);
  assert.match(message.Content.Simple.Body.Text.Data, /join TPA A as an analyst/);
  const url = linkFrom(message);
  assert.equal(url.origin, portalOrigin);
  assert.equal(url.pathname, '/accept-invitation');
  const stored = JSON.parse(directory.data.get('workspace/' + accountA + '/INVITE#' + recipient).record.S);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  assert.equal(stored.tokenHash, createHash('sha256').update(token).digest('hex'));
  assert.equal(stored.token, undefined);
  assert.equal(stored.messageId, 'accepted-by-ses');
  assert.equal((await redeem(url, 'someone-else@example.invalid')).statusCode, 400);
  assert.equal((await redeem(url, recipient, accountB)).statusCode, 400);
  assert.equal((await redeem(url)).statusCode, 200);
  assert.equal((await redeem(url)).statusCode, 400);
  const analyst = JSON.parse(directory.data.get('directory/' + recipient).record.S);
  assert.deepEqual(analyst.memberships.map(membership => [membership.organizationId, membership.clientId, membership.role]),
    [[accountA, 'fixture-a', 'reader']]);
});

test('directory-managed accounts read their roster from the resolver and deny local membership writes', async () => {
  const roster = [{ id: 'pilot-reader', role: 'Analyst' }];
  const workspace = createAccountWorkspace({
    directory: { send() { throw new Error('The local directory should not be queried'); } },
    directoryTable: 'directory',
    workspaceTable: 'workspace',
    managedMembership: {
      owns: () => false,
      ownsAccount: id => id === accountA,
      async listMembers(id) { assert.equal(id, accountA); return roster; },
    },
  });
  const request = (method, rawPath, body) => workspace.handle({
    rawPath, requestContext: { http: { method } }, body: JSON.stringify(body),
  }, subject);
  assert.deepEqual(await request('GET', '/api/accounts/' + accountA + '/team'), {
    statusCode: 200, body: { records: roster, directoryManaged: true },
  });
  assert.equal((await request('POST', '/api/accounts/' + accountA + '/invitations', { email: recipient })).statusCode, 409);
  assert.equal((await request('PUT', '/api/accounts/' + accountA + '/team/' + accountB, { active: false, roles: [] })).statusCode, 409);
  assert.equal((await request('POST', '/api/account-invitations/accept', {
    accountId: accountA, email: recipient, token: 'f'.repeat(64), password: 'synthetic-password',
  })).statusCode, 409);
});

test('managed invitation and role endpoints delegate to the isolated writer without returning signup tokens', async () => {
  const token = 'e'.repeat(64);
  const actor = { ...subject, id: 'c'.repeat(24) };
  const target = 'd'.repeat(24);
  const calls = [];
  const workspace = createAccountWorkspace({
    directory: { send() { throw new Error('Managed writes must not reach DynamoDB'); } },
    directoryTable: 'directory',
    workspaceTable: 'workspace',
    sendInvitation: async input => {
      assert.equal(input.token, token);
      assert.equal(input.accountId, accountA);
      assert.equal(input.role, 'reader');
      return { messageId: 'pilot-email' };
    },
    managedMembership: {
      owns: () => false,
      ownsAccount: id => id === accountA,
      listMembers: async () => [],
      async write(input) {
        assert.equal(input.accountId, accountA);
        if (input.action !== 'accept') assert.equal(input.actorId, actor.id);
        calls.push(input);
        const body = {
          reserve: { token, accountName: 'Pilot A', expiresAt: 123 },
          sent: { invitation: { status: 'Pending', email: recipient } },
          update: { updated: true },
          accept: { accepted: true },
        }[input.action];
        return { statusCode: 200, body };
      },
    },
  });
  const request = (method, rawPath, body, caller = actor) => workspace.handle({
    rawPath, requestContext: { http: { method } }, body: JSON.stringify(body),
  }, caller);
  const invite = id => '/api/accounts/' + id + '/invitations';
  assert.equal((await request('POST', invite(accountB), { email: recipient })).statusCode, 403);
  assert.equal((await request('POST', invite(accountA), { email: recipient }, { ...actor, canWrite: false })).statusCode, 403);
  assert.deepEqual(calls, []);
  assert.equal((await request('GET', '/api/accounts/' + accountA + '/team')).body.teamWriteEnabled, true);
  const sent = await request('POST', invite(accountA), { email: recipient });
  assert.equal(sent.statusCode, 201);
  assert.equal(JSON.stringify(sent).includes(token), false);
  assert.equal(calls.at(-1).messageId, 'pilot-email');
  assert.equal((await request('POST', '/api/account-invitations/accept', {
    accountId: accountA, email: recipient, token, password: 'synthetic-password',
  })).statusCode, 200);
  assert.equal((await request('PUT', '/api/accounts/' + accountA + '/team/' + target, {
    active: true, roles: ['dashboard'],
  })).statusCode, 200);
  assert.deepEqual(calls.at(-1), {
    action: 'update', accountId: accountA, actorId: actor.id, analystId: target, active: true, roles: ['dashboard'],
  });
});

test('denies invites across accounts and for analysts before requesting email delivery', async () => {
  const { invite, messages } = fixture();
  assert.equal((await invite(recipient, accountB)).statusCode, 403);
  assert.equal((await invite(recipient, accountA, { ...subject, canWrite: false })).statusCode, 403);
  assert.equal(messages.length, 0);
});

test('blocks a concurrent send and preserves the first link when a later resend fails', async () => {
  let finishFirst;
  let firstStarted;
  const started = new Promise(resolve => { firstStarted = resolve; });
  const firstAttempt = new Promise(resolve => { finishFirst = resolve; });
  let sends = 0;
  const { invite, redeem, messages, directory } = fixture(async () => {
    sends += 1;
    if (sends === 1) {
      firstStarted();
      return firstAttempt;
    }
    throw new Error('Provider rejected the requested address');
  });
  const first = invite();
  await started;
  assert.equal((await invite()).statusCode, 409);
  finishFirst({ MessageId: 'first' });
  assert.equal((await first).statusCode, 201);
  assert.equal((await invite()).statusCode, 502);
  assert.equal(sends, 2);
  const record = JSON.parse(directory.data.get('workspace/' + accountA + '/INVITE#' + recipient).record.S);
  assert.equal(record.emailStatus, 'Failed');
  assert.equal((await redeem(linkFrom(messages[1]))).statusCode, 400);
  assert.equal((await redeem(linkFrom(messages[0]))).statusCode, 200);
});

test('the analyst can redeem while the mail service is acknowledging delivery', async () => {
  let acknowledge;
  let notify;
  const delivered = new Promise(resolve => { notify = resolve; });
  const receipt = new Promise(resolve => { acknowledge = resolve; });
  const { invite, redeem, messages } = fixture(async () => {
    notify();
    return receipt;
  });
  const sending = invite();
  await delivered;
  const link = linkFrom(messages[0]);
  assert.equal((await redeem(link)).statusCode, 200);
  acknowledge({ MessageId: 'acknowledged' });
  const sent = await sending;
  assert.equal(sent.statusCode, 201);
  assert.equal(sent.body.invitation.status, 'Accepted');
  assert.equal((await redeem(link)).statusCode, 400);
});

test('only the SES simulator can retrieve the exact URL used in its simulated email', async () => {
  const { invite, messages } = fixture();
  const mailed = await invite('success+fiducia360-test@simulator.amazonses.com');
  assert.equal(mailed.statusCode, 201);
  assert.equal(mailed.body.simulatorSignupUrl, linkFrom(messages[0]).toString());
});
