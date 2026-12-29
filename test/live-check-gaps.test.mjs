import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadHomeBriefCounts } from '../server/src/services/homeBriefCounts.ts';
import { equipmentAlertNotice, overdueNotice } from '../server/src/services/plainNotice.ts';
import { buildMorningBriefSummary } from '../client/src/lib/home-role-brief.ts';
import { contactAddress, customerForContact } from '../client/src/lib/contact-match.ts';
import { NATIVE_RECORD_DOMAINS } from '../server/src/services/nativeRecordDomains.ts';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const caller = (capabilities, permissions) => ({ organizationId: 'org', actorId: 'me', permissions, operatingContext: { capabilities } });

/** Records every query so the test can see what was asked, and answers each table with a fixed total. */
function database(totals) {
  const asked = [];
  return { asked, from(table) {
    const call = { table, filters: [] }; asked.push(call);
    const query = new Proxy({}, { get(_, name) {
      if (name === 'then') return resolve => resolve(totals[table] instanceof Error ? { count: null, error: totals[table] } : { count: totals[table] ?? 0, error: null });
      return (...args) => { call.filters.push([name, ...args]); return query; };
    } });
    return query;
  } };
}

test('Home counts open cases, visits, alerts and overdue payments where the work is kept', async () => {
  const db = database({ customer_support_cases: 2, field_service_orders: 3, monitoring_alerts: 1, collection_obligations: 4, customers: 9, work_items: 2 });
  const counts = await loadHomeBriefCounts(db, caller(['CUSTOMER_SUPPORT', 'FIELD_SERVICE', 'MONITORING', 'COLLECTIONS'],
    ['customer.read', 'site.read', 'situation.read', 'payments.manage', 'work.assign', 'work.read']), { openSituations: 1 });
  assert.equal(counts.openWorkCount, 7);
  assert.equal(counts.openSituationsCount, 2);
  assert.equal(counts.overduePaymentsCount, 4);
  assert.equal(counts.customerCount, 9);
  const other = db.asked.find(call => call.table === 'work_items');
  assert.ok(other.filters.some(([name, value]) => name === 'or' && /^due_at\.is\.null,due_at\.lte\./.test(value)), 'work planned months ahead is not open work today');
  assert.ok(!('unmatchedPaymentsCount' in counts) && !('activePaygoCount' in counts), 'work areas that are off are left out, not shown as 0');
  for (const call of db.asked) assert.ok(call.filters.some(([name, column, value]) => name === 'eq' && column === 'organization_id' && value === 'org'), call.table);
});

test('a technician’s Home counts only their own visits and never the business’s money', async () => {
  const db = database({ customer_support_cases: 5, field_service_orders: 1, work_items: 8 });
  const counts = await loadHomeBriefCounts(db, caller(['CUSTOMER_SUPPORT', 'FIELD_SERVICE', 'COLLECTIONS'], ['customer.read', 'site.read', 'work.execute', 'work.read']));
  assert.equal(counts.openWorkCount, 1);
  assert.ok(!('overduePaymentsCount' in counts));
  const visits = db.asked.find(call => call.table === 'field_service_orders');
  assert.ok(visits.filters.some(([name, column, value]) => name === 'eq' && column === 'assigned_to' && value === 'me'));
});

test('a number that failed to load is left out instead of reading as zero', async () => {
  const counts = await loadHomeBriefCounts(database({ customers: new Error('down') }), caller([], ['customer.read']));
  assert.ok(!('customerCount' in counts));
});

test('Home does not say all is clear while alerts or overdue payments are open', () => {
  const base = { roleMode: 'OWNER_OPERATOR', outOfCreditCount: 0, awaitingDepositCount: 0, activePaygoCount: 0, openSituationsCount: 0, openWorkCount: 0,
    customerCount: 3, enabledCapabilityCount: 4, businessModels: ['SOLAR_INSTALLER'] };
  assert.match(buildMorningBriefSummary({ ...base, overduePaymentsCount: 2 }).headline, /2 payments are overdue/);
  assert.match(buildMorningBriefSummary({ ...base, openWorkCount: 1 }).headline, /1 job is open\b/);
});

test('saved notices are shown in plain words', () => {
  assert.deepEqual(overdueNotice('Payment obligation is 9 days overdue', 'Outstanding when this reminder was created: 1200.00 ZMW. Payment was due on 2026-12-20 and is now 9 days overdue. Open Collections to review the case and record a follow-up.'),
    { title: 'A customer payment is 9 days overdue', body: 'ZMW 1,200.00 was still owed when this reminder was sent. It was due on 20 Dec 2026.' });
  assert.deepEqual(equipmentAlertNotice('HIGH alert: Pump stopped'), { title: 'Pump stopped', body: 'Urgent equipment alert. Open it to see what happened and what to do next.' });
  assert.equal(equipmentAlertNotice(null).title, 'Equipment alert');
});

