const { resolve } = require('node:path');
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const { MongoClient } = require('mongodb');
const { organizationClientMap } = require('./membership.cjs');
const { mongoAccountMembershipDirectory } = require('./mongoAccountMembership.cjs');
const { createHandler } = require('./stagingMongoMembership.cjs');

const database = 'veritas';
const approvedClients = new Set(['f360-pilot-a', 'f360-pilot-b']);
const cluster = 'docdb-2025-07-17-18-51-07.cluster-cirsyg08y5te.us-east-1.docdb.amazonaws.com';
const secretsEndpoint = 'https://vpce-018e746480afdacdc-y1xfv2s6.secretsmanager.us-east-1.vpce.amazonaws.com';
const readerSecret = 'arn:aws:secretsmanager:us-east-1:788082721267:secret:fiducia360/production/pilot-membership/resolver-oSWAFB';
const readerName = 'fiducia360_production_pilot_membership_resolver';

function productionClientMap(raw) {
  const accountClients = organizationClientMap(raw, { allowEmpty: true });
  if ([...accountClients.values()].some(client => !approvedClients.has(client))) {
    throw new Error('A production account uses an unapproved claims client.');
  }
  return accountClients;
}

const acceptsProductionIdentity = email =>
  typeof email === 'string' && email.length <= 254 && email === email.toLowerCase() &&
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

function productionEnrollment(environment, accountClients) {
  const slots = new Map();
  const staffId = environment.PRODUCTION_ACCOUNT_PROVISIONER_STAFF_ID;
  const configuredSlots = environment.PRODUCTION_ACCOUNT_PROVISIONING_SLOTS;
  if (!staffId && !configuredSlots) return { slots, staffId: null };
  const entries = JSON.parse(configuredSlots ?? 'null');
  if (!/^[a-f0-9]{24}$/.test(staffId ?? '') || !Array.isArray(entries) || !entries.length) {
    throw new Error('Production onboarding requires an approved staff identity and customer slots.');
  }
  for (const { accountId, clientId, email } of entries) {
    if (!accountClients.has(accountId) || accountClients.get(accountId) !== clientId ||
        slots.has(accountId) || !acceptsProductionIdentity(email)) {
      throw new Error('Invalid production onboarding slot.');
    }
    slots.set(accountId, { accountId, clientId, email });
  }
  return { slots, staffId };
}

function createProductionResolver({ accountClients, loadConnection, connect }) {
  return createHandler(mongoAccountMembershipDirectory({
    accountClients,
    loadConnection,
    connect,
    acceptsIdentity: acceptsProductionIdentity,
    includeInactiveReaders: true,
    enforceAccountClient: true,
  }), acceptsProductionIdentity);
}

function productionResolver(environment) {
  if (environment.PILOT_MONGO_ENDPOINT !== cluster ||
      environment.PILOT_MONGO_SECRETS_ENDPOINT !== secretsEndpoint ||
      environment.PILOT_MONGO_READER_SECRET !== readerSecret) {
    throw new Error('Invalid production account directory binding.');
  }
  const manager = new SecretsManagerClient({ region: 'us-east-1', endpoint: secretsEndpoint, maxAttempts: 1 });
  return createProductionResolver({
    accountClients: productionClientMap(environment.PRODUCTION_ACCOUNT_CLIENTS),
    async loadConnection() {
      const current = await manager.send(
        new GetSecretValueCommand({ SecretId: readerSecret, VersionStage: 'AWSCURRENT' }),
        { abortSignal: AbortSignal.timeout(4000) },
      );
      const credentials = JSON.parse(current.SecretString ?? 'null');
      if (current.ARN !== readerSecret || !current.VersionStages?.includes('AWSCURRENT') ||
          credentials?.database !== database || credentials.username !== readerName ||
          typeof credentials.password !== 'string' || !credentials.password) {
        throw new Error('Invalid production account directory credential.');
      }
      return credentials;
    },
    async connect(credentials) {
      const client = new MongoClient('mongodb://' + cluster + ':27017', {
        auth: { username: credentials.username, password: credentials.password },
        authSource: 'admin',
        replicaSet: 'rs0',
        retryWrites: false,
        tls: true,
        tlsCAFile: resolve(__dirname, '../global-bundle.pem'),
        maxPoolSize: 2,
        serverSelectionTimeoutMS: 4000,
        connectTimeoutMS: 3000,
        socketTimeoutMS: 4000,
      });
      try {
        await client.connect();
        return { db: client.db(database) };
      } catch (error) {
        await client.close();
        throw error;
      }
    },
  });
}

let resolver;
exports.handler = async event => {
  try {
    resolver ??= productionResolver(process.env);
    return await resolver(event);
  } catch {
    console.error('Fiducia360 production account directory request failed');
    throw new Error('Account directory unavailable.');
  }
};
exports.productionClientMap = productionClientMap;
exports.acceptsProductionIdentity = acceptsProductionIdentity;
exports.productionEnrollment = productionEnrollment;
exports.createProductionResolver = createProductionResolver;
