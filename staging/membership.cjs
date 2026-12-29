const { FEATURE_ROLES } = require('../services/featureRoles.cjs');

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const CLIENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const EMPLOYER_GROUP_COLLECTION = 'employerGroup';

function objectId(value) {
  const id = value?._bsontype === 'ObjectId' ? value.toHexString() : value;
  return typeof id === 'string' && OBJECT_ID.test(id) ? id.toLowerCase() : null;
}

function organizationClientMap(raw, { allowEmpty = false } = {}) {
  const mapping = JSON.parse(raw ?? 'null');
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) || (!allowEmpty && !Object.keys(mapping).length)) {
    throw new Error('A portal organization client mapping is required.');
  }
  const organizations = new Map();
  const clients = new Set();
  for (const [key, client] of Object.entries(mapping)) {
    const id = objectId(key);
    if (!id || typeof client !== 'string' || !CLIENT_ID.test(client) ||
        organizations.has(id) || clients.has(client)) {
      throw new Error('Invalid or duplicate portal organization client mapping.');
    }
    organizations.set(id, client);
    clients.add(client);
  }
  return organizations;
}

function resolveSessionUser(account, organizations, clientForOrganization) {
  const id = objectId(account?._id);
  if (!id || account.active === false) return null;

  const memberships = [];
  for (const organization of organizations) {
    const organizationId = objectId(organization._id);
    const clientId = organizationId && clientForOrganization(organizationId);
    if (!clientId || !Array.isArray(organization._users) ||
        !organization._users.some(member => objectId(member) === id)) continue;
    const administrator = Array.isArray(organization._admins) &&
        organization._admins.some(admin => objectId(admin) === id);
    memberships.push({
      active: true, clientId, organizationId, organizationName: organization.name,
      role: administrator ? 'operator' : 'reader',
    });
  }
  return {
    id, active: true, memberships, passwordHash: account.password,
    roles: Array.isArray(account.roles) ? account.roles.filter(role => typeof role === 'string') : [],
    name: account.username, firstname: account.firstname, lastname: account.lastname,
  };
}

function syntheticSessionUser(record, clients) {
  if (!record?.active) return null;
  const organizations = [];
  const mapping = new Map();
  const memberships = Array.isArray(record.memberships) ? record.memberships : [];
  for (const membership of memberships) {
    const id = objectId(membership.organizationId);
    if (!id || membership.active !== true || !clients.has(membership.clientId) ||
        !['operator', 'reader'].includes(membership.role)) continue;
    mapping.set(id, membership.clientId);
    organizations.push({
      _id: id, name: membership.organizationName, _users: [record.id],
      _admins: membership.role === 'operator' ? [record.id] : [],
    });
  }
  // Preview fixtures created before feature roles still represent full-feature test users.
  const roles = record.roles ?? (organizations.length ? ['user', ...Object.values(FEATURE_ROLES)] : []);
  const user = resolveSessionUser({ ...record, roles, _id: record.id, password: record.passwordHash, username: record.name },
    organizations, id => mapping.get(id));
  if (!user) return null;
  return { ...user, memberships: user.memberships.map(member => {
    const scopedRoles = memberships.find(entry => entry.active && objectId(entry.organizationId) === member.organizationId)?.roles;
    return Array.isArray(scopedRoles) ? { ...member, roles: scopedRoles } : member;
  }) };
}

module.exports = { CLIENT_ID, EMPLOYER_GROUP_COLLECTION, objectId, organizationClientMap, resolveSessionUser, syntheticSessionUser };
