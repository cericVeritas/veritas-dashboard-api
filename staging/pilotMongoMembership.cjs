const { organizationClientMap } = require('./membership.cjs');
const { mongoAccountMembershipDirectory } = require('./mongoAccountMembership.cjs');
const { createHandler } = require('./stagingMongoMembership.cjs');

const databaseName = 'fiducia360_pilot_accounts';
const readerName = 'fiducia360_pilot_accounts_reader';
const writerName = 'fiducia360_pilot_accounts_writer';
const provisionerName = 'fiducia360_pilot_accounts_provisioner';
const staffEmail = 'calvin-provisioner@account-pilot.fiducia360.invalid';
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

function pilotProvisioningSlots(raw) {
  if (!raw) return new Map();
  const entries = JSON.parse(raw);
  const fixtureEmails = [
    ['harbor-provisioning-admin', 'harbor'],
    ['cedar-provisioning-admin', 'cedar'],
    ['harbor-chrome-provisioning-admin', 'harbor'],
    ['cedar-chrome-provisioning-admin', 'cedar'],
    ['harbor-driver-provisioning-admin', 'harbor'],
    ['cedar-driver-provisioning-admin', 'cedar'],
    ['harbor-workspace-provisioning-admin', 'harbor', 'harbor-workspace-analyst'],
    ['cedar-workspace-provisioning-admin', 'cedar', 'cedar-workspace-analyst'],
  ];
  if (!Array.isArray(entries) || ![2, 4, 6, 8].includes(entries.length)) throw new Error('Invalid pilot provisioning slots.');
  const slots = new Map();
  const clientIds = new Set();
  for (const [alias, pilot, analystAlias] of fixtureEmails.slice(0, entries.length)) {
    const domain = '@pilot-inbox.staging-mail.fiducia360.io';
    const email = alias + domain;
    const analystEmail = analystAlias && analystAlias + domain;
    const entry = entries.find(slot => slot?.email === email);
    if (!entry || !/^[a-f0-9]{24}$/.test(entry.accountId) || slots.has(entry.accountId) ||
        !new RegExp('^onboard-' + pilot + '-provisioning-[a-z0-9]{6,20}$').test(entry.clientId) ||
        clientIds.has(entry.clientId)) {
      throw new Error('Invalid pilot provisioning slot.');
    }
    slots.set(entry.accountId, { accountId: entry.accountId, clientId: entry.clientId, email,
      ...(analystEmail ? { analystEmail } : {}) });
    clientIds.add(entry.clientId);
  }
  return slots;
}

function pilotDirectoryClients(raw, slots) {
  const accountClients = pilotAccountClients(raw);
  for (const [id, { clientId }] of slots) {
    if (accountClients.has(id) || [...accountClients.values()].includes(clientId)) {
      throw new Error('Overlapping pilot account or claims client.');
    }
    accountClients.set(id, clientId);
  }
  return accountClients;
}

function pilotDirectoryIdentity(slots) {
  const emails = new Set([...slots.values()].flatMap(slot =>
    slot.analystEmail ? [slot.email, slot.analystEmail] : [slot.email]));
  if (slots.size) emails.add(staffEmail);
  return email => isPilotAccountEmail(email) || emails.has(email);
}

function pilotProvisioningStaff(value, slots) {
  if (slots.size && !/^[a-f0-9]{24}$/.test(value ?? '')) throw new Error('Missing pilot staff provisioner.');
  return slots.size ? value : null;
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
    if (!handler) {
      const slots = pilotProvisioningSlots(process.env.PILOT_MONGO_PROVISIONING_SLOTS);
      const acceptsIdentity = pilotDirectoryIdentity(slots);
      handler = createHandler(mongoAccountMembershipDirectory({
        accountClients: pilotDirectoryClients(process.env.PILOT_MONGO_ACCOUNT_CLIENTS, slots),
        acceptsIdentity,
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
      }), acceptsIdentity);
    }
    return await handler(event);
  } catch {
    console.error('Fiducia360 isolated pilot membership request failed');
    throw new Error('Isolated pilot membership query unavailable.');
  }
};

Object.assign(exports, {
  databaseName, writerName, pilotAccountClients, pilotConnection, pilotInboxEmails,
  pilotAnalystEmails, isPilotAccountEmail, switcherEmail, provisionerName, staffEmail,
  pilotProvisioningSlots, pilotDirectoryClients, pilotDirectoryIdentity, pilotProvisioningStaff,
});
