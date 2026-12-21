const { organizationClientMap } = require('./membership.cjs');
const { isMongoFixture, mongoAccountMembershipDirectory } = require('./mongoAccountMembership.cjs');
const { verifySessionLogin } = require('./expressSessions.cjs');

const databaseName = 'fiducia360_staging_membership';

function connectionSettings({ username, password, database }, endpoint) {
  if (typeof username !== 'string' || username !== 'fiducia360_staging_membership_reader' ||
      typeof password !== 'string' || password.length < 32 || database !== databaseName ||
      !/^fiducia360-pre-release-pilot\.cluster-[a-z0-9]+\.us-east-1\.docdb\.amazonaws\.com$/.test(endpoint ?? '')) {
    throw new Error('Invalid staging MongoDB connection settings.');
  }
  const options = 'tls=true&tlsCAFile=/var/task/global-bundle.pem&replicaSet=rs0&retryWrites=false&authSource=admin';
  return {
    database,
    uri: `mongodb://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${endpoint}:27017/?${options}`,
  };
}

function createHandler(directory, acceptsIdentity = isMongoFixture) {
  return async ({ action, identifier, subjectId, password, accountId } = {}) => {
    if (action === 'team') return { records: await directory.listMembers(accountId) };
    if (!acceptsIdentity(identifier)) return { record: null };
    if (action === 'lookup' && typeof subjectId === 'string') {
      const profile = await directory.getUser(identifier, { subjectId });
      if (!profile) return { record: null };
      const { passwordHash, ...record } = profile;
      return { record };
    }
    if (action !== 'login' || typeof password !== 'string' || !password || Buffer.byteLength(password) > 72) {
      return { record: null };
    }
    const profile = await directory.getUser(identifier, { withPassword: true });
    const verified = await verifySessionLogin(profile, password);
    if (!verified) return { record: null };
    const { passwordHash, ...record } = verified;
    return { record };
  };
}

let handler;
exports.handler = async event => {
  try {
    handler ??= createHandler(mongoAccountMembershipDirectory({
      accountClients: organizationClientMap(process.env.STAGING_MONGO_ACCOUNT_CLIENTS),
      async loadConnection() {
        const secret = process.env.STAGING_MONGO_READER_SECRET;
        if (!/^arn:aws:secretsmanager:us-east-1:[0-9]{12}:secret:fiducia360-preview-staging\/mongo-membership-reader-[a-zA-Z0-9]+$/.test(secret ?? '')) {
          throw new Error('The staging MongoDB reader secret is required.');
        }
        const { GetSecretValueCommand, SecretsManagerClient } = require('@aws-sdk/client-secrets-manager');
        const response = await new SecretsManagerClient().send(new GetSecretValueCommand({ SecretId: secret }),
          { abortSignal: AbortSignal.timeout(4000) });
        return connectionSettings(JSON.parse(response.SecretString), process.env.STAGING_MONGO_ENDPOINT);
      },
    }));
    return await handler(event);
  } catch {
    // Never emit connection settings, credentials, account grants, or the invocation payload.
    console.error('Fiducia360 staging MongoDB membership request failed');
    throw new Error('Staging membership query unavailable.');
  }
};

exports.connectionSettings = connectionSettings;
exports.createHandler = createHandler;
exports.databaseName = databaseName;
