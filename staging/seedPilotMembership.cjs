const { hash } = require('bcryptjs');
const { ObjectId } = require('mongodb');
const { GetSecretValueCommand, PutSecretValueCommand, SecretsManagerClient } = require('@aws-sdk/client-secrets-manager');
const { EMPLOYER_GROUP_COLLECTION } = require('./membership.cjs');
const { openMembershipConnection } = require('./mongoMembership.cjs');
const { FEATURE_ROLES } = require('../services/featureRoles.cjs');

const DATABASE = 'fiducia360_pilot';
const GROUPS = [
  { id: '68acc0fa9316414331798dcc', name: 'Veritas', label: 'a' },
  { id: '68acc0269316414331798dc6', name: 'Adroit Solutions LLC', label: 'b' },
];
const USERS = [
  { id: '6a1100000000000000000001', label: 'a', role: 'operator', secret: 'PILOT_OPERATOR_A_SECRET' },
  { id: '6a1100000000000000000002', label: 'b', role: 'operator', secret: 'PILOT_OPERATOR_B_SECRET' },
  { id: '6a1100000000000000000003', label: 'a', role: 'reader', secret: 'PILOT_READER_A_SECRET' },
  { id: '6a1100000000000000000004', label: 'b', role: 'reader', secret: 'PILOT_READER_B_SECRET' },
  { id: '6a1100000000000000000005', role: 'unassigned', secret: 'PILOT_UNASSIGNED_SECRET' },
];
const PAGE_GRANTS = {
  operator: Object.values(FEATURE_ROLES),
  reader: [FEATURE_ROLES.dashboard, FEATURE_ROLES.auditAndReprice, FEATURE_ROLES.contractPortal],
  unassigned: [FEATURE_ROLES.dashboard, FEATURE_ROLES.mapView, FEATURE_ROLES.settings],
};
const secrets = new SecretsManagerClient();

function identityName({ role, label }) {
  return label ? `${role}-${label}` : role;
}

async function loadSecret(arn) {
  const response = await secrets.send(new GetSecretValueCommand({ SecretId: arn }));
  return JSON.parse(response.SecretString);
}

function connectionSettings({ username, password }, endpoint) {
  const options = 'tls=true&tlsCAFile=/var/task/global-bundle.pem&replicaSet=rs0&retryWrites=false&authSource=admin';
  return {
    database: DATABASE,
    uri: `mongodb://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${endpoint}:27017/?${options}`,
  };
}

function pilotConfiguration(env) {
  const endpoint = env.PILOT_CLUSTER_ENDPOINT;
  const readerArn = env.PILOT_MEMBERSHIP_SECRET;
  const fixturePrefix = /^arn:aws:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:fiducia360\/pre-release\/pilot\//;
  if (!/^fiducia360-pre-release-pilot\.cluster-[a-z0-9]+\.[a-z0-9-]+\.docdb\.amazonaws\.com$/.test(endpoint) ||
      !fixturePrefix.test(readerArn) || !readerArn.includes('/membership-reader-') ||
      !/^arn:aws:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:rds!cluster-/.test(env.PILOT_ADMIN_SECRET) ||
      !USERS.every(user => fixturePrefix.test(env[user.secret]) && env[user.secret].includes(`/${identityName(user)}-`))) {
    throw new Error('Pilot membership bootstrap requires the isolated database and credential resources.');
  }
  return { endpoint, readerArn };
}

exports.handler = async () => {
  let admin;
  let runtime;
  let phase = 'CONFIGURATION';
  try {
    const { endpoint, readerArn } = pilotConfiguration(process.env);
    phase = 'ISOLATED_CREDENTIALS';
    const [adminCredentials, readerCredentials, ...fixtureCredentials] = await Promise.all([
      loadSecret(process.env.PILOT_ADMIN_SECRET), loadSecret(readerArn),
      ...USERS.map(user => loadSecret(process.env[user.secret])),
    ]);
    if (adminCredentials.username !== 'pilotadmin' || readerCredentials.username !== 'pilot_reader' ||
        readerCredentials.database !== DATABASE ||
        ![adminCredentials, readerCredentials, ...fixtureCredentials].every(record => typeof record.password === 'string' && record.password.length >= 16)) {
      throw new Error('Invalid pilot bootstrap credentials.');
    }
    phase = 'ISOLATED_DATABASE';
    admin = await openMembershipConnection(connectionSettings(adminCredentials, endpoint));
    const db = admin.db;
    await Promise.all(USERS.map(async (user, index) => {
      const username = `pilot-${identityName(user)}`;
      const password = await hash(fixtureCredentials[index].password, 10);
      await db.collection('users').updateOne({ _id: new ObjectId(user.id) }, { $set: {
        username, email: `${username}@example.invalid`, password, active: true,
        roles: ['user', ...PAGE_GRANTS[user.role]],
        firstname: 'Pre-release', lastname: identityName(user),
      } }, { upsert: true });
    }));
    await Promise.all(GROUPS.map(group => {
      const members = USERS.filter(user => user.label === group.label);
      return db.collection(EMPLOYER_GROUP_COLLECTION).updateOne({ _id: new ObjectId(group.id) }, { $set: {
        name: group.name,
        _users: members.map(user => new ObjectId(user.id)),
        _admins: members.filter(user => user.role === 'operator').map(user => new ObjectId(user.id)),
      } }, { upsert: true });
    }));

    phase = 'DATABASE_READ_ROLE';
    const users = admin.client.db('admin');
    const { username, password } = readerCredentials;
    const { users: existing } = await users.command({ usersInfo: { user: username, db: 'admin' } });
    const userCommand = existing.length ? { updateUser: username } : { createUser: username };
    await users.command({ ...userCommand, pwd: password, roles: [{ role: 'read', db: DATABASE }] });
    const settings = connectionSettings(readerCredentials, endpoint);
    runtime = await openMembershipConnection(settings);
    const [groupCount, userCount] = await Promise.all([
      runtime.db.collection(EMPLOYER_GROUP_COLLECTION).countDocuments({ _id: { $in: GROUPS.map(group => new ObjectId(group.id)) } }),
      runtime.db.collection('users').countDocuments({ _id: { $in: USERS.map(user => new ObjectId(user.id)) } }),
    ]);
    if (groupCount !== GROUPS.length || userCount !== USERS.length) throw new Error('Incomplete pilot membership seed.');

    phase = 'PUBLISH_READ_CREDENTIAL';
    if (readerCredentials.uri !== settings.uri) {
      await secrets.send(new PutSecretValueCommand({
        SecretId: readerArn, SecretString: JSON.stringify({ ...readerCredentials, ...settings }),
      }));
    }
    return { status: 'SEEDED', database: DATABASE, groups: groupCount, users: userCount };
  } catch (error) {
    return { status: 'FAILED', phase, type: error?.name, code: Number.isInteger(error?.code) ? error.code : undefined };
  } finally {
    await Promise.allSettled([runtime?.client.close(), admin?.client.close()]);
  }
};
