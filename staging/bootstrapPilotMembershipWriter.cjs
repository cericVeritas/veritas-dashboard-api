const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const { openMembershipConnection } = require('./mongoMembership.cjs');
const { databaseName, pilotConnection, writerName } = require('./pilotMongoMembership.cjs');
const { collectionName } = require('./pilotMembershipWrites.cjs');

const manager = new SecretsManagerClient();
const role = 'fiducia360PilotMembershipWriter';
const privileges = [
  { resource: { db: databaseName, collection: 'accounts' }, actions: ['find'] },
  { resource: { db: databaseName, collection: 'users' }, actions: ['find', 'insert', 'update'] },
  { resource: { db: databaseName, collection: collectionName }, actions: ['find', 'insert', 'update'] },
];
const signature = entries => (entries ?? []).map(({ resource, actions }) =>
  JSON.stringify([resource?.db, resource?.collection, [...actions].sort()])).sort().join('\n');

async function read(arn) {
  const response = await manager.send(new GetSecretValueCommand({ SecretId: arn }), { abortSignal: AbortSignal.timeout(5000) });
  return JSON.parse(response.SecretString);
}

exports.bootstrapWriter = async () => {
  let administrator;
  let writer;
  let phase = 'configuration';
  try {
    const { PILOT_MONGO_ENDPOINT: endpoint, PILOT_MONGO_ADMIN_SECRET: adminArn, PILOT_MONGO_WRITER_SECRET: writerArn } =
      process.env;
    if (!/^arn:aws:secretsmanager:us-east-1:[0-9]{12}:secret:rds!cluster-/.test(adminArn ?? '') ||
        !/^arn:aws:secretsmanager:us-east-1:[0-9]{12}:secret:fiducia360-pre-release-account-membership\/writer-[A-Za-z0-9]+$/.test(writerArn ?? '')) {
      throw new Error('Invalid pilot writer bootstrap configuration.');
    }
    phase = 'credentials';
    const [admin, runtime] = await Promise.all([read(adminArn), read(writerArn)]);
    if (admin.username !== 'pilotadmin' || typeof admin.password !== 'string' || !admin.password) {
      throw new Error('Invalid pilot bootstrap account.');
    }
    const settings = pilotConnection(runtime, endpoint, writerName);
    const adminUrl = new URL(settings.uri);
    adminUrl.username = encodeURIComponent(admin.username);
    adminUrl.password = encodeURIComponent(admin.password);
    administrator = await openMembershipConnection({ database: databaseName, uri: adminUrl.href });

    phase = 'collection';
    try {
      await administrator.db.createCollection(collectionName);
    } catch (error) {
      if (error.code !== 48) throw error;
    }
    await administrator.db.collection(collectionName).createIndex({ accountId: 1 });

    phase = 'role';
    const adminDb = administrator.client.db('admin');
    const roleInfo = await adminDb.command({ rolesInfo: { role, db: 'admin' }, showPrivileges: true });
    if (!roleInfo.roles.length) await adminDb.command({ createRole: role, privileges, roles: [] });
    else if (roleInfo.roles[0].roles.length || signature(roleInfo.roles[0].privileges) !== signature(privileges)) {
      throw new Error('Unexpected existing writer privileges.');
    }
    const users = await adminDb.command({ usersInfo: { user: writerName, db: 'admin' } });
    const grants = [{ role, db: 'admin' }];
    if (!users.users.length) await adminDb.command({ createUser: writerName, pwd: runtime.password, roles: grants });
    else if (users.users[0].roles.length !== 1 || users.users[0].roles[0].role !== role ||
        users.users[0].roles[0].db !== 'admin') throw new Error('Unexpected existing writer grants.');

    phase = 'scope';
    writer = await openMembershipConnection(settings);
    await Promise.all(privileges.map(({ resource }) =>
      writer.db.collection(resource.collection).findOne({}, { projection: { _id: 1 } })));
    return { status: 'READY', database: databaseName, collections: privileges.map(({ resource, actions }) =>
      ({ name: resource.collection, actions })) };
  } catch (error) {
    return { status: 'FAILED', phase, type: error.name, code: Number.isInteger(error.code) ? error.code : undefined };
  } finally {
    await Promise.allSettled([writer?.client.close(), administrator?.client.close()]);
  }
};
