import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { nextEquipmentAction, openFault, rankTechnicians, readingsFreshness, warrantyAt, loadEquipmentLifecycle } from '../server/src/services/equipmentLifecycle.ts';

const now = Date.parse('2026-12-24T12:00:00Z');
const report = (over = {}) => ({ id: 'a1', source: 'MONITORING', evidence: 'VERIFIED_TELEMETRY', channel: 'WEBHOOK', title: 'Grid fault', severity: 'HIGH', alertCode: 'F01', observedAt: '2026-12-24T10:00:00Z', receivedAt: '2026-12-24T10:00:05Z', status: 'OPEN', stale: null, open: true, ...over });
const coverage = { policyReference: 'WR-1', startsOn: '2025-01-01', endsOn: '2027-01-01', status: 'ACTIVE' };
const base = (over = {}) => ({ manufacturer: 'Victron', hasCustomer: true, fault: report(), openCaseId: null, openVisit: null, lastCompletedVisitAt: null, openClaimId: null, warranty: warrantyAt([coverage], '2026-12-24'), readings: readingsFreshness([report()], true, now), nextMaintenanceAt: null, canSeeCases: true, ...over });

test('warranty is judged on the day the fault happened, not today', () => {
  assert.equal(warrantyAt([coverage], '2026-12-24').state, 'COVERED');
  assert.equal(warrantyAt([coverage], '2027-02-01').state, 'EXPIRED');
  assert.equal(warrantyAt([{ ...coverage, status: 'VOID' }], '2026-12-24').state, 'NONE');
  assert.equal(warrantyAt([], '2026-12-24').state, 'NONE');
});

test('readings are live, out of date, or never connected (an offline installation)', () => {
  assert.equal(readingsFreshness([report()], true, now).state, 'LIVE');
  assert.equal(readingsFreshness([report({ observedAt: '2026-12-22T10:00:00Z' })], true, now).state, 'STALE');
  assert.equal(readingsFreshness([report({ evidence: 'CUSTOMER_REPORT', channel: 'WHATSAPP' })], false, now).state, 'NOT_CONNECTED');
  assert.equal(readingsFreshness([], true, now).state, 'NO_READINGS_YET');
});

test('a report overtaken by a newer one is not the open fault, and readings at INFO are not faults', () => {
  assert.equal(openFault([report({ stale: 'OLDER_THAN_LATEST' })]), null);
  assert.equal(openFault([report({ severity: 'INFO' })]), null);
  assert.equal(openFault([report({ status: 'RESOLVED', open: false })]), null);
  const customer = report({ id: 'c1', source: 'CUSTOMER_SUPPORT', evidence: 'CUSTOMER_REPORT', channel: 'WHATSAPP', severity: null, observedAt: '2026-12-24T11:00:00Z' });
  assert.equal(openFault([report(), customer]).id, 'c1');
  assert.equal(openFault([report(), { ...customer, linkedTo: 'a1' }]).id, 'a1', 'a case opened from the report is the same fault');
});

test('Ellie moves a fault from case to visit to warranty claim to resolution', () => {
  assert.equal(nextEquipmentAction(base()).kind, 'OPEN_CASE');
  assert.match(nextEquipmentAction(base()).reason, /connected system show/);
  assert.match(nextEquipmentAction(base()).reason, /under warranty until 2027-01-01/);
  assert.equal(nextEquipmentAction(base({ openCaseId: 'case1' })).kind, 'ARRANGE_VISIT');
  assert.equal(nextEquipmentAction(base({ openCaseId: 'case1' })).recordSource, 'CUSTOMER_SUPPORT');
  assert.equal(nextEquipmentAction(base({ openCaseId: 'case1', openVisit: { id: 'v1', status: 'DISPATCHED', dueAt: null, assignedTo: 'x', updatedAt: '' } })).kind, 'WAIT_FOR_VISIT');
  const visited = base({ openCaseId: 'case1', lastCompletedVisitAt: '2026-12-24T11:30:00Z' });
  const claim = nextEquipmentAction(visited);
  assert.equal(claim.kind, 'RAISE_WARRANTY_CLAIM');
  assert.match(claim.text, /Victron/);
  assert.equal(nextEquipmentAction({ ...visited, openClaimId: 'w1' }).kind, 'RECORD_RESOLUTION');
  assert.equal(nextEquipmentAction({ ...visited, warranty: warrantyAt([], '2026-12-24') }).kind, 'RECORD_RESOLUTION');
});

