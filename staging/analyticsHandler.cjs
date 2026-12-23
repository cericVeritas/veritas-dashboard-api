const { DynamoDBClient, QueryCommand } = require('@aws-sdk/client-dynamodb');
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { claimDimensions, projectClaim, summarizeAnalytics } = require('./claimAnalytics.cjs');
const { organizationClientMap } = require('./membership.cjs');

function pilotAnalyticsClients() {
    if (!process.env.PILOT_MONGO_ACCOUNT_CLIENTS) return [];
    const { pilotDirectoryClients, pilotProvisioningSlots } = require('./pilotMongoMembership.cjs');
    const slots = pilotProvisioningSlots(process.env.PILOT_MONGO_PROVISIONING_SLOTS);
    return pilotDirectoryClients(process.env.PILOT_MONGO_ACCOUNT_CLIENTS, slots).values();
}

const dynamo = new DynamoDBClient();
const s3 = new S3Client();
const clients = process.env.FIDUCIA360_MEMBERSHIP_SOURCE === 'mongodb'
    ? new Set(organizationClientMap(process.env.CLAIMS_ENGINE_ORGANIZATION_CLIENTS).values())
    : new Set([process.env.FIXTURE_CLIENT_A, process.env.FIXTURE_CLIENT_B,
        ...pilotAnalyticsClients()]);
const MAX_SUBMISSIONS = 200;
const MAX_CLAIMS = 2500;
const MAX_OBJECT_BYTES = 12 * 1024 * 1024;

async function inBatches(rows, size, action) {
    const results = [];
    for (let start = 0; start < rows.length; start += size) {
        results.push(...await Promise.all(rows.slice(start, start + size).map(action)));
    }
    return results;
}

async function completedSubmissions(clientId, filters, signal) {
    const ids = new Set();
    let cursor;
    do {
        const reply = await dynamo.send(new QueryCommand({
            TableName: process.env.ANALYTICS_TRANSACTION_TABLE,
            IndexName: 'RecentSubmissions',
            KeyConditionExpression: 'recentScope = :scope AND recentAt BETWEEN :from AND :through',
            FilterExpression: 'clientId = :client AND workflowStatus = :done',
            ProjectionExpression: 'submissionId,clientId',
            ExpressionAttributeValues: {
                ':scope': { S: 'ALL' }, ':from': { N: String(filters.from) }, ':through': { N: String(filters.through) },
                ':client': { S: clientId }, ':done': { S: 'SUCCEEDED' },
            },
            ExclusiveStartKey: cursor,
        }), { abortSignal: signal });
        for (const row of reply.Items ?? []) {
            const id = row.submissionId?.S;
            if (row.clientId?.S !== clientId || !/^[a-f0-9]{64}$/.test(id ?? '')) throw new Error('Invalid analytics catalog');
            ids.add(id);
        }
        if (ids.size > MAX_SUBMISSIONS) return null;
        cursor = reply.LastEvaluatedKey;
    } while (cursor && Object.keys(cursor).length);
    return [...ids];
}

async function read(key, signal) {
    const response = await s3.send(new GetObjectCommand({
        Bucket: process.env.ANALYTICS_CLAIMS_BUCKET,
        Key: key,
    }), { abortSignal: signal });
    if (!response.Body || response.ContentLength > MAX_OBJECT_BYTES) {
        response.Body?.destroy();
        throw new Error('Unexpected analytics artifact size');
    }
    return response.Body.transformToString();
}

async function submissionManifest(id, clientId, signal) {
    const work = 'work/' + id + '/';
    const job = JSON.parse(await read(work + 'submission.json', signal));
    const prefix = 'archive/' + clientId + '/';
    if (job.client !== clientId || !job.archiveKey?.startsWith(prefix) || job.archiveKey.slice(prefix.length).includes('/')) {
        throw new Error('Analytics submission belongs to a different client');
    }
    const manifest = await read(work + 'claims.jsonl', signal);
    const ordinals = manifest.split('\n').filter(line => line.trim()).map(line => JSON.parse(line).ordinal);
    if (new Set(ordinals).size !== ordinals.length || ordinals.some(n => !Number.isSafeInteger(n) || n < 0)) {
        throw new Error('Invalid analytics manifest');
    }
    return { work, archive: job.archiveKey, ordinals };
}

async function submissionClaims({ work, archive, ordinals }, memberKey, signal) {
    if (!ordinals.length) return [];

    const metadata = claimDimensions(await read(archive, signal));
    return inBatches(ordinals, 8, async ordinal => {
        const decision = JSON.parse(await read(work + 'decisions/' + ordinal + '.json', signal));
        if (decision.status !== 'PRICED') return null;
        const claim = JSON.parse(await read(work + 'claims/' + ordinal + '.json', signal));
        return projectClaim(claim, decision, metadata.get(claim.reference), memberKey);
    });
}

exports.handler = async ({ clientId, filters, memberKey }) => {
    if (typeof clientId !== 'string' || !clients.has(clientId) || !/^[a-f0-9]{64}$/.test(memberKey ?? '')
        || !Number.isSafeInteger(filters?.from) || !Number.isSafeInteger(filters?.through)
        || filters.through < filters.from || filters.through - filters.from >= 90 * 86400000) {
        return { error: 'INVALID_ANALYTICS_FILTERS' };
    }

    const signal = AbortSignal.timeout(15000);
    const ids = await completedSubmissions(clientId, filters, signal);
    if (!ids) return { error: 'ANALYTICS_RANGE_TOO_LARGE' };
    const manifests = await inBatches(ids, 12, id => submissionManifest(id, clientId, signal));
    if (manifests.reduce((count, item) => count + item.ordinals.length, 0) > MAX_CLAIMS) {
        return { error: 'ANALYTICS_RANGE_TOO_LARGE' };
    }
    const claims = (await inBatches(manifests, 4, item => submissionClaims(item, memberKey, signal))).flat().filter(Boolean);
    return { clientId, ...summarizeAnalytics(claims, filters) };
};
