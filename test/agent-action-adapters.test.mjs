import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEllieActionAdapters } from '../server/src/services/agentActionAdapters.ts';

const context = (overrides = {}) => ({
  organizationId: '11111111-1111-4111-8111-111111111111',
  actionId: '22222222-2222-4222-8222-222222222222',
  actionType: 'CREATE_FOLLOW_UP_WORK_ITEM',
  consequenceClass: 'OPERATIONAL',
  target: { title: 'Inspect inverter' },
  executionIdempotencyKey: 'agent:run:step',
  runId: '33333333-3333-4333-8333-333333333333',
  stepId: '44444444-4444-4444-8444-444444444444',
  runLeaseToken: '55555555-5555-4555-8555-555555555555',
  stepLeaseToken: '66666666-6666-4666-8666-666666666666',
  signal: new AbortController().signal,
  assertActive: async () => {},
  ...overrides,
});

test('Ellie follow-up adapter calls only the governed tenant RPC with both lease fences', async () => {
  let call;
  const db = { rpc: async (name, args) => {
    call = { name, args };
    return { data: { status: 'CREATED', work_item_id: '77777777-7777-4777-8777-777777777777',
      situation_id: '88888888-8888-4888-8888-888888888888', system_actor_id: '99999999-9999-4999-8999-999999999999' }, error: null };
  } };
  const adapter = createEllieActionAdapters(db).CREATE_FOLLOW_UP_WORK_ITEM;
  const result = await adapter(context());
  assert.equal(call.name, 'execute_ellie_follow_up_work_item');
  assert.equal(call.args.p_organization_id, context().organizationId);
  assert.equal(call.args.p_action_id, context().actionId);
  assert.equal(call.args.p_agent_run_id, context().runId);
  assert.equal(call.args.p_agent_step_id, context().stepId);
  assert.equal(call.args.p_execution_idempotency_key, context().executionIdempotencyKey);
  assert.equal(call.args.p_run_lease_token, context().runLeaseToken);
  assert.equal(call.args.p_step_lease_token, context().stepLeaseToken);
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.externalReference, '77777777-7777-4777-8777-777777777777');
});

test('Ellie follow-up adapter treats an idempotent database replay as success without inventing a new item', async () => {
  const workItemId = '77777777-7777-4777-8777-777777777777';
  let calls = 0;
  const db = { rpc: async () => {
    calls += 1;
    return { data: { status: 'ALREADY_CREATED', work_item_id: workItemId,
      system_actor_id: '99999999-9999-4999-8999-999999999999' }, error: null };
  } };
  const result = await createEllieActionAdapters(db).CREATE_FOLLOW_UP_WORK_ITEM(context());
  assert.equal(calls, 1);
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.resultCode, 'FOLLOW_UP_WORK_ITEM_ALREADY_CREATED');
  assert.equal(result.externalReference, workItemId);
  assert.equal(result.evidence.idempotentReplay, true);
});

test('Ellie follow-up adapter treats an invalid RPC payload as an unknown outcome', async () => {
  const result = await createEllieActionAdapters({ rpc: async () => ({ data: { status: 'CREATED' }, error: null }) })
    .CREATE_FOLLOW_UP_WORK_ITEM(context());
  assert.equal(result.status, 'EXECUTION_UNKNOWN');
  assert.equal(result.errorCode, 'ELLIE_FOLLOW_UP_INVALID_RESULT');
});

test('Ellie follow-up adapter rechecks the active lease before making the RPC call', async () => {
  let called = false;
  const db = { rpc: async () => { called = true; return { data: null, error: null }; } };
  const result = await createEllieActionAdapters(db).CREATE_FOLLOW_UP_WORK_ITEM(context({
    assertActive: async () => { throw new Error('lease lost'); },
  }));
  assert.equal(called, false);
  assert.equal(result.status, 'FAILED');
});

test('Ellie follow-up adapter never calls the database after cancellation', async () => {
  let called = false;
  const db = { rpc: async () => { called = true; return { data: null, error: null }; } };
  const adapter = createEllieActionAdapters(db).CREATE_FOLLOW_UP_WORK_ITEM;
  const result = await adapter(context({ signal: AbortSignal.abort() }));
  assert.equal(called, false);
  assert.equal(result.status, 'FAILED');
});

test('Ellie follow-up adapter treats database transport errors as unknown, not safe retries', async () => {
  const db = { rpc: async () => ({ data: null, error: new Error('connection reset') }) };
  const result = await createEllieActionAdapters(db).CREATE_FOLLOW_UP_WORK_ITEM(context());
  assert.equal(result.status, 'EXECUTION_UNKNOWN');
  assert.equal(result.errorCode, 'ELLIE_FOLLOW_UP_OUTCOME_UNKNOWN');
});

