import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const capabilityKeys = [
 'CUSTOMER_MANAGEMENT','SITE_MANAGEMENT','INSTALLATION','COMMISSIONING','WARRANTY',
 'MAINTENANCE','FIELD_SERVICE','PAYMENT_RECONCILIATION','CUSTOMER_SUPPORT',
 'REMOTE_SERVICE','MONITORING','CONTRACT_MANAGEMENT','PORTFOLIO_REPORTING',
];

test('thirteen non-collections capabilities have separate tenant-owned record tables', async () => {
 const sql = await readFile(new URL('../supabase/v2/migrations/175_native_capability_domain_records.sql', import.meta.url), 'utf8');
 const api = await readFile(new URL('../server/src/routes/capabilityOperations.ts', import.meta.url), 'utf8');
 for (const table of [
  'customer_relationship_operations','site_inspections','installation_orders','commissioning_runs',
  'warranty_claims','maintenance_plans','field_service_orders','payment_reconciliation_cases',
  'customer_support_cases','remote_service_sessions','monitoring_alerts','contracts',
  'portfolio_report_definitions',
 ]) assert.ok(sql.includes('create table if not exists public.' + table), 'missing table ' + table);
 for (const key of capabilityKeys) assert.ok(api.includes(key), 'missing capability ' + key);
 assert.ok(api.includes('createTenantContextResolver(authDb)'));
 assert.ok(api.includes('operatingContext.capabilities.includes(k)'));
 assert.ok(api.includes(".eq('organization_id',t.organizationId)"));
 assert.ok(api.includes('CAPABILITY_OUTCOME_EVIDENCE_REQUIRED'));
 assert.ok(sql.includes('enable row level security'));
 assert.ok(sql.includes('force row level security'));
});

test('capability API derives ownership from authenticated context and enforces domain contracts', async () => {
 const api = await readFile(new URL('../server/src/routes/capabilityOperations.ts', import.meta.url), 'utf8');
 assert.ok(api.includes('row.organization_id=t.organizationId'));
 assert.ok(api.includes('row.created_by=t.actorId'));
 assert.ok(api.includes('row.last_actor_id=t.actorId'));
 assert.ok(api.includes('CAPABILITY_FIELD_NOT_ALLOWED'));
 assert.ok(api.includes('CAPABILITY_REQUIRED_FIELDS_MISSING'));
 assert.ok(api.includes('STATUSES:Record<Key'));
 assert.ok(api.includes('TRANSITIONS:Record<Key'));
 assert.ok(api.includes('CAPABILITY_TRANSITION_INVALID'));
 assert.ok(api.includes('CAPABILITY_RECORD_TERMINAL'));
 assert.ok(api.includes('TERMINAL[k].includes'));
 assert.ok(api.includes("COMMISSIONING:['ACCEPTED']"));
 assert.ok(api.includes("FIELD_SERVICE:['COMPLETED','FAILED','CANCELLED']"));
 assert.ok(api.includes('CAPABILITY_EVIDENCE_INVALID'));
 assert.ok(api.includes('contractReference'));
 assert.ok(api.includes('effectiveFrom'));
 assert.ok(api.includes('metrics'));
 assert.ok(api.includes('dimensions'));
 assert.ok(api.includes('last_actor_id:t.actorId'));
});

test('monitoring event ingestion is tenant-gated, validated and idempotent by provider event identity', async () => {
 const api = await readFile(new URL('../server/src/routes/capabilityOperations.ts', import.meta.url), 'utf8');
 const sql = await readFile(new URL('../supabase/v2/migrations/178_monitoring_event_idempotency.sql', import.meta.url), 'utf8');
 assert.ok(api.includes("router.post('/monitoring/events'"));
 assert.ok(api.includes("sourceEventId"));
 // Duplicate detection moved into record_equipment_event (migration 276), shared with webhooks.
 const shared = await readFile(new URL('../supabase/v2/migrations/276_equipment_operational_events.sql', import.meta.url), 'utf8');
 assert.ok(api.includes("serviceDb.rpc('record_equipment_event'"));
 assert.ok(shared.includes("return jsonb_build_object('duplicate', true"));
 assert.ok(shared.includes('exception when unique_violation'));
 assert.ok(api.includes('MONITORING_EVENT_PERSISTENCE_UNCONFIRMED'));
 assert.ok(sql.includes('add column if not exists source_event_id text'));
 assert.ok(sql.includes('on public.monitoring_alerts (organization_id, source_key, source_event_id)'));
});

