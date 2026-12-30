import {openNativeSupportBrowser} from './helpers/native-support-browser.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import {createClient} from '@supabase/supabase-js';
import {createCapabilityOperationsRouter} from '../server/src/routes/capabilityOperations.ts';
import {ORGANIZATION_CAPABILITY_KEYS} from '../server/src/services/organizationCapabilityRegistry.ts';
import {createAgentApprovalsRouter} from '../server/src/routes/agentApprovals.ts';
import {processAgentRunWithLease,createAgentStepHandlers} from '../server/src/services/agentRuntimeWorker.ts';
import {createEllieActionAdapters} from '../server/src/services/agentActionAdapters.ts';
import { assertTestDatabase } from './support/test-database.mjs';

test('real Supabase sign-ins take native Support evidence through Ellie approval and one saved link', {
 skip:process.env.REQUIRE_PARTY_RELATIONSHIP_TESTS!=='true' && process.env.REQUIRE_NATIVE_SUPPORT_BROWSER!=='true',
},async(t)=>{
 const url=process.env.SUPABASE_TEST_URL, anon=process.env.SUPABASE_TEST_ANON_KEY;
 assertTestDatabase(url);
 // The authenticated application RPC transport must use the same isolated
 // project; never let unrelated inherited server settings choose a target.
 assert.ok(process.env.SUPABASE_URL===url,'The app transport must use the isolated test Supabase URL.');
 assert.ok(process.env.SUPABASE_ANON_KEY===anon,'The app transport must use the isolated test public credentials.');

 const otherApi=new URL(process.env.ONBOARDING_TEST_API_URL);
 assert.equal(otherApi.hostname,'127.0.0.1');
 const admin=createClient(url,process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
 // This candidate is a durable migration gate. A missing schema must
 // fail the browser journey; never silently fall back to an API-only fixture.
 const users=[],sessions=[];
 let org,label,server,browser,scopeFlags={};
 const success=async(result)=>{const r=await result;assert.ifError(r.error);return r.data;};
 async function identity(){
   const password='CI-Native-Review!a9-'+crypto.randomUUID();
   const email='native-support-harness-'+crypto.randomUUID()+'@example.com';
   const created=await success(admin.auth.admin.createUser({email,password,email_confirm:true}));
   users.push(created.user.id);
   const client=createClient(url,anon,{auth:{persistSession:false,autoRefreshToken:false}});
   sessions.push(client);
   const {session}=await success(client.auth.signInWithPassword({email,password}));
   return {userId:created.user.id,token:session.access_token,email,password};
 }
 async function request(base,identity,path,method='GET',body,expected=200){
   const res=await fetch(base+'/api'+path,{method, headers:{Authorization:'Bearer '+identity.token,
    ...(org?{'X-Organization-ID':org}:{}),'Content-Type':'application/json'},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
   assert.equal(res.status,expected,'Unexpected status for '+method+' '+path);
   return res.json();
 }
 async function runStep(runId,handlers){
   const current=await success(admin.from('agent_runs').select('id,status,attempt_count,started_at').eq('organization_id',org).eq('id',runId).single());
   assert.equal(current.status,'QUEUED');
   const lease=await success(admin.from('agent_runs').update({status:'RUNNING',lease_token:crypto.randomUUID(),
    lease_expires_at:new Date(Date.now()+120000).toISOString(),attempt_count:current.attempt_count+1,
    started_at:current.started_at??new Date().toISOString()})
    .eq('organization_id',org).eq('id',runId).eq('status','QUEUED').select('*').single());
   const errors=[];
   await processAgentRunWithLease(admin,lease,handlers,90,e=>errors.push(e instanceof Error?e.message:String(e)));
   assert.deepEqual(errors,[]);
   return success(admin.from('agent_runs').select('status,error_code').eq('organization_id',org).eq('id',runId).single());
 }
 try{
   const operator=await identity(),reviewer=await identity(),verifier=await identity();
   label='CI Native Support Harness '+crypto.randomUUID();
   const workspace=await request(otherApi.origin,operator,'/onboarding/organizations','POST',{name:label,intent:'OWNER'},201);
   org=workspace.organization.id;
   const actor=await success(admin.from('actors').select('id').eq('auth_user_id',operator.userId).single());
   // The second signed-in account is a reviewer in this synthetic tenant, not the originator.
   const reviewerActor=await success(admin.from('actors').upsert({auth_user_id:reviewer.userId,actor_type:'HUMAN',
    status:'ACTIVE',display_name:'CI independent reviewer'},{onConflict:'auth_user_id'}).select('id').single());
   const verifierActor=await success(admin.from('actors').upsert({auth_user_id:verifier.userId,actor_type:'HUMAN',
    status:'ACTIVE',display_name:'CI independent outcome verifier'},{onConflict:'auth_user_id'}).select('id').single());
   const primary=await success(admin.from('memberships').select('role_id').eq('organization_id',org).eq('actor_id',actor.id).single());
   await success(admin.from('memberships').insert({organization_id:org,actor_id:reviewerActor.id,role_id:primary.role_id,status:'ACTIVE'}));
   await success(admin.from('memberships').insert({organization_id:org,actor_id:verifierActor.id,role_id:primary.role_id,status:'ACTIVE'}));
   await request(otherApi.origin,operator,'/organization/context','PUT',{profileName:'Fixture Support',profileConfiguration:{},
    capabilities:ORGANIZATION_CAPABILITY_KEYS.map(key=>({key,status:['CUSTOMER_MANAGEMENT','CUSTOMER_SUPPORT'].includes(key)?'ENABLED':'CONFIGURED',configuration:{}}))});
   await success(admin.from('organization_policies').insert({organization_id:org,policy_key:'support_evidence_attachment_enabled',
    status:'ACTIVE',effective_from:new Date().toISOString(),value:true}));
   const customer=(await request(otherApi.origin,operator,'/resources/customers','POST',{name:'Fixture customer'},201)).customer;
   const native=(await request(otherApi.origin,operator,'/capability-operations/CUSTOMER_SUPPORT/records','POST',
    {title:'Fixture Support evidence',category:'TECHNICAL',customerId:customer.id},201)).record;
   const connected=(await request(otherApi.origin,operator,'/integrations/connections','POST',
    {providerKey:'CUSTOM_WEBHOOK',connectorKey:'native-support-fixture',displayName:'Synthetic evidence',
     dataCategories:['messages'],accessScopes:{read:true,proposed_write:false}},201)).connection;
   const contact=await success(admin.from('communication_contacts').insert({organization_id:org,connection_id:connected.id,
    channel:'EMAIL',external_contact_id:crypto.randomUUID(),customer_id:customer.id,verification_status:'VERIFIED',
    verified_by_actor_id:actor.id,verified_at:new Date().toISOString()}).select('id').single());
   const message=await success(admin.from('communication_messages').insert({organization_id:org,connection_id:connected.id,contact_id:contact.id,
    channel:'EMAIL',direction:'INBOUND',provider_message_id:crypto.randomUUID(),message_type:'TEXT',
    text_body:'Synthetic fixture evidence',occurred_at:new Date().toISOString(),correlation_id:crypto.randomUUID()}).select('id').single());
   const occurrence=await success(admin.from('connected_activity_occurrences').select('id')
    .eq('organization_id',org).eq('source_table','communication_messages').eq('source_record_id',message.id).single());
   const event=await success(admin.from('events').select('id').eq('organization_id',org)
    .contains('provenance',{source_record_id:occurrence.id}).single());
   for(const flag of ['PLATFORM_SUPPORT_EVIDENCE_ATTACH_ENABLED','PLATFORM_ELLIE_NATIVE_OPERATION_PLANNING_ENABLED']){
    scopeFlags[flag]=process.env[flag];process.env[flag]='true';
   }
   const app=express();app.use(express.json());
   app.use('/api/capability-operations',createCapabilityOperationsRouter(admin,admin));
   app.use('/api/agent-approvals',createAgentApprovalsRouter(admin,admin));
   server=await new Promise(resolve=>{const active=app.listen(0,'127.0.0.1',()=>resolve(active));});
   const base='http://127.0.0.1:'+server.address().port;
   const path='/capability-operations/customer-support/'+native.id+'/evidence-review';
   const works=async()=>{const r=await admin.from('work_items').select('id',{head:true,count:'exact'}).eq('organization_id',org);assert.ifError(r.error);return r.count;};
   const before=await works();
   const candidatePath='/capability-operations/customer-support/'+native.id+'/evidence-candidates';
   const candidateList=async()=>(await request(base,operator,candidatePath)).candidates;
   const attached=async()=>(await candidateList()).filter(item=>item.eventId===event.id&&item.attachedAt).length;
   const candidates=await candidateList();
   assert.equal(candidates.length,1);
   assert.equal(candidates[0].eventId,event.id);
   assert.equal(candidates[0].excerpt,'Synthetic fixture evidence');
   assert.equal(candidates[0].attachedAt,null);
   assert.equal(await attached(),0);
   browser=await openNativeSupportBrowser({backend:base,organizationId:org,caseId:native.id,url,anon});
   const requesterPage=await browser.open(operator,'support');
   const findEvidence=requesterPage.getByRole('button',{name:'Find connected evidence'});
   async function readBrowserCandidates() {
     const pending=requesterPage.waitForResponse(
       response=>new URL(response.url()).pathname==='/api'+candidatePath&&response.request().method()==='GET',
       {timeout:45000},
     );
     const [,result]=await Promise.all([findEvidence.click(),pending]);
     t.diagnostic('Support browser evidence candidates: HTTP '+result.status());
     return result;
   }
   let browserRead=await readBrowserCandidates();
   // Only repeat a read when the API or proxy explicitly reports temporary
   // unavailability. Never retry authorization denials, empty results or writes.
   if([502,503,504].includes(browserRead.status())) browserRead=await readBrowserCandidates();
   assert.equal(browserRead.status(),200,'Signed-in browser could not load connected evidence');
   const browserCandidates=(await browserRead.json()).candidates;
   assert.equal(browserCandidates?.length,1,'Browser API did not return exactly one candidate');
   assert.equal(browserCandidates[0].eventId,event.id);
   assert.equal(browserCandidates[0].excerpt,'Synthetic fixture evidence');
   assert.equal(browserCandidates[0].attachedAt,null);
   const picker=requesterPage.getByRole('combobox',{name:'Connected message',exact:true});
   const option=picker.locator('option').filter({hasText:'Synthetic fixture evidence'});
   await option.waitFor({state:'attached'});
   assert.equal(await option.getAttribute('value'),event.id);
   await picker.selectOption({value:event.id});
   assert.equal(await picker.inputValue(),event.id);
   const proposalResponse=requesterPage.waitForResponse(response=>response.url().endsWith(path)&&response.request().method()==='POST');
   await requesterPage.getByRole('button',{name:'Ask Ellie to prepare a proposal'}).click();
   const response=await proposalResponse;
   assert.equal(response.status(),202);
   const queued=await response.json();
   await requesterPage.getByRole('status').filter({hasText:'Review requested. Check organisation approvals when the proposal appears.'}).waitFor();
   assert.equal((await request(base,operator,path,'POST',{eventId:event.id})).runId,queued.runId);
   assert.equal(await attached(),0);
   const handlers=createAgentStepHandlers(createEllieActionAdapters(admin));
   assert.equal((await runStep(queued.runId,handlers)).status,'QUEUED');
   assert.equal((await runStep(queued.runId,handlers)).status,'WAITING_APPROVAL');
   const list=await request(base,reviewer,'/agent-approvals');
   const review=list.approvals.find(x=>x.run?.id===queued.runId);
   assert.ok(review);
   assert.equal(review.canApprove,true);
   const target=review.expectedActionTarget;
   assert.equal(target.caseId,native.id);
   assert.equal(target.evidence.id,message.id);
   const decision='/agent-approvals/'+review.id+'/decision';
   await request(base,operator,decision,'POST',{decision:'APPROVED',expectedActionTarget:target},403);
   await request(base,reviewer,decision,'POST',{decision:'APPROVED',expectedActionTarget:
    {...target,evidence:{...target.evidence,id:crypto.randomUUID()}}},409);
   assert.equal(await attached(),0);
   const approvalPage=await browser.open(reviewer,'approval');
   const card=approvalPage.getByRole('article').filter({hasText:target.evidence.id});
   await card.getByText(target.caseId,{exact:true}).waitFor();
   const pending=approvalPage.waitForResponse(response=>response.url().endsWith(decision)&&response.request().method()==='POST');
   await card.getByRole('checkbox',{name:/I have reviewed this request/}).check();
   await card.getByRole('button',{name:'Approve request',exact:true}).click();
   assert.equal((await pending).status(),200);
   assert.equal((await runStep(queued.runId,handlers)).status,'QUEUED');
   assert.equal((await runStep(queued.runId,handlers)).status,'QUEUED');
   assert.equal(await attached(),1);
   assert.ok((await candidateList())[0].attachedAt,'Requester can read back the saved link from the case');
   const historyPath='/capability-operations/customer-support/'+native.id+'/evidence-history';
   const historyResponse=requesterPage.waitForResponse(response=>new URL(response.url()).pathname==='/api'+historyPath);
   await requesterPage.getByRole('button',{name:'Check attached evidence'}).click();
   const historyResult=await historyResponse;
   assert.equal(historyResult.status(),200);
   const beforeIndependentCheck=(await historyResult.json()).attachments;
   assert.equal(beforeIndependentCheck.length,1);
   assert.equal(beforeIndependentCheck[0].independentlyVerified,undefined,'Success of the write is not independent verification');
   await requesterPage.getByRole('list',{name:'Attached connected messages'}).getByText('Synthetic fixture evidence · Attached').waitFor();
   t.diagnostic('Real requester and independent reviewer browser sessions reached attached evidence using durable migration 217');
   const ledger=await success(admin.from('actions').select('status,work_item_id,authorized_by_actor_id').eq('organization_id',org).eq('id',review.action.id).single());
   assert.deepEqual(ledger,{status:'SUCCEEDED',work_item_id:null,authorized_by_actor_id:reviewerActor.id});
   const receipts=await success(admin.from('agent_execution_receipts').select('id,external_reference,evidence').eq('organization_id',org).eq('action_id',review.action.id));
   assert.equal(receipts.length,1);
   assert.equal(receipts[0].external_reference,receipts[0].evidence.evidenceLinkId);
   const completed=await success(admin.from('actions').select('completed_at').eq('organization_id',org).eq('id',review.action.id).single());
   const observe=async actorId=> (await success(admin.from('observations').insert({
    organization_id:org,actor_id:actorId,source:'synthetic_ci',observation_type:'POST_ACTION_CHECK',
    observed_at:completed.completed_at,value:{actionId:review.action.id,synthetic:true,attachmentReadback:true},
   }).select('id').single())).id;
   const verification=async(identity,actorId,expected)=>request(otherApi.origin,identity,'/verifications','POST',{
    actionId:review.action.id,observationId:await observe(actorId),agentExecutionReceiptId:receipts[0].id,
    verificationType:'OPERATOR_CONFIRMATION',status:'VERIFIED',
   },expected);
   const denied=await verification(operator,actor.id,403);
   assert.equal(denied.code,'VERIFICATION_VERIFIER_NOT_INDEPENDENT');
   const otherDenied=await verification(reviewer,reviewerActor.id,403);
   assert.equal(otherDenied.code,'VERIFICATION_VERIFIER_NOT_INDEPENDENT');
   await verification(verifier,verifierActor.id,201);
   const savedCheck=await success(admin.from('agent_execution_receipt_verifications').select('verification_id').eq('organization_id',org).eq('receipt_id',receipts[0].id).single());
   const proven=await success(admin.from('verifications').select('verified_by_actor_id').eq('organization_id',org).eq('id',savedCheck.verification_id).single());
   assert.equal(proven.verified_by_actor_id,verifierActor.id);
   const proofPage=await browser.open(verifier,'support');
   const proofPending=proofPage.waitForResponse(response=>new URL(response.url()).pathname==='/api'+historyPath);
   await proofPage.getByRole('button',{name:'View attached evidence'}).click();
   const proofResult=await proofPending;
   assert.equal(proofResult.status(),200);
   const [verifiedAttachment]= (await proofResult.json()).attachments;
   assert.equal(verifiedAttachment.id,receipts[0].external_reference);
   assert.equal(verifiedAttachment.independentlyVerified,true);
   assert.equal(verifiedAttachment.verificationId,undefined,'History does not expose private ledger IDs');
   await proofPage.getByRole('list',{name:'Attached connected messages'}).getByText('Synthetic fixture evidence · Attached · Attachment independently verified',{exact:true}).waitFor();
   t.diagnostic('Request originator and approver cannot verify the receipt; a third signed-in team member independently verified the saved evidence');
   assert.equal(await works(),before);
   assert.equal((await request(otherApi.origin,operator,'/capability-operations/CUSTOMER_SUPPORT/records/'+native.id)).record.status,'OPEN');
   assert.equal((await request(base,operator,path,'POST',{eventId:event.id})).runId,queued.runId);
   assert.equal(await attached(),1);
   assert.ok((await candidateList())[0].attachedAt,'Requester can read back the saved link from the case');

   // Exercise the staff inbox's real service methods using a second persisted
   // synthetic message. A fake non-decryptable marker satisfies the evidence
   // schema's nonempty check; no provider account, routing ID, usable token
   // or outbound permission is configured, and no webhooks are dispatched.
   const staffConnection=await success(admin.from('integration_connections').insert({
     organization_id:org,provider_key:'WHATSAPP_BUSINESS',connector_key:'ci-staff-support-'+crypto.randomUUID(),
     display_name:'Synthetic staff inbox evidence',auth_method:'API_KEY',
     credential_digest:crypto.createHash('sha256').update(crypto.randomUUID()).digest('hex'),
     credential_ciphertext:'CI-NOT-A-PROVIDER-CREDENTIAL',configuration:{synthetic:true},status:'ACTIVE',
     data_categories:['messages'],access_scopes:{read:true,proposed_write:false,execute:false},
   }).select('id').single());
   const staffContact=await success(admin.from('communication_contacts').insert({
     organization_id:org,connection_id:staffConnection.id,channel:'WHATSAPP',
     external_contact_id:'ci-support-'+crypto.randomUUID(),customer_id:customer.id,verification_status:'VERIFIED',
     verified_by_actor_id:actor.id,verified_at:new Date().toISOString(),
   }).select('id').single());
   const staffMessage=await success(admin.from('communication_messages').insert({
     organization_id:org,connection_id:staffConnection.id,contact_id:staffContact.id,
     channel:'WHATSAPP',direction:'INBOUND',provider_message_id:crypto.randomUUID(),message_type:'TEXT',
     text_body:'Synthetic staff inbox evidence',occurred_at:new Date().toISOString(),correlation_id:crypto.randomUUID(),
   }).select('id').single());
   const caseRoute='/capability-operations/customer-support/'+native.id;
   const ready=await request(base,operator,caseRoute+'/evidence-link-readiness?messageId='+staffMessage.id);
   assert.deepEqual(ready,{ready:true,organizationId:org,caseId:native.id,customerId:customer.id,messageId:staffMessage.id});
   const payload={evidence:{kind:'communication.message',id:staffMessage.id}};
   const saved=await request(base,operator,caseRoute+'/evidence-links','POST',payload,201);
   assert.equal(saved.caseId,native.id);
   assert.equal(saved.duplicate,false);
   assert.match(saved.evidenceLinkId,/^[0-9a-f-]{36}$/);
   const replayed=await request(base,operator,caseRoute+'/evidence-links','POST',payload,200);
   assert.deepEqual(replayed,{...saved,duplicate:true});
   const verified=await request(base,reviewer,caseRoute+'/evidence-history');
   assert.equal(verified.attachments.length,2,'one Ellie link and exactly one staff inbox link');
   const staffLinks=verified.attachments.filter(link=>link.id===saved.evidenceLinkId);
   assert.equal(staffLinks.length,1);
   assert.equal(staffLinks[0].channel,'WHATSAPP');
   assert.equal(staffLinks[0].independentlyVerified,undefined,'A staff attachment does not inherit independent verification from another link');
   assert.equal(staffLinks[0].excerpt,'Synthetic staff inbox evidence');
   const outbound=await admin.from('communication_messages').select('id',{head:true,count:'exact'})
     .eq('organization_id',org).eq('connection_id',staffConnection.id).eq('direction','OUTBOUND');
   assert.ifError(outbound.error);
   assert.equal(outbound.count,0);
   assert.equal(await works(),before);
   assert.equal((await request(otherApi.origin,operator,'/capability-operations/CUSTOMER_SUPPORT/records/'+native.id)).record.status,'OPEN');
   t.diagnostic('Real signed-in staff readiness and replay kept one verified WhatsApp fixture link without creating work or an outbound message');
 }finally{
   if(browser) await browser.close().catch(()=>{});
   if(server) await new Promise(resolve=>server.close(resolve));
   for(const [flag,value] of Object.entries(scopeFlags)){if(value===undefined)delete process.env[flag];else process.env[flag]=value;}
   for(const session of sessions) await session.auth.signOut();
   if(org&&label){
     // The evidence trail is append-only and restricts connector deletion.
     // Make only this exact synthetic tenant and its connections inactive.
     const archived=await success(admin.from('organizations').update({status:'ARCHIVED'}).eq('id',org).eq('name',label).select('id,status').single());
     assert.deepEqual(archived,{id:org,status:'ARCHIVED'});
     await success(admin.from('integration_connections').update({status:'REVOKED'}).eq('organization_id',org));
     const active=await admin.from('integration_connections').select('id',{head:true,count:'exact'}).eq('organization_id',org).eq('status','ACTIVE');
     assert.ifError(active.error);assert.equal(active.count,0,'Synthetic Support fixture still has an active connection');
   }
   for(const id of users) await success(admin.auth.admin.deleteUser(id));
 }
});
