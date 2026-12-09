const assert = require('node:assert/strict');
const test = require('node:test');
const { analyticsFilters, claimDimensions, projectClaim, summarizeAnalytics } = require('../staging/claimAnalytics.cjs');

test('validates filter dates and keeps the through date inclusive in UTC', () => {
    const filters = analyticsFilters({ start: '2026-12-08', end: '2026-12-09', codeType: 'CPT', state: 'GA' });
    assert.equal(filters.from, Date.parse('2026-12-08T00:00:00Z'));
    assert.equal(filters.through, Date.parse('2026-12-09T23:59:59.999Z'));
    assert.equal(analyticsFilters({ start: '2026-02-30', end: '2026-03-01' }), null);
    assert.equal(analyticsFilters({ start: '2026-01-01', end: '2026-04-01' }), null);
    assert.equal(analyticsFilters({ start: '2026-12-08', end: '2026-12-08', state: 'G*' }), null);
});

test('reads billing-provider state and primary subscriber group without taking secondary insurance', () => {
    const isa = 'ISA*00*          *00*          *ZZ*VATESTSENDER   *ZZ*VATESTRECEIVER *261209*1200*^*00501*900000001*0*T*:';
    const edi = [
        isa, 'ST*837*0001*005010X222A1', 'HL*1**20*1', 'NM1*85*2*SYNTHETIC PROVIDER',
        'N4*ATLANTA*GA*30301', 'HL*2*1*22*1', 'SBR*P*18*South-Group', 'HL*3*2*23*0',
        'CLM*A-1*100', 'SBR*S*18*Other-Insurance', 'NM1*77*2*SERVICE FACILITY', 'N4*DENVER*CO*80014',
        'CLM*A-2*100', 'HL*4**20*1', 'NM1*85*2*OTHER PROVIDER', 'N4*DALLAS*TX*75001',
        'HL*5*4*22*0', 'SBR*P*18*Central-Group', 'CLM*A-1*100',
    ].join('~');
    const data = claimDimensions(edi);
    assert.equal(data.get('A-1'), null);
    assert.deepEqual(data.get('A-2'), { group: 'South-Group', state: 'GA' });
});

test('ranks billed amounts, filters matching lines, and keeps flat rates at claim level', () => {
    const claim = { reference: 'A', memberId: 'TEST-MEMBER', billed: 60, lines: [
        { reference: '1', procedureCode: '99213', billed: 20 },
        { reference: '2', procedureCode: 'Z9999', billed: 40 },
    ] };
    const decision = { claimReference: 'A', status: 'PRICED', summary: { method: 'OTHER', savings: 16 }, lines: [
        { reference: '1', savings: 6 }, { reference: '2', savings: 10 },
    ] };
    const normal = projectClaim(claim, decision, { state: 'GA', group: 'South-Group' }, 'secret');
    assert.match(normal.member, /^Member [A-F0-9]{12}$/);
    assert.notEqual(normal.member, projectClaim(claim, decision, {}, 'another-secret').member);
    const flat = projectClaim(claim, { ...decision, summary: { method: 'FLAT_RATE', savings: 30 }, lines: [] },
        { state: 'TX', group: 'Central-Group' }, 'secret');
    assert.equal(projectClaim(claim, { status: 'HELD' }, {}, 'secret'), null);

    const all = summarizeAnalytics([normal, flat], { codeType: 'ALL' });
    assert.deepEqual(all.totals, { claims: 2, billedCents: 12000, savingsCents: 4600, flatRateClaims: 0 });
    assert.deepEqual(all.rankings.codes.map(row => row.label), ['Z9999', '99213']);

    const filtered = summarizeAnalytics([normal, flat], { codeType: 'HCPCS', state: 'GA', group: 'South-Group' });
    assert.deepEqual(filtered.totals, { claims: 1, billedCents: 4000, savingsCents: 1000, flatRateClaims: 0 });
    assert.deepEqual(filtered.rankings.states, [{ label: 'GA', billedCents: 4000 }]);
    assert.deepEqual(filtered.options.states, ['GA', 'TX']);
    const unallocated = summarizeAnalytics([flat], { codeType: 'CPT' });
    assert.deepEqual(unallocated.totals, { claims: 1, billedCents: 2000, savingsCents: 0, flatRateClaims: 1 });
});

test('returns no more than five ranked rows in descending order', () => {
    const claims = Array.from({ length: 8 }, (_, i) => ({
        state: '', group: '', member: '', billed: i * 100, savings: 0, flat: false,
        lines: [{ code: '9921' + i, type: 'CPT', billed: i * 100, savings: 0 }],
    }));
    const result = summarizeAnalytics(claims, { codeType: 'ALL' });
    assert.deepEqual(result.rankings.codes.map(row => row.label), ['99217', '99216', '99215', '99214', '99213']);
});
