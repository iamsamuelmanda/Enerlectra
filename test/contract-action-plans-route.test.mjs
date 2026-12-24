import test from 'node:test';
import assert from 'node:assert/strict';
import {Router} from 'express';
import {createContractActionPlansRouter} from '../server/src/routes/contractActionPlans.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',contract='00000000-0000-4000-8000-000000000003',action='00000000-0000-4000-8000-000000000004',plan='00000000-0000-4000-8000-000000000005',link='00000000-0000-4000-8000-000000000006';
function database(permissions=['customer.read','site.read','organization.manage'],capabilities=['CONTRACT_MANAGEMENT','MAINTENANCE']){
  const rows={actors:{id:actor,status:'ACTIVE'},memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:{id:org,status:'ACTIVE'},membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'OPERATOR'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:capabilities.map(key=>({organization_id:org,capability_key:key,status:'ENABLED'})),organization_policies:[],operating_model_profiles:null,
    contracts:[{id:contract,organization_id:org,status:'ACTIVE',obligations:[{id:action,title:'Install array',status:'OPEN',ownerId:actor,dueAt:null}]}],
    maintenance_plans:[{id:plan,organization_id:org,status:'ACTIVE'}],
    contract_action_plan_links:[{id:link,organization_id:org,contract_id:contract,action_id:action,plan_id:plan,created_at:'2026-12-05T00:00:00Z',plan:{id:plan,title:'Quarterly inspection',status:'ACTIVE'}}]};
  const db={rows,inserts:[],deletes:[],insertError:null,auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},from(table){const filters=[];const data=()=>Array.isArray(rows[table])?rows[table].filter(row=>filters.every(([k,v])=>Array.isArray(v)?v.includes(row[k]):row[k]===v)):rows[table];const q={select(){return this;},eq(k,v){filters.push([k,v]);return this;},in(k,v){filters.push([k,v]);return this;},order(){return this;},is(){return this;},maybeSingle(){return Promise.resolve({data:Array.isArray(data())?data()[0]??null:data(),error:null});},single(){return Promise.resolve({data:table==='contract_action_plan_links'&&db.inserts.length?db.inserts[db.inserts.length-1]:data(),error:db.insertError});},insert(value){db.inserts.push({...value,id:link});return q;},delete(){db.deletes.push(filters.slice());return q;},then(resolve,reject){return Promise.resolve({data:data(),error:null}).then(resolve,reject);}};return q;}};return db;
}
function invoke(db,method,suffix='',body={}){const router=Router(),headers={authorization:'Bearer fixture','x-organization-id':org};router.use('/:contractId',createContractActionPlansRouter(db,db,()=>true));return new Promise((resolve,reject)=>{let status=200;router.handle({method,url:'/'+contract+suffix,headers,body,header:key=>headers[key.toLowerCase()]},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}

test('linking a contract action to a service plan records the deliverable link',async()=>{
  const db=database();const r=await invoke(db,'POST','/'+action,{planId:plan});
  assert.equal(r.status,201);assert.equal(r.data.link.action_id,action);assert.equal(r.data.link.plan_id,plan);
  assert.equal(db.inserts[0].organization_id,org);assert.equal(db.inserts[0].contract_id,contract);assert.equal(db.inserts[0].created_by_actor_id,actor);
});

test('link creation validates fields, action, plan, status and permissions independently',async()=>{
  const db=database();
  assert.equal((await invoke(db,'POST','/'+action,{})).status,400);
  assert.equal((await invoke(db,'POST','/'+action,{planId:'nope'})).status,400);
  assert.equal((await invoke(db,'POST','/'+action,{planId:plan,extra:1})).status,400);
  assert.equal((await invoke(db,'POST','/unknown-action',{planId:plan})).status,404);
  assert.equal((await invoke(db,'POST','/'+action,{planId:'00000000-0000-4000-8000-000000000099'})).status,404);
  assert.equal((await invoke(database(['customer.read','site.read']), 'POST','/'+action,{planId:plan})).status,403);
  db.rows.maintenance_plans[0].status='COMPLETED';
  assert.equal((await invoke(db,'POST','/'+action,{planId:plan})).status,409);
  db.rows.contracts[0].status='TERMINATED';
  assert.equal((await invoke(db,'POST','/'+action,{planId:plan})).status,409);
  assert.equal(db.inserts.length,0);
});

test('duplicate links are rejected with a stable code',async()=>{
  const db=database();db.insertError={code:'23505',message:'duplicate key value violates unique constraint "contract_action_plan_links_organization_id_contract_id_action_id_plan_id_key"'};
  const r=await invoke(db,'POST','/'+action,{planId:plan});
  assert.equal(r.status,409);assert.equal(r.data.code,'CONTRACT_PLAN_LINK_EXISTS');
});

test('links are listed tenant scoped and can be removed',async()=>{
  const db=database();const list=await invoke(db,'GET');assert.equal(list.status,200);assert.equal(list.data.links.length,1);assert.equal(list.data.links[0].plan.title,'Quarterly inspection');
  const removed=await invoke(db,'DELETE','/'+link);assert.equal(removed.status,200);assert.equal(removed.data.success,true);
  db.rows.contract_action_plan_links=[];
  assert.equal((await invoke(db,'DELETE','/'+link)).status,404);
  assert.equal((await invoke(database(['customer.read','site.read']),'DELETE','/'+link)).status,403);
});

test('maintenance capability and read access are required before any link data is exposed',async()=>{
  assert.equal((await invoke(database(['customer.read','site.read','organization.manage'],['CONTRACT_MANAGEMENT']),'GET')).status,409);
  assert.equal((await invoke(database(['customer.read','organization.manage']),'GET')).status,403);
  const db=database(['customer.read','site.read','organization.manage']);
  db.rows.contracts[0].organization_id='foreign';
  assert.equal((await invoke(db,'GET')).status,404);
});
