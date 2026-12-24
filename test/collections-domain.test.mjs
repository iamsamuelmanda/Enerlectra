import test from 'node:test';
import assert from 'node:assert/strict';
import { outstandingBalance, validateNewCollectionObligation, validateCollectionAttempt, nextCollectionAttemptStatus, CollectionDomainError } from '../server/src/services/collectionsDomain.ts';

const obligation={id:'00000000-0000-4000-8000-000000000001',organizationId:'org',customerId:'00000000-0000-4000-8000-000000000002',amountDue:100,amountAllocated:35,currency:'ZMW',dueAt:null,status:'PARTIALLY_PAID'};
test('collection obligation validates and computes outstanding balance',()=>{
 const value=validateNewCollectionObligation({customerId:obligation.customerId,description:'Solar installment',amountDue:100,currency:'ZMW'});
 assert.equal(value.amountDue,100); assert.equal(outstandingBalance(obligation),65);
});
test('collection attempts cannot exceed outstanding balance or cross currency',()=>{
 assert.throws(()=>validateCollectionAttempt({obligation,amountRequested:66,currency:'ZMW',channel:'MOBILE_MONEY'}),e=>e instanceof CollectionDomainError&&e.code==='COLLECTION_ATTEMPT_EXCEEDS_BALANCE');
 assert.throws(()=>validateCollectionAttempt({obligation,amountRequested:20,currency:'USD',channel:'MOBILE_MONEY'}),e=>e instanceof CollectionDomainError&&e.code==='COLLECTION_CURRENCY_MISMATCH');
 assert.equal(validateCollectionAttempt({obligation,amountRequested:65,currency:'ZMW',channel:'MOBILE_MONEY'}).amountRequested,65);
});
test('collection attempt transitions reject terminal-state reopening',()=>{
 assert.equal(nextCollectionAttemptStatus('PENDING','SUCCEEDED'),'SUCCEEDED');
 assert.throws(()=>nextCollectionAttemptStatus('SUCCEEDED','PENDING'),e=>e.code==='COLLECTION_ATTEMPT_TRANSITION_INVALID');
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

test('collections migration enforces append-only events and strict payment idempotency',()=>{
 const migrationPath=fileURLToPath(new URL('../supabase/v2/migrations/174_collection_obligations_attempts_and_allocations.sql',import.meta.url));
 const migration=readFileSync(migrationPath,'utf8');
 assert.match(migration,/create trigger collection_events_append_only\s+before update or delete on public\.collection_events/i);
 assert.match(migration,/COLLECTION_EVENT_APPEND_ONLY/);
 assert.match(migration,/pg_advisory_xact_lock\(hashtextextended\(/i);
 assert.match(migration,/v_allocation\.currency <> p_currency/i);
 assert.match(migration,/v_allocation\.attempt_id is distinct from p_attempt_id/i);
 assert.match(migration,/v_allocation\.provider is distinct from p_provider/i);
});

test('small balances accept decimal currency and reject precision loss or overcollection',()=>{
 const small={...obligation,amountDue:0.3,amountAllocated:0.01};
 const balance=outstandingBalance(small);
 assert.equal(balance,0.29);
 assert.equal(validateCollectionAttempt({obligation:small,amountRequested:balance,currency:'ZMW',channel:'CASH'}).amountRequested,0.29);
 assert.equal(validateNewCollectionObligation({customerId:obligation.customerId,description:'Service fee',amountDue:0.29,currency:'ZMW'}).amountDue,0.29);
 for(const amount of [0.291,0.3,1e12]){
  assert.throws(()=>validateCollectionAttempt({obligation:small,amountRequested:amount,currency:'ZMW',channel:'CASH'}));
 }
 for(const status of ['DISPUTED','WRITTEN_OFF','CANCELLED','PAID']){
  assert.throws(()=>validateCollectionAttempt({obligation:{...small,status},amountRequested:0.29,currency:'ZMW',channel:'CASH'}),e=>e.code==='COLLECTION_OBLIGATION_NOT_COLLECTABLE');
 }
});
