import test from 'node:test';import assert from 'node:assert/strict';import {Router} from 'express';
import {createMaintenanceWorkRouter} from '../server/src/routes/maintenanceWork.ts';
import {createCapabilityOperationsRouter} from '../server/src/routes/capabilityOperations.ts';
import {maintenanceOccurrenceDate} from '../server/src/services/maintenanceOccurrences.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',plan='00000000-0000-4000-8000-000000000003',work='00000000-0000-4000-8000-000000000004',date='2026-01-01T10:15:00.123456+00:00';
function database(permissions=['site.read','work.read','work.execute','work.assign'],enabled=true){
 const rows={actors:[{id:actor,auth_user_id:'u',status:'ACTIVE'}],memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'OPERATOR'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:enabled?[{organization_id:org,capability_key:'MAINTENANCE',status:'ENABLED'}]:[],organization_policies:[],operating_model_profiles:[],sites:[{id:'site',organization_id:org,customer_id:null,status:'ACTIVE'}],assets:[],customers:[],maintenance_plans:[{id:plan,organization_id:org,status:'ACTIVE',site_id:'site',asset_id:null,owner_id:actor,due_at:date,recurrence:{intervalDays:30}}],maintenance_work_occurrences:[{organization_id:org,maintenance_plan_id:plan,scheduled_for:date,work:{id:work,status:'IN_PROGRESS',due_at:date}}]};
 const db={rows,calls:[],queries:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},receipt:{work:{id:work},maintenancePlan:{id:plan},occurrence:{scheduled_for:date},created:true},from(table){const filters=[];let range=null;db.queries.push({table,filters});const data=()=>(rows[table]??[]).filter(row=>filters.every(([k,v])=>Array.isArray(v)?v.includes(row[k]):row[k]===v));return {select(){return this;},eq(k,v){filters.push([k,v]);return this;},in(k,v){filters.push([k,v]);return this;},is(){return this;},order(){return this;},range(from,to){range=[from,to];return this;},maybeSingle(){return Promise.resolve({data:data()[0]??null,error:table===db.failTable?{code:'FAILED'}:null});},then(resolve,reject){const rows=data(),out=range&&range[0]>0&&range[0]>=rows.length;return Promise.resolve({data:out?null:range?rows.slice(range[0],range[1]+1):rows,count:out?null:rows.length,error:table===db.failTable?{code:'FAILED'}:table==='maintenance_work_occurrences'&&range&&db.historyError?db.historyError:out?{code:'PGRST103'}:null}).then(resolve,reject);}};},rpc:async(name,args)=>{db.calls.push({name,args});return {data:db.receipt,error:db.error};}};return db;
}
function invoke(db,method,suffix='/generate-work',body={scheduledFor:date},query={}){const router=Router(),headers={authorization:'Bearer fixture','x-organization-id':org};router.use('/:planId',createMaintenanceWorkRouter(db,db));return new Promise((resolve,reject)=>{let status=200;router.handle({method,url:'/'+plan+suffix,headers,body,query,header:key=>headers[key.toLowerCase()]},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
test('occurrence identities retain microseconds and reject ambiguous or normalized calendar dates',()=>{
 assert.equal(maintenanceOccurrenceDate({scheduledFor:date}),date);assert.equal(maintenanceOccurrenceDate({scheduledFor:'2028-02-29T10:15:00Z'}),'2028-02-29T10:15:00Z');
 for(const value of ['2026-02-29T10:15:00Z','2026-02-31T10:15:00Z','2026-01-01','2026-01-01T10:15:00','2026-01-01T25:00:00Z','2026-01-01T10:15:00+14:30','2026-01-01T10:15:00.1234567Z','tomorrow'])assert.equal(maintenanceOccurrenceDate({scheduledFor:value}),null,value);
 for(const body of [{},{scheduledFor:date,actorId:actor},{scheduledFor:date,organizationId:org},{scheduledFor:new Date()},null,[]])assert.equal(maintenanceOccurrenceDate(body),null);
});
test('maintenance scheduling derives tenant and actor, preserves the requested timestamp and returns replay receipts',async()=>{
 const db=database();let r=await invoke(db,'POST');assert.equal(r.status,201);assert.equal(db.calls[0].name,'schedule_maintenance_occurrence');assert.equal(db.calls[0].args.p_actor_id,actor);assert.equal(db.calls[0].args.p_organization_id,org);assert.equal(db.calls[0].args.p_plan_id,plan);assert.equal(db.calls[0].args.p_scheduled_for,date);
 db.receipt.created=false;r=await invoke(db,'POST');assert.equal(r.status,200);assert.equal(r.data.work.id,work);
});
test('maintenance, site read, Work read and execution are checked independently',async()=>{
 for(const [db,status] of [[database([],true),403],[database(['site.read']),403],[database(['site.read','work.read']),403],[database(undefined,false),409]]){assert.equal((await invoke(db,'POST')).status,status);assert.equal(db.calls.length,0);}
 const readOnly=database(['site.read','work.read']);const history=await invoke(readOnly,'GET','/work-occurrences');assert.equal(history.status,200);assert.equal(history.data.canSchedule,false);assert.equal(history.data.setupRequired,'WORK_EXECUTION_REQUIRED');
});
test('history is tenant/plan scoped and reflects one-time, paused, assigned and misconfigured setup',async()=>{
 const db=database();let r=await invoke(db,'GET','/work-occurrences');assert.equal(r.status,200);assert.equal(r.data.occurrences[0].work.status,'IN_PROGRESS');assert.equal(r.data.canSchedule,true);assert.equal(r.data.currentOccurrence.work.id,work);
 for(const q of db.queries.filter(q=>['maintenance_plans','maintenance_work_occurrences'].includes(q.table)))assert.ok(q.filters.some(([key,value])=>key==='organization_id'&&value===org));
 assert.ok(db.queries.find(q=>q.table==='maintenance_work_occurrences').filters.some(([key,value])=>key==='maintenance_plan_id'&&value===plan));
 db.rows.maintenance_plans[0].recurrence={};assert.equal((await invoke(db,'GET','/work-occurrences')).data.canSchedule,true);
 db.rows.maintenance_plans[0].status='PAUSED';assert.equal((await invoke(db,'GET','/work-occurrences')).data.setupRequired,'PLAN_NOT_ACTIVE');
 db.rows.maintenance_plans[0].organization_id='foreign';assert.equal((await invoke(db,'POST')).status,404);
 const cannotAssign=database(['site.read','work.read','work.execute']);assert.equal((await invoke(cannotAssign,'GET','/work-occurrences')).data.setupRequired,'ASSIGN_PERMISSION_REQUIRED');
});
test('missing dates and forged identities never mutate; stale requests and failures preserve safe recovery',async()=>{
 for(const body of [{},{scheduledFor:date,actorId:actor},{scheduledFor:'2026-02-31T10:15:00Z'}]){const db=database();assert.equal((await invoke(db,'POST','/generate-work',body)).status,422);assert.equal(db.calls.length,0);}
 const db=database();db.error={message:'MAINTENANCE_PLAN_CHANGED'};let r=await invoke(db,'POST');assert.equal(r.status,409);assert.match(r.data.error,/planned date has changed/);
 db.error={message:'private database detail'};r=await invoke(db,'POST');assert.equal(r.status,500);assert.ok(!JSON.stringify(r).includes('private database'));assert.equal(r.data.code,'MAINTENANCE_WORK_CREATE_FAILED');
});

test('scheduling middleware does not intercept the native maintenance record collection',async()=>{
 const db=database(['site.read']),router=createCapabilityOperationsRouter(db,db),headers={authorization:'Bearer fixture','x-organization-id':org};
 const result=await new Promise((resolve,reject)=>{let status=200;router.handle({method:'GET',url:'/MAINTENANCE/records',headers,query:{},header:key=>headers[key.toLowerCase()]},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});
 assert.equal(result.status,200);assert.equal(result.data.records[0].id,plan);assert.equal(db.calls.length,0);
 assert.equal((await invoke(db,'GET','/work-occurrences')).status,403);
});

test('an out-of-range history page remains empty while exact current work and total stay available',async()=>{
 const db=database(),r=await invoke(db,'GET','/work-occurrences',undefined,{page:2});assert.equal(r.status,200);assert.deepEqual(r.data.occurrences,[]);assert.equal(r.data.total,1);assert.equal(r.data.currentOccurrence.work.id,work);
});

test('history failures other than a later out-of-range page remain failures',async()=>{
 for(const [page,code] of [[1,'PGRST103'],[2,'PGRST000']]){const db=database();db.historyError={code};const r=await invoke(db,'GET','/work-occurrences',undefined,{page});assert.equal(r.status,500);assert.equal(r.data.code,'MAINTENANCE_WORK_LOAD_FAILED');}
});

test('maintenance setup guidance identifies current source prerequisites without creating Work',async()=>{
 const cases=[['SITE_UNAVAILABLE',db=>{db.rows.sites[0].status='INACTIVE';}],['SITE_UNAVAILABLE',db=>{db.rows.sites[0].organization_id='foreign';}],['EQUIPMENT_CHANGED',db=>{db.rows.maintenance_plans[0].asset_id='equipment';}],['EQUIPMENT_CHANGED',db=>{db.rows.maintenance_plans[0].asset_id='equipment';db.rows.assets.push({id:'equipment',organization_id:org,site_id:'other',customer_id:null});}],['CUSTOMER_UNAVAILABLE',db=>{db.rows.sites[0].customer_id='customer';db.rows.customers.push({id:'customer',organization_id:org,status:'INACTIVE'});}],['OWNER_UNAVAILABLE',db=>{db.rows.actors.push({id:'former',status:'SUSPENDED'});db.rows.maintenance_plans[0].owner_id='former';}],['OWNER_UNAVAILABLE',db=>{db.rows.maintenance_plans[0].owner_id='former';db.rows.actors.push({id:'former',status:'ACTIVE'});}]];
 for(const [reason,change] of cases){const db=database();change(db);const r=await invoke(db,'GET','/work-occurrences');assert.equal(r.status,200,reason);assert.equal(r.data.canSchedule,false,reason);assert.equal(r.data.setupRequired,reason);assert.equal(db.calls.length,0);}
 const db=database();db.rows.maintenance_plans[0].owner_id=null;assert.equal((await invoke(db,'GET','/work-occurrences')).data.canSchedule,true);
});

test('setup lookup failure is not misrepresented as ready or as missing configuration',async()=>{const db=database();db.failTable='sites';assert.equal((await invoke(db,'GET','/work-occurrences')).status,500);assert.equal(db.calls.length,0);});
