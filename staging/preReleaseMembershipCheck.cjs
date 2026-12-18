const { EMPLOYER_GROUP_COLLECTION, organizationClientMap } = require('./membership.cjs');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { connect } = require('node:tls');

const READ_ACTIONS = new Set([
  'changeStream', 'changeStreams', 'collStats', 'dbHash', 'dbStats', 'find', 'killCursors',
  'listCollections', 'listIndexes', 'listSearchIndexes',
]);
const MEMBERSHIP_COLLECTIONS = ['users', EMPLOYER_GROUP_COLLECTION];

function readOnlyMembershipPrivileges(authInfo, database) {
  const privileges = authInfo?.authenticatedUserPrivileges;
  return authInfo?.authenticatedUsers?.length === 1 && Array.isArray(privileges) && privileges.length > 0 &&
    privileges.every(entry => Array.isArray(entry.actions) && entry.actions.every(action => READ_ACTIONS.has(action))) &&
    MEMBERSHIP_COLLECTIONS.every(collection => privileges.some(({ resource, actions }) =>
      !resource.cluster && resource.db === database && (resource.collection === '' || resource.collection === collection) &&
      actions.includes('find')));
}

function documentDbUri(uri) {
  return typeof uri === 'string' &&
    /^(mongodb:\/\/)([^@]+)@(([a-z0-9.-]+\.docdb\.amazonaws\.com)(?::27017)?(?:[/?].*)?)$/i.exec(uri);
}

function restoreEncodedSeparator(uri, verifiedPercentSeparatorOffset) {
  const parts = documentDbUri(uri);
  if (!parts || parts[2].includes(':')) return uri;
  const userInfo = parts[2];
  let separator = userInfo.search(/%3a/i);
  let delimiterLength = 3;
  if (verifiedPercentSeparatorOffset !== undefined) {
    const malformed = Array.from(userInfo.matchAll(/%(?![a-f0-9]{2})/gi));
    if (malformed.length !== 1 || malformed[0].index !== verifiedPercentSeparatorOffset) return uri;
    separator = verifiedPercentSeparatorOffset;
    delimiterLength = 1;
  }
  const passwordStart = separator + delimiterLength;
  if (separator <= 0 || passwordStart >= userInfo.length) return uri;
  return parts[1] + userInfo.slice(0, separator) + ':' + userInfo.slice(passwordStart) + '@' + parts[3];
}

function documentDbTlsStatus(uri) {
  const endpoint = documentDbUri(uri);
  if (!endpoint) return Promise.resolve('UNAVAILABLE');

  return new Promise(resolve => {
    const socket = connect({
      host: endpoint[4], port: 27017, servername: endpoint[4],
      ca: readFileSync(join(__dirname, '..', 'global-bundle.pem')),
    });
    function finish(status) {
      socket.destroy();
      resolve(status);
    }
    socket.once('secureConnect', () => finish('VERIFIED'));
    socket.once('error', () => finish('FAILED'));
    socket.setTimeout(4000, () => finish('TIMEOUT'));
  }).catch(() => 'FAILED');
}

function isScopedDocumentDbReadRole(authInfo, database) {
  const roles = authInfo?.authenticatedUserRoles;
  return authInfo?.authenticatedUsers?.length === 1 &&
    (!authInfo.authenticatedUserPrivileges || authInfo.authenticatedUserPrivileges.length === 0) &&
    roles?.length === 1 && roles[0].role === 'read' && roles[0].db === database;
}

async function documentDbConnection(settings, connectMembership) {
  try {
    return { connection: await connectMembership(settings) };
  } catch (error) {
    if (!documentDbUri(settings.uri) || error.code !== -301 || !/unsupported mechanism/i.test(error.message)) throw error;
    const uri = new URL(settings.uri);
    if (Array.from(uri.searchParams.keys()).some(name => name.toLowerCase() === 'authmechanism')) throw error;
    uri.searchParams.set('authMechanism', 'SCRAM-SHA-1');
    return { connection: await connectMembership({ ...settings, uri: uri.href }), authMechanism: 'SCRAM-SHA-1' };
  }
}

async function membershipAccess(db, isDocumentDb) {
  try {
    return await db.command({ connectionStatus: 1, showPrivileges: true });
  } catch (error) {
    if (!isDocumentDb || !/showPrivileges/i.test(error.message)) throw error;
    return db.command({ connectionStatus: 1 });
  }
}

function summarizeMembershipAccess(authInfo, database) {
  const roles = Array.isArray(authInfo?.authenticatedUserRoles) ? authInfo.authenticatedUserRoles : [];
  const privileges = Array.isArray(authInfo?.authenticatedUserPrivileges) ? authInfo.authenticatedUserPrivileges : [];
  return {
    authenticatedUsers: Array.isArray(authInfo?.authenticatedUsers) ? authInfo.authenticatedUsers.length : null,
    roles: roles.length,
    scopedReadRoles: roles.filter(role => role?.role === 'read' && role.db === database).length,
    readRolesOnOtherDatabases: roles.filter(role => role?.role === 'read' && role.db !== database).length,
    clusterWideReadRoles: roles.filter(role => role?.role === 'readAnyDatabase').length,
    expandedGrants: privileges.length,
    grantsWithNonReadActions: privileges.filter(grant =>
      !Array.isArray(grant?.actions) || grant.actions.some(action => !READ_ACTIONS.has(action))).length,
    grantsWithMembershipFind: privileges.filter(grant =>
      grant?.resource?.db === database && grant.actions?.includes('find')).length,
  };
}

