import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createAgentApprovalsRouter} from '../server/src/routes/agentApprovals.ts';
import {decideAgentApproval} from '../server/src/services/agentRuntimeStore.ts';
const org=crypto.randomUUID(),other=crypto.randomUUID(),actor=crypto.randomUUID(),requester=crypto.randomUUID(),approvalId=crypto.randomUUID();
function fixture(){
 const target={name:'Acme customer',email:'customer@example.invalid',phone:null,externalRef:'ACME-7'};
 const rows={actors:[{id:actor,auth_user_id:'user',status:'ACTIVE'}],memberships:[{id:'member',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'member',role_id:'role',roles:{key:'REVIEWER'}}],role_permissions:['action.authorize','customer.read'].map(key=>({role_id:'role',permissions:{key}})),organization_capabilities:[{organization_id:org,capability_key:'CUSTOMER_MANAGEMENT',status:'ENABLED'}],
 agent_approval_requests:[{id:approvalId,organization_id:org,agent_run_id:'run',action_id:'action',status:'PENDING',reason:'Private name from a user prompt',expires_at:new Date(Date.now()+60000).toISOString(),requested_by_actor_id:requester}],
 agent_runs:[{id:'run',organization_id:org,objective:'Private customer details in prompt',agent_key:'ellie',status:'WAITING_APPROVAL',requested_by_actor_id:requester}],
 actions:[{id:'action',organization_id:org,action_type:'CREATE_CUSTOMER',status:'PROPOSED',scope_type:'ORGANIZATION',scope_key:'CUSTOMER_MANAGEMENT',work_item_id:null,consequence_class:'OPERATIONAL',requested_by_actor_id:requester,target,metadata:{secret:'must not escape',capabilityInvocation:{capabilityKey:'enerlectra.customers',operationKey:'create_customer',contractVersion:1}}}]};
 const db={rows,reads:[],failTable:null,auth:{getUser:async()=>({data:{user:{id:'user'}},error:null})},from(table){const filters=[];let single=false;const run=()=>{db.reads.push({table,filters});return {data:single?rows[table]?.find(r=>filters.every(([k,v])=>Array.isArray(v)?v.includes(r[k]):r[k]===v))??null:(rows[table]??[]).filter(r=>filters.every(([k,v])=>Array.isArray(v)?v.includes(r[k]):r[k]===v)),error:db.failTable===table?{message:'test failure'}:null};};const q={select(){return q;},eq(k,v){filters.push([k,v]);return q;},in(k,v){filters.push([k,v]);return q;},is(k,v){filters.push([k,v]);return q;},order(){return q;},limit(){return q;},maybeSingle(){single=true;return Promise.resolve(run());},then(resolve,reject){return Promise.resolve(run()).then(resolve,reject);}};return q;}};return db;
}
function request(db,path='/',body,organizationId=org){return new Promise((resolve,reject)=>{let status=200;createAgentApprovalsRouter(db).handle({method:body?'POST':'GET',url:path,body,headers:{authorization:'Bearer fixture-token','x-organization-id':organizationId}},{status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
test('approval queue shows reviewed native details without exposing internal metadata or unfiltered records',async()=>{
 const db=fixture();db.rows.agent_approval_requests.push({...db.rows.agent_approval_requests[0],id:'foreign',organization_id:other});
 const response=await request(db);assert.equal(response.status,200);assert.equal(response.data.approvals.length,1);const item=response.data.approvals[0];assert.equal(item.title,'Create customer');assert.equal(item.canApprove,true);assert.deepEqual(item.expectedActionTarget,db.rows.actions[0].target);assert.equal(item.customerDetails.name,'Acme customer');assert.deepEqual(Object.keys(item.action).sort(),['action_type','id','status']);assert.equal(JSON.stringify(item).includes('must not escape'),false);
 for(const table of ['agent_approval_requests','agent_runs','actions'])assert.ok(db.reads.find(r=>r.table===table).filters.some(([k,v])=>k==='organization_id'&&v===org));
});
test('approval-only permission does not disclose customer targets, prompt details or approval snapshots',async()=>{
 const db=fixture();db.rows.role_permissions=db.rows.role_permissions.filter(p=>p.permissions.key!=='customer.read');const {data}=await request(db);const item=data.approvals[0];assert.equal(item.canApprove,false);assert.equal(item.canReject,true);assert.equal(item.expectedActionTarget,undefined);assert.equal(item.customerDetails,undefined);assert.equal(JSON.stringify(item).includes('Private'),false);assert.equal(JSON.stringify(item).includes('Acme'),false);
});
test('self decisions, expired requests, disabled capabilities and malformed bindings cannot appear approvable',async()=>{
 for(const change of [db=>db.rows.actions[0].requested_by_actor_id=actor,db=>db.rows.agent_approval_requests[0].expires_at=new Date(0).toISOString(),db=>db.rows.organization_capabilities[0].status='DISABLED',db=>db.rows.actions[0].metadata.capabilityInvocation.contractVersion=99]){const db=fixture();change(db);const {data}=await request(db);assert.equal(data.approvals[0].canApprove,false);}
});
test('queue failures and foreign organisation selection cannot look like an empty successful queue',async()=>{
 const db=fixture();db.failTable='actions';assert.equal((await request(db)).status,500);assert.equal((await request(fixture(),'/',undefined,other)).status,403);
 const unauthorized=fixture();unauthorized.rows.role_permissions=[];assert.equal((await request(unauthorized)).status,403);assert.equal(unauthorized.reads.some(r=>r.table==='agent_approval_requests'),false);
});
test('approval store sends reviewed values to the shared protected RPC and keeps Work compatibility',async()=>{
 const calls=[];const db={rpc:async(name,args)=>{calls.push({name,args});return {data:{status:'APPROVED'},error:null};}};const input={approvalId,organizationId:org,decision:'APPROVED'};
 await decideAgentApproval(db,input);await decideAgentApproval(db,{...input,expectedActionTarget:{name:'Exact reviewed name'}});
 assert.equal(calls[0].name,'decide_agent_approval');assert.equal(calls[1].name,'decide_agent_approval_with_target');assert.deepEqual(calls[1].args.p_expected_action_target,{name:'Exact reviewed name'});
 await assert.rejects(decideAgentApproval(db,{...input,expectedActionTarget:[]}),/INVALID_TARGET/);assert.equal(calls.length,2);
});
test('decision endpoint never reports an expired or opposite decision as successful',async()=>{
 const savedFetch=globalThis.fetch,savedUrl=process.env.SUPABASE_URL,savedKey=process.env.SUPABASE_ANON_KEY;process.env.SUPABASE_URL='https://approval.example.invalid';process.env.SUPABASE_ANON_KEY='fixture-key';
 try{for(const [result,status] of [['EXPIRED',409],['REJECTED',409],['NOT_FOUND',404],['APPROVED',200]]){globalThis.fetch=async(url,init)=>{assert.equal(new URL(String(url)).pathname,'/rest/v1/rpc/decide_agent_approval_with_target');assert.deepEqual(JSON.parse(init.body).p_expected_action_target,{name:'Reviewed'});return Response.json({status:result});};const response=await request(fixture(),'/'+approvalId+'/decision',{decision:'APPROVED',expectedActionTarget:{name:'Reviewed'}});assert.equal(response.status,status);assert.equal(response.data.success,status===200?true:undefined);}}
 finally{globalThis.fetch=savedFetch;for(const [key,value] of [['SUPABASE_URL',savedUrl],['SUPABASE_ANON_KEY',savedKey]]){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});

test('existing approval requests without a linked Action remain usable',async()=>{
 const db=fixture();db.rows.agent_approval_requests[0].action_id=null;const response=await request(db);assert.equal(response.data.approvals[0].canApprove,true);assert.equal(response.data.approvals[0].canReject,true);
});

test('an approval the database cancelled is tried once more; anything uncertain is not repeated',async()=>{
 const input={approvalId:'11111111-1111-4111-8111-111111111111',organizationId:'22222222-2222-4222-8222-222222222222',decision:'APPROVED',expectedActionTarget:{name:'Exact reviewed name'}};
 const timeout={code:'57014',message:'canceling statement due to statement timeout'};
 async function decide(failures){
  const calls=[];let pauses=0;
  const db={rpc:async(...args)=>{calls.push(args);const error=failures[calls.length-1];return error?{data:null,error}:{data:{status:'APPROVED'},error:null};}};
  const result=await decideAgentApproval(db,input,async()=>{pauses++;}).catch(error=>error);
  return {result,calls,pauses};
 }
 const saved=await decide([timeout]);
 assert.equal(saved.result.status,'APPROVED');assert.equal(saved.pauses,1);
 assert.equal(saved.calls.length,2);assert.deepEqual(saved.calls[1],saved.calls[0],'the retry sends the exact reviewed details');
 const busy=await decide([timeout,timeout,timeout]);
 assert.equal(busy.result.message,'AGENT_APPROVAL_BUSY');assert.equal(busy.calls.length,2);
 for(const error of [{code:'57014',message:'canceling statement due to user request'},{code:'',message:'TypeError: fetch failed'},{code:'P0001',message:'AGENT_APPROVAL_TARGET_CHANGED'}]){
  const failed=await decide([error]);
  assert.equal(failed.result.message,error.message);assert.equal(failed.calls.length,1,error.message);
 }
});
