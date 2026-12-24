import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOperationalMemoryContext, isEllieMemoryEligibleForRetrieval, loadTenantEllieMemories } from '../server/src/platform/intelligence/ellie-learning.ts';

const now = Date.parse('2026-10-31T12:00:00.000Z');

test('Ellie excludes expired memories', () => {
  assert.equal(isEllieMemoryEligibleForRetrieval({
    status: 'ACTIVE',
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_until: '2026-10-30T23:59:59.000Z',
    resource_refs: [],
  }, now), false);
});

test('Ellie excludes superseded memories even when still marked active', () => {
  assert.equal(isEllieMemoryEligibleForRetrieval({
    status: 'ACTIVE',
    superseded_by: 'replacement-memory',
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_until: '2027-01-01T00:00:00.000Z',
    resource_refs: [],
  }, now), false);
});

test('Ellie excludes resource-specific memories without an authorized matching resource', () => {
  const memory = {
    status: 'ACTIVE',
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_until: '2027-01-01T00:00:00.000Z',
    resource_refs: ['asset-from-another-context'],
  };
  assert.equal(isEllieMemoryEligibleForRetrieval(memory, now, []), false);
  assert.equal(isEllieMemoryEligibleForRetrieval(memory, now, ['asset-current']), false);
});

test('Ellie includes organization-wide and matching resource-scoped memories', () => {
  const validity = {
    status: 'ACTIVE',
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_until: '2027-01-01T00:00:00.000Z',
  };
  assert.equal(isEllieMemoryEligibleForRetrieval({ ...validity, resource_refs: [] }, now, []), true);
  assert.equal(isEllieMemoryEligibleForRetrieval({
    ...validity,
    resource_refs: ['asset-current'],
  }, now, ['asset-current']), true);
});

test('Ellie excludes inactive and not-yet-valid memories', () => {
  assert.equal(isEllieMemoryEligibleForRetrieval({
    status: 'RETIRED',
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_until: '2027-01-01T00:00:00.000Z',
    resource_refs: [],
  }, now), false);
  assert.equal(isEllieMemoryEligibleForRetrieval({
    status: 'ACTIVE',
    valid_from: '2026-11-01T00:00:00.000Z',
    valid_until: '2027-01-01T00:00:00.000Z',
    resource_refs: [],
  }, now), false);
});

test('Ellie fails closed on malformed resource references', () => {
  assert.equal(isEllieMemoryEligibleForRetrieval({
    status: 'ACTIVE',
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_until: '2027-01-01T00:00:00.000Z',
    resource_refs: { asset: 'asset-current' },
  }, now, ['asset-current']), false);
});

test('Ellie requires every resource reference on a memory to be authorized', () => {
  assert.equal(isEllieMemoryEligibleForRetrieval({
    status: 'ACTIVE',
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_until: '2027-01-01T00:00:00.000Z',
    resource_refs: ['asset-current', 'asset-not-authorized'],
  }, now, ['asset-current']), false);
});

const asset = '912b2251-8031-4f76-ada6-00aab37a1070';
const site = 'cccb4474-8031-4f76-ada6-00aab37a1070';
const otherAsset = '68bbd70a-8031-4f76-ada6-00aab37a1070';
const eventAccess = ['event.read', 'recommendation.read'];

test('background recall follows different canonical operations rather than a universal prompt', () => {
  const monitoring = {
    status: 'AVAILABLE', event: { eventType: 'MONITORING_INVERTER_FAULT_REPORTED', assetId: asset, siteId: site },
    payload: { prompt: 'do-not-use' },
  };
  const warranty = {
    status: 'AVAILABLE', event: { eventType: 'WARRANTY_CLAIM_RECORDED', assetId: otherAsset },
  };
  assert.deepEqual(buildOperationalMemoryContext(monitoring, new Set([...eventAccess, 'asset.read'])), {
    query: 'monitoring inverter fault', resourceIds: [asset],
  });
  assert.deepEqual(buildOperationalMemoryContext(warranty, new Set([...eventAccess, 'asset.read'])), {
    query: 'warranty claim', resourceIds: [otherAsset],
  });
});

