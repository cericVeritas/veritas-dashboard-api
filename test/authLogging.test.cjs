const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { test } = require('node:test');
const { inspect } = require('node:util');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const signingSecret = randomBytes(32).toString('hex');
process.env.TOKEN_SECRET = signingSecret;
process.env.TOKEN_EXPIRATION_TIME = '15m';
process.env.NODE_API = '/api';

// Load the same modules as the service, without starting Express or connecting to MongoDB.
const load = require('esm-wallaby')(module, { cache: false });
const SecurityController = load('../controllers/SecurityController.js').default;
const { authorize, authorizeFeature } = load('../security/SecurityManager.js');
const Logger = load('../classes/Logger.js').default;
const UserModel = load('../models/UserModel.js').default;
const OrganizationModel = load('../models/OrganizationModel.js').default;
const { getUserWithToken } = load('../services/userHelpers.js');
const { signToken } = load('../services/jwtHelpers.js');
const properties = load('../properties.js').default;
const { registrationGrants } = require('../services/featureRoles.cjs');

const password = randomBytes(24).toString('hex');
const passwordHash = bcrypt.hashSync(password, 4);
const fixture = {
    _id: '0a10aa11bb22cc33dd44ee55',
    email: 'jwt-log-regression@example.invalid',
    username: 'synthetic-auth-log-test',
    roles: ['user'],
    password: passwordHash,
};
const organization = { _id: '1a10aa11bb22cc33dd44ee55', name: 'Synthetic auth organization' };

const routes = new Map();
SecurityController.init({ post: (path, handler) => routes.set(path, handler) });
const handle = (route, req, res) => routes.get(properties.API + route)(req, res);

function response() {
    return {
        statusCode: 200,
        status(value) { this.statusCode = value; return this; },
        json(body) { this.body = body; return this; },
    };
}

function captureLogs(t) {
    const entries = [];
    const capture = (...values) => { entries.push(values); };

    for (const level of ['log', 'debug', 'info', 'warn', 'error']) {
        t.mock.method(console, level, capture);
    }
    t.mock.method(Logger, 'error', capture);

    return entries;
}

function useSyntheticUser(t) {
    const original = UserModel.model;
    UserModel.model = {
        findOne(query) {
            if (query.email === fixture.email) return Promise.resolve({ _doc: fixture });
            if (query._id === fixture._id) {
                return { select(fields) {
                    assert.equal(fields, '-password');
                    const { password: _, ...user } = fixture;
                    return Promise.resolve({ _id: user._id, _doc: user });
                } };
            }
            throw new Error('Unexpected synthetic user query');
        },
    };
    t.after(() => { UserModel.model = original; });
    t.mock.method(OrganizationModel, 'findByUser', async id => {
        assert.equal(id, fixture._id);
        return [organization];
    });
}

function assertSensitiveValuesAbsent(logs, ...extra) {
    const output = inspect(logs, { depth: null, maxStringLength: null });
    for (const value of [signingSecret, password, passwordHash, fixture.email, fixture._id,
        fixture.username, organization._id, organization.name, ...extra]) {
        assert.ok(!output.includes(value), 'API logs must exclude authentication and user data');
    }
}

test('login, verification and authorization return the authenticated user without logging it', async t => {
    const logs = captureLogs(t);
    useSyntheticUser(t);
    t.mock.method(OrganizationModel, 'findByUserAndId', async (id, org) => {
        assert.equal(id, fixture._id);
        assert.equal(org, organization._id);
        return organization;
    });

    const login = response();
    await handle('/login', { body: { email: fixture.email, password } }, login);
    assert.equal(login.statusCode, 200);
    assert.equal(login.body.user.email, fixture.email);
    assert.equal(login.body.user.organization, organization);
    assert.deepEqual(login.body.user.roles, fixture.roles);
    assert.equal(login.body.user.password, undefined);

    const token = login.body.token;
    assert.equal(jwt.verify(token, signingSecret).id, fixture._id);

    const req = { headers: { authorization: 'Bearer ' + token } };
    const verification = response();
    await handle('/verifyToken', req, verification);
    assert.equal(verification.statusCode, 200);
    assert.equal(verification.body.user._id, fixture._id);

    let authorized = false;
    const protectedResponse = response();
    await authorize('user')[0](req, protectedResponse, () => { authorized = true; });
    assert.equal(authorized, true);
    assert.equal(req.user.id, fixture._id);
    assertSensitiveValuesAbsent(logs, token);
});

