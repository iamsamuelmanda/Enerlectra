import test from 'node:test';
import assert from 'node:assert/strict';
import {Router} from 'express';
import {createContractActionWorkRouter} from '../server/src/routes/contractActionWork.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',contract='00000000-0000-4000-8000-000000000003',action='00000000-0000-4000-8000-000000000004';
function database(permissions=['customer.read','work.read','work.execute'],enabled=true){
 const rows={actors:{id:actor,status:'ACTIVE'},memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:{id:org,status:'ACTIVE'},membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'OPERATOR'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:enabled?[{organization_id:org,capability_key:'CONTRACT_MANAGEMENT',status:'ENABLED'}]:[],organization_policies:[],operating_model_profiles:null,contracts:[{id:contract,organization_id:org}],contract_action_work_links:[{organization_id:org,contract_id:contract,action_id:action,work:{id:'work',status:'COMPLETED'}}]};
 const db={rows,calls:[],queries:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},from(table){const filters=[];db.queries.push({table,filters});const data=()=>Array.isArray(rows[table])?rows[table].filter(row=>filters.every(([k,v])=>Array.isArray(v)?v.includes(row[k]):row[k]===v)):rows[table];return {select(){return this;},eq(k,v){filters.push([k,v]);return this;},in(k,v){filters.push([k,v]);return this;},is(){return this;},maybeSingle(){return Promise.resolve({data:Array.isArray(data())?data()[0]??null:data(),error:null});},then(resolve,reject){return Promise.resolve({data:data(),error:null}).then(resolve,reject);}};},rpc:async(name,args)=>{db.calls.push({name,args});return {data:[{id:'work',status:'ASSIGNED'}],error:db.error};}};return db;
}
function invoke(db,method,suffix='',body={}){const router=Router(),headers={authorization:'Bearer fixture','x-organization-id':org};router.use('/:contractId',createContractActionWorkRouter(db,db));return new Promise((resolve,reject)=>{let status=200;router.handle({method,url:'/'+contract+suffix,headers,body,header:key=>headers[key.toLowerCase()]},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
test('handoff derives contract, actor and tenant and never accepts copied client task terms',async()=>{
 const db=database();const r=await invoke(db,'POST','/'+action);assert.equal(r.status,200);assert.deepEqual(db.calls[0],{name:'create_contract_action_work',args:{p_organization_id:org,p_actor_id:actor,p_contract_id:contract,p_action_id:action,p_correlation_id:db.calls[0].args.p_correlation_id}});
 assert.equal((await invoke(db,'POST','/'+action,{title:'forged',ownerId:'somebody'})).status,400);assert.equal(db.calls.length,1);
});
test('capability, contract read, Work read and execution gates are independent',async()=>{
 for(const [db,status] of [[database([],true),403],[database(['customer.read','work.execute']),403],[database(['work.read','work.execute']),403],[database(undefined,false),409],[database(['customer.read','work.read']),403]]){assert.equal((await invoke(db,'POST','/'+action)).status,status);assert.equal(db.calls.length,0);}
 const reader=database(['customer.read','work.read']);assert.equal((await invoke(reader,'GET')).status,200);
});
test('link reads and contract existence checks remain tenant scoped',async()=>{
 const db=database(),r=await invoke(db,'GET');assert.equal(r.data.links[0].work.status,'COMPLETED');for(const query of db.queries.filter(q=>['contracts','contract_action_work_links'].includes(q.table)))assert.ok(query.filters.some(([key,value])=>key==='organization_id'&&value===org));
 db.rows.contracts[0].organization_id='foreign';assert.equal((await invoke(db,'POST','/'+action)).status,404);assert.equal(db.calls.length,0);
});
test('assignment and source conflicts explain recovery without exposing internal details',async()=>{
 const db=database();db.error={message:'WORK_ASSIGN_PERMISSION_REQUIRED'};const denied=await invoke(db,'POST','/'+action);assert.equal(denied.status,403);assert.match(denied.data.error,/assignment access/);
 db.error={message:'CONTRACT_WORK_SOURCE_CONFLICT'};assert.equal((await invoke(db,'POST','/'+action)).status,409);
 db.error={message:'secret database internals'};const unexpected=await invoke(db,'POST','/'+action);assert.equal(unexpected.status,500);assert.ok(!JSON.stringify(unexpected).includes('secret'));
});
