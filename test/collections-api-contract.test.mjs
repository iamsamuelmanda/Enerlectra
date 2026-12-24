import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('collections API is mounted behind tenant context and independent capability and financial authority checks',async()=>{
 const route=await readFile(new URL('../server/src/routes/collections.ts',import.meta.url),'utf8');
 const index=await readFile(new URL('../server/src/index.ts',import.meta.url),'utf8');
 assert.match(index,/app\.use\('\/api\/collections', createCollectionsRouter\(supabase, supabase\)\)/);
 assert.match(route,/createTenantContextResolver\(authDb\)/);
 assert.match(route,/operatingContext\.capabilities\.includes\('COLLECTIONS'\)/);
 assert.match(route,/organization\.manage/);
 assert.match(route,/\.eq\('organization_id',tenant\.organizationId\)/);
 assert.match(route,/create_collection_obligation/);
 assert.match(route,/COLLECTION_CUSTOMER_NOT_FOUND/);
 assert.match(route,/CAPABILITY_NOT_ENABLED/);
});
test('collection obligation creation writes its initial event in the same database transaction',async()=>{
 const migration=await readFile(new URL('../supabase/v2/migrations/174_collection_obligations_attempts_and_allocations.sql',import.meta.url),'utf8');
 const start=migration.indexOf('create or replace function public.create_collection_obligation(');
 assert.ok(start>=0);
 const fn=migration.slice(start);
 assert.match(fn,/insert into public\.collection_obligations/);
 assert.match(fn,/insert into public\.collection_events/);
 assert.match(fn,/OBLIGATION_CREATED/);
 assert.match(fn,/security definer/);
});

test('collection follow-up reminders are tenant-bound and require evidence when resolved',async()=>{
 const migration=await readFile(new URL('../supabase/v2/migrations/188_collection_obligation_reminders.sql',import.meta.url),'utf8');
 assert.match(migration,/foreign key \(organization_id, obligation_id\)\s+references public\.collection_obligations\(organization_id, id\)/);
 assert.match(migration,/enable row level security/);
 assert.match(migration,/force row level security/);
 const route=await readFile(new URL('../server/src/routes/collections.ts',import.meta.url),'utf8');
 assert.match(route,/\/obligations\/:obligationId\/reminders/);
 assert.match(route,/router\.get\('\/reminders'/);
 assert.match(route,/reminderAt/);
 assert.match(route,/resolutionNote/);
 assert.match(route,/evidenceReference/);
 assert.match(route,/eq\('organization_id',tenant\.organizationId\)/);
});

test('collection allocation SQL is valid and partial payments do not falsely close an attempt',async()=>{
 const migration=await readFile(new URL('../supabase/v2/migrations/174_collection_obligations_attempts_and_allocations.sql',import.meta.url),'utf8');
 assert.match(migration,/reject_collection_event_mutation\(\)[\s\S]*?as \$\$[\s\S]*?end \$\$;/);
 assert.match(migration,/p_amount <> round\(p_amount,2\)/);
 assert.match(migration,/sum\(x\.amount\)[\s\S]*?>= a\.amount_requested/);
 assert.doesNotMatch(migration,/set status='SUCCEEDED',confirmed_at=p_confirmed_at/);
 const allocationStart=migration.indexOf('create or replace function public.allocate_collection_payment(');
 assert.ok(allocationStart>=0);
 const allocation=migration.slice(allocationStart);
 assert.match(allocation,/COLLECTION_ATTEMPT_CURRENCY_MISMATCH/);
 assert.match(allocation,/COLLECTION_ATTEMPT_OVER_ALLOCATION/);
 assert.match(allocation,/status not in \('CREATED','PENDING'\)/);
});
test('collection attempt creation is tenant-bound, balance-checked and idempotent',async()=>{
 const route=await readFile(new URL('../server/src/routes/collections.ts',import.meta.url),'utf8');
 const migration=await readFile(new URL('../supabase/v2/migrations/174_collection_obligations_attempts_and_allocations.sql',import.meta.url),'utf8');
 assert.match(route,/router\.post\('\/obligations\/:obligationId\/attempts'/);
 assert.match(route,/validateCollectionAttempt/);
 assert.match(route,/\.eq\('organization_id',tenant\.organizationId\)/);
 assert.match(route,/create_collection_attempt/);
 assert.match(route,/COLLECTION_IDEMPOTENCY_CONFLICT/);
 const start=migration.indexOf('create or replace function public.create_collection_attempt(');
 assert.ok(start>=0);
 const fn=migration.slice(start);
 assert.match(fn,/pg_advisory_xact_lock/);
 assert.match(fn,/COLLECTION_ATTEMPT_EXCEEDS_BALANCE/);
 assert.match(fn,/COLLECTION_CURRENCY_MISMATCH/);
 assert.match(fn,/COLLECTION_ATTEMPT_EXCEEDS_BALANCE/);
 assert.match(fn,/ATTEMPT_CREATED/);
 assert.match(fn,/insert into public\.collection_events/);
});

test('collection detail returns domain records and immutable event history under tenant scope',async()=>{
 const route=await readFile(new URL('../server/src/routes/collections.ts',import.meta.url),'utf8');
 const start=route.indexOf("router.get('/obligations/:obligationId'");
 const end=route.indexOf("router.post('/obligations',",start);
 assert.ok(start>=0&&end>start);
 const detail=route.slice(start,end);
 assert.match(detail,/collection_attempts/);
 assert.match(detail,/collection_allocations/);
 assert.match(detail,/collection_events/);
 assert.match(detail,/\.eq\('organization_id',tenant\.organizationId\)/);
 assert.match(detail,/COLLECTION_OBLIGATION_DETAIL_FAILED/);
});

test('manual collection payments can be confirmed with a receipt and allocate atomically',async()=>{
 const route=await readFile(new URL('../server/src/routes/collections.ts',import.meta.url),'utf8');
 const client=await readFile(new URL('../client/src/components/NativeDomainOperations.tsx',import.meta.url),'utf8');
 const api=await readFile(new URL('../client/src/lib/operational-api.ts',import.meta.url),'utf8');
 assert.match(route,/router\.post\('\/obligations\/:obligationId\/confirm-payment'/);
 assert.match(route,/allocate_collection_payment/);
 assert.match(route,/COLLECTION_PROVIDER_CONFIRMATION_REQUIRED/);
 assert.match(route,/\['BANK_TRANSFER','CASH','CARD','MANUAL'\]/);
 assert.match(route,/p_actor_id:tenant\.actorId/);
 assert.match(client,/confirmCollectionPayment/);
 assert.match(client,/Confirm payment received/);
 assert.match(client,/Only confirm after the funds have arrived/);
 assert.match(client,/getCollectionObligationDetails/);
 assert.match(api,/dueAt\?:string/);
 assert.match(client,/dueAt:values\.dueAt\|\|undefined/);
});
