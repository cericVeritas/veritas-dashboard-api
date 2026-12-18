const express = require('express');
const serverless = require('serverless-http');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { verifyPassword } = require('../services/verifyPassword.cjs');

const OBJECT_ID = /^[a-f0-9]{24}$/;
const SESSION = { issuer: 'fiducia360-staging', audience: 'fiducia360-staging-api' };
// Keep unknown accounts on the same password verification path.
const UNKNOWN_ACCOUNT_HASH = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

function principal(record, organizationId, allowedClients) {
  if (!record?.active || !OBJECT_ID.test(record.id) || !Array.isArray(record.memberships)) return null;
  const memberships = record.memberships.filter(membership =>
    membership.active === true && OBJECT_ID.test(membership.organizationId) &&
    allowedClients.has(membership.clientId) && ['operator', 'reader'].includes(membership.role));
  const membership = organizationId
    ? memberships.find(candidate => candidate.organizationId === organizationId)
    : memberships[0];
  if (!membership) return null;

  const canWrite = membership.role === 'operator';
  return {
    id: record.id, organizationId: membership.organizationId, clientId: membership.clientId, canWrite,
    user: {
      _id: record.id, username: record.name, firstname: record.firstname, lastname: record.lastname,
      roles: ['user'], accountId: [],
      organization: { _id: membership.organizationId, name: membership.organizationName },
      permissions: { manageContracts: canWrite, submitClaims: canWrite },
    },
  };
}

function createExpressSessions({ getUser, getSigningKey, allowedClients, session = SESSION }) {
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
    if (!OBJECT_ID.test(claims?.sub) || !OBJECT_ID.test(claims.org) || typeof claims.email !== 'string') return null;
    const member = principal(await getUser(claims.email, claims.sub), claims.org, allowedClients);
    return member?.id === claims.sub ? member : null;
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
        typeof password !== 'string' || !password || Buffer.byteLength(password) > 72 ||
        (org != null && (typeof org !== 'string' || !OBJECT_ID.test(org)))) {
      return res.status(400).json({ error: 'Invalid sign-in.' });
    }
    const suppliedIdentifier = email.trim();
    const identifier = suppliedIdentifier.includes('@') ? suppliedIdentifier.toLowerCase() : suppliedIdentifier;
    const record = identifier ? await getUser(identifier) : null;
    const valid = await verifyPassword(password, record?.passwordHash ?? UNKNOWN_ACCOUNT_HASH, bcrypt.compare);
    if (!valid || !record?.active) return res.status(401).json({ error: 'Invalid sign-in.' });
    const member = principal(record, org, allowedClients);
    if (!member) return res.status(403).json({ error: 'Sign-in is unavailable for this organization.' });

    const key = await getSigningKey();
    const token = jwt.sign({ email: identifier, org: member.organizationId }, key, {
      ...session, subject: member.id, algorithm: 'HS256', expiresIn: '45m',
    });
    return res.json({ token, user: member.user });
  });
  app.post('/api/verifyToken', async (req, res) => {
    const member = await authenticate(req.get('Authorization'));
    if (!member) return res.status(401).json({ error: 'Sign in to continue.' });
    return res.json({ user: member.user });
  });
  app.use((_error, _req, res, _next) => {
    console.error('Fiducia360 staging session request failed');
    return res.status(502).json({ error: 'The staging service could not complete this request.' });
  });
  return { handle: serverless(app), authenticate };
}

module.exports = { createExpressSessions };
