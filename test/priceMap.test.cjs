const assert = require('node:assert/strict');
const test = require('node:test');
const { createPriceMap, isStateId } = require('../staging/priceMap.cjs');

const hit = (level, state, setting, rate) => ({
    _source: {
        Rndrng_Prvdr_Geo_Lvl: level, Rndrng_Prvdr_Geo_Cd: state, Place_Of_Srvc: setting,
        HCPCS_Desc: 'CT scan', Tot_Srvcs: 10, Tot_Rndrng_Prvdrs: 4,
        Avg_Sbmtd_Chrg: 131.2402, Avg_Mdcr_Alowd_Amt: rate, ignored: 'not returned',
    },
});

test('returns exact national and state rates without adding state rows into national totals', async () => {
    const rows = [
        hit('National', null, 'F', 92.870885171), hit('National', null, 'O', 216.11721983),
        hit('State', '13', 'F', 91.679026995), hit('State', '13', 'O', 164.02626499),
        hit('State', '78', 'F', 78.22),
    ];
    const map = createPriceMap(async (url, body) => {
        assert.equal(url, '/cms_geosvc/_search');
        const query = JSON.parse(body);
        assert.deepEqual(query.query.bool.filter[0], { term: { 'HCPCS_Cd.keyword': '74177' } });
        assert.deepEqual(query.query.bool.filter[1], { terms: { 'Place_Of_Srvc.keyword': ['F', 'O'] } });
        assert.equal(query._source.includes('Rndrng_NPI'), false);
        return { hits: { total: { value: rows.length }, hits: rows } };
    });
    const data = await map('74177');
    assert.equal(data.description, 'CT scan');
    assert.equal(data.national.facility.averageAllowedCents, 9287);
    assert.equal(data.national.facility.services, 10);
    assert.equal(data.national.facility.submittedCents, 131240);
    assert.equal(data.national.facility.allowedCents, 92871);
    assert.equal(data.national.nonFacility.averageAllowedCents, 21612);
    assert.deepEqual(Object.keys(data.states), ['13']);
    assert.equal(data.states['13'].facility.averageAllowedCents, 9168);
    assert.equal(data.states['13'].nonFacility.averageAllowedCents, 16403);
});

test('limits provider ranges to the requested state, setting, and positive allowed amounts', async () => {
    const map = createPriceMap(async (url, body) => {
        assert.equal(url, '/cms/_search');
        const query = JSON.parse(body);
        assert.equal(query.size, 0);
        assert.deepEqual(query.query.bool.filter, [
            { term: { 'HCPCS_Cd.keyword': 'G0402' } },
            { term: { 'Rndrng_Prvdr_State_FIPS.keyword': '13' } },
            { range: { Avg_Mdcr_Alowd_Amt: { gt: 0 } } },
        ]);
        return { aggregations: { settings: { buckets: {
            facility: { allowed: { count: 4, min: 83.101, max: 120.101 } },
            nonFacility: { allowed: { count: 0, min: null, max: null } },
        } } } };
    });
    assert.deepEqual(await map('G0402', '13'), {
        code: 'G0402', state: '13', ranges: {
            facility: { lowestCents: 8310, highestCents: 12010 }, nonFacility: null,
        },
    });
    assert.equal(isStateId('13'), true);
    assert.equal(isStateId('00'), false);
    assert.equal(isStateId('13*'), false);
});

test('distinguishes a code with no geographic data from a partial search', async () => {
    const empty = createPriceMap(async () => ({ hits: { total: { value: 0 }, hits: [] } }));
    assert.deepEqual(await empty('Q9999'), { code: 'Q9999', description: '', national: {}, states: {} });
    const partial = createPriceMap(async () => ({ timed_out: true }));
    await assert.rejects(partial('Q9999'), /incomplete geographic/i);
});
