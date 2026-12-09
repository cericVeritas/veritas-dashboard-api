const OBJECT_ID = /^[a-f0-9]{24}$/i;
const CLIENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SUBMISSION_ID = /^[a-f0-9]{64}$/;
const STATUSES = new Set([
    'ALL', 'INTAKE_PENDING', 'NO_FINAL_RESULT', 'FAILED', 'HELD',
    'AWAITING_DELIVERY', 'DELIVERED', 'DELIVERED_WITH_EXCEPTIONS', 'COMPLETE',
]);

function readFilters(query) {
    const status = query.status ?? 'ALL';
    if (!STATUSES.has(status)) return null;

    const filters = { status };
    for (const key of ['start', 'end']) {
        if (query[key] === undefined) continue;
        if (typeof query[key] !== 'string' || !/^\d{1,15}$/.test(query[key])) return null;
        filters[key] = Number(query[key]);
    }
    if (filters.start > filters.end) return null;

    if (query.cursor !== undefined) {
        if (typeof query.cursor !== 'string' || !/^[\w-]{1,256}$/.test(query.cursor)) return null;
        try {
            const cursor = JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8'));
            if (!SUBMISSION_ID.test(cursor?.submissionId ?? '') || !Number.isSafeInteger(cursor?.recentAt)) return null;
            filters.cursor = { submissionId: cursor.submissionId, recentAt: cursor.recentAt };
        } catch {
            return null;
        }
    }
    return filters;
}

function createSubmissionsHandler({ organizationClients, findMembership, invokeList }) {
    return async (req, res) => {
        res.set('Cache-Control', 'private, no-store');
        const { organizationId } = req.params;
        const userId = req.user?._id ?? req.user?.id;
        if (!OBJECT_ID.test(userId ?? '')) {
            return res.status(403).json({ error: 'Claims submissions are unavailable for this organization.' });
        }
        if (!OBJECT_ID.test(organizationId)) {
            return res.status(400).json({ error: 'Invalid organization.' });
        }
        const filters = readFilters(req.query);
        if (!filters) {
            return res.status(400).json({ error: 'Invalid submission filters.' });
        }

        try {
            const clientId = organizationClients.get(organizationId.toLowerCase());
            if (!CLIENT_ID.test(clientId ?? '') || !(await findMembership(userId, organizationId))) {
                return res.status(403).json({ error: 'Claims submissions are unavailable for this organization.' });
            }
            const result = await invokeList({ ...filters, clientId });
            if (result?.error === 'INVALID_SUBMISSION_FILTERS') {
                return res.status(400).json({ error: 'Invalid submission filters.' });
            }
            if (!Array.isArray(result?.items) || result.items.some(item => item?.clientId !== clientId)) {
                throw new Error('Unexpected submissions response');
            }

            const next = result.nextCursor;
            const nextCursor = SUBMISSION_ID.test(next?.submissionId ?? '') && Number.isSafeInteger(next.recentAt)
                ? Buffer.from(JSON.stringify({ submissionId: next.submissionId, recentAt: next.recentAt })).toString('base64url')
                : null;
            return res.json({ items: result.items, nextCursor });
        } catch {
            return res.status(502).json({ error: 'Claims submissions could not be loaded.' });
        }
    };
}

module.exports = { createSubmissionsHandler };
