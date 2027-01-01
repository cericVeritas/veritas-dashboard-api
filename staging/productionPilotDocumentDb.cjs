const { readFileSync } = require('node:fs');
const { connect, createSecureContext } = require('node:tls');
const { MongoClient, ObjectId } = require('mongodb');

const database = 'veritas';
const cluster = 'docdb-2025-07-17-18-51-07.cluster-cirsyg08y5te.us-east-1.docdb.amazonaws.com';
const secretsEndpoint = 'https://vpce-018e746480afdacdc-y1xfv2s6.secretsmanager.us-east-1.vpce.amazonaws.com';
const secretPrefix = 'arn:aws:secretsmanager:us-east-1:788082721267:secret:fiducia360/production/pilot-membership/';
const caPath = '/var/task/global-bundle.pem';
const profiles = {
  resolver: {
    variable: 'PILOT_MONGO_READER_SECRET',
    secret: secretPrefix + 'resolver-oSWAFB',
    username: 'fiducia360_production_pilot_membership_resolver',
    allowed: ['accounts', 'users'],
    denied: ['analystInvitations'],
  },
  writer: {
    variable: 'PILOT_MONGO_WRITER_SECRET',
    secret: secretPrefix + 'writer-ZZX9XG',
    username: 'fiducia360_production_pilot_membership_writer',
    allowed: ['accounts', 'users', 'analystInvitations'],
    denied: ['fiducia360PilotAuthenticationCheck'],
  },
  provisioner: {
    variable: 'PILOT_MONGO_PROVISIONER_SECRET',
    secret: secretPrefix + 'provisioner-vdb5nM',
    username: 'fiducia360_production_pilot_account_provisioner',
    allowed: ['accounts'],
    denied: ['users', 'analystInvitations'],
  },
};

const trustErrors = new Set([
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT',
]);
const tlsOptions = ca => ({ ca, minVersion: 'TLSv1.2', rejectUnauthorized: true });
const fixtureId = new ObjectId('000000000000000000f36026');

function handshake(ca) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: cluster, port: 27017, servername: cluster, ...tlsOptions(ca) });
    socket.setTimeout(3000, () => socket.destroy(new Error('TLS connection timed out.')));
    socket.once('error', reject);
    socket.once('secureConnect', () => {
      const protocol = socket.getProtocol();
      const authorized = socket.authorized;
      socket.destroy();
      if (!authorized || !['TLSv1.2', 'TLSv1.3'].includes(protocol)) return reject(new Error('Invalid TLS session.'));
      resolve(protocol);
    });
  });
}

async function verifyTls() {
  const ca = readFileSync(caPath);
  const protocol = await handshake(ca);
  try {
    await handshake([]);
    throw new Error('TLS accepted a connection without a trusted CA.');
  } catch (error) {
    if (!trustErrors.has(error.code)) throw error;
  }
  return protocol;
}

let secretsClient;
async function readCurrentSecret(secret) {
  const { GetSecretValueCommand, SecretsManagerClient } = require('@aws-sdk/client-secrets-manager');
  secretsClient ??= new SecretsManagerClient({ region: 'us-east-1', endpoint: secretsEndpoint, maxAttempts: 1 });
  return secretsClient.send(new GetSecretValueCommand({ SecretId: secret, VersionStage: 'AWSCURRENT' }),
    { abortSignal: AbortSignal.timeout(3000) });
}

function createMongoClient(credentials, ca = readFileSync(caPath)) {
  return new MongoClient('mongodb://' + cluster + ':27017', {
    auth: { username: credentials.username, password: credentials.password },
    authSource: 'admin',
    replicaSet: 'rs0',
    retryWrites: false,
    tls: true,
    secureContext: createSecureContext(tlsOptions(ca)),
    serverSelectionTimeoutMS: 4000,
    connectTimeoutMS: 3000,
    socketTimeoutMS: 4000,
    maxPoolSize: 2,
  });
}

async function mustReject(operation, isExpected) {
  try {
    await operation();
  } catch (error) {
    if (isExpected(error)) return;
    throw error;
  }
  throw new Error('Expected access denial.');
}

function verifyBinding(profile, environment) {
  if (environment[profile.variable] !== profile.secret ||
      environment.PILOT_MONGO_ENDPOINT !== cluster || environment.PILOT_MONGO_SECRETS_ENDPOINT !== secretsEndpoint) {
    throw new Error('Invalid production pilot binding.');
  }
}

