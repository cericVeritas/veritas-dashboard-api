const { organizationClientMap } = require('./membership.cjs');
const { mongoAccountMembershipDirectory } = require('./mongoAccountMembership.cjs');
const { createHandler } = require('./stagingMongoMembership.cjs');

const databaseName = 'fiducia360_pilot_accounts';
const readerName = 'fiducia360_pilot_accounts_reader';
const writerName = 'fiducia360_pilot_accounts_writer';
const pilotInboxEmails = ['harbor-admin', 'harbor-analyst', 'cedar-admin', 'cedar-analyst']
  .map(localPart => localPart + '@pilot-inbox.staging-mail.fiducia360.io');
const pilotAnalystEmails = [
  'harbor-membership-analyst', 'cedar-membership-analyst',
  'harbor-chrome-analyst', 'cedar-chrome-analyst',
]
  .map(localPart => localPart + '@pilot-inbox.staging-mail.fiducia360.io');
const switcherEmail = 'mongo-switcher@account-pilot.fiducia360.invalid';
const isPilotAccountEmail = email => email === switcherEmail ||
  pilotInboxEmails.includes(email) || pilotAnalystEmails.includes(email);

function pilotAccountClients(raw) {
  const mapping = organizationClientMap(raw);
  const clients = [...mapping.values()];
  if (clients.length !== 2 || !['harbor', 'cedar'].every(pilot =>
    clients.some(client => new RegExp('^onboard-' + pilot + '-inbox-[a-z0-9]{6,20}$').test(client)))) {
    throw new Error('The isolated membership resolver requires separate Harbor and Cedar fixture clients.');
  }
  return mapping;
}

function pilotConnection({ username, password, database }, endpoint, expectedUser = readerName) {
  if (username !== expectedUser || database !== databaseName || typeof password !== 'string' || password.length < 32 ||
      !/^fiducia360-pre-release-pilot\.cluster-[a-z0-9]+\.us-east-1\.docdb\.amazonaws\.com$/.test(endpoint ?? '')) {
    throw new Error('Invalid isolated pilot membership connection settings.');
  }
  const options = 'tls=true&tlsCAFile=/var/task/global-bundle.pem&replicaSet=rs0&retryWrites=false&authSource=admin';
  return {
    database,
    uri: 'mongodb://' + encodeURIComponent(username) + ':' + encodeURIComponent(password) + '@' + endpoint + ':27017/?' + options,
  };
}

let handler;
exports.handler = async event => {
  try {
    handler ??= createHandler(mongoAccountMembershipDirectory({
      accountClients: pilotAccountClients(process.env.PILOT_MONGO_ACCOUNT_CLIENTS),
      acceptsIdentity: isPilotAccountEmail,
      includeInactiveReaders: true,
      async loadConnection() {
        const secret = process.env.PILOT_MONGO_READER_SECRET;
        if (!/^arn:aws:secretsmanager:us-east-1:[0-9]{12}:secret:fiducia360-pre-release-account-membership\/reader-[A-Za-z0-9]+$/.test(secret ?? '')) {
          throw new Error('The isolated membership reader secret is required.');
        }
        const { GetSecretValueCommand, SecretsManagerClient } = require('@aws-sdk/client-secrets-manager');
        const response = await new SecretsManagerClient().send(new GetSecretValueCommand({ SecretId: secret }),
          { abortSignal: AbortSignal.timeout(4000) });
        return pilotConnection(JSON.parse(response.SecretString), process.env.PILOT_MONGO_ENDPOINT);
      },
    }), isPilotAccountEmail);
    return await handler(event);
  } catch {
    console.error('Fiducia360 isolated pilot membership request failed');
    throw new Error('Isolated pilot membership query unavailable.');
  }
};

Object.assign(exports, {
  databaseName, writerName, pilotAccountClients, pilotConnection, pilotInboxEmails,
  pilotAnalystEmails, isPilotAccountEmail, switcherEmail,
});
