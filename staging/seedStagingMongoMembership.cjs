const { ObjectId } = require('mongodb');
const { DynamoDBClient, BatchGetItemCommand } = require('@aws-sdk/client-dynamodb');
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const { organizationClientMap } = require('./membership.cjs');
const { openMembershipConnection } = require('./mongoMembership.cjs');
const { connectionSettings, databaseName } = require('./stagingMongoMembership.cjs');

const stagingEndpoint = /^fiducia360-pre-release-pilot\.cluster-[a-z0-9]+\.us-east-1\.docdb\.amazonaws\.com$/;
const fixtureEmails = ['admina', 'adminb', 'readera', 'switcher', 'unaffiliated']
  .map(name => `mongo-${name}@staging-fixture.fiducia360.invalid`);
const secrets = new SecretsManagerClient();
const dynamo = new DynamoDBClient();

async function secretValue(arn) {
  const result = await secrets.send(new GetSecretValueCommand({ SecretId: arn }));
  return JSON.parse(result.SecretString);
}

async function stagingFixtures(table, accountClients) {
  const { Responses, UnprocessedKeys } = await dynamo.send(new BatchGetItemCommand({
    RequestItems: { [table]: { ConsistentRead: true, Keys: fixtureEmails.map(email => ({ email: { S: email } })) } },
  }));
  const rows = Responses?.[table] ?? [];
  if (Object.keys(UnprocessedKeys ?? {}).length || rows.length !== fixtureEmails.length) {
    throw new Error('The staging session directory did not return all five fixtures.');
  }

  const accounts = new Map();
  const users = rows.map(item => {
    const email = item.email.S;
    const source = JSON.parse(item.record.S);
    if (!fixtureEmails.includes(email) || source.active !== true || !/^\$2[aby]\$/.test(source.passwordHash ?? '')) {
      throw new Error('Invalid staging MongoDB fixture.');
    }
    const accountGrants = source.memberships.map(membership => {
      const { organizationId, organizationName, clientId, active, role, roles } = membership;
      if (!accountClients.has(organizationId) || accountClients.get(organizationId) !== clientId ||
          active !== true || !['operator', 'reader'].includes(role) || !Array.isArray(roles)) {
        throw new Error('Fixture membership is outside the staging account mapping.');
      }
      accounts.set(organizationId, { _id: new ObjectId(organizationId), name: organizationName, active: true });
      return { accountId: new ObjectId(organizationId), active, role, roles };
    });
    const accountId = accountGrants.map(grant => grant.accountId);
    return {
      _id: new ObjectId(source.id), email, username: source.name, firstname: source.firstname, lastname: source.lastname,
      password: source.passwordHash, active: source.active, roles: source.roles, accountId, accountGrants,
      ...(accountId.length ? { defaultAccountId: accountId[0] } : {}),
    };
  });
  if (accounts.size !== accountClients.size) throw new Error('Incomplete staging account fixture mapping.');
  return { users, accounts: [...accounts.values()] };
}

exports.handler = async () => {
  let admin;
  let runtime;
  let phase = 'configuration';
  try {
    const { STAGING_MONGO_ENDPOINT: endpoint, STAGING_MONGO_READER_SECRET: readerArn,
      STAGING_DOCDB_ADMIN_SECRET: adminArn, STAGING_FIXTURE_DIRECTORY: table } = process.env;
    if (!stagingEndpoint.test(endpoint ?? '') ||
        !/^arn:aws:secretsmanager:us-east-1:[0-9]{12}:secret:rds!cluster-/.test(adminArn ?? '') ||
        !/^fiducia360-preview-staging-SessionDirectory-/.test(table ?? '')) {
      throw new Error('The staging MongoDB bootstrap requires the isolated fixture resources.');
    }
    const accountClients = organizationClientMap(process.env.STAGING_MONGO_ACCOUNT_CLIENTS);
    phase = 'fixtures';
    const [adminCredentials, readerCredentials, fixtures] = await Promise.all([
      secretValue(adminArn), secretValue(readerArn), stagingFixtures(table, accountClients),
    ]);
    if (adminCredentials.username !== 'pilotadmin' || !adminCredentials.password) {
      throw new Error('Expected the isolated DocumentDB cluster administrator.');
    }

    phase = 'database';
    const readerSettings = connectionSettings(readerCredentials, endpoint);
    const writer = new URL(readerSettings.uri);
    writer.username = encodeURIComponent(adminCredentials.username);
    writer.password = encodeURIComponent(adminCredentials.password);
    admin = await openMembershipConnection({ database: databaseName, uri: writer.href });
    await admin.db.collection('users').createIndex({ email: 1 }, { unique: true });
    await admin.db.collection('users').createIndex({ accountId: 1 });
    for (const [name, documents] of [['accounts', fixtures.accounts], ['users', fixtures.users]]) {
      await admin.db.collection(name).bulkWrite(documents.map(document => ({
        updateOne: { filter: { _id: document._id }, update: { $setOnInsert: document }, upsert: true },
      })));
    }

    phase = 'read-role';
    const databaseAdmin = admin.client.db('admin');
    const { username, password } = readerCredentials;
    const roles = [{ role: 'read', db: databaseName }];
    const { users } = await databaseAdmin.command({ usersInfo: { user: username, db: 'admin' } });
    if (!users.length) {
      await databaseAdmin.command({ createUser: username, pwd: password, roles });
    } else if (users[0].roles.length !== 1 || users[0].roles[0].role !== roles[0].role ||
        users[0].roles[0].db !== roles[0].db) {
      throw new Error('Unexpected staging membership reader grants.');
    }
    runtime = await openMembershipConnection(readerSettings);
    const [accounts, profiles] = await Promise.all([
      runtime.db.collection('accounts').countDocuments({ _id: { $in: fixtures.accounts.map(row => row._id) } }),
      runtime.db.collection('users').countDocuments({ email: { $in: fixtureEmails } }),
    ]);
    if (accounts !== fixtures.accounts.length || profiles !== fixtureEmails.length) {
      throw new Error('Staging membership fixture counts did not match.');
    }
    return { status: 'SEEDED', database: databaseName, accounts, profiles, readerRole: 'read' };
  } catch (error) {
    return { status: 'FAILED', phase, type: error?.name, code: Number.isInteger(error?.code) ? error.code : undefined };
  } finally {
    await Promise.allSettled([runtime?.client.close(), admin?.client.close()]);
  }
};