test('finance can open what customers owe, and only owner and finance are given it', () => {
  assert.equal(NATIVE_RECORD_DOMAINS.PAYMENT_RECONCILIATION.read, 'payments.manage');
  assert.match(read('../server/src/routes/collections.ts'), /permissions\.includes\('payments\.manage'\)/);
  const migration = read('../supabase/v2/migrations/290_finance_payment_access.sql');
  assert.match(migration, /r\.key in \('OWNER', 'FINANCE'\)/);
  assert.match(migration, /create or replace function private\.collection_overdue_candidates/i);
});

test('an incoming message raises one event, from the message itself', () => {
  const migration = read('../supabase/v2/migrations/289_message_activity_events.sql');
  assert.match(migration, /create trigger communication_messages_capture_activity\s+after insert or update of delivery_status on public\.communication_messages/);
  assert.match(migration, /'gmail_messages'/);
});

test('a customer’s open cases and visits are listed with their requests and jobs', () => {
  const page = read('../client/src/components/CustomerExperience.tsx');
  assert.match(page, /head\(key, openJobs\.length \+ openWork\.length\)/);
  assert.match(page, /work: openJobs\.length \+ data\.work\.length/);
});

test('screens people use every day carry no system wording', () => {
  const screens = ['OrganizationSecurityCenter', 'EllieGovernanceSettings', 'PeopleTeamsSettings', 'ConnectedWorkspaceTools'].map(name => read(`../client/src/components/${name}.tsx`))
    .concat(read('../client/src/features/automation/AutomationCenter.tsx')).join('\n');
  for (const phrase of ['Consequence class', 'consequence classes', 'effective permissions', 'lifecycle status', 'tenant-scoped', 'Capability unavailable', 'SOURCE RECORDS', 'Normalized event'])
    assert.ok(!screens.includes(phrase), phrase);
});

test('a message from a saved address or number suggests that customer, and a shared one suggests nobody', () => {
  const banda = { id: 'b', name: 'Mrs Banda', email: 'Banda@example.test', phone: '0977000000' };
  const farm = { id: 'f', name: 'Farm', email: null, phone: '+260 966 111 222' };
  assert.equal(customerForContact('email:banda@example.test', [banda, farm])?.id, 'b');
  assert.equal(customerForContact('wa:260966111222', [banda, farm])?.id, 'f');
  assert.equal(customerForContact('wa:260977000000', [banda, farm])?.id, 'b');
  assert.equal(customerForContact('email:banda@example.test', [banda, { ...banda, id: 'x' }]), undefined);
  assert.equal(customerForContact('email:other@example.test', [banda, farm]), undefined);
  assert.equal(contactAddress('email:banda@example.test'), 'banda@example.test');
  assert.equal(contactAddress('wa:260966111222'), '+260966111222');
});

test('an installation step can be finished from the screen, and the screen offers no stage the server refuses', async () => {
  const [ui, server] = await Promise.all([read('../client/src/components/NativeDomainOperations.tsx'), read('../server/src/routes/capabilityOperations.ts')]);
  assert.match(ui, /setInstallationStepDraftId\(step\.id\)/, 'the completion form can be opened');
  assert.match(ui, /step\.status!=='IN_PROGRESS'\)await updateInstallationChecklistStep\(id,step\.id,\{status:'IN_PROGRESS'\}\)/);
  assert.match(ui, /COMMISSIONING\?start=1&siteId=/, 'a finished installation leads to its commissioning checks');
  const table = text => Object.fromEntries([...text.matchAll(/([A-Z_]+):\s*\{((?:[A-Z_]+:\s*\[[^\]]*\],?\s*)+)\}/g)]
    .map(([, area, body]) => [area, Object.fromEntries([...body.matchAll(/([A-Z_]+):\s*\[([^\]]*)\]/g)].map(([, from, to]) => [from, to.match(/[A-Z_]+/g) ?? []]))]));
  const screen = table(ui.slice(ui.indexOf('const transitions:')).split('\n')[0]);
  const start = server.indexOf('const TRANSITIONS:');
  const allowed = table(server.slice(start, server.indexOf('};', start)));
  assert.ok(Object.keys(screen).length > 8);
  for (const [area, stages] of Object.entries(screen)) for (const [from, next] of Object.entries(stages)) for (const to of next)
    assert.ok(allowed[area]?.[from]?.includes(to), `${area}: ${from} to ${to} is offered but refused`);
});

test('a visit report never starts with work the technician has not described', () => {
  const report = read('../client/src/components/FieldServiceReport.tsx');
  assert.doesNotMatch(report, /Checked connections, inverter status|System tested before leaving/);
  assert.doesNotMatch(report, /starter summary/i);
});