test('background recall fails closed for restricted, unverified, and ambiguous case context', () => {
  const event = { eventType: 'MONITORING_ALERT_UPDATED', assetId: asset };
  assert.equal(buildOperationalMemoryContext({ status: 'PROVENANCE_MISMATCH', event }, new Set(eventAccess)), null);
  assert.equal(buildOperationalMemoryContext({ status: 'AVAILABLE', event }, new Set(['event.read'])), null);
  assert.equal(buildOperationalMemoryContext({ status: 'AVAILABLE', event: { eventType:'NATIVE_WORK_UPDATED' } }, new Set(eventAccess)), null);
  const context = { status: 'AVAILABLE', event, sourceWorkItem: { work_type: 'INSPECTION', asset_id: otherAsset } };
  assert.deepEqual(buildOperationalMemoryContext(context, new Set(eventAccess)).resourceIds, []);
  assert.deepEqual(buildOperationalMemoryContext(context, new Set([...eventAccess, 'work.read', 'asset.read'])).resourceIds, []);
  assert.deepEqual(buildOperationalMemoryContext(context, new Set([...eventAccess, 'asset.read'])).resourceIds, [asset]);
});

test('background retrieval requests relevant terms and rejects unbound or disputed outcomes', async () => {
  const calls = [];
  const now = Date.now();
  const base = {
    memory_type: 'OUTCOME_PATTERN', knowledge_type: 'OUTCOME', status: 'ACTIVE',
    scope_key: 'inspection', statement: 'independently verified inverter fault inspection',
    confidence: 0.9, evidence_strength: 0.9, contradiction_count: 0,
    last_confirmed_at: new Date(now - 1000).toISOString(), evidence_refs: ['receipt', 'verification'],
    source: 'INDEPENDENT_AGENT_RECEIPT_VERIFICATION', resource_refs: [asset],
  };
  const rows = [
    { ...base, id: 'in-scope' },
    { ...base, id: 'wrong-asset', resource_refs: [otherAsset] },
    { ...base, id: 'unbound', resource_refs: [] },
    { ...base, id: 'reported-only', source: 'HUMAN_FEEDBACK' },
    { ...base, id: 'contradicted', contradiction_count: 1 },
    { ...base, id: 'expired', valid_until: new Date(now - 1000).toISOString() },
    { ...base, id: 'old-untyped', knowledge_type: null },
    { ...base, id: 'org-procedure', knowledge_type: 'PROCEDURE', resource_refs: [], source: 'ADMIN' },
  ];
  const query = Object.fromEntries(['select','eq','order','limit','range','textSearch'].map(
    name => [name, (...args) => (calls.push([name, ...args]), query)],
  ));
  query.then = resolve => resolve({ data: rows, error: null });
  const db = { from: table => (calls.push(['from', table]), query) };
  const result = await loadTenantEllieMemories(db, 'org-a', 'inverter fault', {
    contextualOperationalRecall: true, resourceIds: [asset],
  });
  assert.deepEqual(new Set(result.map(x => x.id)), new Set(['in-scope', 'org-procedure']));
  assert.ok(calls.find(([name, key, value]) => name === 'eq' && key === 'organization_id' && value === 'org-a'));
  assert.deepEqual(calls.find(([name]) => name === 'textSearch').slice(1), [
    'search_document', 'inverter OR fault', { type: 'websearch', config: 'simple' },
  ]);
  assert.deepEqual(await loadTenantEllieMemories({ from: () => assert.fail('no broad scan') }, 'org-a', '', {
    contextualOperationalRecall: true,
  }), []);
});


test('background recall walks past more than 120 rejected matches and never exposes them', async () => {
  const base = {
    organization_id:'org-a', memory_type:'OUTCOME_PATTERN', knowledge_type:'OUTCOME', status:'ACTIVE',
    scope_key:'monitoring inverter', statement:'Independently verified inverter fault',
    source:'INDEPENDENT_AGENT_RECEIPT_VERIFICATION', evidence_refs:['receipt','verification'],
    resource_refs:[asset], last_confirmed_at:new Date().toISOString(), confidence:.9,
    evidence_strength:.9, contradiction_count:0,
  };
  const rows = [
    ...Array.from({length:130}, (_, i) => ({...base,id:'rejected-'+i,
      ...(i%2 ? {resource_refs:[otherAsset]} : {source:'HUMAN_FEEDBACK'})})),
    {...base,id:'eligible'},
  ];
  const ranges = [], where = [];
  const db = {from() {
    let start=0,end=0;
    const q={
      select(){return q;},
      eq(key,value){where.push([key,value]);return q;},
      order(){return q;},
      textSearch(){return q;},
      range(first,last){start=first;end=last;ranges.push([first,last]);return q;},
      then(resolve){return resolve({data:rows.slice(start,end+1),error:null});},
    };
    return q;
  }};
  const result = await loadTenantEllieMemories(db,'org-a','monitoring inverter',{
    limit:12,resourceIds:[asset],contextualOperationalRecall:true,
  });
  assert.deepEqual(ranges,[[0,119],[120,239]]);
  assert.deepEqual(result.map(row=>row.id),['eligible']);
  assert.equal(where.filter(([key,value])=>key==='organization_id'&&value==='org-a').length,2);
});
