const { ObjectId } = require('mongodb');
const bcrypt = require('bcryptjs');
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const { openMembershipConnection } = require('./mongoMembership.cjs');
const { databaseName, pilotConnection, writerName, provisionerName, staffEmail,
  pilotProvisioningSlots, pilotProvisioningStaff } = require('./pilotMongoMembership.cjs');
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

async function ensureRole(adminDb, name, user, password, grants, create = true) {
  const info = await adminDb.command({ rolesInfo: { role: name, db: 'admin' }, showPrivileges: true });
  if (!info.roles.length && create) await adminDb.command({ createRole: name, privileges: grants, roles: [] });
  else if (info.roles.length !== 1 || info.roles[0].roles.length ||
      signature(info.roles[0].privileges) !== signature(grants)) throw new Error('Unexpected database privileges.');

  const users = await adminDb.command({ usersInfo: { user, db: 'admin' } });
  if (!users.users.length && create) {
    await adminDb.command({ createUser: user, pwd: password, roles: [{ role: name, db: 'admin' }] });
  } else if (users.users.length !== 1 || users.users[0].roles.length !== 1 ||
      users.users[0].roles[0].role !== name || users.users[0].roles[0].db !== 'admin') {
    throw new Error('Unexpected database user grants.');
  }
}

function administratorSettings(admin, settings) {
  if (admin.username !== 'pilotadmin' || typeof admin.password !== 'string' || !admin.password) {
    throw new Error('Invalid pilot bootstrap account.');
  }
  const uri = new URL(settings.uri);
  uri.username = encodeURIComponent(admin.username);
  uri.password = encodeURIComponent(admin.password);
  return { database: databaseName, uri: uri.href };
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
    const settings = pilotConnection(runtime, endpoint, writerName);
    administrator = await openMembershipConnection(administratorSettings(admin, settings));

    phase = 'collection';
    try {
      await administrator.db.createCollection(collectionName);
    } catch (error) {
      if (error.code !== 48) throw error;
    }
    await administrator.db.collection(collectionName).createIndex({ accountId: 1 });

    phase = 'role';
    await ensureRole(administrator.client.db('admin'), role, writerName, runtime.password, privileges);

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

exports.bootstrapProvisioner = async () => {
  let administrator;
  let provisioner;
  let phase = 'configuration';
  try {
    const { PILOT_MONGO_ENDPOINT: endpoint, PILOT_MONGO_ADMIN_SECRET: adminArn,
      PILOT_MONGO_PROVISIONER_SECRET: runtimeArn, PILOT_MONGO_STAFF_SECRET: staffArn } = process.env;
    const slots = pilotProvisioningSlots(process.env.PILOT_MONGO_PROVISIONING_SLOTS);
    const staffId = pilotProvisioningStaff(process.env.PILOT_MONGO_STAFF_ID, slots);
    if (!staffId || !/^arn:aws:secretsmanager:us-east-1:[0-9]{12}:secret:rds!cluster-/.test(adminArn ?? '') ||
        !/^arn:aws:secretsmanager:us-east-1:[0-9]{12}:secret:fiducia360-pre-release-account-membership\/provisioner-[A-Za-z0-9]+$/.test(runtimeArn ?? '') ||
        !/^arn:aws:secretsmanager:us-east-1:[0-9]{12}:secret:fiducia360-pre-release-account-membership\/calvin-staff-[A-Za-z0-9]+$/.test(staffArn ?? '')) {
      throw new Error('Invalid isolated provisioning bootstrap configuration.');
    }
    phase = 'credentials';
    const [admin, runtime, staff] = await Promise.all([read(adminArn), read(runtimeArn), read(staffArn)]);
    if (staff.email !== staffEmail || typeof staff.password !== 'string' || staff.password.length < 32) {
      throw new Error('Invalid pilot staff fixture.');
    }
    const settings = pilotConnection(runtime, endpoint, provisionerName);
    administrator = await openMembershipConnection(administratorSettings(admin, settings));
    phase = 'roles';
    const adminDb = administrator.client.db('admin');
    const grants = [{ resource: { db: databaseName, collection: 'accounts' }, actions: ['find', 'insert'] }];
    await ensureRole(adminDb, role, writerName, undefined, privileges, false);
    await ensureRole(adminDb, 'fiducia360PilotAccountProvisioner', provisionerName, runtime.password, grants);
    phase = 'staff-fixture';
    const users = administrator.db.collection('users');
    const id = new ObjectId(staffId);
    const existing = await users.findOne({ _id: id });
    if (!existing) {
      await users.insertOne({ _id: id, email: staffEmail, username: 'Calvin Eric (Pre-release Staff)', firstname: 'Calvin',
        active: true, password: await bcrypt.hash(staff.password, 12), roles: [], accountId: [], accountGrants: [] });
    } else if (existing.email !== staffEmail || existing.active !== true || existing.accountId?.length ||
        existing.accountGrants?.length || !await bcrypt.compare(staff.password, existing.password)) {
      throw new Error('Unexpected existing pilot staff identity.');
    }
    phase = 'scope';
    provisioner = await openMembershipConnection(settings);
    await provisioner.db.collection('accounts').findOne({}, { projection: { _id: 1 } });
    return { status: 'READY', database: databaseName, provisionerAccess: ['accounts.find', 'accounts.insert'],
      membershipWriterUnchanged: true, staffConfigured: true, reservedClients: slots.size };
  } catch (error) {
    return { status: 'FAILED', phase, type: error.name, code: Number.isInteger(error.code) ? error.code : undefined };
  } finally {
    await Promise.allSettled([provisioner?.client.close(), administrator?.client.close()]);
  }
};
