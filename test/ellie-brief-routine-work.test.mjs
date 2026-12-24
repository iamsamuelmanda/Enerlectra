import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { countActiveWork } from '../server/src/platform/intelligence/work-attention.ts';
import { loadOrganizationSnapshot } from '../server/src/platform/intelligence/organization-snapshot.ts';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const route = read('../server/src/routes/ellie.ts');

test('Ellie daily brief distinguishes exact independent totals from bounded review lists', () => {
  assert.match(route, /const routineWork = \(queue\.workItems \?\? \[\]\)/);
  assert.match(route, /countActiveWork\(db, tenant\.organizationId, 'independent'\)/);
  assert.match(route, /routineWorkInMotion: routineSummary\?\.open \?\? null/);
  assert.match(route, /activeWork: snapshot\.openWorkItemCount/);
  assert.match(route, /routineWork,/);
  assert.match(route, /evidenceRef: item\.id/);
  assert.match(read('../server/src/routes/operations.ts'), /countActiveWork\(db, tenant\.organizationId, 'all'\)/);
});

test('active work shares one lifecycle, includes linked work only in all-work totals, and is not capped by previews', async () => {
  const day = '2026-12-08T00:00:00Z';
  const old = '2026-12-07T00:00:00Z';
  const rows = [
    { organization_id: 'qa', status: 'OPEN', situation_id: 'sample-case', assigned_actor_id: null, due_at: old },
    { organization_id: 'qa', status: 'ASSIGNED', situation_id: null, assigned_actor_id: 'sample-actor', due_at: null },
    ...Array.from({ length: 24 }, () => ({ organization_id: 'qa', status: 'IN_PROGRESS', situation_id: null, assigned_actor_id: null, due_at: old })),
    { organization_id: 'qa', status: 'COMPLETED', situation_id: null, assigned_actor_id: null, due_at: old },
    { organization_id: 'qa', status: 'CANCELLED', situation_id: null, assigned_actor_id: null, due_at: old },
    { organization_id: 'other', status: 'OPEN', situation_id: null, assigned_actor_id: null, due_at: old },
  ];
  const db = { from(table) {
    assert.equal(table, 'work_items');
    let result = rows;
    const query = {
      select(_column, options) { assert.deepEqual(options, { count: 'exact' }); return query; },
      limit(n) { assert.equal(n, 1); return query; },
      eq(key, value) { result = result.filter(row => row[key] === value); return query; },
      is(key, value) { return query.eq(key, value); },
      in(key, values) { result = result.filter(row => values.includes(row[key])); return query; },
      lt(key, value) { result = result.filter(row => row[key] != null && row[key] < value); return query; },
      then(resolve) { return Promise.resolve(resolve({ count: result.length, error: null })); },
    };
    return query;
  } };
  assert.deepEqual(await countActiveWork(db, 'qa', 'all', day), { open: 26, unassigned: 25, overdue: 25 });
  assert.deepEqual(await countActiveWork(db, 'qa', 'independent', day), { open: 25, unassigned: 24, overdue: 24 });
});

test('restricted work and situation totals are unavailable, not falsely reported as zero', async () => {
  const db = { from() { throw new Error('No records should be queried'); } };
  const snapshot = await loadOrganizationSnapshot(db, 'qa', []);
  assert.equal(snapshot.openWorkItemCount, null);
  assert.equal(snapshot.openSituationCount, null);
  assert.equal(snapshot.unassignedWorkItemCount, null);
  assert.equal(snapshot.overdueWorkItemCount, null);
});
