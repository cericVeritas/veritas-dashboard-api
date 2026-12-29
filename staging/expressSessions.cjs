const express = require('express');
const serverless = require('serverless-http');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { verifyPassword } = require('../services/verifyPassword.cjs');
const { FEATURE_ROLES, featureAccess, sessionFeatureRoles } = require('../services/featureRoles.cjs');

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const SESSION = { issuer: 'fiducia360-staging', audience: 'fiducia360-staging-api' };
// Keep unknown accounts on the same password verification path.
const UNKNOWN_ACCOUNT_HASH = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

async function verifySessionLogin(record, password) {
  const valid = await verifyPassword(password, record?.passwordHash ?? UNKNOWN_ACCOUNT_HASH, bcrypt.compare);
  return valid && record?.active ? record : null;
}

function principal(record, organizationId, allowedClients, enableAccounts, canSubmitClaims, contractWritesEnabled) {
  if (!record?.active || !OBJECT_ID.test(record.id)) return null;
  const existingMemberships = Array.isArray(record.memberships) ? record.memberships : [];
  const memberships = existingMemberships.filter(membership =>
    membership.active === true && OBJECT_ID.test(membership.organizationId) &&
    allowedClients.has(membership.clientId) && ['operator', 'reader'].includes(membership.role));
  const membership = organizationId === undefined
    ? memberships[0]
    : memberships.find(candidate => candidate.organizationId === organizationId);

  if (enableAccounts && organizationId && !membership) return null;
  const canWrite = membership?.role === 'operator';
  const scopedRoles = enableAccounts ? membership?.roles : undefined;
  const roles = sessionFeatureRoles(scopedRoles ?? record.roles, Boolean(membership));
  const accounts = memberships.map(entry => ({ _id: entry.organizationId, name: entry.organizationName }));
  return {
    id: record.id, organizationId: membership?.organizationId ?? null, clientId: membership?.clientId ?? null, canWrite,
    user: {
      _id: record.id, username: record.name, firstname: record.firstname, lastname: record.lastname,
      roles, accountId: enableAccounts ? accounts.map(account => account._id) : [],
      ...(enableAccounts ? { accounts } : {}),
      organization: membership ? { _id: membership.organizationId, name: membership.organizationName } : null,
      permissions: {
        manageContracts: contractWritesEnabled && canWrite && featureAccess(roles, FEATURE_ROLES.contractPortal),
        submitClaims: canWrite && featureAccess(roles, FEATURE_ROLES.auditAndReprice) && canSubmitClaims(membership.clientId),
        ...(enableAccounts ? { manageAccount: canWrite && featureAccess(roles, FEATURE_ROLES.employerGroup) } : {}),
      },
    },
  };
}

function createExpressSessions({ getUser, getSigningKey, allowedClients, session = SESSION,
  enableAccounts = false, claimIntakeEnabled = true, syntheticUploadClients = new Set(), getLoginUser,
  canOnboard = () => false, contractWritesEnabled = true }) {
  const canSubmitClaims = clientId => claimIntakeEnabled || syntheticUploadClients.has(clientId);
  function view(member) {
    return canOnboard(member.id) ? { ...member.user, permissions: {
      ...member.user.permissions, onboardCustomers: true,
    } } : member.user;
  }
  async function sessionResponse(identifier, member) {
    const key = await getSigningKey();
    const token = jwt.sign({ email: identifier, org: member.organizationId }, key, {
      ...session, subject: member.id, algorithm: 'HS256', expiresIn: '45m',
    });
    return { token, user: view(member) };
  }
  async function authenticate(authorization) {
    const bearer = /^Bearer ([\w.-]{1,2048})$/i.exec(authorization ?? '');
    if (!bearer) return null;
    const key = await getSigningKey();
    let claims;
    try {
      claims = jwt.verify(bearer[1], key, { ...session, algorithms: ['HS256'] });
    } catch {
      return null;
    }
    if (!OBJECT_ID.test(claims?.sub) || (claims.org !== null && !OBJECT_ID.test(claims.org)) ||
        typeof claims.email !== 'string') return null;
    const record = await getUser(claims.email, claims.sub);
    const member = principal(record, claims.org, allowedClients, enableAccounts, canSubmitClaims, contractWritesEnabled);
    return member?.id === claims.sub ? { ...member, identifier: claims.email } : null;
  }

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  app.post('/api/login', async (req, res) => {
    // The Lambda adapter supplies the decoded request body as a Buffer.
    if (!req.is('application/json') || !Buffer.isBuffer(req.body) || req.body.length > 4096) {
      return res.status(400).json({ error: 'Invalid sign-in.' });
    }
    let input;
    try {
      input = JSON.parse(req.body.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Invalid sign-in.' });
    }
    const { email, password, org } = input ?? {};
    if (typeof email !== 'string' || email.length > 254 ||
        typeof password !== 'string' || !password || Buffer.byteLength(password) > 72) {
      return res.status(400).json({ error: 'Invalid sign-in.' });
    }
    const suppliedIdentifier = email.trim();
    const identifier = suppliedIdentifier.includes('@') ? suppliedIdentifier.toLowerCase() : suppliedIdentifier;
    const record = identifier && getLoginUser
      ? await getLoginUser(identifier, password)
      : await verifySessionLogin(identifier ? await getUser(identifier) : null, password);
    if (!record?.active) return res.status(401).json({ error: 'Invalid sign-in.' });
    const selection = org == null || org === '' ? undefined
      : typeof org === 'string' && OBJECT_ID.test(org) ? org.toLowerCase() : null;
    const member = principal(record, selection, allowedClients, enableAccounts, canSubmitClaims, contractWritesEnabled);
    if (!member) return res.status(401).json({ error: 'Invalid sign-in.' });
    return res.json(await sessionResponse(identifier, member));
  });
  app.post('/api/verifyToken', async (req, res) => {
    const member = await authenticate(req.get('Authorization'));
    if (!member) return res.status(401).json({ error: 'Sign in to continue.' });
    return res.json({ user: view(member) });
  });
  if (enableAccounts) app.post('/api/session/account', async (req, res) => {
    const subject = await authenticate(req.get('Authorization'));
    if (!subject) return res.status(401).json({ error: 'Sign in to continue.' });
    let accountId;
    try {
      if (!req.is('application/json') || !Buffer.isBuffer(req.body) || req.body.length > 256) throw new Error();
      ({ accountId } = JSON.parse(req.body.toString('utf8')));
    } catch {
      return res.status(400).json({ error: 'Select an account.' });
    }
    const selected = subject.user.accounts.find(account => account._id === accountId);
    if (!selected) return res.status(403).json({ error: 'This account is unavailable.' });
    const record = await getUser(subject.identifier, subject.id);
    const member = principal(record, selected._id, allowedClients, enableAccounts, canSubmitClaims, contractWritesEnabled);
    if (member?.id !== subject.id) return res.status(403).json({ error: 'This account is unavailable.' });
    return res.json(await sessionResponse(subject.identifier, member));
  });
  app.use((_error, _req, res, _next) => {
    console.error('Fiducia360 staging session request failed');
    return res.status(502).json({ error: 'The staging service could not complete this request.' });
  });
  return { handle: serverless(app), authenticate };
}

module.exports = { createExpressSessions, verifySessionLogin };
