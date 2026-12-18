const { MongoClient, ObjectId } = require('mongodb');
const { EMPLOYER_GROUP_COLLECTION, objectId, resolveSessionUser } = require('./membership.cjs');

async function openMembershipConnection({ uri, database }) {
  if (typeof uri !== 'string' || !/^mongodb(?:\+srv)?:\/\//.test(uri) ||
      typeof database !== 'string' || !database.trim()) {
    throw new Error('Invalid portal membership connection settings.');
  }
  const client = new MongoClient(uri, {
    tls: true, readPreference: 'primary', maxPoolSize: 4,
    serverSelectionTimeoutMS: 4000, connectTimeoutMS: 4000,
    waitQueueTimeoutMS: 4000, socketTimeoutMS: 5000,
  });
  if (client.options.tlsInsecure || client.options.tlsAllowInvalidCertificates ||
      client.options.tlsAllowInvalidHostnames) {
    throw new Error('Portal membership requires verified TLS.');
  }
  try {
    await client.connect();
    return { client, db: client.db(database) };
  } catch (error) {
    await client.close();
    throw error;
  }
}

function mongoMembershipDirectory({ loadConnection, organizationClients }) {
  const tenantIds = Array.from(organizationClients.keys(), id => new ObjectId(id));
  let connection;
  function database() {
    connection ??= loadConnection().then(openMembershipConnection).then(({ db }) => db).catch(error => {
      connection = undefined;
      throw error;
    });
    return connection;
  }

  return async function getUser(identifier, subjectId) {
    if (typeof identifier !== 'string' || !identifier.length || identifier.length > 254) return null;
    const id = subjectId === undefined ? null : objectId(subjectId);
    if (subjectId !== undefined && !id) return null;
    const db = await database();
    const filter = identifier.includes('@') ? { email: identifier } : { username: identifier };
    if (id) filter._id = new ObjectId(id);
    const projection = { username: 1, firstname: 1, lastname: 1, active: 1, roles: 1 };
    if (!id) projection.password = 1;
    const account = await db.collection('users').findOne(filter, { projection, maxTimeMS: 4000 });
    if (!account || account.active === false) return null;
    const organizations = await db.collection(EMPLOYER_GROUP_COLLECTION).find(
      { _id: { $in: tenantIds }, _users: account._id },
      { projection: { name: 1, _users: 1, _admins: 1 }, sort: { _id: 1 }, maxTimeMS: 4000 },
    ).toArray();
    return resolveSessionUser(account, organizations, id => organizationClients.get(id));
  };
}

module.exports = { mongoMembershipDirectory, openMembershipConnection };
