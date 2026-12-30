import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import {createActionsRouter} from '../server/src/routes/actions.ts';
import {createEllieRouter} from '../server/src/routes/ellie.ts';
import {createClient} from '@supabase/supabase-js';
import {createAgentStepHandlers} from '../server/src/services/agentRuntimeWorker.ts';
import {createEllieActionAdapters} from '../server/src/services/agentActionAdapters.ts';
import {finishAgentStep,releaseAgentRun} from '../server/src/services/agentRuntimeStore.ts';
import { assertTestDatabase } from './support/test-database.mjs';

test('native customer execution survives a lost response through the shared approval and receipt runtime without synthetic Work',{
 skip:process.env.REQUIRE_LIVE_INTEGRATION!=='true',
},async()=>{
 const url=process.env.SUPABASE_TEST_URL;assertTestDatabase(url);
 const appApi=new URL(process.env.ONBOARDING_TEST_API_URL);
 assert.equal(appApi.hostname,'127.0.0.1');
 assert.equal(appApi.protocol,'http:');
 // Protected jobs load CI configuration from main, not this candidate.
 // Run the candidate's actual router with the opt-in inside this test process.
 const rollout='PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED',oldRollout=process.env[rollout];
 let candidateServer,candidateOrigin;
 const admin=createClient(url,process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
 const users=[],orgs=[],sessions=[],fixtureRunIds=[];
 async function request(w,path,method='GET',body,expected=200){
  const origin=(path.startsWith('/intelligence/ellie/execution-requests/')||(path==='/actions'&&method==='POST'))?candidateOrigin:appApi.origin;
  const r=await fetch(origin+'/api'+path,{method,headers:{Authorization:'Bearer '+w.token,'X-Organization-ID':w.org,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const data=await r.json();assert.equal(r.status,expected,JSON.stringify({path,data}));return data;
 }
 async function workspace(label){
  const email='ci-native-customer-'+crypto.randomUUID()+'@example.invalid',password='Native!Aa9-'+crypto.randomUUID();
  const created=await admin.auth.admin.createUser({email,password,email_confirm:true});assert.ifError(created.error);users.push(created.data.user.id);
  const client=createClient(url,process.env.SUPABASE_TEST_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});sessions.push(client);
  const signed=await client.auth.signInWithPassword({email,password});assert.ifError(signed.error);
  const w={client,token:signed.data.session.access_token,org:''};
  w.org=(await request(w,'/onboarding/organizations','POST',{name:'CI native customer '+label+' '+crypto.randomUUID(),intent:'OWNER'},201)).organization.id;orgs.push(w.org);
  const actor=await admin.from('actors').select('id').eq('auth_user_id',created.data.user.id).single();assert.ifError(actor.error);w.actor=actor.data.id;return w;
 }
 const ok=r=>{assert.ifError(r.error);return r.data;};
 try{
  process.env[rollout]='true';
  const app=express();
  app.use(express.json());
  app.use('/api/intelligence',createEllieRouter(admin));
  app.use('/api/actions',createActionsRouter(admin));
  candidateServer=await new Promise((resolve,reject)=>{
   const server=app.listen(0,'127.0.0.1',()=>resolve(server));
   server.once('error',reject);
  });
  candidateOrigin='http://127.0.0.1:'+candidateServer.address().port;
  const alpha=await workspace('Alpha'),beta=await workspace('Beta'),gamma=await workspace('Gamma');
  const input={capabilityKey:'enerlectra.customers',operationKey:'create_customer',scope:{type:'ORGANIZATION',key:'CUSTOMER_MANAGEMENT'},target:{name:' Native approved customer ',email:' NATIVE@EXAMPLE.INVALID '},idempotencyKey:crypto.randomUUID()};
  assert.equal((await request(alpha,'/actions','POST',input,409)).code,'CAPABILITY_NOT_ENABLED');
  ok(await admin.from('organization_capabilities').upsert({organization_id:alpha.org,capability_key:'CUSTOMER_MANAGEMENT',status:'ENABLED'},{onConflict:'organization_id,capability_key'}));
  const action=(await request(alpha,'/actions','POST',{...input,organizationId:beta.org,requestedByActorId:beta.actor},201)).action;
  assert.equal(action.organization_id,alpha.org);assert.equal(action.requested_by_actor_id,alpha.actor);assert.equal(action.work_item_id,null);
  await request(alpha,'/actions','POST',{...input,target:{name:'different'}},409);
  await request(alpha,'/actions','POST',{...input,idempotencyKey:crypto.randomUUID(),scope:{type:'ORGANIZATION',key:'other'}},422);
  await request({...beta,org:alpha.org},'/actions','POST',input,403);
  assert.deepEqual(ok(await beta.client.from('actions').select('id').eq('id',action.id)),[]);
  const role=ok(await admin.from('memberships').select('role_id').eq('organization_id',alpha.org).eq('actor_id',alpha.actor).single()).role_id;
  ok(await admin.from('memberships').insert({organization_id:alpha.org,actor_id:beta.actor,role_id:role}));
  const conversation=(await request(alpha,'/intelligence/ellie/conversations','POST',{title:'Native customer request'},201)).conversation;
  const requestPath='/intelligence/ellie/execution-requests/'+action.id;
  const preview=await request(alpha,requestPath);assert.equal(preview.canStart,true,JSON.stringify({executionStatus:preview.executionStatus,actionStatus:preview.actionStatus,blockedReason:preview.blockedReason}));assert.equal(preview.executionStatus,'NOT_STARTED');assert.equal(preview.runId,null);assert.equal(preview.target.name,'Native approved customer');
  const started=await Promise.all(Array.from({length:3},()=>request(alpha,requestPath,'POST',{conversationId:conversation.id},202)));
  assert.equal(new Set(started.map(r=>r.runId)).size,1);
  await request(alpha,requestPath,'POST',{organizationId:beta.org},400);
  await request(alpha,requestPath,'POST',{},409);
  await request({...beta,org:alpha.org},requestPath,'GET',undefined,404);
  assert.equal((await request(alpha,requestPath)).runStatus,'QUEUED');
  const run=ok(await admin.from('agent_runs').select('*').eq('id',started[0].runId).single());
  fixtureRunIds.push(run.id);
  assert.equal(run.input.conversationId,conversation.id);assert.equal(run.requested_by_actor_id,alpha.actor);
  const approvalStep=ok(await admin.from('agent_steps').select('*').eq('agent_run_id',run.id).eq('step_key','approval').single());
  const initialToken=crypto.randomUUID(),initialStepToken=crypto.randomUUID();
  const initialRun=ok(await admin.from('agent_runs').update({status:'RUNNING',lease_token:initialToken,lease_expires_at:new Date(Date.now()+600000).toISOString()}).eq('id',run.id).eq('status','QUEUED').select('*').single());
  const initialStep=ok(await admin.from('agent_steps').update({status:'RUNNING',lease_token:initialStepToken,lease_expires_at:new Date(Date.now()+600000).toISOString()}).eq('id',approvalStep.id).eq('status','PENDING').select('*').single());
  const waiting=await createAgentStepHandlers(createEllieActionAdapters(admin)).REQUEST_APPROVAL({serviceDb:admin,run:initialRun,step:initialStep,signal:new AbortController().signal,assertActive:async()=>{}});
  assert.equal(waiting.status,'WAITING_APPROVAL');
  assert.equal(ok(await admin.rpc('finish_agent_step',{p_run_id:run.id,p_run_lease_token:initialToken,p_step_id:approvalStep.id,p_step_lease_token:initialStepToken,p_status:'WAITING_APPROVAL',p_output:waiting.output})),'WAITING_APPROVAL');
  ok(await admin.from('agent_runs').update({status:'WAITING_APPROVAL',lease_token:null,lease_expires_at:null}).eq('id',run.id));
  const approval={id:waiting.output.approvalRequestId};
  const self=await alpha.client.rpc('decide_agent_approval',{p_approval_id:approval.id,p_organization_id:alpha.org,p_decision:'APPROVED'});assert.ok(self.error);assert.match(self.error.message,/SEPARATION_OF_DUTIES/);
  async function approveReviewed(approver, organizationId, approvalId) {
   const identity={...approver,org:organizationId};
   const queue=await request(identity,'/agent-approvals');
   assert.equal(queue.organizationId,organizationId);
   const item=queue.approvals.find(row=>row.id===approvalId);assert.ok(item);assert.equal(item.title,'Create customer');
   assert.equal(item.canApprove,true);assert.equal(typeof item.customerDetails.name,'string');assert.ok(item.expectedActionTarget);
   assert.equal(item.action.target,undefined,'raw action metadata must not leak');
   const missing=await approver.client.rpc('decide_agent_approval',{p_approval_id:approvalId,p_organization_id:organizationId,p_decision:'APPROVED'});
   assert.match(missing.error?.message??'',/TARGET_REVIEW_REQUIRED/);
   await request(identity,'/agent-approvals/'+approvalId+'/decision','POST',{decision:'APPROVED',expectedActionTarget:{...item.expectedActionTarget,name:'Changed after review'}},409);
   const decided=await request(identity,'/agent-approvals/'+approvalId+'/decision','POST',{decision:'APPROVED',expectedActionTarget:item.expectedActionTarget});
   assert.equal(decided.approval.status,'APPROVED');
  }
  await approveReviewed(beta,alpha.org,approval.id);
  assert.equal((await request(alpha,'/actions/'+action.id+'/transition','POST',{status:'EXECUTING'},403)).code,'NATIVE_CUSTOMER_SYSTEM_EXECUTION_REQUIRED');
  assert.equal((await request(alpha,'/actions/'+action.id+'/attempts','POST',{attemptNumber:1,executionIdempotencyKey:crypto.randomUUID()},403)).code,'NATIVE_CUSTOMER_SYSTEM_EXECUTION_REQUIRED');
  const runToken=crypto.randomUUID(),approvalToken=crypto.randomUUID(),executionToken=crypto.randomUUID();
  const leasedRun=ok(await admin.from('agent_runs').update({status:'RUNNING',lease_token:runToken,lease_expires_at:new Date(Date.now()+600000).toISOString()}).eq('id',run.id).eq('organization_id',alpha.org).select('*').single());
  const leasedApproval=ok(await admin.from('agent_steps').update({status:'RUNNING',lease_token:approvalToken,lease_expires_at:new Date(Date.now()+600000).toISOString()}).eq('id',approvalStep.id).select('*').single());
  const execution=ok(await admin.from('agent_steps').update({status:'RUNNING',lease_token:executionToken,lease_expires_at:new Date(Date.now()+600000).toISOString()}).eq('agent_run_id',run.id).eq('step_key','execute').eq('status','PENDING').select('*').single());
  let calls=0;
  const lostResponseDb=new Proxy(admin,{get(target,property){if(property==='rpc')return async(name,args)=>{
   const r=await target.rpc(name,args);if(name==='execute_ellie_create_customer'){calls++;assert.ifError(r.error);return {data:null,error:{message:'CI simulated response lost after commit'}};}return r;
  };const value=target[property];return typeof value==='function'?value.bind(target):value;}});
  const handlers=createAgentStepHandlers(createEllieActionAdapters(lostResponseDb));
  const context={serviceDb:admin,run:leasedRun,signal:new AbortController().signal,assertActive:async()=>{}};
  assert.equal((await handlers.REQUEST_APPROVAL({...context,step:leasedApproval})).status,'SUCCEEDED');
  assert.equal(ok(await admin.rpc('finish_agent_step',{p_run_id:run.id,p_run_lease_token:runToken,p_step_id:approvalStep.id,p_step_lease_token:approvalToken,p_status:'SUCCEEDED'})),'SUCCEEDED');
  const executed=await handlers.EXECUTE_ACTION({...context,step:execution});assert.equal(executed.status,'SUCCEEDED');assert.equal(executed.output.recovered,true);assert.equal(calls,1);
  assert.equal(await finishAgentStep(admin,{runId:run.id,runLeaseToken:runToken,stepId:execution.id,stepLeaseToken:executionToken,status:'SUCCEEDED',output:executed.output}),'SUCCEEDED');
  assert.equal(await releaseAgentRun(admin,run.id,runToken,'SUCCEEDED',{result:executed.output}),true);
  const replay=await handlers.EXECUTE_ACTION({...context,step:execution});assert.equal(replay.status,'SUCCEEDED');assert.equal(replay.output.replayed,true);assert.equal(calls,1);
  const finished=await request(alpha,requestPath);assert.equal(finished.actionStatus,'SUCCEEDED');assert.equal(finished.runStatus,'SUCCEEDED');assert.equal(finished.executionStatus,'SUCCEEDED');assert.equal(finished.verificationStatus,'REQUIRED');assert.ok(finished.receiptId);assert.equal(finished.canStart,false);
  ok(await admin.from('organization_capabilities').update({status:'DISABLED',disabled_at:new Date().toISOString()}).eq('organization_id',alpha.org).eq('capability_key','CUSTOMER_MANAGEMENT'));
  await request(alpha,requestPath,'POST',{conversationId:conversation.id},409);
  assert.equal((await request(alpha,requestPath)).actionStatus,'SUCCEEDED','disabling new operations preserves execution history');
  const customers=ok(await admin.from('customers').select('*').eq('organization_id',alpha.org));assert.equal(customers.length,1);assert.equal(customers[0].name,'Native approved customer');assert.equal(customers[0].email,'native@example.invalid');assert.ok(customers[0].party_id);
  const search=await request(alpha,'/resources/customers?search=native%40example.invalid');assert.ok(JSON.stringify(search).includes(customers[0].id));
  const intelligence=await request(alpha,'/intelligence/ellie/organization');assert.equal(intelligence.organizationalIntelligence.operationalPosture.customerCount,1);
  for(const table of ['work_items','agent_execution_receipt_verifications'])assert.deepEqual(ok(await admin.from(table).select('id').eq('organization_id',alpha.org)),[]);
  assert.equal(ok(await admin.from('action_attempts').select('id').eq('organization_id',alpha.org).eq('action_id',action.id)).length,1);
  const receipts=ok(await admin.from('agent_execution_receipts').select('*').eq('organization_id',alpha.org).eq('action_id',action.id));assert.equal(receipts.length,1);assert.equal(receipts[0].external_reference,customers[0].id);assert.equal(receipts[0].evidence.verificationRequired,true);
  const systemActor=receipts[0].evidence.systemActorId;assert.match(systemActor,/^[0-9a-f-]{36}$/);
  const systemMembership=ok(await admin.from('memberships').select('id,status,role_id').eq('organization_id',alpha.org).eq('actor_id',systemActor).single());assert.equal(systemMembership.status,'ACTIVE');
  assert.deepEqual(ok(await admin.from('membership_roles').select('role_id').eq('membership_id',systemMembership.id)),[{role_id:systemMembership.role_id}]);
  assert.deepEqual(ok(await gamma.client.from('customers').select('id').eq('id',customers[0].id)),[],'an unrelated tenant cannot read the new customer through the data API');
  const otherSearch=await request(beta,'/resources/customers?search=native%40example.invalid');assert.ok(!JSON.stringify(otherSearch).includes(customers[0].id),'switching to Beta does not retain Alpha customer results');
  const forbidden=await alpha.client.rpc('execute_ellie_create_customer',{p_organization_id:alpha.org,p_action_id:action.id,p_agent_run_id:run.id,p_agent_step_id:execution.id,p_run_lease_token:runToken,p_step_lease_token:executionToken,p_execution_idempotency_key:`agent:${run.id}:${execution.id}`});assert.ok(forbidden.error,'signed-in clients cannot invoke the service-only effect');
  // Evidence is recorded under the actual independent human identity; the
  // public verification API supplies current tenant/actor authority and records
  // the result through the existing shared verification RPC.
  ok(await admin.from('memberships').insert({organization_id:alpha.org,actor_id:gamma.actor,role_id:role}));
  const verifier={...gamma,org:alpha.org};
  for(const person of [alpha,{...beta,org:alpha.org},verifier]){
   const evidence=ok(await admin.from('observations').insert({organization_id:alpha.org,actor_id:person.actor,
    source:'PEEKABOO_TEST',observation_type:'SYSTEM_STATE',observed_at:new Date().toISOString(),received_at:new Date().toISOString(),
    customer_id:customers[0].id,value:{actionId:action.id,customerId:customers[0].id,savedName:customers[0].name},
    provenance:{method:'independent saved-record inspection',test:'native-customer-verification'}}).select('id').single());
   const body={actionId:action.id,verificationType:'SYSTEM_STATE',status:'VERIFIED',observationId:evidence.id,
    agentExecutionReceiptId:receipts[0].id,result:{summary:'Saved customer record matches the approved details.'}};
   const checked=await request(person,'/verifications','POST',body,person.actor===gamma.actor?201:403);
   if(person.actor!==gamma.actor){assert.equal(checked.code,'VERIFICATION_VERIFIER_NOT_INDEPENDENT');continue;}
   assert.equal(checked.verification.action_id,action.id);assert.equal(checked.verification.work_item_id,null);assert.equal(checked.verification.situation_id,null);
   assert.equal(checked.receiptVerificationLink.status,'LINKED');
   const linked=await request(person,'/verifications/'+checked.verification.verification_id+'/agent-receipts/'+receipts[0].id,'POST',{});
   assert.equal(linked.receiptVerificationLink.status,'ALREADY_LINKED');
  }
  assert.equal(ok(await admin.from('verifications').select('id').eq('organization_id',alpha.org).eq('action_id',action.id)).length,1,'requester and approver must not leave misleading verified rows');
  assert.equal(ok(await admin.from('agent_execution_receipt_verifications').select('id').eq('organization_id',alpha.org).eq('receipt_id',receipts[0].id)).length,1);
  const verifiedReview=await request(alpha,requestPath);assert.equal(verifiedReview.verificationStatus,'VERIFIED');assert.ok(verifiedReview.verificationId);assert.equal(verifiedReview.receiptId,receipts[0].id);
  assert.deepEqual(ok(await admin.from('work_items').select('id').eq('organization_id',alpha.org)),[],'verification must not manufacture Work');

  // The new guard must stop a later approved request after this organisation
  // revokes Ellie. The rejected request uses the real proposal, approval,
  // worker/adapter and finalization path; administrative writes only control
  // test leases and the explicit revocation fixture.
  async function approvedExecution(requester,approver,name){
   const proposal=(await request(requester,'/actions','POST',{...input,target:{name},idempotencyKey:crypto.randomUUID()},201)).action;
   const admission=await request(requester,'/intelligence/ellie/execution-requests/'+proposal.id,'POST',{},202);fixtureRunIds.push(admission.runId);
   const runToken=crypto.randomUUID(),approvalToken=crypto.randomUUID(),executionToken=crypto.randomUUID(),expiry=new Date(Date.now()+600000).toISOString();
   let run=ok(await admin.from('agent_runs').update({status:'RUNNING',lease_token:runToken,lease_expires_at:expiry}).eq('id',admission.runId).eq('status','QUEUED').select('*').single());
   let approvalStep=ok(await admin.from('agent_steps').update({status:'RUNNING',lease_token:approvalToken,lease_expires_at:expiry}).eq('agent_run_id',run.id).eq('step_key','approval').select('*').single());
   const handlers=createAgentStepHandlers(createEllieActionAdapters(admin));
   const context={serviceDb:admin,run,signal:new AbortController().signal,assertActive:async()=>{}};
   const waiting=await handlers.REQUEST_APPROVAL({...context,step:approvalStep});assert.equal(waiting.status,'WAITING_APPROVAL');
   assert.equal(await finishAgentStep(admin,{runId:run.id,runLeaseToken:runToken,stepId:approvalStep.id,stepLeaseToken:approvalToken,status:'WAITING_APPROVAL',output:waiting.output}),'WAITING_APPROVAL');
   ok(await admin.from('agent_runs').update({status:'WAITING_APPROVAL',lease_token:null,lease_expires_at:null}).eq('id',run.id));
   await approveReviewed(approver,requester.org,waiting.output.approvalRequestId);
   run=ok(await admin.from('agent_runs').update({status:'RUNNING',lease_token:runToken,lease_expires_at:expiry}).eq('id',run.id).select('*').single());
   approvalStep=ok(await admin.from('agent_steps').update({status:'RUNNING',lease_token:approvalToken,lease_expires_at:expiry}).eq('id',approvalStep.id).select('*').single());
   assert.equal((await handlers.REQUEST_APPROVAL({...context,run,step:approvalStep})).status,'SUCCEEDED');
   assert.equal(await finishAgentStep(admin,{runId:run.id,runLeaseToken:runToken,stepId:approvalStep.id,stepLeaseToken:approvalToken,status:'SUCCEEDED'}),'SUCCEEDED');
   const step=ok(await admin.from('agent_steps').update({status:'RUNNING',lease_token:executionToken,lease_expires_at:expiry}).eq('agent_run_id',run.id).eq('step_key','execute').select('*').single());
   return {proposal,handlers,context:{...context,run,step},runToken,executionToken};
  }
  async function finishExecution(prepared,outcome){
   const {run,step}=prepared.context;
   assert.equal(await finishAgentStep(admin,{runId:run.id,runLeaseToken:prepared.runToken,stepId:step.id,stepLeaseToken:prepared.executionToken,status:outcome.status,output:outcome.output,errorCode:outcome.errorCode}),outcome.status);
   assert.equal(await releaseAgentRun(admin,run.id,prepared.runToken,outcome.status,{result:outcome.output,errorCode:outcome.errorCode}),true);
  }
  ok(await admin.from('organization_capabilities').update({status:'ENABLED',disabled_at:null}).eq('organization_id',alpha.org).eq('capability_key','CUSTOMER_MANAGEMENT'));
  const rejected=await approvedExecution(alpha,{...beta,org:alpha.org},'Must not be created after Ellie access is revoked');
  ok(await admin.from('memberships').update({status:'REVOKED'}).eq('id',systemMembership.id));
  const denied=await rejected.handlers.EXECUTE_ACTION(rejected.context);assert.equal(denied.status,'FAILED');assert.equal(denied.errorCode,'ELLIE_SYSTEM_MEMBERSHIP_NOT_ACTIVE');await finishExecution(rejected,denied);
  assert.equal(ok(await admin.from('memberships').select('status').eq('id',systemMembership.id).single()).status,'REVOKED');
  assert.equal(ok(await admin.from('customers').select('id').eq('organization_id',alpha.org)).length,1,'revocation must prevent another customer');
  const deniedReview=await request(alpha,'/intelligence/ellie/execution-requests/'+rejected.proposal.id);assert.equal(deniedReview.executionStatus,'FAILED');assert.equal(deniedReview.verificationStatus,'REQUIRED');
  assert.equal(ok(await admin.from('agent_execution_receipts').select('id').eq('action_id',rejected.proposal.id).eq('receipt_type','SYSTEM_ACTION_FAILED')).length,1);
  assert.deepEqual(ok(await admin.from('agent_execution_receipt_verifications').select('id').eq('receipt_id',deniedReview.receiptId)),[]);

  // First-use bootstrap in another tenant must converge on one existing Ellie
  // identity even when two independently approved effects start together.
  const delta={...alpha,org:(await request(alpha,'/onboarding/organizations','POST',{name:'CI native principal concurrency '+crypto.randomUUID(),intent:'OWNER'},201)).organization.id};orgs.push(delta.org);
  ok(await admin.from('organization_capabilities').upsert({organization_id:delta.org,capability_key:'CUSTOMER_MANAGEMENT',status:'ENABLED'},{onConflict:'organization_id,capability_key'}));
  ok(await admin.from('memberships').insert({organization_id:delta.org,actor_id:beta.actor,role_id:role}));
  const preparations=await Promise.all(['First concurrent customer','Second concurrent customer'].map(name=>approvedExecution(delta,{...beta,org:delta.org},name)));
  assert.deepEqual(ok(await admin.from('memberships').select('id').eq('organization_id',delta.org).eq('actor_id',systemActor)),[],'bootstrap starts without a second organisation membership');
  const outcomes=await Promise.all(preparations.map(prepared=>prepared.handlers.EXECUTE_ACTION(prepared.context)));
  for(let i=0;i<outcomes.length;i++){assert.equal(outcomes[i].status,'SUCCEEDED',JSON.stringify(outcomes[i]));await finishExecution(preparations[i],outcomes[i]);}
  const memberships=ok(await admin.from('memberships').select('id,role_id,status').eq('organization_id',delta.org).eq('actor_id',systemActor));assert.equal(memberships.length,1);assert.equal(memberships[0].status,'ACTIVE');
  assert.deepEqual(ok(await admin.from('membership_roles').select('role_id').eq('membership_id',memberships[0].id)),[{role_id:memberships[0].role_id}]);
  assert.equal(ok(await admin.from('customers').select('id').eq('organization_id',delta.org)).length,2);
  const concurrentReceipts=ok(await admin.from('agent_execution_receipts').select('evidence').eq('organization_id',delta.org).eq('receipt_type','SYSTEM_ACTION_SUCCEEDED'));assert.equal(concurrentReceipts.length,2);assert.ok(concurrentReceipts.every(receipt=>receipt.evidence.systemActorId===systemActor));
  assert.deepEqual(ok(await admin.from('work_items').select('id').eq('organization_id',delta.org)),[]);
  assert.equal(ok(await admin.from('memberships').select('status').eq('id',systemMembership.id).single()).status,'REVOKED','another tenant bootstrap cannot restore revoked access');
 }finally{
  if(oldRollout===undefined)delete process.env[rollout];else process.env[rollout]=oldRollout;
  if(candidateServer)await new Promise((resolve,reject)=>candidateServer.close(error=>error?reject(error):resolve()));
  const errors=[];
  if(orgs.length){
   const discovered=await admin.from('agent_runs').select('id').in('organization_id',orgs);
   if(discovered.error)errors.push(discovered.error.message);else fixtureRunIds.push(...discovered.data.map(run=>run.id));
  }
  for(const fixtureRunId of new Set(fixtureRunIds)){
   const retiredAt=new Date().toISOString();
   const steps=await admin.from('agent_steps').update({status:'CANCELLED',finished_at:retiredAt,lease_token:null,lease_expires_at:null,error_code:'CI_FIXTURE_RETIRED'}).eq('agent_run_id',fixtureRunId).in('status',['PENDING','CLAIMED','RUNNING','WAITING_APPROVAL']);if(steps.error)errors.push(steps.error.message);
   const run=await admin.from('agent_runs').update({status:'CANCELLED',finished_at:retiredAt,lease_token:null,lease_expires_at:null,error_code:'CI_FIXTURE_RETIRED'}).eq('id',fixtureRunId).in('status',['QUEUED','RUNNING','WAITING_APPROVAL','RECOVERY_REQUIRED']);if(run.error)errors.push(run.error.message);
  }
  for(const client of sessions)await client.auth.signOut();
  for(const id of orgs){const r=await admin.from('organizations').update({status:'ARCHIVED'}).eq('id',id);if(r.error)errors.push(r.error.message);}
  for(const id of users){const r=await admin.auth.admin.deleteUser(id);if(r.error)errors.push(r.error.message);}
  assert.deepEqual(errors,[]);
 }
});