test('a visit before the fault does not count, and someone without case access is sent to a visit', () => {
  assert.equal(nextEquipmentAction(base({ openCaseId: 'case1', lastCompletedVisitAt: '2026-12-20T09:00:00Z' })).kind, 'ARRANGE_VISIT');
  assert.equal(nextEquipmentAction(base({ canSeeCases: false })).kind, 'ARRANGE_VISIT');
});

test('with no fault, stale readings point at the connection, not the unit', () => {
  const stale = readingsFreshness([report({ observedAt: '2026-12-20T10:00:00Z', status: 'RESOLVED', open: false })], true, now);
  const action = nextEquipmentAction(base({ fault: null, readings: stale }));
  assert.equal(action.kind, 'CHECK_CONNECTION');
  assert.equal(nextEquipmentAction(base({ fault: null, readings: readingsFreshness([], false, now) })), null);
});

test('the suggested technician is the one who fixed this unit, then this site, then a technician with the lightest load', () => {
  const members = [{ actorId: 'owner', name: 'Owner', roleKeys: ['OWNER'] }, { actorId: 'tA', name: 'Tech A', roleKeys: ['TECHNICIAN'] }, { actorId: 'tB', name: 'Tech B', roleKeys: ['TECHNICIAN'] }];
  const visit = (assignedTo, status, over = {}) => ({ assignedTo, status, siteId: 'other', assetId: 'other', updatedAt: '2026-12-01T00:00:00Z', ...over });
  assert.equal(rankTechnicians({ members, visits: [], assetId: 'u1', siteId: 's1' }).actorId, 'tA', 'with no history, a technician by role');
  assert.equal(rankTechnicians({ members, visits: [visit('tA', 'DISPATCHED')], assetId: 'u1', siteId: 's1' }).actorId, 'tB', 'then the lighter load');
  const site = rankTechnicians({ members, visits: [visit('tB', 'COMPLETED', { siteId: 's1', updatedAt: '2026-11-02T00:00:00Z' })], assetId: 'u1', siteId: 's1' });
  assert.equal(site.actorId, 'tB'); assert.match(site.reason, /this site on 2026-11-02/);
  const unit = rankTechnicians({ members, visits: [visit('tB', 'COMPLETED', { siteId: 's1' }), visit('owner', 'COMPLETED', { assetId: 'u1', updatedAt: '2026-10-05T00:00:00Z' })], assetId: 'u1', siteId: 's1' });
  assert.equal(unit.actorId, 'owner'); assert.match(unit.reason, /fixed this equipment on 2026-10-05/);
  assert.equal(rankTechnicians({ members: [], visits: [], assetId: 'u1', siteId: null }), null);
});

