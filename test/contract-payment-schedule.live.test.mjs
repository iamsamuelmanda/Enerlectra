import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {ORGANIZATION_CAPABILITY_KEYS} from '../server/src/services/organizationCapabilityRegistry.ts';
import { assertTestDatabase } from './support/test-database.mjs';
test('contract payment schedule feeds one collection obligation through partial and full settlement', {skip:process.env.REQUIRE_LIVE_INTEGRATION!=='true'},async()=>{
 const url=process.env.SUPABASE_TEST_URL;assertTestDatabase(url);
 const admin=createClient(url,process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}}),base=process.env.ONBOARDING_TEST_API_URL,users=[],orgs=[],sessions=[];
 async function request(w,path,method='GET',body,expected=200){const r=await fetch(base+'/api'+path,{method,headers:{Authorization:'Bearer '+w.token,'X-Organization-ID':w.org,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});const data=await r.json();assert.equal(r.status,expected,JSON.stringify(data));return data;}
 async function workspace(label){const email='ci-contract-payments-'+crypto.randomUUID()+'@example.invalid',password='Schedule!Aa9-'+crypto.randomUUID();const user=await admin.auth.admin.createUser({email,password,email_confirm:true});assert.ifError(user.error);users.push(user.data.user.id);const client=createClient(url,process.env.SUPABASE_TEST_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});sessions.push(client);const signed=await client.auth.signInWithPassword({email,password});assert.ifError(signed.error);const w={token:signed.data.session.access_token,org:''};const r=await request(w,'/onboarding/organizations','POST',{name:'CI Contract payments '+label+' '+crypto.randomUUID(),intent:'OWNER'},201);w.org=r.organization.id;orgs.push(w.org);return w;}
 const settings=collections=>({profileName:'Contract payments acceptance',profileConfiguration:{},capabilities:ORGANIZATION_CAPABILITY_KEYS.map(key=>({key,status:key==='CONTRACT_MANAGEMENT'||key==='COLLECTIONS'&&collections?'ENABLED':'DISABLED',configuration:{}}))});
 try{
  const alpha=await workspace('Alpha'),beta=await workspace('Beta');for(const w of [alpha,beta])await request(w,'/organization/context','PUT',settings(true));
  const customer=(await request(alpha,'/resources/customers','POST',{name:'CI agreement customer'},201)).customer;
  const contract=(await request(alpha,'/capability-operations/CONTRACT_MANAGEMENT/records','POST',{title:'CI commercial agreement',contractType:'SERVICE',customerId:customer.id},201)).record;
  const path='/capability-operations/contracts/'+contract.id+'/payment-terms';
  const draft={id:crypto.randomUUID(),title:'Final service instalment',amountDue:100.25,currency:'ZMW',dueDate:'2026-12-31',agreementReference:'Signed agreement clause 4'};
  await request(alpha,path+'/create','POST',draft);await request(alpha,path+'/create','POST',draft);assert.equal((await request(alpha,path)).terms.length,1);
  await request(alpha,path+'/create','POST',{...draft,amountDue:101},409);await request(alpha,path+'/create','POST',{...draft,id:crypto.randomUUID(),dueDate:'2026-02-30'},422);
  await request(alpha,path+'/issue','POST',{id:draft.id},409);await request(beta,path,'GET',undefined,404);
  const betaActor=(await admin.from('actors').select('id').eq('auth_user_id',users[1]).single()).data.id;
  const operator=(await admin.from('roles').select('id').eq('key','OPERATOR').single()).data.id;
  assert.ifError((await admin.from('memberships').insert({organization_id:alpha.org,actor_id:betaActor,role_id:operator,status:'ACTIVE'})).error);
  await request({...beta,org:alpha.org},path,'GET',undefined,403);
  const record='/capability-operations/CONTRACT_MANAGEMENT/records/'+contract.id;
  for(const status of ['IN_REVIEW','ACTIVE'])await request(alpha,record+'/outcome','PATCH',{status,outcome:'CI '+status,evidence:[{type:'AGREEMENT',reference:'Signed agreement'}]});
  // The agreement action owns the task source. The shared Work lifecycle owns execution.
  const actionPath='/capability-operations/contracts/records/'+contract.id+'/obligations';
  const owner=(await admin.from('actors').select('id').eq('auth_user_id',users[0]).single()).data.id;
  const overdue=new Date(Date.now()-2*86400000).toISOString().slice(0,10);
  const action=(await request(alpha,actionPath,'POST',{title:'Review agreed service delivery',ownerId:owner,dueAt:overdue},201)).action;
  const handoff='/capability-operations/contracts/'+contract.id+'/action-work';
  const [handed,repeat]=await Promise.all([request(alpha,handoff+'/'+action.id,'POST',{}),request(alpha,handoff+'/'+action.id,'POST',{})]);
  assert.equal(handed.work.id,repeat.work.id);assert.equal(handed.work.due_at.slice(0,10),overdue);assert.equal(handed.work.assigned_actor_id,owner);
  assert.equal((await request(alpha,handoff)).links[0].work.id,handed.work.id);
  const taskPath='/operations/work/'+handed.work.id+'/transition';
  await request(alpha,taskPath,'POST',{status:'IN_PROGRESS'});
  await request(alpha,taskPath,'POST',{status:'COMPLETED',reason:'Service delivery reviewed against the signed agreement with observations recorded.'});
  const focused=await request(alpha,'/operations/work?recordId='+handed.work.id);
  assert.equal(focused.work.length,1);assert.equal(focused.work[0].contractSource.contractId,contract.id);assert.equal(focused.work[0].contractSource.actionId,action.id);assert.ok(focused.work[0].evidence.length>0);
  assert.equal((await request(alpha,handoff)).links[0].work.status,'COMPLETED');
  const current=(await request(alpha,'/capability-operations/CONTRACT_MANAGEMENT/records?recordId='+contract.id)).records[0];
  assert.equal(current.obligations.find(a=>a.id===action.id).status,'OPEN','Task outcome does not silently fulfil a commercial obligation');
  const awareness=await request(alpha,'/intelligence/ellie/organization');assert.ok(JSON.stringify(awareness).includes(action.id));assert.ok(JSON.stringify(awareness).includes(handed.work.id));
  await request(beta,handoff,'GET',undefined,404);
  assert.equal((await request({...beta,org:alpha.org},handoff+'/'+action.id,'POST',{})).work.id,handed.work.id,'An authorised operator reopens the same task');
  await request({...beta,org:alpha.org},actionPath+'/'+action.id,'PATCH',{status:'IN_PROGRESS'},403);
  await request(alpha,actionPath+'/'+action.id,'PATCH',{status:'IN_PROGRESS'});
  await request(alpha,actionPath+'/'+action.id,'PATCH',{status:'COMPLETED',outcome:'Agreed review accepted after inspecting the task outcome.',evidence:[{type:'WORK_ITEM',reference:handed.work.id}]});
  assert.equal((await request(alpha,handoff+'/'+action.id,'POST',{})).work.id,handed.work.id);
  await request(alpha,'/organization/context','PUT',settings(false));await request(alpha,path+'/issue','POST',{id:draft.id},409);
  await request(alpha,'/organization/context','PUT',settings(true));
  const [first,second]=await Promise.all([request(alpha,path+'/issue','POST',{id:draft.id}),request(alpha,path+'/issue','POST',{id:draft.id})]);const id=first.term.collection_obligation_id;assert.ok(id);assert.equal(second.term.collection_obligation_id,id);
  await request(alpha,path+'/cancel','POST',{id:draft.id,note:'Not permitted after issuance'},409);
  const rows=(await request(alpha,'/collections/obligations?recordId='+id)).obligations;assert.deepEqual(rows.map(r=>r.id),[id]);await request(alpha,'/collections/obligations?recordId=invalid','GET',undefined,400);
  await request(beta,'/collections/obligations/'+id,'GET',undefined,404);
  async function pay(amount,obligationId=id){const receipt='CI-contract-'+crypto.randomUUID(),payment='/collections/obligations/'+obligationId;const attempt=(await request(alpha,payment+'/attempts','POST',{amountRequested:amount,currency:'ZMW',channel:'CASH',idempotencyKey:receipt},201)).attempt;const body={attemptId:attempt.id,paymentReference:receipt,amount,currency:'ZMW',confirmedAt:new Date().toISOString()};await request(alpha,payment+'/confirm-payment','POST',body);await request(alpha,payment+'/confirm-payment','POST',body);}
  await pay(40.25);let schedule=await request(alpha,path);assert.equal(schedule.obligations[0].status,'PARTIALLY_PAID');assert.equal(Number(schedule.obligations[0].amount_allocated),40.25);
  await pay(60);schedule=await request(alpha,path);assert.equal(schedule.obligations[0].status,'PAID');assert.equal(Number(schedule.obligations[0].amount_allocated),100.25);
  const large={...draft,id:crypto.randomUUID(),title:'Large agreed payment',amountDue:1234567.89};
  await request(alpha,path+'/create','POST',large);
  const largeId=(await request(alpha,path+'/issue','POST',{id:large.id})).term.collection_obligation_id;
  await pay(large.amountDue,largeId);
  const largePayment=(await request(alpha,path)).obligations.find(o=>o.id===largeId);
  assert.equal(largePayment.status,'PAID');assert.equal(Number(largePayment.amount_allocated),1234567.89);
  const intel=await request(alpha,'/intelligence/ellie/organization');assert.ok(JSON.stringify(intel).includes('CONTRACT_PAYMENT_TERMS'));assert.ok(JSON.stringify(intel).includes(draft.id));
  const spare={...draft,id:crypto.randomUUID(),title:'Superseded instalment'};await request(alpha,path+'/create','POST',spare);await request(alpha,path+'/cancel','POST',{id:spare.id,note:'Superseded by amendment'});await request(alpha,path+'/issue','POST',{id:spare.id},409);
  await request(alpha,record+'/outcome','PATCH',{status:'TERMINATED',outcome:'CI agreement ended',evidence:[{type:'AGREEMENT',reference:'Termination'}]});await request(alpha,path+'/create','POST',{...draft,id:crypto.randomUUID()},409);assert.equal((await request(alpha,path+'/issue','POST',{id:draft.id})).term.collection_obligation_id,id);
  assert.ok((await sessions[0].rpc('change_contract_payment_term',{p_organization_id:alpha.org,p_contract_id:contract.id,p_actor_id:betaActor,p_term_id:draft.id,p_action:'ISSUE',p_payload:{}})).error);
 }finally{const errors=[];for(const client of sessions)await client.auth.signOut();for(const id of orgs){const r=await admin.from('organizations').update({status:'ARCHIVED'}).eq('id',id);if(r.error)errors.push(r.error.message);}for(const id of users){const r=await admin.auth.admin.deleteUser(id);if(r.error)errors.push(r.error.message);}assert.deepEqual(errors,[]);}
});
