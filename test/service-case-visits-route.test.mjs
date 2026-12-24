import './service-visit-recovery.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Router} from 'express';
import {createServiceCaseVisitsRouter} from '../server/src/routes/serviceCaseVisits.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',source='00000000-0000-4000-8000-000000000003',visit='00000000-0000-4000-8000-000000000004';
function database(permissions=['customer.read','site.read','work.execute','work.assign'],enabled=['CUSTOMER_SUPPORT','WARRANTY','FIELD_SERVICE']){
 const rows={actors:{id:actor,status:'ACTIVE'},memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:{id:org,status:'ACTIVE'},membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'OPERATOR'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:enabled.map(capability_key=>({organization_id:org,capability_key,status:'ENABLED'})),organization_policies:[],operating_model_profiles:null,customer_support_cases:[{id:source,organization_id:org,status:'OPEN'}],warranty_claims:[{id:source,organization_id:org,status:'UNDER_REVIEW'}],service_case_field_visits:[]};
 const db={rows,calls:[],queries:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},from(table){const filters=[];db.queries.push({table,filters});const data=()=>Array.isArray(rows[table])?rows[table].filter(row=>filters.every(([k,v])=>Array.isArray(v)?v.includes(row[k]):row[k]===v)):rows[table];return {select(){return this;},eq(k,v){filters.push([k,v]);return this;},in(k,v){filters.push([k,v]);return this;},is(){return this;},order(){return this;},range(){return this;},maybeSingle(){return Promise.resolve({data:Array.isArray(data())?data()[0]??null:data(),error:null});},then(resolve,reject){return Promise.resolve({data:data(),count:Array.isArray(data())?data().length:0,error:db.queryError}).then(resolve,reject);}};},rpc:async(name,args)=>{db.calls.push({name,args});return {data:{id:visit,status:'OPEN'},error:db.error};}};return db;
}
function invoke(db,method,capability='CUSTOMER_SUPPORT',body={id:visit,purpose:'Inspect the reported problem'},query={}){const router=Router(),headers={authorization:'Bearer fixture','x-organization-id':org};router.use('/:capability/:sourceId',createServiceCaseVisitsRouter(db,db));return new Promise((resolve,reject)=>{let status=200;router.handle({method,url:'/'+capability+'/'+source,headers,body,query,header:key=>headers[key.toLowerCase()]},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
test('support and warranty visits use authenticated source identity and existing Field Service',async()=>{
 for(const capability of ['CUSTOMER_SUPPORT','WARRANTY']){const db=database(),r=await invoke(db,'POST',capability);assert.equal(r.status,200);assert.equal(r.data.visit.id,visit);assert.equal(db.calls[0].name,'arrange_service_case_field_visit');assert.deepEqual(db.calls[0].args,{p_organization_id:org,p_actor_id:actor,p_source_capability:capability,p_source_id:source,p_visit_id:visit,p_payload:{purpose:'Inspect the reported problem'}});}
});
test('source activation, field activation, read, execution and assignment access are independent',async()=>{
 for(const [db,status] of [[database([],undefined),403],[database(undefined,['FIELD_SERVICE']),409],[database(undefined,['CUSTOMER_SUPPORT']),409],[database(['customer.read','site.read']),403],[database(['customer.read','work.execute']),403]]){assert.equal((await invoke(db,'POST')).status,status);assert.equal(db.calls.length,0);}
 const noAssign=database(['customer.read','site.read','work.execute']);assert.equal((await invoke(noAssign,'POST','CUSTOMER_SUPPORT',{id:visit,purpose:'Visit',assignedTo:actor})).status,403);assert.equal(noAssign.calls.length,0);
});
test('unavailable setup and denied destination access are distinct from an empty visit history',async()=>{
 for(const [db,reason] of [[database(undefined,['CUSTOMER_SUPPORT']),'NOT_ENABLED'],[database(['customer.read']),'ACCESS_REQUIRED']]){const result=await invoke(db,'GET');assert.equal(result.status,200);assert.equal(result.data.available,false);assert.equal(result.data.reason,reason);assert.equal(result.data.total,null);assert.ok(!db.queries.some(q=>q.table==='service_case_field_visits'));}
 const ready=await invoke(database(['customer.read','site.read']),'GET');assert.equal(ready.data.available,true);assert.equal(ready.data.total,0);assert.equal(ready.data.canCreate,false);
});
test('saved source and related visits stay tenant scoped with bounded pagination',async()=>{
 const db=database(),r=await invoke(db,'GET');assert.equal(r.status,200);for(const q of db.queries.filter(q=>['customer_support_cases','service_case_field_visits'].includes(q.table)))assert.ok(q.filters.some(([k,v])=>k==='organization_id'&&v===org));
 assert.equal((await invoke(db,'GET','CUSTOMER_SUPPORT',{}, {page:0})).status,422);
 db.rows.customer_support_cases[0].organization_id='foreign';assert.equal((await invoke(db,'POST')).status,404);assert.equal(db.calls.length,0);
});
test('copied customer or equipment IDs, invalid appointments and unknown sources never reach mutation',async()=>{
 for(const payload of [{id:visit,purpose:'Visit',customerId:actor},{id:visit,purpose:'Visit',assetId:actor},{id:visit,purpose:'Visit',scheduledEnd:'2026-12-31T14:00:00Z'},{id:visit,purpose:'Visit',scheduledStart:'2026-12-31T15:00:00Z',scheduledEnd:'2026-12-31T14:00:00Z'}]){const db=database();assert.equal((await invoke(db,'POST','CUSTOMER_SUPPORT',payload)).status,422);assert.equal(db.calls.length,0);}
 assert.equal((await invoke(database(),'POST','UNKNOWN')).status,404);
});
test('conflicts retain a useful recovery path and database failures stay private',async()=>{
 const db=database();db.error={message:'SERVICE_VISIT_ALREADY_OPEN'};let r=await invoke(db,'POST');assert.equal(r.status,409);assert.match(r.data.error,/Open that visit/);
 db.error={message:'private database details'};r=await invoke(db,'POST');assert.equal(r.status,500);assert.ok(!JSON.stringify(r).includes('private database'));
});
test('a technician sees only their own visits on a case and can\'t book one',async()=>{
 const db=database(['customer.read','site.read','work.execute']);
 const list=await invoke(db,'GET');assert.equal(list.status,200);assert.equal(list.data.canCreate,false);
 assert.ok(db.queries.some(q=>q.table==='service_case_field_visits'&&q.filters.some(([k,v])=>k==='visit.assigned_to'&&v===actor)),'The visit list is limited to the technician');
 const book=await invoke(db,'POST');assert.equal(book.status,403);assert.equal(db.calls.length,0);
 const dispatcher=database();await invoke(dispatcher,'GET');
 assert.ok(!dispatcher.queries.some(q=>q.filters.some(([k])=>k==='visit.assigned_to')),'A dispatcher sees every visit on the case');
});
