// Run the workspace-search contract from the existing resource-search CI entry.
import './workspace-record-search.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createResourcesRouter} from '../server/src/routes/resources.ts';
import {resourceSearchOptions,resourceSearchFilter} from '../server/src/services/resourceSearch.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',site='00000000-0000-4000-8000-000000000003';
function database(permissions=['site.read','asset.read','customer.read']){
 const rows={actors:[{id:actor,auth_user_id:'u',status:'ACTIVE'}],memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'OPERATOR'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:[],organization_policies:[],operating_model_profiles:[],customers:Array.from({length:125},(_,i)=>({id:'customer-'+i,organization_id:org,name:'Customer '+i})),sites:Array.from({length:125},(_,i)=>({id:'location-'+i,organization_id:org,name:'Location '+i})),assets:Array.from({length:125},(_,i)=>({id:'equipment-'+i,organization_id:org,site_id:site,asset_type:'Equipment '+i}))};
 rows.sites.push({id:'foreign',organization_id:'foreign',name:'Foreign customer location'});
 const db={rows,queries:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},from(table){const filters=[];let head=false,range=null,limit=null;const record={table,filters};db.queries.push(record);const data=()=>(rows[table]??[]).filter(row=>filters.every(([key,v])=>Array.isArray(v)?v.includes(row[key]):row[key]===v));const result=()=>{const all=data(),out=range&&range[0]>0&&range[0]>=all.length;return {data:head?null:out?null:range?all.slice(range[0],range[1]+1):limit?all.slice(0,limit):all,error:table===db.failTable?{code:'UNAVAILABLE'}:!head&&out?{code:'PGRST103'}:null,count:out&&!head?null:all.length};};return {select(columns,options){head=options?.head;record.head=head;return this;},eq(k,v){filters.push([k,v]);return this;},in(k,v){filters.push([k,v]);return this;},is(k,v){filters.push([k,v]);return this;},or(filter){record.or=filter;return this;},order(){return this;},range(from,to){range=[from,to];record.range=range;return this;},limit(n){limit=n;record.limit=n;return this;},maybeSingle(){const r=result();return Promise.resolve({...r,data:r.data?.[0]??null});},then(resolve,reject){return Promise.resolve(result()).then(resolve,reject);}};}};return db;
}
function read(db,path,query={}){const headers={authorization:'Bearer fixture','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;createResourcesRouter(db).handle({method:'GET',url:path,headers,query,header:key=>headers[key.toLowerCase()]},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
test('resource search validates bounded pagination and current location filters',()=>{
 assert.equal(resourceSearchOptions({}).paged,false);assert.equal(resourceSearchOptions({search:' North  warehouse '}).search,'North warehouse');
 for(const query of [{page:'0'},{page:'1.5'},{page:'100001'},{pageSize:'101'},{page:['2']},{search:['bad']},{search:'x'.repeat(121)},{siteId:'foreign query'}])assert.equal(resourceSearchOptions(query),null);
 assert.equal(resourceSearchOptions({siteId:site}).siteId,site);
});
test('quoted search values preserve punctuation as data in the filter grammar',()=>{
 const input='ACME, (West) "Team" \\ 50%_';const filter=resourceSearchFilter(['name','address'],input);
 assert.equal(filter,'name.ilike.'+JSON.stringify('%ACME, (West) "Team" \\\\ 50\\%\\_%')+',address.ilike.'+JSON.stringify('%ACME, (West) "Team" \\\\ 50\\%\\_%'));
});
test('location and equipment lookup reaches records beyond the initial hundred within the tenant',async()=>{
 for(const table of ['sites','assets']){const db=database(),r=await read(db,'/'+table,{page:'6',pageSize:'20'});assert.equal(r.status,200);assert.equal(r.data[table].length,20);assert.equal(r.data[table][0].id,table==='sites'?'location-100':'equipment-100');assert.equal(r.data.total,125);assert.equal(r.data.totalPages,7);const q=db.queries.find(q=>q.table===table);assert.ok(q.filters.some(([key,value])=>key==='organization_id'&&value===org));assert.deepEqual(q.range,[100,119]);}
});
test('existing unpaged callers retain their bounded response; new lookup supports safe search and site scoping',async()=>{
 const db=database();let r=await read(db,'/sites');assert.equal(r.status,200);assert.equal(r.data.sites.length,100);assert.equal(r.data.total,undefined);
 r=await read(db,'/sites',{search:'ACME, (West)',page:'1',pageSize:'20'});assert.equal(r.status,200);assert.equal(db.queries.filter(q=>q.table==='sites').at(-1).or,'name.ilike."%ACME, (West)%",address.ilike."%ACME, (West)%"');
 r=await read(db,'/assets',{siteId:site,search:'C21'});assert.equal(r.status,200);const q=db.queries.filter(q=>q.table==='assets').at(-1);assert.ok(q.filters.some(([key,value])=>key==='site_id'&&value===site));assert.ok(q.or.includes('serial_number.ilike.'));
 assert.equal((await read(db,'/sites',{siteId:site})).status,400);
});
test('lookup denies missing resource access and malformed pages without reading resource tables',async()=>{
 for(const table of ['sites','assets']){const db=database([]);assert.equal((await read(db,'/'+table,{page:'1'})).status,403);assert.ok(!db.queries.some(q=>q.table===table));const invalid=database();assert.equal((await read(invalid,'/'+table,{page:'NaN'})).status,400);assert.ok(!invalid.queries.some(q=>q.table===table));}
});
test('later empty pages preserve accurate totals, while provider failures remain errors',async()=>{
 for(const table of ['sites','assets']){const db=database(),r=await read(db,'/'+table,{page:'8',pageSize:'20'});assert.equal(r.status,200);assert.deepEqual(r.data[table],[]);assert.equal(r.data.total,125);assert.ok(db.queries.find(q=>q.table===table&&q.head));db.failTable=table;assert.equal((await read(db,'/'+table,{page:'1'})).status,500);}
});

test('customer search uses the same quoted grammar and recovers an empty later page',async()=>{const db=database();let r=await read(db,'/customers',{search:'ACME, (West)',page:'6',pageSize:'20'});assert.equal(r.status,200);assert.equal(r.data.customers[0].id,'customer-100');assert.equal(r.data.total,125);assert.ok(db.queries.find(q=>q.table==='customers').or.includes('name.ilike.\"%ACME, (West)%\"'));r=await read(db,'/customers',{page:'8',pageSize:'20'});assert.equal(r.status,200);assert.deepEqual(r.data.customers,[]);assert.equal(r.data.total,125);});

test('exact selected-record resolution remains scoped and validates its identity',async()=>{
 for(const table of ['customers','sites','assets']){const db=database();db.rows[table][124].id=site;let r=await read(db,'/'+table,{recordId:site,pageSize:'1'});assert.equal(r.status,200);assert.equal(r.data[table].length,1);assert.equal(r.data[table][0].id,site);assert.ok(db.queries.find(q=>q.table===table).filters.some(([key,value])=>key==='organization_id'&&value===org));db.rows[table][124].organization_id='foreign';r=await read(db,'/'+table,{recordId:site,pageSize:'1'});assert.equal(r.status,200);assert.deepEqual(r.data[table],[]);assert.equal((await read(db,'/'+table,{recordId:'forged'})).status,400);}
});
