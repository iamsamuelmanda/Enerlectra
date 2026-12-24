import test from 'node:test';
import assert from 'node:assert/strict';
import {createOperationsRouter} from '../server/src/routes/operations.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',work='00000000-0000-4000-8000-000000000003',visit='00000000-0000-4000-8000-000000000004',tech='00000000-0000-4000-8000-000000000005',older='00000000-0000-4000-8000-000000000006';
function database(permissions=['work.read','work.execute','work.assign','site.read'],fieldService=true){
 const rows={actors:[{id:actor,auth_user_id:'u',status:'ACTIVE'}],memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'OPERATOR'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:fieldService?[{organization_id:org,capability_key:'FIELD_SERVICE',status:'ENABLED'}]:[],organization_policies:[],operating_model_profiles:[],
  work_items:[{id:work,organization_id:org,title:'Service inverter',status:'OPEN',site_id:'site',asset_id:null,customer_id:null,situation_id:null}],sites:[{id:'site',organization_id:org,name:'Kabulonga shop',status:'ACTIVE'}],
  work_item_field_visits:[{organization_id:org,work_item_id:work,field_service_order_id:visit,created_at:'2026-12-02'},{organization_id:org,work_item_id:work,field_service_order_id:older,created_at:'2026-12-01'},{organization_id:'foreign',work_item_id:work,field_service_order_id:'x',created_at:'2026-12-03'}],
  field_service_orders:[{id:visit,organization_id:org,status:'SCHEDULED',assigned_to:tech,scheduled_start:'2026-12-15T08:00:00Z',scheduled_end:'2026-12-15T10:00:00Z'},{id:older,organization_id:org,status:'CANCELLED',assigned_to:tech}]};
 const db={rows,queries:[],calls:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},
  from(table){const filters=[];let head=false;db.queries.push({table,filters});const result=()=>{const data=(rows[table]??[]).filter(row=>filters.every(([kind,key,value])=>kind==='in'?value.includes(row[key]):kind==='lt'?row[key]<value:kind==='is'?(row[key]??null)===value:row[key]===value));if(table==='work_item_field_visits')data.sort((a,b)=>b.created_at.localeCompare(a.created_at));return {data:head?null:data,error:table===db.failTable?{code:'FAILED'}:null,count:data.length};};return {select(_c,o){head=o?.head;return this;},eq(k,v){filters.push(['eq',k,v]);return this;},in(k,v){filters.push(['in',k,v]);return this;},is(k,v){filters.push(['is',k,v]);return this;},lt(k,v){filters.push(['lt',k,v]);return this;},order(){return this;},limit(){return this;},maybeSingle(){const r=result();return Promise.resolve({...r,data:r.data?.[0]??null});},then(res,rej){return Promise.resolve(result()).then(res,rej);}};},
  rpc:async(name,args)=>{db.calls.push({name,args});return {data:db.error?null:{id:args.p_visit_id,status:'SCHEDULED'},error:db.error??null};}};
 return db;
}
function call(db,method,url,body){const headers={authorization:'Bearer fixture','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;createOperationsRouter(db).handle({method,url,headers,body,query:{recordId:work},header:key=>headers[key.toLowerCase()]},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
const good=()=>({id:visit,purpose:'Replace the failed breaker',assignedTo:tech,scheduledStart:'2026-12-15T08:00:00Z',scheduledEnd:'2026-12-15T10:00:00Z'});
test('the job list shows the latest linked visit for this organisation only',async()=>{
 const db=database(),r=await call(db,'GET','/work');assert.equal(r.status,200);
 assert.equal(r.data.work[0].fieldVisit.id,visit);assert.equal(r.data.work[0].fieldVisit.status,'SCHEDULED');assert.equal(r.data.work[0].fieldVisit.assigned_to,tech);
 for(const table of ['work_item_field_visits','field_service_orders'])assert.ok(db.queries.find(q=>q.table===table).filters.some(([kind,key,value])=>kind==='eq'&&key==='organization_id'&&value===org));
});
test('visits are not read without site access or Field service',async()=>{
 for(const db of [database(['work.read']),database(undefined,false)]){const r=await call(db,'GET','/work');assert.equal(r.status,200);assert.equal(r.data.work[0].fieldVisit,null);assert.ok(!db.queries.some(q=>q.table==='work_item_field_visits'));}
 const db=database();db.failTable='work_item_field_visits';assert.equal((await call(db,'GET','/work')).status,500);
});
test('sending a technician calls the database with the derived tenant and actor',async()=>{
 const db=database(),r=await call(db,'POST','/work/'+work+'/field-visit',good());assert.equal(r.status,201);
 assert.equal(db.calls[0].name,'arrange_work_field_visit');assert.equal(db.calls[0].args.p_organization_id,org);assert.equal(db.calls[0].args.p_actor_id,actor);assert.equal(db.calls[0].args.p_work_item_id,work);assert.equal(db.calls[0].args.p_visit_id,visit);
 assert.deepEqual(db.calls[0].args.p_payload,{purpose:'Replace the failed breaker',assignedTo:tech,scheduledStart:'2026-12-15T08:00:00.000Z',scheduledEnd:'2026-12-15T10:00:00.000Z'});
});
test('missing access, Field service off and bad details never reach the database',async()=>{
 for(const [db,status] of [[database(['work.read','work.execute','site.read']),403],[database(['work.read','work.assign','site.read']),403],[database(['work.read','work.assign','work.execute']),403],[database(undefined,false),409]]){assert.equal((await call(db,'POST','/work/'+work+'/field-visit',good())).status,status);assert.equal(db.calls.length,0);}
 for(const [change,code] of [[b=>{b.organizationId=org;},'WORK_VISIT_INVALID'],[b=>{b.id='nope';},'WORK_VISIT_INVALID'],[b=>{b.purpose='  ';},'WORK_VISIT_PURPOSE_REQUIRED'],[b=>{delete b.assignedTo;},'WORK_VISIT_TECHNICIAN_REQUIRED'],[b=>{b.scheduledEnd=b.scheduledStart;},'WORK_VISIT_SCHEDULE_INVALID'],[b=>{b.scheduledStart='tomorrow';},'WORK_VISIT_SCHEDULE_INVALID']]){
  const db=database(),b=good();change(b);const r=await call(db,'POST','/work/'+work+'/field-visit',b);assert.equal(r.status,422,code);assert.equal(r.data.code,code);assert.equal(db.calls.length,0);}
 const db=database();assert.equal((await call(db,'POST','/work/not-a-job/field-visit',good())).status,422);assert.equal(db.calls.length,0);
});
test('database refusals become plain answers and private details never leak',async()=>{
 for(const [message,status,code] of [['WORK_VISIT_ALREADY_OPEN',409,'WORK_VISIT_ALREADY_OPEN'],['WORK_VISIT_WORK_NOT_FOUND',404,'WORK_VISIT_WORK_NOT_FOUND'],['WORK_VISIT_LOCATION_REQUIRED',409,'WORK_VISIT_LOCATION_REQUIRED'],['WORK_VISIT_TECHNICIAN_INVALID',422,'WORK_VISIT_TECHNICIAN_INVALID'],['WORK_VISIT_WORK_CLOSED',409,'WORK_VISIT_WORK_CLOSED']]){
  const db=database();db.error={message};const r=await call(db,'POST','/work/'+work+'/field-visit',good());assert.equal(r.status,status,message);assert.equal(r.data.code,code);}
 const db=database();db.error={message:'private database detail'};const r=await call(db,'POST','/work/'+work+'/field-visit',good());assert.equal(r.status,500);assert.equal(r.data.code,'WORK_VISIT_FAILED');assert.ok(!JSON.stringify(r).includes('private'));
});
