const assert = require('node:assert/strict');
const test = require('node:test');
const { createSubmissionsHandler } = require('../services/claimsSubmissions.cjs');

const org = 'a'.repeat(24);
const user = 'b'.repeat(24);
const id = 'c'.repeat(64);

function response() {
    return {
        statusCode: 200,
        set(key, value) { this[key] = value; return this; },
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
}

test('resolves the client from membership and forwards the status and cursor', async () => {
    const req = { params: { organizationId: org }, user: { _id: user }, query: {
        clientId: 'other-client', start: '100', end: '900', status: 'DELIVERED',
        cursor: Buffer.from(JSON.stringify({ submissionId: id, recentAt: 400 })).toString('base64url'),
    } };
    const res = response();
    await createSubmissionsHandler({
        organizationClients: new Map([[org, 'staging-client']]),
        findMembership: async (member, organization) => member === user && organization === org,
        invokeList: async input => {
            assert.deepEqual(input, { clientId: 'staging-client', start: 100, end: 900, status: 'DELIVERED',
                cursor: { submissionId: id, recentAt: 400 } });
            return { items: [{ clientId: 'staging-client', submissionId: id }],
                nextCursor: { submissionId: id, recentAt: 100 } };
        },
    })(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res['Cache-Control'], 'private, no-store');
    assert.deepEqual(JSON.parse(Buffer.from(res.body.nextCursor, 'base64url')), { submissionId: id, recentAt: 100 });
});

test('denies a nonmember before invoking Lambda', async () => {
    const res = response();
    await createSubmissionsHandler({
        organizationClients: new Map([[org, 'staging-client']]),
        findMembership: async () => false,
        invokeList: async () => assert.fail('Lambda must not be called'),
    })({ params: { organizationId: org }, user: { _id: user }, query: {} }, res);
    assert.equal(res.statusCode, 403);
});

test('does not return results from another client', async () => {
    const res = response();
    await createSubmissionsHandler({
        organizationClients: new Map([[org, 'staging-client']]),
        findMembership: async () => true,
        invokeList: async () => ({ items: [{ clientId: 'other-client', submissionId: id }] }),
    })({ params: { organizationId: org }, user: { _id: user }, query: {} }, res);
    assert.equal(res.statusCode, 502);
    assert.deepEqual(Object.keys(res.body), ['error']);
});
