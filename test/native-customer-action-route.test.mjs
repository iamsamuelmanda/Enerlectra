import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {createActionsRouter} from '../server/src/routes/actions.ts';
const flag='PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED';
const previous=process.env[flag];
before(()=>{process.env[flag]='true';});
after(()=>{if(previous===undefined)delete process.env[flag];else process.env[flag]=previous;});
const org='123e4567-e89b-42d3-a456-426614174000',actor='123e4567-e89b-42d3-a456-426614174001';
function database(status='ENABLED',permissions=['action.create','customer.read','customer.write']){
 const rows={actors:[{id:actor,status:'ACTIVE',auth_user_id:'fixture-user'}],memberships:[{id:'membership',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'membership',role_id:'role',roles:{key:'OPERATOR'}}],role_permissions:permissions.map(key=>({role_id:'role',permissions:{key}})),organization_capabilities:status?[{organization_id:org,capability_key:'CUSTOMER_MANAGEMENT',status,configuration:{}}]:[]};
 return {auth:{getUser:async()=>({data:{user:{id:'fixture-user'}},error:null})},from(table){const filters=[];const data=()=> (rows[table]??[]).filter(row=>filters.every(([k,v])=>Array.isArray(v)?v.includes(row[k]):row[k]===v));const q={select(){return q;},eq(k,v){filters.push([k,v]);return q;},in(k,v){filters.push([k,v]);return q;},is(k,v){filters.push([k,v]);return q;},maybeSingle:async()=>({data:data()[0]??null,error:null}),then(resolve,reject){return Promise.resolve({data:data(),error:null}).then(resolve,reject);}};return q;}};
}
const input={capabilityKey:'enerlectra.customers',operationKey:'create_customer',scope:{type:'ORGANIZATION',key:'CUSTOMER_MANAGEMENT'},target:{name:'Customer'}};
function propose(db,body){const headers={authorization:'Bearer fixture','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;createActionsRouter(db).handle({method:'POST',url:'/',headers,body,query:{}},{status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
for(const status of [null,'DISABLED','DEGRADED','PENDING'])test(`native customer proposal rejects current ${status??'missing'} activation even if the browser claims enabled`,async()=>{
 const r=await propose(database(status),{...input,capabilityStatuses:{CUSTOMER_MANAGEMENT:'ENABLED'}});assert.equal(r.status,409);assert.equal(r.data.code,'CAPABILITY_NOT_ENABLED');
});
test('native customer proposal cannot select another business area',async()=>{const r=await propose(database(),{...input,scope:{type:'ORGANIZATION',key:'other'}});assert.equal(r.status,422);assert.equal(r.data.code,'CAPABILITY_ACTION_SCOPE_MISMATCH');});
test('native customer proposal cannot bypass the registry with a raw action type',async()=>{const r=await propose(database(),{actionType:'CREATE_CUSTOMER',consequenceClass:'OPERATIONAL',scope:input.scope,target:input.target});assert.equal(r.status,422);assert.equal(r.data.code,'CAPABILITY_INVOCATION_REQUIRED');});
test('native customer proposal rejects invalid approved fields before persistence',async()=>{const r=await propose(database(),{...input,target:{name:'Customer',email:'invalid'}});assert.equal(r.status,422);assert.equal(r.data.code,'CAPABILITY_TARGET_INVALID');});
test('native customer proposal requires read authority alongside write authority',async()=>{const r=await propose(database('ENABLED',['action.create','customer.write']),input);assert.equal(r.status,403);assert.equal(r.data.code,'CAPABILITY_PERMISSION_REQUIRED');});

test('unmigrated deployment refuses a native customer proposal before touching the action ledger',async()=>{
 const enabled=process.env[flag];delete process.env[flag];
 try{
   const db=database(),from=db.from;db.from=table=>{assert.notEqual(table,'actions');return from(table);};
   const r=await propose(db,input);assert.equal(r.status,409);assert.equal(r.data.code,'REVIEWED_NATIVE_OPERATION_ROLLOUT_PAUSED');
 }finally{process.env[flag]=enabled;}
});
