import test from 'node:test';
import assert from 'node:assert/strict';
import { listMessageSupportLinks } from '../server/src/services/messageSupportLinks.ts';
import { createMessageSupportLinksRouter } from '../server/src/routes/messageSupportLinks.ts';

const id = n => 'b6255280-0add-4c23-8425-' + String(n).padStart(12,'0');
const [org,message,c1,link,foreign,actor] = [1,2,3,4,5,6].map(id);
const tenant = {organizationId:org,permissions:['communication.read','customer.read','customer.write'],
  operatingContext:{capabilities:['CUSTOMER_SUPPORT']}};
const row = {evidenceLinkId:link,caseId:c1,title:'Inverter follow-up',status:'OPEN',occurredAt:'2026-12-11T19:01:02+00:00'};

test('reverse read retrieves canonical receipt by exact organization and message without sending source content',async()=>{
 const calls=[];
 const result = await listMessageSupportLinks({rpc:async(name,args)=>{
   calls.push([name,args]);return {data:[{...row,internalField:'not a response field'}],error:null};
 }},tenant,message);
 assert.deepEqual(result,{organizationId:org,messageId:message,links:[row],hasMore:false});
 assert.deepEqual(calls,[['list_message_support_links',{p_organization:org,p_message:message}]]);
});

test('invalid input or missing current permissions never accesses the ledger',async()=>{
 const db={rpc:()=>assert.fail('RPC must not run')};
 for(const restricted of [{...tenant,permissions:['customer.read']},{...tenant,operatingContext:{capabilities:[]}}]){
  await assert.rejects(listMessageSupportLinks(db,restricted,message),/MESSAGE_SUPPORT_LINK_FORBIDDEN/);
 }
 await assert.rejects(listMessageSupportLinks(db,tenant,'invalid id'),/MESSAGE_SUPPORT_LINK_INVALID/);
});

test('missing readback, permission refusal, and no confirmed links remain distinct',async()=>{
 for (const [error,code] of [[{code:'42501'},'MESSAGE_SUPPORT_LINK_FORBIDDEN'],[{code:'PGRST202'},'MESSAGE_SUPPORT_LINK_UNCONFIRMED']]){
  await assert.rejects(listMessageSupportLinks({rpc:async()=>({data:null,error})},tenant,message),new RegExp(code));
 }
 assert.deepEqual((await listMessageSupportLinks({rpc:async()=>({data:[],error:null})},tenant,message)).links,[]);
});

function readRoute({organizationId=org,token='Bearer fixture',permissions=tenant.permissions}={}) {
 const rows={actors:[{id:actor,auth_user_id:'u',status:'ACTIVE'}],
  memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],
  membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'OPERATOR'}}],
  role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),
  organization_capabilities:[{organization_id:org,capability_key:'CUSTOMER_SUPPORT',status:'ENABLED',configuration:{}}],
  organization_policies:[],operating_model_profiles:[]};
 let calls=0;
 const db={auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},from(t){
  let result=rows[t]??[];
  const res=()=>({data:result,error:null});
  return {select(){return this;},eq(k,v){result=result.filter(r=>r[k]===v);return this;},
   in(k,v){result=result.filter(r=>v.includes(r[k]));return this;},is(k,v){return this.eq(k,v);},
   order(){return this;},limit(){return this;},maybeSingle(){return Promise.resolve({data:result[0]??null,error:null});},
   then(a,b){return Promise.resolve(res()).then(a,b);}};
 }};
 const caller=given=>({rpc:async(_name,args)=>{assert.equal(given,'fixture');assert.equal(args.p_organization,org);assert.equal(args.p_message,message);calls++;return {data:[row],error:null};}});
 const headers={authorization:token,'x-organization-id':organizationId};
 return new Promise((resolve,reject)=>{let status=200,cache;
  createMessageSupportLinksRouter(db,caller).handle({method:'GET',url:'/messages/'+message+'/support-links',headers,header:k=>headers[k.toLowerCase()]},{
   set(k,v){if(k==='Cache-Control')cache=v;return this;},status(n){status=n;return this;},json(data){resolve({status,data,cache,calls});}
  },reject);
 });
}

test('signed-in endpoint uses caller authority and never caches private readback',async()=>{
 const ok=await readRoute();assert.equal(ok.status,200);assert.equal(ok.cache,'private, no-store');assert.equal(ok.calls,1);
 assert.deepEqual(ok.data.links,[row]);assert.equal(ok.data.messageId,message);
 for (const [opts,status] of [[{organizationId:foreign},403],[{token:''},401],[{permissions:['communication.read']},403]]) {
  const rejected=await readRoute(opts);assert.equal(rejected.status,status);assert.equal(rejected.calls,0);
 }
});
