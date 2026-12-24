import test from 'node:test';
import assert from 'node:assert/strict';
import { annotateSupportEvidenceVerification, listSupportEvidenceCandidates, requestSupportEvidenceReview } from '../server/src/services/supportEvidenceReviewQueue.ts';
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const tenant={organizationId:id(1),actorId:id(2),operatingContext:{capabilities:['CUSTOMER_SUPPORT']},
 permissions:['action.create','customer.read','customer.write','communication.read','event.read']};
test('request queues only the selected case and event under trusted tenant scope',async()=>{
 const calls=[];
 const db={rpc:async(...args)=>{calls.push(args);return {data:{runId:id(5),duplicate:false},error:null};}};
 const body={eventId:id(4)};
 assert.deepEqual(await requestSupportEvidenceReview(db,tenant,id(3),body),{runId:id(5),duplicate:false});
 assert.deepEqual(calls,[['queue_ellie_support_evidence_review',{p_organization:id(1),p_case:id(3),p_event:id(4)}]]);
 await assert.rejects(requestSupportEvidenceReview(db,tenant,id(3),{...body,requestedByActorId:id(9)}),/NATIVE_QUEUE_REFERENCE_INVALID/);
 await assert.rejects(requestSupportEvidenceReview(db,{...tenant,permissions:tenant.permissions.filter(x=>x!=='event.read')},id(3),body),/NATIVE_QUEUE_NOT_ENABLED/);
 assert.equal(calls.length,1);
});
test('a missing durable run is not reported as queued',async()=>{
 const db={rpc:async()=>({data:{duplicate:false},error:null})};
 await assert.rejects(requestSupportEvidenceReview(db,tenant,id(3),{eventId:id(4)}),/NATIVE_QUEUE_UNCONFIRMED/);
});

test('opening the picker requests read-only candidates for the selected case',async()=>{
 const calls=[];
 const rows=[{eventId:id(4),channel:'EMAIL',occurredAt:'2026-12-10T06:00:00Z',excerpt:'Sample connected evidence'}];
 const db={rpc:async(...args)=>{calls.push(args);return {data:rows,error:null};}};
 assert.deepEqual(await listSupportEvidenceCandidates(db,tenant,id(3)),rows);
 assert.deepEqual(calls,[['list_support_evidence_candidates',{p_organization:id(1),p_case:id(3)}]]);
 await assert.rejects(listSupportEvidenceCandidates(db,{...tenant,permissions:[]},id(3)),/NATIVE_QUEUE_NOT_ENABLED/);
 assert.equal(calls.length,1);
});

test('no available messages is an empty picker, not a queued review',async()=>{
 const db={rpc:async()=>({data:[],error:null})};
 assert.deepEqual(await listSupportEvidenceCandidates(db,tenant,id(3)),[]);
});

const caseId=id(3), org=tenant.organizationId;
const allowed={...tenant,permissions:[...tenant.permissions,'verification.read']};
function proof(n){
 const attachment=id(n), receipt=id(n+100), verification=id(n+200), action=id(n+300), attempt=id(n+400), run=id(n+500), step=id(n+600);
 return {
  attachment:{id:attachment,excerpt:'Existing visible attachment'},
  agent_execution_receipts:{id:receipt,organization_id:org,receipt_type:'SYSTEM_ACTION_SUCCEEDED',action_id:action,action_attempt_id:attempt,agent_run_id:run,agent_step_id:step,external_reference:attachment,evidence:{supportCaseId:caseId,evidenceLinkId:attachment,status:'SUCCEEDED'}},
  agent_execution_receipt_verifications:{organization_id:org,receipt_id:receipt,verification_id:verification},
  verifications:{id:verification,organization_id:org,action_id:action,status:'VERIFIED',verified_by_actor_id:id(84)},
  actions:{id:action,organization_id:org,action_type:'ATTACH_SUPPORT_EVIDENCE',requested_by_actor_id:id(82),authorized_by_actor_id:id(83),metadata:{requesterActorId:id(81)}},
  action_attempts:{id:attempt,organization_id:org,action_id:action,status:'SUCCEEDED',executor_type:'SYSTEM',metadata:{agent_run_id:run,agent_step_id:step}},
  agent_runs:{id:run,organization_id:org,requested_by_actor_id:id(81)},
 };
}
function proofDb(...proofs){
 const calls=[];
 return {calls,from(table){
  const query={then(resolve){return Promise.resolve(resolve({data:proofs.map(p=>p[table]).filter(Boolean),error:null}));}};
  for(const method of ['select','eq','in','contains'])query[method]=(...args)=>{calls.push([table,method,...args]);return query;};
  return query;
 }};
}
test('only the exact same-case successful receipt with independent verification is labelled',async()=>{
 const good=proof(4),wrongCase=proof(5),missingLink=proof(6),wrongAction=proof(7),wrongAttachment=proof(8);
 wrongCase.agent_execution_receipts.evidence.supportCaseId=id(33);
 delete missingLink.agent_execution_receipt_verifications;
 wrongAction.verifications.action_id=id(900);
 wrongAttachment.agent_execution_receipts.evidence.evidenceLinkId=good.attachment.id;
 const proofs=[good,wrongCase,missingLink,wrongAction,wrongAttachment], attachments=proofs.map(row=>row.attachment), db=proofDb(...proofs);
 assert.deepEqual(await annotateSupportEvidenceVerification(db,tenant,caseId,attachments),attachments);
 assert.equal(db.calls.length,0);
 assert.deepEqual(await annotateSupportEvidenceVerification(db,allowed,caseId,attachments),[
  {...attachments[0],independentlyVerified:true},...attachments.slice(1),
 ]);
 for(const table of Object.keys(good).filter(key=>key!=='attachment')){
  assert.ok(db.calls.some(call=>JSON.stringify(call)===JSON.stringify([table,'eq','organization_id',org])));
 }
 assert.deepEqual(await annotateSupportEvidenceVerification({from(){throw Error('Temporary database failure');}},allowed,caseId,attachments),attachments);
});
test('a historical self-check is not independent even when Ellie is the action requester',async()=>{
 for(const actor of [id(81),id(82),id(83)]){
  const p=proof(4);p.verifications.verified_by_actor_id=actor;
  assert.deepEqual(await annotateSupportEvidenceVerification(proofDb(p),allowed,caseId,[p.attachment]),[p.attachment]);
 }
});
test('missing, mismatched and foreign receipt lineage cannot award a badge',async()=>{
 for(const change of [
  p=>{delete p.agent_runs;},
  p=>{p.agent_runs.organization_id=id(1000);},
  p=>{p.agent_execution_receipt_verifications.organization_id=id(1000);},
  p=>{p.verifications.organization_id=id(1000);},
  p=>{p.agent_runs.id=id(1000);},
  p=>{p.agent_runs.requested_by_actor_id=null;},
  p=>{p.actions.metadata.requesterActorId=id(1000);},
  p=>{p.action_attempts.action_id=id(1000);},
  p=>{p.action_attempts.metadata.agent_step_id=id(1000);},
  p=>{p.action_attempts.metadata.agent_run_id=id(1000);},
  p=>{p.action_attempts.executor_type='HUMAN';},
  p=>{p.agent_execution_receipts.evidence.status='FAILED';},
 ]){
  const p=proof(4);change(p);
  assert.deepEqual(await annotateSupportEvidenceVerification(proofDb(p),allowed,caseId,[p.attachment]),[p.attachment]);
 }
});
