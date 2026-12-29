const { createHash, randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { ObjectId } = require('mongodb');
const { FEATURE_ROLES } = require('../services/featureRoles.cjs');

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const RESEND_DELAY_MS = 60 * 1000;
const DB_TIMEOUT = { maxTimeMS: 3000 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const digest = token => createHash('sha256').update(token).digest('hex');

function signupInput(input) {
  const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
  const firstname = typeof input?.firstname === 'string' ? input.firstname.trim() : '';
  const lastname = typeof input?.lastname === 'string' ? input.lastname.trim() : '';
  if (!EMAIL.test(email) || email.length > 254 ||
      [firstname, lastname].some(name => !name || name.length > 100 || /[\u0000-\u001f\u007f]/u.test(name))) return null;
  return { email, firstname, lastname };
}

function hasValidPassword(password) {
  return typeof password === 'string' && password.length >= 12 &&
    Buffer.byteLength(password, 'utf8') <= 72 && !password.includes('\0');
}

function createPublicSignupDirectory({ getUsers, now = () => new Date() }) {
  async function register(input) {
    const profile = signupInput(input);
    if (!profile) return { status: 400 };
    const users = await getUsers();
    const created = now();
    const token = randomBytes(32).toString('base64url');
    const publicSignup = {
      digest: digest(token),
      expiresAt: new Date(created.getTime() + ONE_DAY_MS),
      resendAfter: new Date(created.getTime() + RESEND_DELAY_MS),
    };
    const id = new ObjectId();
    try {
      await users.insertOne({
        _id: id, ...profile, username: profile.firstname + ' ' + profile.lastname,
        roles: [FEATURE_ROLES.contractPortal], accountId: [], accountGrants: [],
        active: false, isVerified: false, created, updated: created, publicSignup,
      }, DB_TIMEOUT);
      return { status: 202, delivery: { userId: id.toHexString(), email: profile.email, token } };
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
    // Existing users and pending requests inside the resend interval have the same public result.
    const pending = await users.findOneAndUpdate(
      { email: profile.email, active: false, isVerified: false, 'publicSignup.resendAfter': { $lte: created } },
      { $set: { publicSignup, updated: created } },
      { ...DB_TIMEOUT, projection: { _id: 1 }, returnDocument: 'after' },
    );
    return pending
      ? { status: 202, delivery: { userId: pending._id.toHexString(), email: profile.email, token } }
      : { status: 202 };
  }

  async function verify(input) {
    const { userId, token, password } = input ?? {};
    if (typeof userId !== 'string' || !/^[a-f0-9]{24}$/.test(userId) ||
        typeof token !== 'string' || !TOKEN.test(token) || !hasValidPassword(password)) return { status: 400 };
    const users = await getUsers();
    const pending = {
      _id: new ObjectId(userId), active: false, isVerified: false,
      'publicSignup.digest': digest(token), 'publicSignup.expiresAt': { $gt: now() },
    };
    if (!await users.findOne(pending, { ...DB_TIMEOUT, projection: { _id: 1 } })) return { status: 400 };
    const passwordHash = await bcrypt.hash(password, 12);
    const verified = now();
    pending['publicSignup.expiresAt'] = { $gt: verified };
    const result = await users.updateOne(pending, {
      $set: { active: true, isVerified: true, password: passwordHash, updated: verified },
      $unset: { publicSignup: '' },
    }, DB_TIMEOUT);
    return { status: result.modifiedCount === 1 ? 200 : 400 };
  }

  return { register, verify };
}

module.exports = { createPublicSignupDirectory };