test('login with a selected organization looks it up through the authenticated membership', async t => {
    const logs = captureLogs(t);
    useSyntheticUser(t);
    const findOne = t.mock.fn(async query => {
        assert.deepEqual(query, { _id: organization._id, _users: fixture._id });
        return organization;
    });
    t.mock.method(OrganizationModel, 'get', () => assert.fail('Organization lookup must check membership'));
    const original = OrganizationModel.model;
    OrganizationModel.model = { findOne };
    t.after(() => { OrganizationModel.model = original; });

    const login = response();
    await handle('/login', { body: { email: fixture.email, password, org: organization._id } }, login);

    assert.equal(login.statusCode, 200);
    assert.equal(login.body.user.organization, organization);
    assert.equal(login.body.user.password, undefined);
    assert.equal(jwt.verify(login.body.token, signingSecret).id, fixture._id);
    assert.equal(findOne.mock.callCount(), 1);
    assert.equal(OrganizationModel.findByUser.mock.callCount(), 0);
    assertSensitiveValuesAbsent(logs, login.body.token);
});

test('login issues an unscoped session for unavailable or malformed organization selections', async t => {
    const logs = captureLogs(t);
    useSyntheticUser(t);
    const other = '2a10aa11bb22cc33dd44ee55';
    const missing = '3a10aa11bb22cc33dd44ee55';
    const membershipLookups = [];
    t.mock.method(OrganizationModel, 'findByUserAndId', async (userId, orgId) => {
        assert.equal(userId, fixture._id);
        membershipLookups.push(orgId);
        return null;
    });
    t.mock.method(OrganizationModel, 'get', () => assert.fail('Organization lookup must check membership'));

    for (const org of [other, missing, 'malformed', { _id: organization._id }]) {
        const login = response();
        await handle('/login', { body: { email: fixture.email, password, org } }, login);
        assert.equal(login.statusCode, 200);
        assert.equal(login.body.user.organization, null);
        assert.deepEqual(login.body.user.roles, [...fixture.roles, 'contract-portal']);
        assert.equal(jwt.verify(login.body.token, signingSecret).org, null);

        const refreshed = response();
        await handle('/verifyToken', { headers: { authorization: 'Bearer ' + login.body.token } }, refreshed);
        assert.equal(refreshed.body.user.organization, null);
        assert.deepEqual(refreshed.body.user.roles, login.body.user.roles);
        assertSensitiveValuesAbsent(logs, login.body.token);
    }
    assert.deepEqual(membershipLookups, [other, missing]);
    assert.equal(OrganizationModel.findByUser.mock.callCount(), 0);
    assertSensitiveValuesAbsent(logs, other, missing);
});

test('legacy login grants Contract Portal access for a user with no organization memberships', async t => {
    useSyntheticUser(t);
    t.mock.method(OrganizationModel, 'findByUser', async () => []);
    const login = response();
    await handle('/login', { body: { email: fixture.email, password } }, login);
    assert.equal(login.statusCode, 200);
    assert.equal(login.body.user.organization, null);
    assert.deepEqual(login.body.user.roles, ['user', 'contract-portal']);
    assert.deepEqual(fixture.roles, ['user']);
    assert.equal(jwt.verify(login.body.token, signingSecret).org, null);
});

