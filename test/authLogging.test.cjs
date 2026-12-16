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
const { authorize } = load('../security/SecurityManager.js');
const Logger = load('../classes/Logger.js').default;
const UserModel = load('../models/UserModel.js').default;
const OrganizationModel = load('../models/OrganizationModel.js').default;
const { getUserWithToken } = load('../services/userHelpers.js');
const { signToken } = load('../services/jwtHelpers.js');
const properties = load('../properties.js').default;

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

    const login = response();
    await handle('/login', { body: { email: fixture.email, password } }, login);
    assert.equal(login.statusCode, 200);
    assert.equal(login.body.user.email, fixture.email);
    assert.equal(login.body.user.organization, organization);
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