test('Ellie follow-up adapter fails closed for other action types', async () => {
  let called = false;
  const db = { rpc: async () => { called = true; return { data: null, error: null }; } };
  const result = await createEllieActionAdapters(db).CREATE_FOLLOW_UP_WORK_ITEM(context({ actionType: 'SEND_CUSTOMER_MESSAGE' }));
  assert.equal(called, false);
  assert.equal(result.status, 'FAILED');
});


test('production composition uses the shared governed Ellie adapters and retains its existing kill switch', () => {
  const source = readFileSync(new URL('../server/src/index.ts', import.meta.url), 'utf8');
  assert.match(source, /DISABLE_ELLIE_FOLLOW_UP_EXECUTION === 'true'/);
  assert.match(source, /:\s*createEllieActionAdapters\(supabase\)/);
  assert.match(source, /createAgentStepHandlers\(ellieActionAdapters\)/);
  assert.doesNotMatch(source, /ENABLE_ELLIE_FOLLOW_UP_EXECUTION/);
  assert.doesNotMatch(source, /createAgentStepHandlers\(\{\s*\}/);
});

const customerId='77777777-7777-4777-8777-777777777777';
const customerContext=(overrides={})=>context({actionType:'CREATE_CUSTOMER',target:{name:'Client supplied data must not reach the RPC'},...overrides});
test('customer adapter passes only trusted execution identities, never business fields',async()=>{
 let call;
 const adapter=createEllieActionAdapters({rpc:async(name,args)=>{call={name,args};return {data:{status:'CREATED',customer_id:customerId,action_id:context().actionId,verification_required:true},error:null};}}).CREATE_CUSTOMER;
 const result=await adapter(customerContext());
 assert.equal(call.name,'execute_ellie_create_customer');
 assert.deepEqual(call.args,{p_organization_id:context().organizationId,p_action_id:context().actionId,p_agent_run_id:context().runId,
  p_agent_step_id:context().stepId,p_run_lease_token:context().runLeaseToken,p_step_lease_token:context().stepLeaseToken,p_execution_idempotency_key:context().executionIdempotencyKey});
 assert.equal(result.status,'SUCCEEDED');assert.equal(result.externalReference,customerId);assert.equal(result.evidence.verificationRequired,true);
});
test('customer adapter never writes after cancellation, lease loss or an incorrect contract',async()=>{
 let calls=0;const adapter=createEllieActionAdapters({rpc:async()=>{calls++;throw Error('Unexpected write');}}).CREATE_CUSTOMER;
 for(const overrides of [{signal:AbortSignal.abort()},{assertActive:async()=>{throw Error('Lease expired');}},{actionType:'SEND_MESSAGE'},{consequenceClass:'FINANCIAL'}]){
  assert.equal((await adapter(customerContext(overrides))).status,'FAILED');
 }
 assert.equal(calls,0);
});
for(const [name,response] of [
 ['lost response',{data:null,error:{message:'Connection lost after commit'}}],
 ['empty response',{data:null,error:null}],
 ['wrong customer',{data:{status:'CREATED',customer_id:'forged',action_id:context().actionId,verification_required:true},error:null}],
 ['wrong action',{data:{status:'CREATED',customer_id:customerId,action_id:'other',verification_required:true},error:null}],
 ['missing verification requirement',{data:{status:'CREATED',customer_id:customerId,action_id:context().actionId},error:null}],
])test(`customer adapter preserves uncertainty for ${name}`,async()=>{
 let calls=0;const r=await createEllieActionAdapters({rpc:async()=>{calls++;return response;}}).CREATE_CUSTOMER(customerContext());
 assert.equal(r.status,'EXECUTION_UNKNOWN');assert.equal(calls,1);
});

for(const code of ['ELLIE_ORGANIZATION_NOT_ACTIVE','ELLIE_SYSTEM_PRINCIPAL_NOT_ACTIVE','ELLIE_SYSTEM_ROLE_NOT_CONFIGURED','ELLIE_SYSTEM_MEMBERSHIP_NOT_ACTIVE','ELLIE_SYSTEM_EXECUTE_PERMISSION_REQUIRED','NATIVE_CUSTOMER_PERMISSION_REQUIRED: customer.read'])test(`native principal rejection ${code} is a confirmed rollback, not a transport claim`,async()=>{
 const r=await createEllieActionAdapters({rpc:async()=>({data:null,error:{code:'42501',message:code}})}).CREATE_CUSTOMER(customerContext());
 assert.equal(r.status,'FAILED');assert.equal(r.errorCode,code);assert.equal(r.externalReference,undefined);
 const uncertain=await createEllieActionAdapters({rpc:async()=>({data:null,error:{message:code}})}).CREATE_CUSTOMER(customerContext());assert.equal(uncertain.status,'EXECUTION_UNKNOWN');
});
