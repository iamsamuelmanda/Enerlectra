import test from 'node:test';
import assert from 'node:assert/strict';
import {createOperationsRouter} from '../server/src/routes/operations.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',work='00000000-0000-4000-8000-000000000003';
function database(permissions=['work.read','site.read','asset.read']){
 const rows={actors:[{id:actor,auth_user_id:'u',status:'ACTIVE'}],memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'OPERATOR'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:[],organization_policies:[],operating_model_profiles:[],work_items:[{id:work,organization_id:org,title:'Inspect equipment',status:'ASSIGNED',site_id:'site',asset_id:'asset',customer_id:null,situation_id:null}],sites:[{id:'site',organization_id:org,name:'North workshop',address:'21 Market Road',status:'ACTIVE'}],assets:[{id:'asset',organization_id:org,asset_type:'COMPRESSOR',manufacturer:'Maker',model:'C21',serial_number:'Unit-42',status:'ACTIVE'}]};
 const db={rows,queries:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},from(table){const filters=[];let head=false;db.queries.push({table,filters});const result=()=>{const data=(rows[table]??[]).filter(row=>filters.every(([kind,key,value])=>kind==='in'?value.includes(row[key]):kind==='lt'?row[key]<value:kind==='is'?(row[key]??null)===value:row[key]===value));return {data:head?null:data,error:table===db.failTable?{code:'FAILED'}:null,count:data.length};};return {select(_columns,options){head=options?.head;return this;},eq(k,v){filters.push(['eq',k,v]);return this;},in(k,v){filters.push(['in',k,v]);return this;},is(k,v){filters.push(['is',k,v]);return this;},lt(k,v){filters.push(['lt',k,v]);return this;},order(){return this;},limit(){return this;},maybeSingle(){const r=result();return Promise.resolve({...r,data:r.data?.[0]??null});},then(resolve,reject){return Promise.resolve(result()).then(resolve,reject);}};}};return db;
}
function read(db,recordId=work,route='/work'){const headers={authorization:'Bearer fixture','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;createOperationsRouter(db).handle({method:'GET',url:route,headers,query:{recordId},header:key=>headers[key.toLowerCase()]},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
test('Work resolves readable location and equipment through current scoped resource records',async()=>{
 const db=database(),r=await read(db);assert.equal(r.status,200);assert.equal(r.data.work[0].site.name,'North workshop');assert.equal(r.data.work[0].site.address,'21 Market Road');assert.equal(r.data.work[0].asset.serial_number,'Unit-42');
 for(const table of ['sites','assets']){const query=db.queries.find(q=>q.table===table);assert.ok(query.filters.some(([kind,key,value])=>kind==='eq'&&key==='organization_id'&&value===org));assert.ok(query.filters.some(([kind,key])=>kind==='in'&&key==='id'));}
 db.rows.sites[0].address='Updated access address';assert.equal((await read(db)).data.work[0].site.address,'Updated access address');
});
test('Work does not query or expose location or equipment details without their read permission',async()=>{
 for(const [permissions,hidden] of [[['work.read'],['sites','assets']],[['work.read','site.read'],['assets']],[['work.read','asset.read'],['sites']]]){const db=database(permissions),r=await read(db);assert.equal(r.status,200);for(const table of hidden){assert.ok(!db.queries.some(q=>q.table===table));assert.equal(r.data.work[0][table==='sites'?'site':'asset'],null);}}
 const denied=database([]);assert.equal((await read(denied)).status,403);assert.ok(!denied.queries.some(q=>q.table==='work_items'));
});
test('missing and cross-tenant context stays absent; lookup failure is not a successful empty result',async()=>{
 const db=database();db.rows.sites[0].organization_id='foreign';db.rows.assets=[];const r=await read(db);assert.equal(r.status,200);assert.equal(r.data.work[0].site,null);assert.equal(r.data.work[0].asset,null);
 db.failTable='sites';assert.equal((await read(db)).status,500);
 db.failTable=null;db.rows.work_items[0].organization_id='foreign';assert.deepEqual((await read(db)).data.work,[]);
});

test('operations queue does not read or return recommendation evidence without recommendation.read',async()=>{
 for(const allowed of [false,true]){
  const permissions=['work.read','situation.read',...(allowed?['recommendation.read']:[])],db=database(permissions);
  const situationId='00000000-0000-4000-8000-000000000004';
  db.rows.situations=[{organization_id:org,id:situationId,status:'OPEN'}];
  db.rows.recommendations=[
   {organization_id:'foreign',situation_id:situationId,summary:'Foreign'},
   {organization_id:org,situation_id:situationId,summary:'Scoped next step'},
  ];
  const result=await read(db,situationId,'/queue');
  assert.equal(result.status,200);
  assert.equal(result.data.situations.length,1);
  assert.deepEqual(result.data.situations[0].recommendations.map(row=>row.summary),allowed?['Scoped next step']:[]);
  assert.equal(db.queries.some(query=>query.table==='recommendations'),allowed);
 }
});
