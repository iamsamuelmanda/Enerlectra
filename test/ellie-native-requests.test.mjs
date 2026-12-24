import test from 'node:test';
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {startEllieNativeRequest,readEllieNativeRequest} from '../server/src/services/ellieNativeRequests.ts';
test.beforeEach(() => { process.env.PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED='true'; });
test.afterEach(() => { delete process.env.PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED; });
const org='123e4567-e89b-42d3-a456-426614174000',actor='123e4567-e89b-42d3-a456-426614174001',actionId='123e4567-e89b-42d3-a456-426614174002',runId='123e4567-e89b-42d3-a456-426614174003',conversationId='123e4567-e89b-42d3-a456-426614174004';
const tenant=()=>({actorId:actor,organizationId:org,permissions:['action.create','customer.read','customer.write','verification.read'],correlationId:'123e4567-e89b-42d3-a456-426614174005',operatingContext:{capabilityStatuses:{CUSTOMER_MANAGEMENT:'ENABLED'},policies:{}}});
function database(){
 const action={id:actionId,organization_id:org,requested_by_actor_id:actor,action_type:'CREATE_CUSTOMER',consequence_class:'OPERATIONAL',scope_type:'ORGANIZATION',scope_key:'CUSTOMER_MANAGEMENT',work_item_id:null,status:'PROPOSED',target:{name:'Customer'},metadata:{capabilityInvocation:{capabilityKey:'enerlectra.customers',operationKey:'create_customer',contractVersion:1}}};
 const db={action,runs:[],steps:[],attempts:[],receipts:[],links:[],verifications:[],failPlan:false,losePlanResponse:false,planCalls:0,conversations:[{id:conversationId,organization_id:org,actor_id:actor,status:'ACTIVE',archived_at:null}],
  from(table){
   assert.ok(['actions','agent_runs','agent_steps','ellie_conversations','action_attempts','agent_execution_receipts','agent_execution_receipt_verifications','verifications'].includes(table),'handoff cannot write a customer or manufacture Work');
   const filters=[];let insertError=null;let inserted=null;
   const rows=()=>({actions:[db.action],agent_runs:db.runs,agent_steps:db.steps,ellie_conversations:db.conversations,action_attempts:db.attempts,agent_execution_receipts:db.receipts,agent_execution_receipt_verifications:db.links,verifications:db.verifications})[table];
   const data=()=>inserted?[inserted]:rows().filter(row=>filters.every(([key,value])=>row[key]===value));
   const q={select(){return q;},eq(k,v){filters.push([k,v]);return q;},is(k,v){filters.push([k,v]);return q;},order(){return q;},
    insert(row){assert.equal(table,'agent_runs');if(db.runs.length)insertError={code:'23505'};else{inserted={id:runId,created_at:'2026-12-04T09:00:00.000Z',status:'QUEUED',attempt_count:0,...row};db.runs.push(inserted);}return q;},
    maybeSingle:async()=>({data:insertError?null:data()[0]??null,error:insertError}),
    then(resolve,reject){return Promise.resolve({data:data(),error:null}).then(resolve,reject);}};return q;
  },
  async rpc(name,args){assert.equal(name,'create_agent_run_with_plan');db.planCalls++;
   if(db.failPlan){db.failPlan=false;return {data:null,error:{message:'Interrupted admission rolls back every row'}};}
   const duplicate=db.runs.length>0;
   const row={id:runId,created_at:'2026-12-04T09:00:00.000Z',status:'QUEUED',attempt_count:0,
    organization_id:args.p_organization_id,requested_by_actor_id:args.p_requested_by_actor_id,
    agent_key:args.p_agent_key,objective:args.p_objective,idempotency_key:args.p_idempotency_key,
    input:args.p_input,max_attempts:args.p_max_attempts};
   const prior=db.runs[0];
   if(prior&&(prior.requested_by_actor_id!==row.requested_by_actor_id||!isDeepStrictEqual(prior.input,row.input)))return {data:null,error:{message:'AGENT_RUN_IDEMPOTENCY_CONFLICT'}};
   const run=prior??row;
   const steps=args.p_steps.map(s=>({...s,input:s.step_type==='REQUEST_APPROVAL'&&!('expiresAt' in s.input)?{...s.input,expiresAt:new Date(Date.parse(run.created_at)+86400000).toISOString()}:s.input,organization_id:org,agent_run_id:runId}));
   if(db.steps.length&&!isDeepStrictEqual(db.steps,steps))return {data:null,error:{message:'AGENT_PLAN_IDEMPOTENCY_CONFLICT'}};
   if(!prior)db.runs.push(run);if(!db.steps.length)db.steps=steps;
   if(db.losePlanResponse){db.losePlanResponse=false;return {data:null,error:{message:'Response lost after commit'}};}
   return {data:{run,duplicate},error:null};

  }};
 // The query projection excludes tenant columns from the immutable contract.
 const original=db.from.bind(db);db.from=table=>{const q=original(table);if(table!=='agent_steps')return q;const then=q.then;q.then=(resolve,reject)=>then.call(q,r=>resolve({...r,data:r.data.map(({organization_id,agent_run_id,...step})=>step)}),reject);return q;};
 return db;
}
test('native request starts the existing approval and execution steps with no artificial Work',async()=>{
 const db=database(),r=await startEllieNativeRequest(db,tenant(),actionId,conversationId);
 assert.equal(r.runId,runId);assert.equal(r.approvalRequired,true);assert.equal(r.verificationRequired,true);
 assert.equal(db.runs.length,1);assert.equal(db.runs[0].requested_by_actor_id,actor);
 assert.deepEqual(db.steps.map(s=>s.step_type),['REQUEST_APPROVAL','EXECUTE_ACTION']);
 assert.equal(db.steps[0].input.expiresAt,'2026-12-05T09:00:00.000Z');assert.equal(db.steps[1].input.actionId,actionId);
 assert.equal((await startEllieNativeRequest(db,tenant(),actionId,conversationId)).duplicate,true);assert.equal(db.planCalls,2);
});
test('failed atomic admission leaves no orphan run and retry admits one complete plan',async()=>{
 const db=database();db.failPlan=true;
 await assert.rejects(startEllieNativeRequest(db,tenant(),actionId),/AGENT_RUN_PLAN_PERSISTENCE_FAILED/);
 assert.equal(db.runs.length,0);assert.equal(db.steps.length,0);
 const r=await startEllieNativeRequest(db,tenant(),actionId);assert.equal(r.duplicate,false);assert.equal(db.runs.length,1);assert.equal(db.steps.length,2);
});
test('a lost admission response recovers the same complete run on an explicit retry',async()=>{
 const db=database();db.losePlanResponse=true;await assert.rejects(startEllieNativeRequest(db,tenant(),actionId),/AGENT_RUN_PLAN_PERSISTENCE_FAILED/);
 assert.equal((await readEllieNativeRequest(db,tenant(),actionId)).executionStatus,'PENDING');
 assert.equal((await startEllieNativeRequest(db,tenant(),actionId)).runId,runId);assert.equal(db.planCalls,2);assert.equal(db.runs.length,1);
 db.steps[1].input={actionId:org};await assert.rejects(startEllieNativeRequest(db,tenant(),actionId),/AGENT_PLAN_IDEMPOTENCY_CONFLICT/);
});
test('concurrent retries converge on one shared run and complete plan',async()=>{
 const db=database();const results=await Promise.all(Array.from({length:4},()=>startEllieNativeRequest(db,tenant(),actionId)));
 assert.equal(new Set(results.map(r=>r.runId)).size,1);assert.equal(db.runs.length,1);assert.equal(db.steps.length,2);
});
test('requester, tenant, authority, activation and policy cannot come from caller claims',async()=>{
 for(const change of [t=>{t.actorId=org;},t=>{t.organizationId=actor;},t=>{t.permissions=['action.create','customer.write'];},t=>{t.operatingContext.capabilityStatuses.CUSTOMER_MANAGEMENT='DISABLED';},t=>{t.operatingContext.policies.ellie_governance={blockedConsequenceClasses:['OPERATIONAL']};}]){
  const db=database(),t=tenant();change(t);await assert.rejects(startEllieNativeRequest(db,t,actionId));assert.equal(db.runs.length,0);
 }
});
test('another conversation cannot acquire an existing request and old approvals cannot be silently reused',async()=>{
 const db=database();await startEllieNativeRequest(db,tenant(),actionId,conversationId);
 await assert.rejects(startEllieNativeRequest(db,tenant(),actionId),/AGENT_RUN_IDEMPOTENCY_CONFLICT/);
 const unapproved=database();unapproved.action.status='AUTHORIZED';await assert.rejects(startEllieNativeRequest(unapproved,tenant(),actionId),e=>e.code==='ELLIE_REQUEST_REQUIRES_PROPOSAL');assert.equal(unapproved.runs.length,0);
});
test('request history survives capability deactivation without granting another person access',async()=>{
 const db=database();await startEllieNativeRequest(db,tenant(),actionId);
 db.action.status='SUCCEEDED';const t=tenant();t.operatingContext.capabilityStatuses.CUSTOMER_MANAGEMENT='DISABLED';
 assert.equal((await readEllieNativeRequest(db,t,actionId)).actionStatus,'SUCCEEDED');
 await assert.rejects(startEllieNativeRequest(db,t,actionId),e=>e.code==='CAPABILITY_NOT_ENABLED');
 for(const changed of [{...t,actorId:org},{...t,organizationId:actor}])await assert.rejects(readEllieNativeRequest(db,changed,actionId),e=>e.status===404);
 await assert.rejects(readEllieNativeRequest(db,{...t,permissions:[]},actionId),e=>e.status===403);
});

