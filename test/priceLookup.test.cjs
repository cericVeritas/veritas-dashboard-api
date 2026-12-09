const assert = require('node:assert/strict');
const test = require('node:test');
const { createPriceLookup, parseProcedureCodes } = require('../staging/priceLookup.cjs');
const { createOpenSearchRequest } = require('../staging/openSearch.cjs');

const pricing = quote => ({ median: { values: { '50.0': quote } } });
const descriptor = (field, text) => ({ hits: { hits: [{ _source: { [field]: text } }] } });
const feed = buckets => ({ aggregations: { codes: { buckets } } });
const endpoint = 'https://search-staging.us-east-1.es.amazonaws.com';

function lookupWith(responses, inspectRequest = () => {}) {
    return createPriceLookup(createOpenSearchRequest({
        endpoint,
        getCredentials: async () => ({ username: 'example', password: 'test-only' }),
        fetcher: async (url, options) => {
            inspectRequest(url, options);
            return Response.json({ responses });
        },
    }));
}

test('validates and deduplicates CPT category and HCPCS identifiers', () => {
    assert.deepEqual(parseProcedureCodes(' 99213, g0402 \n0123t, 99213'), ['99213', 'G0402', '0123T']);
    assert.equal(parseProcedureCodes('99213,*'), null);
    assert.equal(parseProcedureCodes(''), null);
    assert.equal(parseProcedureCodes(Array.from({ length: 21 }, (_, i) => String(10000 + i)).join(',')), null);
});

test('batches live schedule searches and preserves rate setting and source', async () => {
    const codes = ['99213', 'G0402', '83615', 'Q9999'];
    const lookup = lookupWith([
        feed({ '99213': { facility: pricing(68.54), nonFacility: pricing(93.78) } }),
        feed({
            '99213': { facility: pricing(14), descriptor: descriptor('Short_Descriptor', 'Office visit') },
            G0402: { facility: pricing(120.86), descriptor: descriptor('Short_Descriptor', 'Initial preventive exam') },
        }),
        feed({ '83615': { reference: pricing(6.04), descriptor: descriptor('SHORTDESC', 'Lab test') } }),
        feed({}),
        feed({}),
    ], (url, options) => {
        assert.equal(url.origin, endpoint);
        assert.equal(url.pathname, '/_msearch');
        assert.equal(options.redirect, 'error');
        assert.equal(options.method, 'POST');
        assert.equal(options.body.at(-1), '\n');
        const lines = options.body.trimEnd().split('\n').map(line => JSON.parse(line));
        assert.deepEqual(lines.filter((_, i) => i % 2 === 0).map(x => x.index), [
            'cms_fee_schedule', 'cms_opps_b_23', 'cms_clab_fee_schedule', 'cms_dme_prvsvc', 'cms_asp_22',
        ]);
        assert.deepEqual(lines[1].query.terms['HCPCS_Cd.keyword'], codes);
        assert.deepEqual(lines[1].aggs.codes.aggs.facility.filter.range.Facility_Amount, { gt: 0 });
    });

    const { results, incomplete } = await lookup(codes);
    assert.equal(incomplete, false);
    assert.deepEqual(results.map(row => row.code), codes);
    assert.equal(results[0].facility.amountCents, 6854);
    assert.equal(results[0].nonFacility.amountCents, 9378);
    assert.equal(results[0].description, 'Office visit');
    assert.equal(results[1].facility.source, 'CMS outpatient hospital (OPPS)');
    assert.equal(results[1].nonFacility, null);
    assert.equal(results[2].reference.amountCents, 604);
    assert.equal(results[2].facility, null);
    assert.deepEqual(results[3], {
        code: 'Q9999', description: '', facility: null, nonFacility: null, reference: null,
    });
});

test('distinguishes an unavailable source from a confirmed no-match', async () => {
    const unavailable = { error: { type: 'search_phase_execution_exception' } };
    const lookup = lookupWith([unavailable, feed({ G0402: { facility: pricing(120.86) } }), feed({}), feed({}), feed({})]);
    const { results, incomplete } = await lookup(['G0402']);
    assert.equal(incomplete, true);
    assert.equal(results[0].facility.amountCents, 12086);
    await assert.rejects(lookupWith(Array(5).fill(unavailable))(['G0402']), /sources unavailable/i);
});
