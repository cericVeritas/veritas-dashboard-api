const { ObjectId } = require('mongodb');
const bcrypt = require('bcryptjs');
const { DynamoDBClient, BatchGetItemCommand } = require('@aws-sdk/client-dynamodb');
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const { openMembershipConnection } = require('./mongoMembership.cjs');
const { databaseName, pilotAccountClients, pilotConnection, pilotInboxEmails, switcherEmail } = require('./pilotMongoMembership.cjs');

const secrets = new SecretsManagerClient();
const directory = new DynamoDBClient();

async function secretValue(arn) {
  const response = await secrets.send(new GetSecretValueCommand({ SecretId: arn }), { abortSignal: AbortSignal.timeout(5000) });
  return JSON.parse(response.SecretString);
}

function pilotFixtures(rows, accountClients) {
  const accounts = new Map();
  const seen = new Set();
  const users = rows.map(item => {
    const email = item.email.S;
    const source = JSON.parse(item.record.S);
    const [pilot, role] = email.split('@')[0].split('-');
    const expectedRole = role === 'admin' ? 'operator' : 'reader';
    const membership = source.memberships?.[0];
    if (!pilotInboxEmails.includes(email) || seen.has(email) || source.active !== true ||
        !/^[a-f0-9]{24}$/.test(source.id ?? '') || !/^\$2[aby]\$/.test(source.passwordHash ?? '') ||
        source.memberships?.length !== 1 || membership.active !== true || membership.role !== expectedRole ||
        !Array.isArray(membership.roles) || !membership.organizationName ||
        typeof membership.clientId !== 'string' || !membership.clientId.startsWith('onboard-' + pilot + '-inbox-') ||
        accountClients.get(membership.organizationId) !== membership.clientId) {
      throw new Error('Invalid isolated pilot source profile.');
    }
    seen.add(email);
    const accountId = new ObjectId(membership.organizationId);
    accounts.set(membership.organizationId, { _id: accountId, name: membership.organizationName, active: true });
    return {
      _id: new ObjectId(source.id), email, username: source.name, firstname: source.firstname ?? source.name,
      password: source.passwordHash, active: true, roles: [], accountId: [accountId], defaultAccountId: accountId,
      accountGrants: [{ accountId, active: true, role: expectedRole, roles: membership.roles }],
    };
  });
  if (users.length !== pilotInboxEmails.length || accounts.size !== 2) throw new Error('Incomplete isolated pilot fixtures.');
  return { accounts: [...accounts.values()], users };
}

exports.handler = async event => {
  if (event?.action === 'writer') return require('./bootstrapPilotMembershipWriter.cjs').bootstrapWriter();
  if (event?.action === 'provisioner') return require('./bootstrapPilotMembershipWriter.cjs').bootstrapProvisioner();
  let admin;
  let reader;
  let phase = 'configuration';
  try {
    const { PILOT_MONGO_ENDPOINT: endpoint, PILOT_MONGO_READER_SECRET: readerArn, PILOT_MONGO_ADMIN_SECRET: adminArn,
      PILOT_MONGO_SWITCHER_SECRET: switcherArn, PILOT_FIXTURE_DIRECTORY: table } = process.env;
    if (!/^fiducia360-pre-release-accounts-Directory-[A-Za-z0-9]+$/.test(table ?? '') ||
        !/^arn:aws:secretsmanager:us-east-1:[0-9]{12}:secret:rds!cluster-/.test(adminArn ?? '')) {
      throw new Error('The pilot bootstrap requires isolated pre-release resources.');
    }
    const mapping = pilotAccountClients(process.env.PILOT_MONGO_ACCOUNT_CLIENTS);
    phase = 'sources';
    const [adminCredentials, readerCredentials, switcherCredentials, source] = await Promise.all([
      secretValue(adminArn), secretValue(readerArn), secretValue(switcherArn),
      directory.send(new BatchGetItemCommand({ RequestItems: {
        [table]: { ConsistentRead: true, Keys: pilotInboxEmails.map(email => ({ email: { S: email } })) },
      } }), { abortSignal: AbortSignal.timeout(8000) }),
    ]);
    if (adminCredentials.username !== 'pilotadmin' || !adminCredentials.password ||
        switcherCredentials.email !== switcherEmail || typeof switcherCredentials.password !== 'string' ||
        !switcherCredentials.password || Object.keys(source.UnprocessedKeys ?? {}).length) {
      throw new Error('Unexpected isolated bootstrap inputs.');
    }
    const fixtures = pilotFixtures(source.Responses?.[table] ?? [], mapping);
    const harbor = fixtures.users.find(user => user.email.startsWith('harbor-admin')).accountGrants[0];
    const cedar = fixtures.users.find(user => user.email.startsWith('cedar-analyst')).accountGrants[0];
    const settings = pilotConnection(readerCredentials, endpoint);
    const writer = new URL(settings.uri);
    writer.username = encodeURIComponent(adminCredentials.username);
    writer.password = encodeURIComponent(adminCredentials.password);

    phase = 'fixtures';
    admin = await openMembershipConnection({ database: databaseName, uri: writer.href });
    const users = admin.db.collection('users');
    await users.createIndex({ email: 1 }, { unique: true });
    await users.createIndex({ accountId: 1 });
    for (const [name, documents] of [['accounts', fixtures.accounts], ['users', fixtures.users]]) {
      await admin.db.collection(name).bulkWrite(documents.map(document => ({
        updateOne: { filter: { _id: document._id }, update: { $setOnInsert: document }, upsert: true },
      })));
    }
    await users.updateOne({ email: switcherEmail }, { $setOnInsert: {
      email: switcherEmail, username: 'Pilot Account Switcher', firstname: 'Pilot',
      password: await bcrypt.hash(switcherCredentials.password, 12), active: true, roles: [],
      accountId: [harbor.accountId, cedar.accountId], defaultAccountId: harbor.accountId, accountGrants: [harbor, cedar],
    } }, { upsert: true });

    phase = 'read-role';
    const databaseAdmin = admin.client.db('admin');
    const { username, password } = readerCredentials;
    const roles = [{ role: 'read', db: databaseName }];
    const info = await databaseAdmin.command({ usersInfo: { user: username, db: 'admin' } });
    if (!info.users.length) await databaseAdmin.command({ createUser: username, pwd: password, roles });
    else if (info.users[0].roles.length !== 1 || info.users[0].roles[0].role !== 'read' ||
        info.users[0].roles[0].db !== databaseName) throw new Error('Unexpected isolated membership reader grants.');

    reader = await openMembershipConnection(settings);
    const [accounts, profiles] = await Promise.all([
      reader.db.collection('accounts').countDocuments({ _id: { $in: fixtures.accounts.map(row => row._id) } }),
      reader.db.collection('users').countDocuments({ email: { $in: [...pilotInboxEmails, switcherEmail] } }),
    ]);
    if (accounts !== 2 || profiles !== 5) throw new Error('Incomplete pilot membership records.');
    return { status: 'SEEDED', database: databaseName, accounts, profiles, readerRole: 'read' };
  } catch (error) {
    return { status: 'FAILED', phase, type: error?.name, code: Number.isInteger(error?.code) ? error.code : undefined };
  } finally {
    await Promise.allSettled([reader?.client.close(), admin?.client.close()]);
  }
};

exports.pilotFixtures = pilotFixtures;
