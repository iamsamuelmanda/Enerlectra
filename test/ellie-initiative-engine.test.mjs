import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEllieInitiativeCandidates, initiativeIsTerminal, persistEllieInitiatives } from '../server/src/services/ellieInitiativeEngine.ts';

const situationId = '11111111-1111-4111-8111-111111111111';
const workId = '22222222-2222-4222-8222-222222222222';
const runId = '33333333-3333-4333-8333-333333333333';
const orgId = '44444444-4444-4444-8444-444444444444';

test('initiative candidates preserve tenant evidence and rank higher-severity situations first', () => {
  const candidates = buildEllieInitiativeCandidates({
    findings: [{ situationId, severity: 'CRITICAL', priorityScore: 90, evidenceRefs: [situationId], recommendedNextStep: 'Dispatch inspection' }],
    independentWorkFindings: [{ workItemId: workId, status: 'OPEN', priorityScore: 20, evidenceRefs: [workId] }],
  });
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].sourceRef, situationId);
  assert.equal(candidates[0].priorityScore, 90);
  assert.deepEqual(candidates[0].evidenceRefs, [situationId]);
  assert.equal(candidates[1].initiativeType, 'WORK_FOLLOW_UP');
});

test('initiative candidates reject malformed source and evidence identifiers', () => {
  const candidates = buildEllieInitiativeCandidates({
    findings: [{ situationId: 'not-a-uuid', evidenceRefs: ['also-invalid'] }],
    independentWorkFindings: [{ workItemId: workId, evidenceRefs: ['bad-ref'] }],
  });
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].evidenceRefs, [workId]);
});

test('terminal initiative states are not treated as active', () => {
  assert.equal(initiativeIsTerminal('COMPLETED'), true);
  assert.equal(initiativeIsTerminal('DISMISSED'), true);
  assert.equal(initiativeIsTerminal('OPEN'), false);
});

function initiativeDb(calls, rows = new Map()) {
  return { from(table) {
    let pending;
    const filters = {};
    const query = {
      select: () => query,
      eq: (field, value) => { filters[field] = value; return query; },
      upsert: (row, options) => { pending = { row, options }; return query; },
      update: row => { pending = { row }; return query; },
      maybeSingle: async () => {
        if (pending?.options) {
          calls.push({ table, ...pending });
          if (rows.has(pending.row.dedupe_key)) return { data: null };
          const row = { id: 'stored-initiative', status: 'OPEN', ...pending.row };
          rows.set(row.dedupe_key, row);
          return { data: { id: row.id } };
        }
        const found = [...rows.values()].find(row => Object.entries(filters).every(([key, value]) => row[key] === value));
        if (!pending) return { data: found ?? null };
        if (!found) return { data: null };
        rows.set(found.dedupe_key, { ...found, ...pending.row });
        return { data: { id: found.id } };
      },
    };
    return query;
  } };
}
test('initiative persistence is tenant/run bound and uses deterministic upsert identity', async () => {
  const calls = [];
  const db = initiativeDb(calls);
  const candidates = buildEllieInitiativeCandidates({
    findings: [{ situationId, severity: 'HIGH', evidenceRefs: [situationId] }],
    independentWorkFindings: [],
  });
  const result = await persistEllieInitiatives(db, { organizationId: orgId, runId, candidates });
  assert.deepEqual(result, { persisted: 1, skipped: 0 });
  assert.equal(calls[0].table, 'ellie_initiatives');
  assert.equal(calls[0].row.organization_id, orgId);
  assert.equal(calls[0].row.created_by_agent_run_id, runId);
  assert.equal(calls[0].row.last_detected_by_agent_run_id, runId);
  assert.equal(calls[0].options.onConflict, 'organization_id,dedupe_key');
});

test('malformed reason payloads do not crash initiative candidate construction', () => {
  const candidates = buildEllieInitiativeCandidates({
    findings: [{ situationId, severity: 'MEDIUM', reasons: 'unexpected string' }],
    independentWorkFindings: [],
  });
  assert.equal(candidates.length, 1);
  assert.match(candidates[0].summary, /Evidence indicates/);
});

test('an unrelated review or an older event does not replace a recorded native trigger', async () => {
  const rows = new Map();
  const db = initiativeDb([], rows);
  const candidate = buildEllieInitiativeCandidates({ findings: [{ situationId }], independentWorkFindings: [] })[0];
  const eventId = '55555555-5555-4555-8555-555555555555';
  const oldId = '66666666-6666-4666-8666-666666666666';
  const mark = (id, occurredAt) => ({
    ...candidate,
    context: { nativeWorkEvent: { eventId: id, workId, occurredAt } },
    evidenceRefs: [situationId, workId, id],
  });
  for (const current of [
    mark(eventId, '2026-12-08T18:00:00Z'), candidate, mark(oldId, '2026-12-08T16:00:00Z'),
    mark(eventId, '2026-12-08T18:00:00Z'),
  ]) {
    await persistEllieInitiatives(db, { organizationId: orgId, runId, candidates: [current] });
    assert.equal(rows.size, 1);
    const [row] = rows.values();
    assert.equal(row.context.nativeWorkEvent.eventId, eventId);
    assert.ok(row.evidence_refs.includes(eventId));
  }
});