function createVerificationHandler(binding, {
  environment = process.env, checkTls = verifyTls, readSecret = readCurrentSecret, mongoClient = createMongoClient,
} = {}) {
  const profile = profiles[binding];
  return async event => {
    if (event?.action !== 'verifyDocumentDb' || Object.keys(event).length !== 1) {
      return { statusCode: 400, error: 'An exact verifyDocumentDb request is required.' };
    }
    let phase = 'configuration';
    let client;
    try {
      verifyBinding(profile, environment);
      phase = 'tls';
      const tlsProtocol = await checkTls();
      phase = 'secret-access';
      const secret = await readSecret(profile.secret);
      const credentials = JSON.parse(secret.SecretString);
      if (secret.ARN !== profile.secret || !secret.VersionStages?.includes('AWSCURRENT') ||
          typeof secret.VersionId !== 'string' || credentials.username !== profile.username ||
          credentials.database !== database || typeof credentials.password !== 'string' || !credentials.password) {
        throw new Error('Secret does not match the approved DocumentDB principal.');
      }
      await Promise.all(Object.values(profiles).filter(other => other !== profile).map(other =>
        mustReject(() => readSecret(other.secret), error => error.name === 'AccessDeniedException')));
      phase = 'documentdb-authentication';
      client = mongoClient(credentials);
      await client.connect();
      const db = client.db(database);
      const find = collection => db.collection(collection).findOne({ _id: fixtureId },
        { projection: { _id: 1 }, maxTimeMS: 2500 });

      phase = 'collection-grants';
      await Promise.all(profile.allowed.map(find));
      await Promise.all(profile.denied.map(collection => mustReject(() => find(collection),
        error => error.code === 13 || error.codeName === 'Unauthorized')));
      return {
        statusCode: 200, tlsProtocol, untrustedCaRejected: true, versionId: secret.VersionId,
        otherSecretsDenied: true, databaseAuthenticated: true, readsAllowed: profile.allowed, readsDenied: profile.denied,
      };
    } catch {
      return { statusCode: 503, phase, error: 'Pilot verification failed.' };
    } finally {
      await client?.close().catch(() => {});
    }
  };
}

exports.resolver = createVerificationHandler('resolver');
exports.writer = createVerificationHandler('writer');
exports.provisioner = createVerificationHandler('provisioner');
exports.createVerificationHandler = createVerificationHandler;
exports.createMongoClient = createMongoClient;

function productionConnection(profile) {
  let connection;
  return async () => {
    connection ??= (async () => {
      verifyBinding(profile, process.env);
      const secret = await readCurrentSecret(profile.secret);
      const credentials = JSON.parse(secret.SecretString ?? 'null');
      if (secret.ARN !== profile.secret || !secret.VersionStages?.includes('AWSCURRENT') ||
          credentials?.username !== profile.username || credentials.database !== database ||
          typeof credentials.password !== 'string' || !credentials.password) {
        throw new Error('Invalid production DocumentDB membership credential.');
      }
      const client = createMongoClient(credentials);
      try {
        await client.connect();
        return { client, db: client.db(database) };
      } catch (error) {
        await client.close();
        throw error;
      }
    })().catch(error => {
      connection = undefined;
      throw error;
    });
    return connection;
  };
}

const writerConnection = productionConnection(profiles.writer);
const provisionerConnection = productionConnection(profiles.provisioner);

exports.signup = async event => {
  const { createPublicSignupDirectory } = require('./publicSignup.cjs');
  const signup = createPublicSignupDirectory({ getUsers: async () => (await writerConnection()).db.collection('users') });
  try {
    if (event?.action === 'register') return await signup.register(event.input);
    if (event?.action === 'verify') return await signup.verify(event.input);
    return { status: 400 };
  } catch {
    console.error('Fiducia360 public signup persistence failed');
    return { status: 503 };
  }
};

let accountWriter;
exports.accountWriter = async event => {
  try {
    if (!accountWriter) {
      const { acceptsProductionIdentity, productionClientMap, productionEnrollment } = require('./productionAccountMembership.cjs');
      const { pilotMembershipWrites } = require('./pilotMembershipWrites.cjs');
      const accountClients = productionClientMap(process.env.PRODUCTION_ACCOUNT_CLIENTS);
      accountWriter = pilotMembershipWrites({
        accountClients, ...productionEnrollment(process.env, accountClients),
        acceptsIdentity: acceptsProductionIdentity, canInviteAnalyst: acceptsProductionIdentity,
        enforceAccountClient: true, loadConnection: writerConnection, connect: async connection => connection,
      });
    }
    return await accountWriter(event);
  } catch {
    console.error('Fiducia360 production account membership update failed');
    return { statusCode: 503, body: { error: 'Account membership update unavailable.' } };
  }
};

let accountProvisioner;
exports.accountProvisioner = async event => {
  try {
    if (!accountProvisioner) {
      const { productionClientMap, productionEnrollment } = require('./productionAccountMembership.cjs');
      const { pilotAccountProvisioner } = require('./pilotAccountProvisioner.cjs');
      const accountClients = productionClientMap(process.env.PRODUCTION_ACCOUNT_CLIENTS);
      accountProvisioner = pilotAccountProvisioner({
        ...productionEnrollment(process.env, accountClients),
        loadConnection: provisionerConnection, connect: async connection => connection,
      });
    }
    return await accountProvisioner(event);
  } catch {
    console.error('Fiducia360 production account provisioning failed');
    return { statusCode: 503, body: { error: 'Account provisioning unavailable.' } };
  }
};