test('login verifies the password before checking a selected organization', async t => {
    const logs = captureLogs(t);
    useSyntheticUser(t);
    t.mock.method(OrganizationModel, 'findByUserAndId', () => assert.fail('Invalid credentials reached membership lookup'));
    t.mock.method(OrganizationModel, 'get', () => assert.fail('Invalid credentials reached organization lookup'));
    const wrongPassword = randomBytes(24).toString('hex');
    const denied = response();
    await handle('/login', { body: { email: fixture.email, password: wrongPassword, org: organization._id } }, denied);

    assert.equal(denied.statusCode, 401);
    assert.equal(denied.body.token, undefined);
    assertSensitiveValuesAbsent(logs, wrongPassword);
});

test('feature authorization uses the current user roles without requiring an organization', async t => {
    let currentRoles = ['settings'];
    t.mock.method(UserModel, 'get', async id => {
        assert.equal(id, fixture._id);
        return { roles: currentRoles };
    });
    const requireSettings = authorizeFeature('settings');
    const req = { user: { id: fixture._id, roles: ['admin', 'settings'], org: null } };
    let permitted = false;
    await requireSettings(req, response(), () => { permitted = true; });
    assert.equal(permitted, true);

    currentRoles = ['admin', 'analytics'];
    const rejected = response();
    await requireSettings(req, rejected, () => assert.fail('A removed feature role was accepted'));
    assert.equal(rejected.statusCode, 403);
});

test('profile updates preserve stored roles and account grants', async t => {
    const original = UserModel.model;
    const update = t.mock.fn(async () => ({ username: 'Updated name' }));
    UserModel.model = { findOneAndUpdate: update };
    t.after(() => { UserModel.model = original; });

    await UserModel.update({
        _id: fixture._id, username: 'Updated name', roles: ['settings'], accountId: ['1'.repeat(24)],
        $set: { roles: ['settings'] },
    });
    assert.deepEqual(update.mock.calls[0].arguments, [
        { _id: fixture._id }, { $set: { username: 'Updated name' } }, { runValidators: true },
    ]);
});

test('registration grants roles only from a current invitation for the same email', () => {
    const accountId = '4'.repeat(24);
    const now = Date.now();
    const invite = { email: fixture.email, role: 'map-view', accountId: [accountId], expires: new Date(now + 60_000) };
    assert.deepEqual(registrationGrants(fixture.email, false, null, now), { roles: ['user'], accountId: [] });
    assert.deepEqual(registrationGrants(fixture.email, true, invite, now), { roles: ['user', 'map-view'], accountId: [accountId] });
    assert.equal(registrationGrants('other@example.invalid', true, invite, now), null);
    assert.equal(registrationGrants(fixture.email, true, { ...invite, acceptedAt: new Date(now) }, now), null);
    assert.equal(registrationGrants(fixture.email, true, invite, now + 60_000), null);
});

test('issuing a user token preserves the signed claims without logging the signing inputs', async t => {
    const logs = captureLogs(t);
    useSyntheticUser(t);

    const result = await getUserWithToken(fixture);
    const decoded = jwt.verify(result.token, signingSecret);
    assert.equal(decoded._id, fixture._id);
    assert.equal(decoded.organization._id, organization._id);
    assert.equal(decoded.password, undefined);
    assertSensitiveValuesAbsent(logs, result.token);
});

