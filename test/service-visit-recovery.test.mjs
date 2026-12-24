import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadVisitRecovery,saveVisitRecovery,clearVisitRecovery,pruneVisitRecovery,visitResumeSignInPath,visitProviderReturnPath,visitRetryConfirmedNotSaved} from '../client/src/lib/service-visit-recovery.ts';

function environment(t) {
  const old=Object.getOwnPropertyDescriptor(globalThis,'window');
  const map=new Map();
  Object.defineProperty(globalThis,'window',{configurable:true,value:{sessionStorage:{
    get length(){return map.size;},key:n=>Array.from(map.keys())[n]??null,
    getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k),
  }}});
  t.after(()=>{if(old)Object.defineProperty(globalThis,'window',old);else delete globalThis.window;});
  return map;
}
const scope={userId:'employee-1',organizationId:'org-1',capability:'WARRANTY',recordId:'claim-1'};
const siteId='acc1db5d-4db9-4f97-b054-a75c7ad690f2';
const pending={id:'823c9327-e507-4d63-92b4-2563cf2df1bd',payload:{purpose:'Check the inverter',siteId}};
const saved={form:{purpose:'Check the inverter',siteId,assignedTo:'',start:'',end:''},pending};

test('the same tab and account can recover the exact pending request; other accounts, organisations and cases cannot',t=>{
 const storage=environment(t);const now=Date.now();assert.equal(saveVisitRecovery(scope,saved,now),true);
 assert.deepEqual(loadVisitRecovery({...scope},now+5000),saved);
 for(const next of [{userId:'employee-2'},{organizationId:'org-2'},{recordId:'claim-2'},{capability:'CUSTOMER_SUPPORT'}]){
  assert.equal(loadVisitRecovery({...scope,...next},now+5000),null);
 }
 assert.equal(storage.size,1);
 clearVisitRecovery(scope);assert.equal(storage.size,0);
});
test('expired and malformed copies recover nothing, and explicit sign out clears recovery',t=>{
 const storage=environment(t);const now=Date.now();
 saveVisitRecovery(scope,saved,now);
 assert.equal(loadVisitRecovery(scope,now+30*60*1000+1),null);
 assert.equal(storage.size,0);
 assert.equal(saveVisitRecovery(scope,{...saved,pending:{...saved.pending,id:'fake'}},now),false);
 saveVisitRecovery(scope,saved,now);saveVisitRecovery({...scope,userId:'employee-2'},saved,now);
 pruneVisitRecovery('employee-2');assert.equal(loadVisitRecovery(scope,now+100),null);assert.equal(storage.size,1);
 pruneVisitRecovery(null);assert.equal(storage.size,0);
});
test('denied tab storage never crashes the form recovery helpers',t=>{
 environment(t);
 Object.defineProperty(window,'sessionStorage',{get(){throw new Error('Denied');}});
 assert.equal(saveVisitRecovery(scope,saved),false);assert.equal(loadVisitRecovery(scope),null);
 clearVisitRecovery(scope);pruneVisitRecovery(null);
});

test('automatic and explicit sign-in return only to supported native cases',()=>{
 const id='f4f0433d-3e65-4e1e-af67-9810e2f5c68b';
 for(const c of ['WARRANTY','CUSTOMER_SUPPORT']){
  const route='/workspace/capabilities/'+c;
  const auth=new URL(visitResumeSignInPath(route,'?recordId='+id+'&returnTo=https://elsewhere.invalid',true),'https://sample.invalid');
  assert.equal(auth.searchParams.get('reauth'),'1');
  assert.equal(auth.searchParams.get('redirect'),route+'?recordId='+id);
 }
 assert.equal(visitResumeSignInPath('//elsewhere.invalid','?recordId='+id),'/signin');
 assert.equal(visitResumeSignInPath('/workspace/capabilities/WARRANTY','?recordId=not-a-record'),'/signin');
});

test('provider callbacks accept only a supported native case and its isolated UUID',()=>{
 const id='f4f0433d-3e65-4e1e-af67-9810e2f5c68b';
 for(const kind of ['WARRANTY','CUSTOMER_SUPPORT']){
  const path='/workspace/capabilities/'+kind;
  assert.equal(visitProviderReturnPath(path+'?recordId='+id+'&returnTo=https://elsewhere.invalid'),path+'?recordId='+id);
 }
 for(const destination of [null,'/workspace','/workspace/capabilities/FIELD_SERVICE?recordId='+id,
  '/workspace/capabilities/WARRANTY?recordId=invalid','https://elsewhere.invalid/workspace/capabilities/WARRANTY?recordId='+id,
  '//elsewhere.invalid/workspace/capabilities/WARRANTY?recordId='+id,'/invitations/accept#invite-token']){
  assert.equal(visitProviderReturnPath(destination),null);
 }
});

test('only known post-replay RPC validation errors unlock a prior unconfirmed attempt',async()=>{
 // Contract with migration 196: source lock and exact-ID replay branch happen before these rejections.
 const sql=await readFile(new URL('../supabase/v2/migrations/196_service_case_field_visits.sql',import.meta.url),'utf8');
 const lock=sql.indexOf('and id=$2 for update');
 const replay=sql.indexOf('if found then',sql.indexOf('into existing_link'));
 const priorReturn=sql.indexOf('return visit;',replay);
 assert.ok(lock>=0&&lock<replay&&replay<priorReturn);
 const decisive=['SERVICE_VISIT_TECHNICIAN_INVALID','SERVICE_VISIT_EQUIPMENT_INVALID','SERVICE_VISIT_LOCATION_REQUIRED','SERVICE_VISIT_LOCATION_INVALID','SERVICE_VISIT_LOCATION_CONFLICT'];
 for(const code of decisive){
  assert.ok(sql.indexOf("raise exception '"+code+"'")>priorReturn,code+' must be after replay');
  assert.equal(visitRetryConfirmedNotSaved(422,code),true);
  assert.equal(visitRetryConfirmedNotSaved(500,code),false);
 }
 for(const [status,code] of [[403,'SERVICE_VISIT_ASSIGNMENT_REQUIRED'],[409,'SERVICE_VISIT_REQUEST_CONFLICT'],
  [422,'SERVICE_VISIT_INVALID'],[422,'SERVICE_VISIT_SCHEDULE_INVALID'],[422,undefined],[429,undefined]]){
  assert.equal(visitRetryConfirmedNotSaved(status,code),false);
 }
});
