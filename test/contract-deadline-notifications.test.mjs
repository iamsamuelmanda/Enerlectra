import test from 'node:test';
import assert from 'node:assert/strict';
import {createEllieNotificationsRouter,canReadContractReminders} from '../server/src/routes/ellieNotifications.ts';
import {runAgentWorkerBatch} from '../server/src/services/agentRuntimeWorker.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002';
const privateId='00000000-0000-4000-8000-000000000003',ownId='00000000-0000-4000-8000-000000000004';
function database(permissions=['customer.read']){
 const rows={actors:{id:actor,status:'ACTIVE'},memberships:[{id:'member',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:{id:org,status:'ACTIVE'},membership_roles:[{membership_id:'member',role_id:'role',roles:{key:'READER'}}],role_permissions:permissions.map(key=>({role_id:'role',permissions:{key}})),operating_model_profiles:null,organization_capabilities:[{organization_id:org,capability_key:'CONTRACT_MANAGEMENT',status:'ENABLED',configuration:{}}],organization_policies:[],actor_notification_preferences:[],organization_notification_reads:[],organization_notifications:[{id:privateId,organization_id:org,notification_type:'CONTRACT_ACTION_DUE',recipient_actor_id:'another-person'}]};
 const db={calls:[],writes:[],auth:{getUser:async()=>({data:{user:{id:'user'}},error:null})},from(table){
  const filters=[];
  const q={select(){return this;},eq(k,v){filters.push(row=>row[k]===v);return this;},neq(k,v){filters.push(row=>row[k]!==v);return this;},in(k,values){filters.push(row=>values.includes(row[k]));return this;},is(){return this;},order(){return this;},limit(){return this;},upsert(value){db.writes.push(value);return this;},single(){return Promise.resolve({data:{notification_id:ownId,read_at:'2026-12-02T12:00:00Z'},error:null});},maybeSingle(){return Promise.resolve({data:Array.isArray(rows[table])?rows[table].filter(row=>filters.every(f=>f(row)))[0]??null:rows[table],error:null});},then(resolve,reject){const data=Array.isArray(rows[table])?rows[table].filter(row=>filters.every(f=>f(row))):rows[table];return Promise.resolve({data,error:null}).then(resolve,reject);}};return q;
 },rpc:async(name,args)=>{db.calls.push({name,args});assert.equal(name,'read_contract_deadline_notifications');assert.equal(args.p_actor_id,actor);assert.equal(args.p_organization_id,org);return {data:args.p_notification_id===privateId?[]:[{id:ownId,organization_id:org,notification_type:'CONTRACT_ACTION_DUE',contract_id:privateId,contract_action_id:ownId,active:true,created_at:'2026-12-02T00:00:00Z',href:'https://wrong.invalid'}],error:null};}};
 return db;
}
async function invoke(db,method,url,body){
 const router=createEllieNotificationsRouter(db,db),headers={authorization:'Bearer token','x-organization-id':org};
 return new Promise((resolve,reject)=>{let status=200;router.handle({method,url,headers,body,header:key=>headers[key.toLowerCase()]},{status(value){status=value;return this;},json(data){resolve({status,data});}},reject);});
}
async function enabled(run){const old={notifications:process.env.ELLIE_NOTIFICATIONS_ENABLED,contract:process.env.CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED};process.env.ELLIE_NOTIFICATIONS_ENABLED='true';process.env.CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED='true';try{await run();}finally{for(const [key,value] of [['ELLIE_NOTIFICATIONS_ENABLED',old.notifications],['CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED',old.contract]])if(value===undefined)delete process.env[key];else process.env[key]=value;}}

test('contract reminders require enabled domain and customer access, independently of Ellie access',()=>enabled(async()=>{
 assert.equal(canReadContractReminders({permissions:['customer.read'],operatingContext:{capabilities:['CONTRACT_MANAGEMENT']}}),true);
 assert.equal(canReadContractReminders({permissions:['recommendation.read'],operatingContext:{capabilities:['CONTRACT_MANAGEMENT']}}),false);
 assert.equal(canReadContractReminders({permissions:['customer.read'],operatingContext:{capabilities:[]}}),false);
}));
test('native feed derives actor and tenant scope and constructs an internal action link',()=>enabled(async()=>{
 const db=database();const result=await invoke(db,'GET','/');assert.equal(result.status,200);assert.equal(result.data.notifications.length,1);
 assert.equal(result.data.notifications[0].id,ownId);assert.equal(result.data.notifications[0].notificationSource,'native_contract');assert.match(result.data.notifications[0].href,/^\/workspace\/capabilities\/CONTRACT_MANAGEMENT\?recordId=/);
 const preferences=await invoke(db,'GET','/preferences');assert.deepEqual(preferences.data.preferences.map(p=>p.notificationType),['CONTRACT_ACTION_DUE']);
}));
test('private reminders never fall through the legacy lookup, including when the feature is disabled',()=>enabled(async()=>{
 const db=database(['recommendation.read','customer.read']);
 assert.equal((await invoke(db,'POST','/'+privateId+'/read',{actorId:'another-person'})).status,404);assert.equal(db.writes.length,0);
 process.env.CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED='false';
 assert.equal((await invoke(db,'POST','/'+privateId+'/read',{})).status,404);assert.equal(db.writes.length,0);
 assert.equal((await invoke(db,'GET','/')).data.notifications.length,0);
}));
test('recipient read receipts use the existing actor-scoped receipt store',()=>enabled(async()=>{
 const db=database();const result=await invoke(db,'POST','/'+ownId+'/read',{actorId:'another-person'});assert.equal(result.status,200);assert.equal(result.data.notificationId,ownId);
 assert.equal(db.writes[0].actor_id,actor);assert.equal(db.writes[0].organization_id,org);
}));
test('reminder scan uses the existing worker and errors do not block other work',()=>enabled(async()=>{
 const calls=[],errors=[];const db={rpc:async(name,args)=>{calls.push({name,args});return {data:[],error:name==='materialize_contract_deadline_notifications'?{message:'Unavailable'}:null};}};
 assert.equal(await runAgentWorkerBatch(db,{}, {limit:2,onError:error=>errors.push(error.message)}),0);
 assert.equal(calls.find(row=>row.name==='materialize_contract_deadline_notifications').args.p_limit,2);
 assert.ok(calls.some(row=>row.name==='claim_agent_runs'));assert.ok(errors.includes('CONTRACT_DEADLINE_NOTIFICATION_MATERIALIZATION_FAILED'));
}));