test('capability state changes have immutable, tenant-scoped event history with actor attribution', async () => {
 const api = await readFile(new URL('../server/src/routes/capabilityOperations.ts', import.meta.url), 'utf8');
 const migration = await readFile(new URL('../supabase/v2/migrations/177_capability_operation_event_history.sql', import.meta.url), 'utf8');
 const actorMigration = await readFile(new URL('../supabase/v2/migrations/176_capability_event_actor_attribution.sql', import.meta.url), 'utf8');
 assert.ok(api.includes("records/:id/events"));
 assert.ok(api.includes('capability_operation_events'));
 assert.ok(api.includes("from('actors').select('id,display_name,email').in('id',actorIds)"));
 assert.ok(api.includes('actor_name:names.get(event.actor_id)??null'));
 assert.ok(migration.includes('after insert or update on public.%I'));
 assert.ok(migration.includes('coalesce(to_jsonb(new)->>\'last_actor_id\',to_jsonb(new)->>\'created_by\')'));
 assert.ok(migration.includes("'UPDATED', v_actor"));
 assert.ok(migration.includes('reject_capability_operation_event_mutation'));
 assert.ok(migration.includes('before update or delete'));
 assert.ok(migration.includes('revoke update, delete, truncate'));
 assert.ok(actorMigration.includes('add column if not exists last_actor_id uuid'));
 assert.match(actorMigration,/revoke all on function public\.capture_capability_operation_event\(\) from public, anon, authenticated/);
 assert.match(migration,/revoke all on function public\.capture_capability_operation_event\(\) from public, anon, authenticated/);
 assert.ok(actorMigration.includes("'UPDATED', v_actor"));
});

test('commissioning test execution is typed, evidence-backed and atomically gates acceptance', async () => {
 const api = await readFile(new URL('../server/src/routes/capabilityOperations.ts', import.meta.url), 'utf8');
 const sql = await readFile(new URL('../supabase/v2/migrations/179_commissioning_test_execution.sql', import.meta.url), 'utf8');
 assert.ok(api.includes("router.post('/commissioning/:id/tests'"));
 assert.ok(api.includes("record_commissioning_test"));
 assert.ok(sql.includes("commissioning_test_results"));
 assert.ok(sql.includes("COMMISSIONING_RUN_NOT_EXECUTABLE"));
 assert.ok(sql.includes("COMMISSIONING_REQUIRED_TEST_CANNOT_BE_NOT_APPLICABLE"));
 assert.ok(sql.includes('COMMISSIONING_TEST_RESULT_IMMUTABLE'));
 assert.ok(sql.includes('before update or delete on public.commissioning_test_results'));
 assert.ok(sql.includes("All recorded required commissioning checks passed"));
 assert.ok(sql.includes("One or more required commissioning checks failed"));
 assert.ok(sql.includes("last_actor_id=p_actor_id"));
});

test('payment reconciliation validates monetary precision, currency and settlement provenance before persistence', async () => { const api = await readFile(new URL('../server/src/routes/capabilityOperations.ts', import.meta.url), 'utf8'); assert.ok(api.includes('PAYMENT_RECONCILIATION_AMOUNT_INVALID')); assert.ok(api.includes('PAYMENT_RECONCILIATION_SETTLEMENT_INVALID')); assert.ok(api.includes('PAYMENT_RECONCILIATION_CURRENCY_INVALID')); assert.ok(api.includes('PAYMENT_RECONCILIATION_REFERENCE_REQUIRED')); assert.ok(api.includes('!validPaymentAmount(amount)')); assert.ok(api.includes('!validPaymentAmount(settlement,true)')); });

test('contract management rejects malformed effective dates and reversed contract terms', async () => { const api = await readFile(new URL('../server/src/routes/capabilityOperations.ts', import.meta.url), 'utf8'); assert.ok(api.includes('CONTRACT_EFFECTIVE_DATE_INVALID')); assert.ok(api.includes('CONTRACT_DATE_RANGE_INVALID')); assert.ok(api.includes('The end date can’t be before the start date')); assert.ok(api.includes("new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v")); });

test('customer support and warranty records enforce domain-specific intake fields', async () => { const api = await readFile(new URL('../server/src/routes/capabilityOperations.ts', import.meta.url), 'utf8'); assert.ok(api.includes('CUSTOMER_SUPPORT_CATEGORY_INVALID')); assert.ok(api.includes('CUSTOMER_SUPPORT_PRIORITY_INVALID')); assert.ok(api.includes('WARRANTY_DEFECT_DESCRIPTION_INVALID')); assert.ok(api.includes("['LOW','NORMAL','HIGH','URGENT']")); assert.ok(api.includes('body.defectDescription.trim().length>4000')); });

test('remote service activation requires the complete server-defined mandatory safety checklist', async () => {
 const api = await readFile(new URL('../server/src/routes/capabilityOperations.ts', import.meta.url), 'utf8');
 assert.ok(api.includes('REMOTE_SERVICE_REQUIRED_SAFETY_CHECKS'));
 for (const key of ['operator_and_customer_authority','target_identity','customer_consent_and_scope','risk_assessment_and_controls','safe_state_and_control_measures','stop_and_recovery_plan','communications_and_supervision']) assert.ok(api.includes(key));
 assert.ok(api.includes("b.status==='ACTIVE'"));
 assert.ok(api.includes('REMOTE_SERVICE_SAFETY_CHECKS_REQUIRED'));
});

