import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('monitoring alert handoff is tenant scoped, durable and idempotent', async () => {
  const migration = await read('supabase/v2/migrations/186_monitoring_alert_work_handoff.sql');
  const routes = await read('server/src/routes/capabilityOperations.ts');
  const clientApi = await read('client/src/lib/operational-api.ts');
  const workspace = await read('client/src/components/NativeDomainOperations.tsx');

  assert.match(migration, /primary key \(organization_id, monitoring_alert_id\)/);
  assert.match(migration, /foreign key \(organization_id, monitoring_alert_id\)/);
  assert.match(migration, /foreign key \(organization_id, work_item_id\)/);
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /security invoker set search_path = ''/i);
  assert.doesNotMatch(migration, /security definer/i);
  assert.match(migration, /create_independent_work_item/);
  assert.match(migration, /monitoring-alert-followup:/);
  assert.match(routes, /gate\(t,'MONITORING','write',res\)/);
  assert.match(routes, /create_monitoring_alert_followup_work/);
  assert.match(routes, /monitoring_alert_work_links/);
  assert.match(routes, /linked_work_item_id/);
  assert.match(clientApi, /createMonitoringAlertFollowUp/);
  assert.match(workspace, /<details><summary>Separate job \(optional\)<\/summary>/);
  assert.match(workspace, /Open separate job/);
  assert.match(workspace, /Separate job created and linked to the alert/);
});

test('Home reads the owner’s native Monitoring alerts without creating generic records', async () => {
  const routes = await read('server/src/routes/capabilityOperations.ts');
  const home = await read('client/src/components/HomeNeedsAttention.tsx');
  const projection = routes.slice(routes.indexOf("router.get('/monitoring/attention'"),routes.indexOf("router.post('/monitoring/events'"));
  assert.match(projection, /gate\(t,'MONITORING','read',res\)/);
  assert.match(projection, /from\('monitoring_alerts'\)/);
  assert.match(projection, /eq\('organization_id',t.organizationId\)/);
  assert.match(projection, /alerts\(\).eq\('owner_id',t.actorId\)/);
  assert.match(projection, /canRoute\?alerts\(\).is\('owner_id',null\)/);
  assert.doesNotMatch(projection, /\.insert\(|\.update\(|\.upsert\(|work_items|situations/);
  assert.match(projection, /\/workspace\/capabilities\/MONITORING\?recordId=/);
  assert.match(home, /\/capability-operations\/monitoring\/attention/);
  assert.doesNotMatch(home, /\/intelligence\/ellie|createWorkItem|\/work\//);
});

test('Monitoring routing requires assignment authority and eligible recipient role permissions', async () => {
  const routes = await read('server/src/routes/capabilityOperations.ts');
  assert.match(routes, /const canRoute=t.permissions.includes\('work.assign'\)&&t.permissions.includes\('work.execute'\)/);
  assert.match(routes, /keys.has\('situation.read'\)&&keys.has\('work.execute'\)/);
  assert.match(routes, /MONITORING_OWNER_ACCESS_REQUIRED/);
  assert.match(routes, /from\('membership_roles'\)/);
});