test('auth errors retain their responses and log fixed diagnostics', async t => {
    const logs = captureLogs(t);
    useSyntheticUser(t);

    const wrongPassword = randomBytes(24).toString('hex');
    const denied = response();
    await handle('/login', { body: { email: fixture.email, password: wrongPassword } }, denied);
    assert.equal(denied.statusCode, 401);

    const malformed = randomBytes(32).toString('hex');
    const badRequest = { headers: { authorization: 'Bearer ' + malformed } };
    const rejected = response();
    await handle('/verifyToken', badRequest, rejected);
    assert.equal(rejected.body.success, false);
    assert.equal(rejected.body.user, null);

    const authorization = response();
    await authorize('user')[0](badRequest, authorization, () => assert.fail('Unexpected authorization'));
    assert.equal(authorization.statusCode, 401);

    const token = signToken({ id: fixture._id, roles: fixture.roles });
    t.mock.method(UserModel.model, 'findOne', () => {
        throw new Error([signingSecret, fixture.email, fixture._id, token].join(' '));
    });
    const lookupFailure = response();
    await handle('/login', { body: { email: fixture.email, password } }, lookupFailure);
    assert.equal(lookupFailure.statusCode, 500);

    const verifyFailure = response();
    await handle('/verifyToken', { headers: { authorization: 'Bearer ' + token } }, verifyFailure);
    assert.equal(verifyFailure.body.success, false);

    assertSensitiveValuesAbsent(logs, wrongPassword, malformed, token);
    assert.deepEqual(logs, [
        ['Login request failed'],
        ['Token verification failed'],
        ['Login request failed'],
        ['Token verification failed'],
    ]);
});

test('retiring the previous signing key invalidates existing sessions on both verification paths', async t => {
    const logs = captureLogs(t);
    useSyntheticUser(t);
    t.mock.method(OrganizationModel, 'findByUserAndId', async () => organization);

    const previousKey = randomBytes(32).toString('hex');
    const previousToken = jwt.sign({ id: fixture._id, roles: fixture.roles }, previousKey, {
        expiresIn: '15m',
    });
    const previousRequest = { headers: { authorization: 'Bearer ' + previousToken } };
    const previousVerification = response();
    await handle('/verifyToken', previousRequest, previousVerification);
    assert.equal(previousVerification.body.success, false);
    assert.equal(previousVerification.body.user, null);

    const denied = response();
    await authorize('user')[0](previousRequest, denied, () => assert.fail('An old session was authorized'));
    assert.equal(denied.statusCode, 401);
    assert.equal(previousRequest.user, undefined);

    const login = response();
    await handle('/login', { body: { email: fixture.email, password } }, login);
    assert.equal(login.statusCode, 200);
    const currentToken = login.body.token;
    const currentRequest = { headers: { authorization: 'Bearer ' + currentToken } };
    const currentVerification = response();
    await handle('/verifyToken', currentRequest, currentVerification);
    assert.equal(currentVerification.statusCode, 200);
    assert.equal(currentVerification.body.user._id, fixture._id);

    let allowed = false;
    await authorize('user')[0](currentRequest, response(), () => { allowed = true; });
    assert.equal(allowed, true);
    assert.equal(currentRequest.user.id, fixture._id);
    assertSensitiveValuesAbsent(logs, previousKey, previousToken, currentToken);
});

test('database startup and connection failures omit credential-bearing connection details', async t => {
    const logs = captureLogs(t);
    t.mock.method(Logger, 'info', (...values) => { logs.push(values); });

    const databasePassword = randomBytes(24).toString('hex');
    const databaseUrl = 'mongodb://synthetic-user:' + databasePassword + '@example.invalid/synthetic';
    const originalUrl = properties.DB_URL;
    properties.DB_URL = databaseUrl;
    t.after(() => { properties.DB_URL = originalUrl; });

    for (const name of ['User', 'Invite', 'Organization', 'File', 'Code', 'Account']) {
        t.mock.method(load('../models/' + name + 'Model.js').default, 'init', () => {});
    }
    t.mock.method(mongoose, 'connect', async uri => {
        assert.equal(uri, databaseUrl);
        throw new Error('Driver failure with connection options ' + uri);
    });

    const database = load('../classes/database_veritas.js').default;
    await database.init();
    await database.getConnection();

    assert.ok(logs.some(entry => entry[0] === 'Database connection initialized.'));
    assert.ok(logs.some(entry => entry[0] === 'Database connection failed.'));
    assertSensitiveValuesAbsent(logs, databaseUrl, databasePassword, 'Driver failure with connection options');
});