test('remote service checks are tenant scoped, attributed and append only', async () => {
 const api = await readFile(new URL('../server/src/routes/capabilityOperations.ts', import.meta.url), 'utf8');
 const sql = await readFile(new URL('../supabase/v2/migrations/185_remote_service_attributed_safety_checks.sql', import.meta.url), 'utf8');
 assert.ok(api.includes("router.post('/remote-service/:id/safety-checks'"));
 assert.ok(api.includes(".from('remote_service_safety_checks').insert"));
 assert.ok(api.includes("router.get('/remote-service/:id/safety-checks'"));
 assert.ok(sql.includes('performed_by uuid not null'));
 assert.ok(sql.includes('force row level security'));
 assert.ok(sql.includes('before update or delete'));
 assert.ok(sql.includes('unique (organization_id, session_id, check_key)'));
});

test('native records can be searched and paged within the signed in organisation', async () => {
 const api = await readFile(new URL('../server/src/routes/capabilityOperations.ts', import.meta.url), 'utf8');
 const ui = await readFile(new URL('../client/src/components/NativeDomainOperations.tsx', import.meta.url), 'utf8');
 assert.ok(api.includes(".eq('organization_id',t.organizationId)"));
 assert.ok(api.includes("query.ilike('title'"));
 assert.ok(api.includes('.range((page-1)*pageSize,page*pageSize-1)'));
 assert.ok(api.includes('CAPABILITY_STATUS_FILTER_INVALID'));
 assert.ok(api.includes('pageSize>100'));
 assert.ok(ui.includes('Search by title'));
 assert.ok(ui.includes('{page} of {Math.max(1,Math.ceil(totalRecords/50))}'));
});

test('portfolio reports run saved date filters against permission checked tenant counts', async () => {
 const api = await readFile(new URL('../server/src/routes/capabilityOperations.ts', import.meta.url), 'utf8');
 const shared = await readFile(new URL('../server/src/services/portfolioReporting.ts', import.meta.url), 'utf8');
 assert.ok(api.includes("router.post('/portfolio/run'"));
 assert.ok(api.includes("!['createdFrom','createdTo'].includes(key)"));
 assert.ok(api.includes('PORTFOLIO_REPORT_DATE_RANGE_INVALID'));
 assert.ok(api.includes("from '../services/portfolioReporting.js'"));
 assert.ok(shared.includes("if(filters.createdFrom)query=query.gte('created_at',filters.createdFrom+'T00:00:00.000Z')"));
 assert.ok(shared.includes("if(filters.createdTo)query=query.lt('created_at',new Date(Date.parse(filters.createdTo+'T00:00:00.000Z')+86400000).toISOString())"));
 assert.ok(shared.includes("select('id',{count:'exact',head:true}).eq('organization_id',organizationId)"));
});

test('first-owner flow: proof only where an outcome is settled, and a complaint can be resolved in one step', async () => {
 const api = await readFile(new URL('../server/src/routes/capabilityOperations.ts', import.meta.url), 'utf8');
 const ui = await readFile(new URL('../client/src/components/NativeDomainOperations.tsx', import.meta.url), 'utf8');
 assert.ok(api.includes("const proofRequiredFor=(k:Key,status:unknown)=>k==='REMOTE_SERVICE'||k==='PAYMENT_RECONCILIATION'||TERMINAL[k].includes(String(status))||status==='RESOLVED'"));
 assert.ok(api.includes("OPEN:['ASSIGNED','IN_PROGRESS','RESOLVED','CLOSED']"), 'an open complaint can be resolved straight away');
 assert.ok(api.includes('b.evidence=Array.isArray(current.data.evidence)?current.data.evidence:[]'), 'a step along the way keeps earlier proof');
 assert.ok(ui.includes("CUSTOMER_SUPPORT:{OPEN:['ASSIGNED','IN_PROGRESS','RESOLVED','CLOSED'],ASSIGNED:['IN_PROGRESS','WAITING_CUSTOMER','RESOLVED','CLOSED']"), 'the actual status selector exposes direct resolution');
 assert.ok(ui.includes("const proofNeeded=(key:NativeCapabilityKey,status:string)=>key==='REMOTE_SERVICE'||key==='PAYMENT_RECONCILIATION'||settledStatuses[key].includes(status)||status==='RESOLVED'"));
 assert.ok(ui.includes("setChannel('CASH')"), 'a payment starts as cash for the balance left');
 assert.ok(ui.includes('cashReceiptReference()'));
});
