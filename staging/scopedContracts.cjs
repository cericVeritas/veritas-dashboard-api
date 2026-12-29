const { STSClient, AssumeRoleCommand } = require('@aws-sdk/client-sts');
const { CLIENT_ID } = require('./membership.cjs');
const { dynamoContracts } = require('./dynamoContracts.cjs');

const roleArn = /^arn:aws:iam::788082721267:role\/[A-Za-z0-9_+=,.@/-]+$/;

function createScopedContracts(table, history, raw, { sts = new STSClient({ maxAttempts: 2 }), createRegistry = dynamoContracts } = {}) {
  const bindings = JSON.parse(raw);
  if (!bindings || Array.isArray(bindings) || typeof bindings !== 'object' || !Object.keys(bindings).length) {
    throw new Error('Contract Portal role bindings must be provided.');
  }
  const clients = new Map();
  const usedRoles = new Set();
  for (const [clientId, roles] of Object.entries(bindings)) {
    if (!CLIENT_ID.test(clientId) || !roles || Object.keys(roles).length !== 2 ||
        typeof roles.read !== 'string' || typeof roles.write !== 'string' ||
        !roleArn.test(roles.read) || !roleArn.test(roles.write) ||
        roles.read === roles.write || usedRoles.has(roles.read) || usedRoles.has(roles.write)) {
      throw new Error('Invalid Contract Portal role bindings.');
    }
    usedRoles.add(roles.read);
    usedRoles.add(roles.write);
    const stores = new Map();
    for (const [access, arn] of Object.entries(roles)) {
      stores.set(access, createRegistry(table, history, {
        async credentials() {
          const response = await sts.send(new AssumeRoleCommand({
            RoleArn: arn, RoleSessionName: 'fiducia-contract-' + access, DurationSeconds: 900,
          }), { abortSignal: AbortSignal.timeout(4000) });
          const result = response.Credentials;
          if (!result?.AccessKeyId || !result.SecretAccessKey || !result.SessionToken ||
              !(result.Expiration instanceof Date) || !(result.Expiration > new Date())) {
            throw new Error('Scoped Contract Portal credentials unavailable.');
          }
          return {
            accessKeyId: result.AccessKeyId, secretAccessKey: result.SecretAccessKey,
            sessionToken: result.SessionToken, expiration: result.Expiration,
          };
        },
      }));
    }
    clients.set(clientId, stores);
  }
  return (clientId, access) => clients.get(clientId)?.get(access) ?? null;
}

module.exports = { createScopedContracts };
