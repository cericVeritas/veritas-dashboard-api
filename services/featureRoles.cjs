const FEATURE_ROLES = Object.freeze({
  dashboard: 'dashboard',
  auditAndReprice: 'audit-and-reprice',
  mapView: 'map-view',
  analytics: 'analytics',
  contractPortal: 'contract-portal',
  dataFeed: 'data-feed',
  settings: 'settings',
  employerGroup: 'employer-group',
});

function featureAccess(roles, ...required) {
  if (!Array.isArray(roles)) return false;
  return roles.some(role => {
    if (typeof role !== 'string') return false;
    const name = role.toLowerCase();
    return required.includes(name === 'contract' ? FEATURE_ROLES.contractPortal : name);
  });
}

function sessionFeatureRoles(roles, hasOrganization) {
  const assigned = Array.isArray(roles) ? roles : [];
  return hasOrganization || featureAccess(assigned, FEATURE_ROLES.contractPortal)
    ? assigned : [...assigned, FEATURE_ROLES.contractPortal];
}

function registrationGrants(email, requiresInvite, invite, now = Date.now()) {
  if (!requiresInvite) return { roles: ['user'], accountId: [] };
  if (!invite || invite.acceptedAt || !(new Date(invite.expires).getTime() > now) ||
      invite.email?.trim().toLowerCase() !== email) return null;
  const roles = invite.role && invite.role !== 'user' ? ['user', invite.role] : ['user'];
  return { roles, accountId: Array.isArray(invite.accountId) ? invite.accountId : [] };
}

module.exports = { FEATURE_ROLES, featureAccess, registrationGrants, sessionFeatureRoles };
