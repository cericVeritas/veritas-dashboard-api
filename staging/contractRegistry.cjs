const { parseProcedureCodes } = require('./priceLookup.cjs');
const { eventFor } = require('./contractHistory.cjs');

const states = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '));
const statuses = new Set(['ACTIVE', 'INACTIVE']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class InvalidContract extends Error {}

function contractKey(id) {
  if (typeof id !== 'string' || !uuid.test(id)) throw new InvalidContract('Invalid contract ID.');
  return id.toLowerCase();
}

function expectedRevision(input) {
  const revision = input?.revision;
  if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) {
    throw new InvalidContract('Invalid contract revision. Refresh the record and try again.');
  }
  return revision;
}

function field(input, name, label, maxLength, required = false) {
  const inputValue = input[name] ?? '';
  const value = typeof inputValue === 'string' ? inputValue.trim() : null;
  if (value === null || value.length > maxLength || (required && !value)) {
    throw new InvalidContract(`Enter a valid ${label} (up to ${maxLength} characters).`);
  }
  return value;
}

function criteria(input) {
  const state = field(input, 'state', 'state', 2).toUpperCase();
  const procedureCode = field(input, 'procedureCode', 'procedure code', 5).toUpperCase();
  const description = field(input, 'description', 'description', 240);
  const status = field(input, 'status', 'status', 8).toUpperCase();
  if (state && !states.has(state)) throw new InvalidContract('Select a valid state.');
  if (procedureCode && !parseProcedureCodes(procedureCode)) {
    throw new InvalidContract('Enter one valid CPT or HCPCS code.');
  }
  if (status && !statuses.has(status)) throw new InvalidContract('Select Active or Inactive.');
  return { state, procedureCode, description, status };
}

function serviceDate(input, name, label) {
  const value = field(input, name, label, 10);
  if (!value) return '';
  const date = new Date(value + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== value || value.startsWith('0000')) {
    throw new InvalidContract(`Enter a valid ${label}.`);
  }
  return value;
}

function contractInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidContract('Enter contract details.');
  }
  const contractId = contractKey(field(input, 'contractId', 'contract ID', 36, true));
  const name = field(input, 'name', 'contract name', 120, true);
  const appliesTo = field(input, 'appliesTo', 'contract type', 8, true);
  if (appliesTo !== 'MEMBER' && appliesTo !== 'PROVIDER') {
    throw new InvalidContract('Select Member or Provider.');
  }
  let subjectId = field(input, 'subjectId', appliesTo === 'MEMBER' ? 'member ID' : 'provider TIN', 64, true);
  if (appliesTo === 'PROVIDER') {
    if (!/^\d{2}-?\d{7}$/.test(subjectId)) throw new InvalidContract('Enter a nine-digit provider TIN.');
    subjectId = subjectId.replace('-', '');
  }
  const filters = criteria(input);
  if (!filters.status) throw new InvalidContract('Select Active or Inactive.');
  const effectiveFrom = serviceDate(input, 'effectiveFrom', 'start date');
  const effectiveThrough = serviceDate(input, 'effectiveThrough', 'end date');
  if (effectiveThrough && (!effectiveFrom || effectiveThrough < effectiveFrom)) {
    throw new InvalidContract('Enter a start date on or before the end date.');
  }
  const rateType = field(input, 'rateType', 'rate type', 10, true);
  if (rateType !== 'FIXED' && rateType !== 'PERCENT') {
    throw new InvalidContract('Select a fixed dollar amount or percentage rate.');
  }
  const rate = field(input, 'rate', 'rate', 12, true);
  const [whole, fraction = ''] = rate.split('.');
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(rate)) {
    throw new InvalidContract('Enter a positive rate with up to two decimal places.');
  }
  const rateHundredths = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!rateHundredths) throw new InvalidContract('The contract rate must be greater than zero.');
  return { contractId, name, appliesTo, subjectId, ...filters, effectiveFrom, effectiveThrough, rateType, rateHundredths };
}

function publicRecord({ clientId, subjectId, revision = 0, ...record }) {
  return { ...record, revision };
}

function missing() {
  return { statusCode: 404, body: { error: 'Contract not found.' } };
}

function changed() {
  return { statusCode: 409, body: { error: 'This contract has changed. Reopen it and try again.' } };
}

function createContractRegistry({ query, put, get, update, readHistory, now = () => new Date() }) {
  async function save(current, details, actor) {
    const revision = current.revision ?? 0;
    const updatedAt = now().toISOString();
    const record = { ...current, ...details, revision: revision + 1, updatedAt };
    const action = current.status === 'ACTIVE' && record.status === 'INACTIVE' ? 'DEACTIVATED' : 'EDITED';
    const event = eventFor(action, actor, updatedAt, record.revision, current, record);
    if (!event.changes.length) return { statusCode: 200, body: { record: publicRecord(current) } };
    const saved = await update(current.clientId, current.contractId, revision, {
      ...details, revision: record.revision, updatedAt,
    }, event);
    return saved ? { statusCode: 200, body: { record: publicRecord(record) } } : changed();
  }

  return {
    async search(clientId, input) {
      const { state, procedureCode, status, description } = criteria(input);
      const term = description.toLowerCase();
      const records = [];
      let cursor;
      do {
        const page = await query(clientId, cursor);
        for (const record of page.records) {
          if ((!state || state === record.state) &&
              (!procedureCode || procedureCode === record.procedureCode) &&
              (!status || status === record.status) &&
              (!term || record.description.toLowerCase().includes(term))) {
            records.push(publicRecord(record));
          }
        }
        cursor = page.cursor;
      } while (cursor);
      return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.contractId.localeCompare(b.contractId));
    },
    async create(clientId, input, actor) {
      const details = contractInput(input);
      const record = { clientId, ...details, revision: 0, createdAt: now().toISOString() };
      const event = eventFor('CREATED', actor, record.createdAt, record.revision, null, record);
      const existing = await put(record, event);
      if (!existing) return { statusCode: 201, body: { record: publicRecord(record) } };
      if (Object.entries(details).some(([key, value]) => existing[key] !== value)) {
        return { statusCode: 409, body: { error: 'A different contract already uses this creation ID. Reopen the form to create a new contract.' } };
      }
      return { statusCode: 200, body: { record: publicRecord(existing) } };
    },
    async detail(clientId, id) {
      const record = await get(clientId, contractKey(id));
      if (!record) return missing();
      return { statusCode: 200, body: { record: { ...publicRecord(record), subjectId: record.subjectId } } };
    },
    async history(clientId, id) {
      const key = contractKey(id);
      const record = await get(clientId, key);
      if (!record) return missing();
      const entries = await readHistory(clientId, key);
      return { statusCode: 200, body: { createdAt: record.createdAt, events: entries } };
    },
    async edit(clientId, id, input, actor) {
      const revision = expectedRevision(input);
      const { contractId, ...details } = contractInput({ ...input, contractId: id });
      const current = await get(clientId, contractId);
      if (!current) return missing();
      if ((current.revision ?? 0) !== revision) return changed();
      return save(current, details, actor);
    },
    async deactivate(clientId, id, input, actor) {
      const key = contractKey(id);
      const revision = expectedRevision(input);
      const current = await get(clientId, key);
      if (!current) return missing();
      if (current.status === 'INACTIVE') {
        return { statusCode: 200, body: { record: publicRecord(current) } };
      }
      if ((current.revision ?? 0) !== revision) return changed();
      return save(current, { status: 'INACTIVE' }, actor);
    },
  };
}

module.exports = { createContractRegistry, InvalidContract };
