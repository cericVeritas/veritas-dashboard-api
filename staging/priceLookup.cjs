const CODE_PATTERN = /^(?:[0-9]{4}[0-9A-Z]|[A-Z][0-9]{4})$/;
const MAX_CODES = 20;

const sources = [
    {
        key: 'physician',
        index: 'cms_fee_schedule',
        codeField: 'HCPCS_Cd.keyword',
        label: 'CMS physician fee schedule',
        rates: { facility: 'Facility_Amount', nonFacility: 'Non_Facility_Amount' },
    },
    {
        key: 'hospital',
        index: 'cms_opps_b_23',
        codeField: 'HCPCS_Code.keyword',
        label: 'CMS outpatient hospital (OPPS)',
        description: 'Short_Descriptor',
        rates: { facility: 'Payment_Rate' },
    },
    {
        key: 'lab',
        index: 'cms_clab_fee_schedule',
        codeField: 'HCPCS.keyword',
        label: 'CMS clinical lab fee schedule',
        description: 'SHORTDESC',
        rates: { reference: 'RATE2023' },
    },
    {
        key: 'equipment',
        index: 'cms_dme_prvsvc',
        codeField: 'HCPCS_CD.keyword',
        label: 'CMS durable medical equipment',
        description: 'HCPCS_Desc',
        rates: { reference: 'Avg_Suplr_Mdcr_Alowd_Amt' },
    },
    {
        key: 'drug',
        index: 'cms_asp_22',
        codeField: 'HCPCS_Code.keyword',
        label: 'CMS average sales price',
        description: 'Short_Description',
        rates: { reference: 'Payment_Limit' },
    },
];

function parseProcedureCodes(input) {
    if (typeof input !== 'string' || input.length > 240) return null;

    const codes = [...new Set(input.toUpperCase().split(/[\s,]+/).filter(Boolean))];
    if (!codes.length || codes.length > MAX_CODES || !codes.every(code => CODE_PATTERN.test(code))) return null;
    return codes;
}

function batchQuery(codes) {
    return sources.flatMap(source => {
        const rates = Object.fromEntries(Object.entries(source.rates).map(([setting, field]) => [
            setting,
            {
                filter: { range: { [field]: { gt: 0 } } },
                aggs: { median: { percentiles: { field, percents: [50] } } },
            },
        ]));
        if (source.description) {
            rates.descriptor = { top_hits: { size: 1, _source: [source.description] } };
        }

        return [
            { index: source.index },
            {
                size: 0,
                timeout: '4s',
                query: { terms: { [source.codeField]: codes } },
                aggs: {
                    codes: {
                        filters: {
                            filters: Object.fromEntries(codes.map(code => [code, { term: { [source.codeField]: code } }])),
                        },
                        aggs: rates,
                    },
                },
            },
        ];
    }).map(line => JSON.stringify(line)).join('\n') + '\n';
}

function readQuote(source, bucket, setting) {
    const amount = bucket?.[setting]?.median?.values?.['50.0'];
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return null;

    const amountCents = Math.round((amount + Math.abs(amount) * Number.EPSILON) * 100);
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return null;
    return { amountCents, source: source.label };
}

function parseResults(codes, responses) {
    if (!Array.isArray(responses) || responses.length !== sources.length) {
        throw new Error('Invalid pricing search response');
    }
    const feeds = sources.map((source, i) => {
        const response = responses[i];
        const buckets = response?.aggregations?.codes?.buckets;
        if (response?.error || response?.timed_out || response?._shards?.failed || !buckets) return null;
        return { source, buckets };
    });

    if (feeds.every(feed => !feed)) throw new Error('Pricing sources unavailable');

    const results = codes.map(code => {
        const firstQuote = setting => {
            for (const feed of feeds) {
                if (!feed) continue;
                const quote = readQuote(feed.source, feed.buckets[code], setting);
                if (quote) return quote;
            }
            return null;
        };
        const facility = firstQuote('facility');
        const nonFacility = firstQuote('nonFacility');
        const description = feeds.map(feed => {
            if (!feed || !feed.source.description) return null;
            return feed.buckets[code]?.descriptor?.hits?.hits?.[0]?._source?.[feed.source.description];
        }).find(value => typeof value === 'string' && value.trim());

        return {
            code,
            description: description?.trim() ?? '',
            facility,
            nonFacility,
            reference: facility || nonFacility ? null : firstQuote('reference'),
        };
    });

    return { results, incomplete: feeds.some(feed => !feed) };
}

function createPriceLookup({ endpoint, getCredentials, fetcher = fetch }) {
    const url = new URL('/_msearch?max_concurrent_searches=4', endpoint);
    if (url.protocol !== 'https:' || url.username || url.password) {
        throw new Error('Invalid staging pricing endpoint');
    }
    return async codes => {
        const { username, password } = await getCredentials();
        const authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
        const response = await fetcher(url, {
            method: 'POST',
            redirect: 'error',
            headers: { authorization, 'content-type': 'application/x-ndjson' },
            body: batchQuery(codes),
            signal: AbortSignal.timeout(7000),
        });
        if (!response.ok) throw new Error('Pricing search unavailable');
        const { responses } = await response.json();
        return parseResults(codes, responses);
    };
}

module.exports = { createPriceLookup, parseProcedureCodes };
