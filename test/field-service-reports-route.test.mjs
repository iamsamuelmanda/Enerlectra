import test from 'node:test';
import assert from 'node:assert/strict';
import {Router} from 'express';
import {createFieldServiceReportsRouter} from '../server/src/routes/fieldServiceReports.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',visit='00000000-0000-4000-8000-000000000003',report='00000000-0000-4000-8000-000000000004';
const payload=()=>({id:report,workSummary:'Completed the equipment inspection and recorded the observations.',materialsDisposition:'NONE_USED',materials:[],acknowledgement:{status:'UNAVAILABLE',note:'No customer representative was present.'},evidence:[{type:'SERVICE_NOTE',reference:'Service visit record'}]});
function database(permissions=['site.read','work.execute'],enabled=true){
 const rows={actors:[{id:actor,auth_user_id:'u',display_name:'Technician',status:'ACTIVE'}],memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'OPERATOR'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:enabled?[{organization_id:org,capability_key:'FIELD_SERVICE',status:'ENABLED'}]:[],organization_policies:[],operating_model_profiles:[],field_service_orders:[{id:visit,organization_id:org,status:'IN_PROGRESS',assigned_to:actor,latest_completion_report_id:report,completion_report_id:null}],field_service_completion_reports:[{id:report,organization_id:org,field_service_order_id:visit,revision:1,recorded_by_actor_id:actor,performed_by_actor_id:actor,body:payload()}]};
 const db={rows,calls:[],queries:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},from(table){const filters=[];db.queries.push({table,filters});const data=()=>rows[table].filter(row=>filters.every(([k,v])=>Array.isArray(v)?v.includes(row[k]):row[k]===v));return {select(){return this;},eq(k,v){filters.push([k,v]);return this;},in(k,v){filters.push([k,v]);return this;},is(){return this;},order(){return this;},range(){return this;},maybeSingle(){return Promise.resolve({data:data()[0]??null,error:null});},then(resolve,reject){return Promise.resolve({data:data(),count:data().length,error:null}).then(resolve,reject);}};},rpc:async(name,args)=>{db.calls.push({name,args});return {data:name==='record_field_service_report'?{id:report,revision:1}:{id:visit,status:'COMPLETED'},error:db.error};}};return db;
}
function invoke(db,method,suffix='',body=payload(),query={}){const router=Router(),headers={authorization:'Bearer fixture','x-organization-id':org};router.use('/:visitId',createFieldServiceReportsRouter(db,db));return new Promise((resolve,reject)=>{let status=200;router.handle({method,url:'/'+visit+suffix,headers,body,query,header:key=>headers[key.toLowerCase()]},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
test('record and completion derive authenticated identity and use stored domain report IDs',async()=>{
 const db=database();assert.equal((await invoke(db,'POST')).status,200);assert.equal(db.calls[0].name,'record_field_service_report');assert.equal(db.calls[0].args.p_actor_id,actor);assert.equal(db.calls[0].args.p_organization_id,org);assert.equal(db.calls[0].args.p_payload.acknowledgement.status,'UNAVAILABLE');assert.equal(db.calls[0].args.p_payload.recordedBy,undefined);
 assert.equal((await invoke(db,'POST','/complete',{reportId:report})).status,200);assert.deepEqual(db.calls[1],{name:'complete_field_service_visit',args:{p_organization_id:org,p_actor_id:actor,p_visit_id:visit,p_report_id:report}});
});
test('site read, execution and capability gates are independent',async()=>{
 assert.equal((await invoke(database(['site.read']),'GET')).status,200);
 for(const [db,status] of [[database([]),403],[database(['site.read']),403],[database(undefined,false),409]]){assert.equal((await invoke(db,'POST')).status,status);assert.equal(db.calls.length,0);}
});
test('tenant-scoped report reads disclose authors and current completion eligibility',async()=>{
 const db=database(),r=await invoke(db,'GET');assert.equal(r.status,200);assert.equal(r.data.latest.recorded_by_name,'Technician');assert.equal(r.data.canRecord,true);assert.equal(r.data.canComplete,true);
 for(const q of db.queries.filter(q=>['field_service_orders','field_service_completion_reports'].includes(q.table)))assert.ok(q.filters.some(([key,value])=>key==='organization_id'&&value===org));
 db.rows.field_service_completion_reports[0].performed_by_actor_id='different';assert.equal((await invoke(db,'GET')).data.canComplete,false);
 db.rows.field_service_orders[0].organization_id='foreign';assert.equal((await invoke(db,'GET')).status,404);
});
test('client identities, fabricated completion evidence and invalid report bodies never reach mutation',async()=>{
 for(const body of [{...payload(),actorId:'somebody'},{...payload(),recordedBy:'somebody'},{...payload(),evidence:[]}]){const db=database();assert.equal((await invoke(db,'POST','',body)).status,422);assert.equal(db.calls.length,0);}
 const db=database();assert.equal((await invoke(db,'POST','/complete',{reportId:report,outcome:'A fabricated replacement outcome'})).status,422);assert.equal(db.calls.length,0);
});
test('stale reports, performer restrictions and database failures have safe recovery messages',async()=>{
 const db=database();db.error={message:'VISIT_REPORT_STALE'};let r=await invoke(db,'POST','/complete',{reportId:report});assert.equal(r.status,409);assert.match(r.data.error,/newer report/);
 db.error={message:'VISIT_REPORT_PERFORMER_REQUIRED'};assert.equal((await invoke(db,'POST')).status,403);
 db.error={message:'private database detail'};r=await invoke(db,'POST');assert.equal(r.status,500);assert.ok(!JSON.stringify(r).includes('private database'));
});
test('a technician can\'t read or report on a visit assigned to someone else',async()=>{
 const db=database(['site.read','work.execute']);db.rows.field_service_orders[0].assigned_to='00000000-0000-4000-8000-000000000099';
 for(const [method,suffix,body] of [['GET','',undefined],['POST','',payload()],['POST','/complete',{reportId:report}]]){const r=await invoke(db,method,suffix,body);assert.equal(r.status,404,method+suffix);}
 assert.equal(db.calls.length,0,'Nothing reaches the database functions');
 const manager=database(['site.read','work.execute','work.assign']);manager.rows.field_service_orders[0].assigned_to='00000000-0000-4000-8000-000000000099';
 assert.equal((await invoke(manager,'GET')).status,200,'A dispatcher can still review the report');
});
