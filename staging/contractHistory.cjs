const fields = [
  'name', 'appliesTo', 'subjectId', 'state', 'procedureCode', 'description', 'status',
  'effectiveFrom', 'effectiveThrough', 'rate',
];

function eventFor(action, actor, at, revision, before, after) {
  const changes = [];
  for (const field of fields) {
    if (field === 'rate') {
      if (before?.rateType !== after.rateType || before?.rateHundredths !== after.rateHundredths) {
        changes.push({
          field,
          before: before ? { type: before.rateType, hundredths: before.rateHundredths } : null,
          after: { type: after.rateType, hundredths: after.rateHundredths },
        });
      }
    } else if ((before?.[field] ?? '') !== (after[field] ?? '')) {
      changes.push(field === 'subjectId'
        ? { field, redacted: true }
        : { field, before: before?.[field] ?? null, after: after[field] ?? null });
    }
  }
  return { action, actor: { id: actor.id, name: actor.name }, at, revision, changes };
}

module.exports = { eventFor };
