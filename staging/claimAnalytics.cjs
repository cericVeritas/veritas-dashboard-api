const { createHmac } = require('node:crypto');

const TYPES = new Set(['ALL', 'CPT', 'HCPCS']);
const DAY_MS = 86400000;
const GROUP = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,49}$/;
const STATE = /^[A-Z]{2}$/;

function analyticsFilters(query) {
    const { start, end, group, state, codeType = 'ALL' } = query;
    const readDay = day => {
        if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return NaN;
        const millis = Date.parse(day + 'T00:00:00Z');
        return Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 10) === day ? millis : NaN;
    };
    const from = readDay(start);
    const through = readDay(end);
    if (!Number.isFinite(from) || !Number.isFinite(through) || from > through || through - from >= 90 * DAY_MS
        || (group !== undefined && !GROUP.test(group)) || (state !== undefined && !STATE.test(state))
        || !TYPES.has(codeType)) return null;
    return { from, through: through + DAY_MS - 1, group, state, codeType };
}

function cents(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid claim amount');
    const rounded = Math.sign(value) * Math.round((Math.abs(value) + Math.abs(value) * Number.EPSILON) * 100);
    if (!Number.isSafeInteger(rounded)) throw new Error('Claim amount is out of range');
    return rounded;
}

// Only lookup dimensions are read from the already-validated archive.
// Pricing totals come from the canonical workflow artifacts.
function claimDimensions(edi) {
    const document = edi.replace(/^\uFEFF/, '').trimStart();
    if (!document.startsWith('ISA') || document.length < 106) throw new Error('Invalid archived 837');
    const element = document[3];
    const metadata = new Map();
    const hierarchy = new Map();
    let current = null;
    let providerAddress = false;
    let inClaim = false;
    for (const part of document.split(document[105])) {
        const [kind, ...fields] = part.trim().split(element);
        if (kind === 'ST') {
            hierarchy.clear();
            current = null;
        } else if (kind === 'HL') {
            const [id, parent, level] = fields;
            const inherited = hierarchy.get(parent);
            current = { level, state: inherited?.state ?? '', group: inherited?.group ?? '' };
            hierarchy.set(id, current);
            providerAddress = false;
            inClaim = false;
        } else if (current && kind === 'NM1') {
            providerAddress = !inClaim && current.level === '20' && fields[0] === '85';
        } else if (current && kind === 'N4' && providerAddress) {
            const state = fields[1]?.trim().toUpperCase() ?? '';
            current.state = STATE.test(state) ? state : '';
            providerAddress = false;
        } else if (current && kind === 'SBR' && !inClaim && current.level === '22') {
            const group = fields[2]?.trim() ?? '';
            current.group = GROUP.test(group) ? group : '';
        } else if (current && kind === 'CLM') {
            inClaim = true;
            providerAddress = false;
            const reference = fields[0]?.trim();
            if (!reference) continue;
            const previous = metadata.get(reference);
            if (previous === null || (previous && (previous.group !== current.group || previous.state !== current.state))) {
                metadata.set(reference, null);
            } else {
                metadata.set(reference, { group: current.group, state: current.state });
            }
        }
    }
    return metadata;
}

function codeType(code) {
    if (/^[0-9]{4}[0-9A-Z]$/.test(code)) return 'CPT';
    return /^[A-Z][0-9]{4}$/.test(code) ? 'HCPCS' : null;
}

function projectClaim(claim, decision, dimensions, memberKey) {
    if (decision.status !== 'PRICED') return null;
    if (claim.reference !== decision.claimReference || !Array.isArray(claim.lines) || !Array.isArray(decision.lines)) {
        throw new Error('Claim and pricing decision do not match');
    }

    const priced = new Map(decision.lines.map(line => [line.reference, line]));
    const flat = decision.summary.method === 'FLAT_RATE';
    return {
        state: dimensions?.state ?? '',
        group: dimensions?.group ?? '',
        member: claim.memberId
            ? 'Member ' + createHmac('sha256', memberKey).update(claim.memberId).digest('hex').slice(0, 12).toUpperCase() : '',
        billed: cents(claim.billed),
        savings: cents(decision.summary.savings),
        flat,
        lines: claim.lines.map(line => {
            const code = line.procedureCode?.trim().toUpperCase() ?? '';
            const rate = priced.get(line.reference);
            if (!flat && !rate) throw new Error('Missing pricing decision for service line');
            return { code, type: codeType(code), billed: cents(line.billed), savings: flat ? 0 : cents(rate.savings) };
        }),
    };
}

function summarizeAnalytics(claims, filters) {
    const options = { groups: new Set(), states: new Set() };
    const totals = { claims: 0, billedCents: 0, savingsCents: 0, flatRateClaims: 0 };
    const ranks = { codes: new Map(), members: new Map(), states: new Map(), groups: new Map() };
    const add = (key, rank, billed) => {
        if (key) rank.set(key, (rank.get(key) ?? 0) + billed);
    };
    for (const claim of claims) {
        if (claim.group) options.groups.add(claim.group);
        if (claim.state) options.states.add(claim.state);
        if ((filters.group && filters.group !== claim.group) || (filters.state && filters.state !== claim.state)) continue;

        const lines = filters.codeType === 'ALL' ? claim.lines : claim.lines.filter(line => line.type === filters.codeType);
        if (filters.codeType !== 'ALL' && lines.length === 0) continue;

        const billed = filters.codeType === 'ALL' ? claim.billed : lines.reduce((sum, line) => sum + line.billed, 0);
        const savings = filters.codeType === 'ALL' ? claim.savings : lines.reduce((sum, line) => sum + line.savings, 0);
        totals.claims++;
        totals.billedCents += billed;
        totals.savingsCents += savings;
        if (filters.codeType !== 'ALL' && claim.flat) totals.flatRateClaims++;
        for (const line of lines) add(line.code, ranks.codes, line.billed);
        add(claim.member, ranks.members, billed);
        add(claim.state, ranks.states, billed);
        add(claim.group, ranks.groups, billed);
    }
    if (Object.values(totals).some(value => !Number.isSafeInteger(value))) throw new Error('Analytics totals are out of range');
    return {
        totals,
        options: { groups: [...options.groups].sort(), states: [...options.states].sort() },
        rankings: Object.fromEntries(Object.entries(ranks).map(([key, items]) => [
            key, [...items].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5)
                .map(([label, billedCents]) => ({ label, billedCents })),
        ])),
    };
}

module.exports = { analyticsFilters, claimDimensions, projectClaim, summarizeAnalytics };