class Q {
  constructor(db, table) { this.db = db; this.table = table; this.filters = []; }
  select() { return this; } order() { return this; } limit() { return this; }
  eq(k, v) { this.filters.push(r => r[k] === v); this.db.calls.push([this.table, k, v]); return this; }
  in(k, v) { this.filters.push(r => v.includes(r[k])); return this; }
  rows() { return (this.db.tables[this.table] ?? []).filter(r => this.filters.every(f => f(r))); }
  maybeSingle() { return Promise.resolve({ data: this.rows()[0] ?? null, error: null }); }
  then(a, b) { return Promise.resolve({ data: this.rows(), error: null }).then(a, b); }
}
const org = '6c0543a9-8ec4-49e5-890b-3c437ec90bba', asset = '1d2c0b9e-2f5c-4c8e-9a1a-7c9d3b2e1f00';
function db() {
  return { calls: [], from(t) { return new Q(this, t); }, tables: {
    assets: [{ id: asset, organization_id: org, site_id: 's1', customer_id: 'c1', asset_type: 'Inverter', manufacturer: 'Deye', model: 'SUN-5K', serial_number: 'D-1', status: 'ACTIVE', installed_at: '2026-01-10T00:00:00Z', metadata: {} }],
    monitoring_alerts: [{ id: 'm1', organization_id: org, asset_id: asset, title: 'Inverter offline', severity: 'HIGH', alert_code: 'OFF', observed_at: '2026-12-24T10:00:00Z', received_at: '2026-12-24T10:00:01Z', status: 'OPEN', evidence_class: 'VERIFIED_TELEMETRY', source_channel: 'WEBHOOK', source_connection_id: 'conn', stale_reason: null, resolution_cost: null }],
    customer_support_cases: [{ id: 'case1', organization_id: org, asset_id: asset, title: 'No power at the shop', status: 'OPEN', created_at: '2026-12-24T09:00:00Z', details: { sourceMessage: { id: 'x' } } }],
    asset_warranty_coverages: [{ organization_id: org, asset_id: asset, policy_reference: 'DY-5Y', starts_on: '2026-01-10', ends_on: '2031-01-10', status: 'ACTIVE' }],
    field_service_orders: [{ id: 'v1', organization_id: org, asset_id: asset, status: 'DISPATCHED', assigned_to: 'tech-a', due_at: null, updated_at: '2026-12-24T11:00:00Z' }],
  } };
}
const tenant = (permissions, capabilities = ['MONITORING', 'CUSTOMER_SUPPORT', 'WARRANTY', 'FIELD_SERVICE']) => ({ organizationId: org, actorId: 'tech-b', permissions, operatingContext: { capabilities } });

test('the lifecycle reads only this workspace and only the parts the person may see', async () => {
  const d = db();
  const full = await loadEquipmentLifecycle(d, tenant(['asset.read', 'situation.read', 'customer.read', 'site.read', 'work.assign']), asset, now);
  assert.ok(d.calls.filter(([, k]) => k === 'organization_id').every(([, , v]) => v === org));
  assert.equal(full.reports.length, 2);
  assert.equal(full.warranty.state, 'COVERED');
  assert.equal(full.nextAction.kind, 'WAIT_FOR_VISIT');
  assert.equal(full.reports.find(r => r.source === 'CUSTOMER_SUPPORT').channel, 'WHATSAPP');

  const limited = await loadEquipmentLifecycle(db(), tenant(['asset.read']), asset, now);
  assert.equal(limited.reports.length, 0);
  assert.equal(limited.warranty, null);
  assert.equal(limited.openVisit, null);

  // A technician sees only visits assigned to them.
  const tech = await loadEquipmentLifecycle(db(), tenant(['asset.read', 'site.read', 'work.execute']), asset, now);
  assert.equal(tech.openVisit, null);

  assert.equal(await loadEquipmentLifecycle(db(), { ...tenant(['asset.read']), organizationId: 'other-org' }, asset, now), null);
});

test('migration 276: only a connection carries verified readings, duplicates and brands are kept apart', () => {
  const sql = readFileSync(new URL('../supabase/v2/migrations/276_equipment_operational_events.sql', import.meta.url), 'utf8');
  assert.match(sql, /evidence_class <> 'VERIFIED_TELEMETRY'\s+or \(source_channel in \('WEBHOOK','ADAPTER'\) and source_connection_id is not null\)/);
  assert.match(sql, /raise exception 'EQUIPMENT_TELEMETRY_REQUIRES_CONNECTION'/);
  assert.match(sql, /return jsonb_build_object\('duplicate', true/);
  assert.match(sql, /v_identity := 'MISMATCH'/);
  assert.match(sql, /v_stale := 'OLDER_THAN_LATEST'/);
  assert.match(sql, /new.provenance->>'ingress' is distinct from 'authenticated_bearer'/);
  assert.doesNotMatch(sql, /grant execute[^;]*to (anon|authenticated)/i);
});