test('an unstarted proposal exposes reviewed normalized details without creating a run or a domain effect',async()=>{
 const db=database();db.action.target={name:' Customer ',email:' OWNER@EXAMPLE.INVALID '};
 const preview=await readEllieNativeRequest(db,tenant(),actionId);
 assert.deepEqual(preview.target,{name:'Customer',email:'owner@example.invalid',phone:'',externalRef:''});
 assert.equal(preview.canStart,true);assert.equal(preview.canResume,false);assert.equal(preview.runId,null);assert.equal(preview.executionStatus,'NOT_STARTED');assert.equal(preview.receiptId,null);assert.equal(preview.verificationStatus,'REQUIRED');assert.equal(db.runs.length,0);
 for(const change of [t=>{t.permissions=['customer.read'];},t=>{t.operatingContext.capabilityStatuses.CUSTOMER_MANAGEMENT='DISABLED';},t=>{t.operatingContext.policies.ellie_governance={blockedConsequenceClasses:['OPERATIONAL']};}]){
  const t=tenant();change(t);const r=await readEllieNativeRequest(db,t,actionId);assert.equal(r.canStart,false);assert.ok(r.blockedReason);assert.equal(r.target.name,'Customer');
 }
});
test('an interrupted unplanned request can be resumed but an admitted plan cannot be started again from the review card',async()=>{
 const db=database();await startEllieNativeRequest(db,tenant(),actionId);db.steps=[];
 assert.equal((await readEllieNativeRequest(db,tenant(),actionId)).canResume,true);
 await startEllieNativeRequest(db,tenant(),actionId);const admitted=await readEllieNativeRequest(db,tenant(),actionId);assert.equal(admitted.canResume,false);assert.equal(admitted.canStart,false);assert.equal(admitted.executionStatus,'PENDING');
});
async function committedRequest(){
 const db=database();await startEllieNativeRequest(db,tenant(),actionId);db.action.status='SUCCEEDED';db.runs[0].status='SUCCEEDED';
 const step=db.steps[1];step.id='123e4567-e89b-42d3-a456-426614174006';
 db.attempts.push({id:'attempt',organization_id:org,action_id:actionId,status:'SUCCEEDED',executor_type:'SYSTEM',execution_idempotency_key:`agent:${runId}:${step.id}`,metadata:{agent_run_id:runId,agent_step_id:step.id}});
 db.receipts.push({id:'receipt',organization_id:org,agent_run_id:runId,agent_step_id:step.id,action_id:actionId,action_attempt_id:'attempt',receipt_type:'SYSTEM_ACTION_SUCCEEDED',evidence:{status:'SUCCEEDED'}});
 return db;
}
test('review shares the worker receipt proof and keeps execution separate from independently linked verification',async()=>{
 const db=await committedRequest();const r=await readEllieNativeRequest(db,tenant(),actionId);assert.equal(r.executionStatus,'SUCCEEDED');assert.equal(r.receiptId,'receipt');assert.equal(r.verificationStatus,'REQUIRED');
 db.links.push({organization_id:org,receipt_id:'receipt',verification_id:'verification'});db.verifications.push({id:'verification',organization_id:org,action_id:actionId,status:'VERIFIED'});
 const verified=await readEllieNativeRequest(db,tenant(),actionId);assert.equal(verified.verificationStatus,'VERIFIED');assert.equal(verified.verificationId,'verification');
 db.verifications[0].action_id=org;assert.equal((await readEllieNativeRequest(db,tenant(),actionId)).verificationStatus,'REQUIRED');
 db.verifications[0].action_id=actionId;db.verifications[0].organization_id=actor;assert.equal((await readEllieNativeRequest(db,tenant(),actionId)).verificationStatus,'REQUIRED');
});
test('a requester without verification.read still sees its own action outcome, not protected verification evidence',async()=>{
 const db=await committedRequest(),t=tenant();
 t.permissions=t.permissions.filter(key=>key!=='verification.read');
 const original=db.from.bind(db);
 db.from=table=>{
  assert.ok(!['verifications','agent_execution_receipt_verifications'].includes(table));
  return original(table);
 };
 const result=await readEllieNativeRequest(db,t,actionId);
 assert.equal(result.actionStatus,'SUCCEEDED');
 assert.equal(result.executionStatus,'SUCCEEDED');
 assert.equal(result.receiptId,'receipt');
 assert.equal(result.verificationStatus,'RESTRICTED');
 assert.equal(result.verificationId,null);
});
test('a success label without exact tenant/run/step/attempt receipt evidence stays unconfirmed',async()=>{
 for(const change of [db=>{db.receipts=[];},db=>{db.attempts=[];},db=>{db.receipts[0].organization_id=actor;},db=>{db.receipts[0].action_attempt_id='other';},db=>{db.receipts[0].evidence.status='FAILED';},db=>{db.attempts[0].executor_type='HUMAN';},db=>{db.attempts[0].metadata.agent_step_id=actionId;}]){
  const db=await committedRequest();change(db);const r=await readEllieNativeRequest(db,tenant(),actionId);assert.equal(r.executionStatus,'UNCONFIRMED');assert.equal(r.receiptId,null);assert.equal(r.verificationStatus,'REQUIRED');
 }
});
test('case variants recover the same request and conversation proposals cannot move to another conversation',async()=>{
 const db=database();await startEllieNativeRequest(db,tenant(),actionId,conversationId);await startEllieNativeRequest(db,tenant(),actionId.toUpperCase(),conversationId.toUpperCase());assert.equal(db.runs.length,1);
 assert.equal((await readEllieNativeRequest(db,tenant(),actionId.toUpperCase())).runId,runId);
 const bound=database();Object.assign(bound.action.metadata,{proposalSource:'ELLIE_CONVERSATION',sourceConversationId:conversationId});
 await assert.rejects(startEllieNativeRequest(bound,tenant(),actionId),e=>e.code==='ELLIE_REQUEST_CONVERSATION_MISMATCH');assert.equal(bound.runs.length,0);
 await startEllieNativeRequest(bound,tenant(),actionId,conversationId);assert.equal(bound.runs.length,1);
});

test('with rollout unset, the approval request touches no database and a saved proposal remains viewable',async()=>{
 delete process.env.PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED;
 await assert.rejects(startEllieNativeRequest({},tenant(),actionId),e=>e.code==='ELLIE_REQUEST_ROLLOUT_PAUSED'&&e.status===503);
 const db=database(),read=await readEllieNativeRequest(db,tenant(),actionId);
 assert.equal(read.blockedReason,'ELLIE_REQUEST_ROLLOUT_PAUSED');
 assert.equal(read.canStart,false);assert.equal(read.canResume,false);assert.equal(db.planCalls,0);
});
