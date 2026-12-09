const { amountCents } = require('./openSearch.cjs');

const STATE_IDS = new Set('01 02 04 05 06 08 09 10 11 12 13 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40 41 42 44 45 46 47 48 49 50 51 53 54 55 56'.split(' '));
const CODE_FIELD = 'HCPCS_Cd.keyword';
const SETTING_FIELD = 'Place_Of_Srvc.keyword';
const ALLOWED_FIELD = 'Avg_Mdcr_Alowd_Amt';
const settingNames = { F: 'facility', O: 'nonFacility' };

function isStateId(state) {
    return STATE_IDS.has(state);
}

function summary(row) {
    const services = Number.isSafeInteger(row.Tot_Srvcs) && row.Tot_Srvcs > 0 ? row.Tot_Srvcs : null;
    const total = amount => services !== null && typeof amount === 'number' ? amountCents(services * amount) : null;
    return {
        services,
        providers: Number.isSafeInteger(row.Tot_Rndrng_Prvdrs) && row.Tot_Rndrng_Prvdrs >= 0
            ? row.Tot_Rndrng_Prvdrs
            : null,
        averageAllowedCents: amountCents(row[ALLOWED_FIELD]),
        submittedCents: total(row.Avg_Sbmtd_Chrg),
        allowedCents: total(row[ALLOWED_FIELD]),
    };
}

function requireComplete(response) {
    if (response.timed_out || response._shards?.failed > 0) {
        throw new Error('Incomplete geographic pricing search');
    }
}

async function lookupRegions(search, code) {
    const response = await search('/cms_geosvc/_search', JSON.stringify({
        size: 256,
        timeout: '4s',
        track_total_hits: true,
        query: { bool: { filter: [
            { term: { [CODE_FIELD]: code } },
            { terms: { [SETTING_FIELD]: ['F', 'O'] } },
        ] } },
        _source: [
            'HCPCS_Desc', 'Rndrng_Prvdr_Geo_Lvl', 'Rndrng_Prvdr_Geo_Cd', 'Place_Of_Srvc',
            'Tot_Srvcs', 'Tot_Rndrng_Prvdrs', 'Avg_Sbmtd_Chrg', ALLOWED_FIELD,
        ],
    }));
    requireComplete(response);
    const rows = response.hits?.hits;
    if (!Array.isArray(rows) || response.hits.total?.value !== rows.length) {
        throw new Error('Invalid geographic pricing results');
    }

    const national = {};
    const states = {};
    let description = '';
    for (const hit of rows) {
        const row = hit._source;
        const setting = Object.hasOwn(settingNames, row.Place_Of_Srvc) ? settingNames[row.Place_Of_Srvc] : null;
        if (!setting) continue;

        const state = row.Rndrng_Prvdr_Geo_Cd;
        const target = row.Rndrng_Prvdr_Geo_Lvl === 'National' ? national :
            row.Rndrng_Prvdr_Geo_Lvl === 'State' && isStateId(state) ? (states[state] ??= {}) : null;
        if (!target) continue;

        if (target[setting]) throw new Error('Duplicate geographic pricing rate');
        target[setting] = summary(row);
        if (!description && typeof row.HCPCS_Desc === 'string') description = row.HCPCS_Desc.trim();
    }

    return { code, description, national, states };
}

async function lookupProviderRanges(search, code, state) {
    const response = await search('/cms/_search', JSON.stringify({
        size: 0,
        timeout: '4s',
        query: { bool: { filter: [
            { term: { [CODE_FIELD]: code } },
            { term: { 'Rndrng_Prvdr_State_FIPS.keyword': state } },
            { range: { [ALLOWED_FIELD]: { gt: 0 } } },
        ] } },
        aggs: {
            settings: {
                filters: { filters: {
                    facility: { term: { [SETTING_FIELD]: 'F' } },
                    nonFacility: { term: { [SETTING_FIELD]: 'O' } },
                } },
                aggs: { allowed: { stats: { field: ALLOWED_FIELD } } },
            },
        },
    }));
    requireComplete(response);
    const buckets = response.aggregations?.settings?.buckets;
    if (!buckets) throw new Error('Invalid geographic provider-rate results');

    const ranges = Object.fromEntries(Object.values(settingNames).map(setting => {
        const metric = buckets[setting]?.allowed;
        return [setting, metric?.count > 0 ? {
            lowestCents: amountCents(metric.min),
            highestCents: amountCents(metric.max),
        } : null];
    }));
    return { code, state, ranges };
}

function createPriceMap(search) {
    return (code, state) => state ? lookupProviderRanges(search, code, state) : lookupRegions(search, code);
}

module.exports = { createPriceMap, isStateId };