async function documentDbUserAccess(client, authInfo) {
  if (authInfo?.authenticatedUsers?.length !== 1 || authInfo.authenticatedUserRoles?.length ||
      authInfo.authenticatedUserPrivileges?.length) return authInfo;
  const username = client.options.credentials?.username;
  if (!username) return authInfo;
  try {
    const { users } = await client.db('admin').command({ usersInfo: { user: username, db: 'admin' } });
    if (users?.length === 1 && users[0].user === username && Array.isArray(users[0].roles)) {
      return { ...authInfo, authenticatedUserRoles: users[0].roles };
    }
  } catch (error) {
    if (error?.code !== 13 && error?.code !== 59) throw error;
  }
  return authInfo;
}

async function probeMembershipCollections(db, probeId) {
  const results = await Promise.all(MEMBERSHIP_COLLECTIONS.map(async name => {
    const exists = await db.listCollections({ name }, {
      nameOnly: true, authorizedCollections: true, maxTimeMS: 4000,
    }).hasNext();
    if (!exists) return name;
    await db.collection(name).findOne({ _id: probeId }, { projection: { _id: 1 }, maxTimeMS: 4000 });
    return null;
  }));
  return results.filter(Boolean);
}

exports.handler = async (event = {}) => {
  const secret = process.env.MEMBERSHIP_MONGO_SECRET;
  const mapping = process.env.CLAIMS_ENGINE_ORGANIZATION_CLIENTS;
  const secretsEndpoint = process.env.MEMBERSHIP_SECRETS_ENDPOINT;
  if (!secret) return { status: 'PENDING_CONFIGURATION' };

  let organizationClients;
  if (mapping) {
    try {
      organizationClients = organizationClientMap(mapping);
    } catch {
      return { status: 'INVALID_PILOT_MAPPING' };
    }
  }

  let client;
  let settings;
  let phase = 'SECRET';
  try {
    const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
    const { ObjectId } = require('mongodb');
    const { openMembershipConnection } = require('./mongoMembership.cjs');
    const result = await new SecretsManagerClient(secretsEndpoint ? { endpoint: secretsEndpoint } : {})
      .send(new GetSecretValueCommand({ SecretId: secret }),
      { abortSignal: AbortSignal.timeout(4000) });
    settings = JSON.parse(result.SecretString);
    const originalUri = settings.uri;
    const verifiedVersion = event.credentialVersionId && event.credentialVersionId === result.VersionId;
    if (event.restoreCredentialSeparator === true && (!event.credentialVersionId || verifiedVersion)) {
      const verifiedOffset = verifiedVersion ? event.verifiedPercentSeparatorOffset : undefined;
      settings = { ...settings, uri: restoreEncodedSeparator(originalUri, verifiedOffset) };
    }
    const separatorRestored = originalUri !== settings.uri;
    phase = 'TLS_CONNECTION';
    const { connection, authMechanism } = await documentDbConnection(settings, openMembershipConnection);
    client = connection.client;
    phase = 'EFFECTIVE_PRIVILEGES';
    const isDocumentDb = Boolean(documentDbUri(settings.uri));
    const { authInfo } = await membershipAccess(connection.db, isDocumentDb);
    const access = isDocumentDb ? await documentDbUserAccess(client, authInfo) : authInfo;
    const grantsVerified = readOnlyMembershipPrivileges(access, settings.database);
    const scopedDocumentDbRole = isDocumentDb && isScopedDocumentDbReadRole(access, settings.database);
    if (!grantsVerified && !scopedDocumentDbRole) {
      return {
        status: 'READ_ONLY_ACCESS_UNVERIFIED', tls: true, separatorRestored,
        access: summarizeMembershipAccess(access, settings.database),
      };
    }

    phase = 'MEMBERSHIP_READS';
    const probeId = new ObjectId('000000000000000000000000');
    const missingCollections = await probeMembershipCollections(connection.db, probeId);
    if (missingCollections.length) {
      return { status: 'MEMBERSHIP_COLLECTIONS_MISSING', tls: true, readOnly: true, missingCollections };
    }
    const verification = {
      tls: true, readOnly: true, separatorRestored, authMechanism,
      evidence: grantsVerified ? 'EFFECTIVE_PRIVILEGES' : 'SCOPED_DOCUMENTDB_READ_ROLE',
      verifiedReadCollections: MEMBERSHIP_COLLECTIONS,
    };
    if (!organizationClients) {
      return { status: 'CONNECTION_VERIFIED', ...verification, pilotMappings: 'PENDING_CONFIGURATION' };
    }
    phase = 'PILOT_ORGANIZATIONS';
    const expected = Array.from(organizationClients.keys(), id => new ObjectId(id));
    const count = await connection.db.collection(EMPLOYER_GROUP_COLLECTION).countDocuments(
      { _id: { $in: expected } }, { maxTimeMS: 4000 });
    return {
      status: count === expected.length ? 'VERIFIED' : 'PILOT_ORGANIZATIONS_MISSING',
      ...verification, approvedMappings: expected.length, matchedOrganizations: count,
    };
  } catch (error) {
    const result = { status: 'CHECK_FAILED', phase };
    if (['MongoServerSelectionError', 'MongoServerError', 'MongoParseError', 'MongoNetworkError', 'AccessDeniedException']
        .includes(error?.name)) result.errorType = error.name;
    if (Number.isInteger(error?.code)) result.errorCode = error.code;
    if (secretsEndpoint && phase === 'TLS_CONNECTION') {
      result.documentDbTls = await documentDbTlsStatus(settings?.uri);
    }
    return result;
  } finally {
    await client?.close().catch(() => {});
  }
};

exports.readOnlyMembershipPrivileges = readOnlyMembershipPrivileges;
exports.restoreEncodedSeparator = restoreEncodedSeparator;
exports.isScopedDocumentDbReadRole = isScopedDocumentDbReadRole;
exports.documentDbUserAccess = documentDbUserAccess;
exports.probeMembershipCollections = probeMembershipCollections;
