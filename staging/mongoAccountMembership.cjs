const { ObjectId } = require('mongodb');
const { FEATURE_ROLES } = require('../services/featureRoles.cjs');
const { objectId } = require('./membership.cjs');
const { openMembershipConnection } = require('./mongoMembership.cjs');

const fixtureEmail = /^mongo-[a-z]+@staging-fixture\.fiducia360\.invalid$/;
const isMongoFixture = identifier => typeof identifier === 'string' && fixtureEmail.test(identifier);
const pageRoleSet = new Set(Object.values(FEATURE_ROLES));
const accountProjection = { name: 1, active: 1 };
const userProjection = { email: 1, username: 1, firstname: 1, lastname: 1, active: 1,
  accountId: 1, defaultAccountId: 1, accountGrants: 1, roles: 1 };

function pageRoles(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(role => role === 'contract' ? FEATURE_ROLES.contractPortal : role)
    .filter(role => pageRoleSet.has(role)))];
}

function accountIds(record, accountClients) {
  const ids = new Set(Array.isArray(record.accountId) ? record.accountId.map(objectId) : []);
  return [...ids].filter(id => accountClients.has(id));
}

function resolveAccountSession(user, accounts, accountClients, acceptsIdentity = isMongoFixture) {
  const id = objectId(user?._id);
  if (!id || user.active !== true || !acceptsIdentity(user.email)) return null;
  const grants = Array.isArray(user.accountGrants) ? user.accountGrants : [];
  const accountById = new Map(accounts.map(account => [objectId(account._id), account]));
  const memberships = accountIds(user, accountClients).flatMap(accountId => {
    const account = accountById.get(accountId);
    const matches = grants.filter(grant => objectId(grant?.accountId) === accountId);
    const grant = matches.length === 1 ? matches[0] : null;
    if (!account || account.active === false || typeof account.name !== 'string' || !account.name.trim() ||
        grant?.active !== true || !['operator', 'reader'].includes(grant.role) || !Array.isArray(grant.roles)) return [];
    return [{
      active: true, organizationId: accountId, organizationName: account.name,
      clientId: accountClients.get(accountId), role: grant.role, roles: pageRoles(grant.roles),
    }];
  });
  const preferred = objectId(user.defaultAccountId);
  const defaultIndex = memberships.findIndex(({ organizationId }) => organizationId === preferred);
  if (defaultIndex > 0) memberships.unshift(...memberships.splice(defaultIndex, 1));
  return {
    id, active: true, name: user.username, firstname: user.firstname,
    lastname: user.lastname, roles: pageRoles(user.roles), memberships,
    ...(typeof user.password === 'string' ? { passwordHash: user.password } : {}),
  };
}

function mongoAccountMembershipDirectory({ loadConnection, accountClients, connect = openMembershipConnection,
  acceptsIdentity = isMongoFixture, includeInactiveReaders = false, enforceAccountClient = false }) {
  const projection = enforceAccountClient ? { ...accountProjection, clientId: 1 } : accountProjection;
  const accountAllowed = (account, accountId) => Boolean(account) && (!enforceAccountClient ||
    (account.active === true && account.clientId === accountClients.get(accountId)));
  let connection;
  function database() {
    connection ??= loadConnection().then(connect).then(({ db }) => db).catch(error => {
      connection = undefined;
      throw error;
    });
    return connection;
  }

  async function getUser(email, { subjectId, withPassword = false } = {}) {
    const id = objectId(subjectId);
    if (!acceptsIdentity(email) || (subjectId !== undefined && !id)) return null;
    const db = await database();
    const user = await db.collection('users').findOne({
      email, active: true, ...(id ? { _id: new ObjectId(id) } : {}),
    }, { projection: { ...userProjection, ...(withPassword ? { password: 1 } : {}) }, maxTimeMS: 3000 });
    if (!user) return null;
    const ids = accountIds(user, accountClients);
    const accounts = ids.length ? await db.collection('accounts').find({
      _id: { $in: ids.map(accountId => new ObjectId(accountId)) },
    }, { projection, maxTimeMS: 3000 }).toArray() : [];
    const allowedAccounts = accounts.filter(account => accountAllowed(account, objectId(account._id)));
    return resolveAccountSession(user, allowedAccounts, accountClients, acceptsIdentity);
  }

  async function listMembers(accountId) {
    if (!accountClients.has(accountId)) return [];
    const db = await database();
    const account = await db.collection('accounts').findOne({ _id: new ObjectId(accountId) },
      { projection, maxTimeMS: 3000 });
    if (!accountAllowed(account, accountId) || account.active === false) return [];
    const users = await db.collection('users').find({
      accountId: new ObjectId(accountId), active: true,
    }, { projection: userProjection, maxTimeMS: 3000 }).toArray();
    return users.flatMap(user => {
      const id = objectId(user._id);
      const grants = user.accountGrants?.filter(grant => objectId(grant?.accountId) === accountId);
      const membership = grants?.length === 1 ? grants[0] : null;
      if (!id || !acceptsIdentity(user.email) || !['operator', 'reader'].includes(membership?.role) ||
          !Array.isArray(membership.roles) || (membership.active !== true &&
            !(includeInactiveReaders && membership.role === 'reader' && membership.active === false))) return [];
      return [{
        id, email: user.email, name: user.username,
        role: membership.role === 'operator' ? 'Admin' : 'Analyst',
        ...(membership.role === 'reader' ? { roles: pageRoles(membership.roles) } : {}),
        ...(includeInactiveReaders ? { active: membership.active } : {}),
      }];
    });
  }

  return { getUser, listMembers };
}

module.exports = { isMongoFixture, mongoAccountMembershipDirectory, resolveAccountSession };
