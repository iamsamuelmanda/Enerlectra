import test from 'node:test';
import assert from 'node:assert/strict';
import {createResourcesRouter} from '../server/src/routes/resources.ts';
const org='123e4567-e89b-42d3-a456-426614174000',actor='123e4567-e89b-42d3-a456-426614174001';
function database(permissions=['customer.write']) {
 const rows={actors:[{id:actor,auth_user_id:'fixture-user',status:'ACTIVE'}],memberships:[{id:'membership',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'membership',role_id:'role',roles:{key:'OPERATOR'}}],role_permissions:permissions.map(key=>({role_id:'role',permissions:{key}}))};
 const db={writes:[],insertError:null,auth:{getUser:async()=>({data:{user:{id:'fixture-user'}},error:null})},from(table){
  const filters=[];let inserted=null;
  const data=()=>inserted?[inserted]:(rows[table]??[]).filter(r=>filters.every(([k,v])=>Array.isArray(v)?v.includes(r[k]):r[k]===v));
  const result=()=>({data:data(),error:null});
  const q={select(){return q;},eq(k,v){filters.push([k,v]);return q;},in(k,v){filters.push([k,v]);return q;},is(k,v){filters.push([k,v]);return q;},order(){return q;},limit(){return q;},
   insert(row){assert.equal(table,'customers');db.writes.push(row);inserted={id:'created-customer',...row};return q;},
   maybeSingle:async()=>({data:data()[0]??null,error:null}),single:async()=>({data:inserted,error:db.insertError}),then(resolve,reject){return Promise.resolve(result()).then(resolve,reject);}};return q;
 }};return db;
}
function create(db,body){const headers={authorization:'Bearer fixture','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;createResourcesRouter(db).handle({method:'POST',url:'/customers',headers,body,query:{},header:k=>headers[k.toLowerCase()]},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
for(const [name,input] of [
 ['overlong name',{name:'x'.repeat(201)}],['missing name',{name:' '}],['non-text name',{name:5}],
 ['invalid email',{name:'A',email:'broken@'}],['overlong email',{name:'A',email:'x'.repeat(310)+'@example.invalid'}],
 ['non-text phone',{name:'A',phone:1234567}],['phone without digits',{name:'A',phone:'-------'}],['short phone',{name:'A',phone:'123456'}],
 ['overlong reference',{name:'A',externalRef:'x'.repeat(201)}],
])test(`direct customer creation rejects ${name} before a database write`,async()=>{const db=database();const r=await create(db,input);assert.equal(r.status,400);assert.match(r.data.code,/^CUSTOMER_/);assert.equal(db.writes.length,0);});
test('direct customer creation uses the same normalized fields as intake and trusted organisation',async()=>{
 const db=database();const r=await create(db,{organizationId:'foreign',name:'  Café Partners  ',email:' SALES@EXAMPLE.INVALID ',phone:' +260 (970) 111-222 ',externalRef:' AC-1 ',customerGroups:[' Priority ','Priority'],metadata:{source:'manual'}});
 assert.equal(r.status,201);assert.deepEqual(db.writes[0],{organization_id:org,external_ref:'AC-1',name:'Café Partners',email:'sales@example.invalid',phone:'+260 (970) 111-222',status:'ACTIVE',metadata:{source:'manual',customerGroups:['Priority']}});
 assert.equal(r.data.organizationId,org);
});
test('customer creation still requires its current domain write permission',async()=>{const db=database([]);assert.equal((await create(db,{name:'Customer'})).status,403);assert.equal(db.writes.length,0);});
test('customer reference conflicts offer a recoverable response without exposing database details',async()=>{const db=database();db.insertError={code:'23505',message:'internal index and customer details'};const r=await create(db,{name:'Customer',externalRef:'EXISTING'});assert.equal(r.status,409);assert.equal(r.data.code,'CUSTOMER_REFERENCE_CONFLICT');assert.doesNotMatch(r.data.error,/internal index/);});
test('unexpected customer save failures do not expose internal exceptions',async()=>{const db=database();db.insertError=new Error('private database internals');const r=await create(db,{name:'Customer'});assert.equal(r.status,500);assert.equal(r.data.error,'Could not save this customer. Try again.');});
const batch='123e4567-e89b-82d3-a456-426614174009';
function importDatabase(earlier=[]) {
 const db=database(['customer.write','customer.read']),from=db.from;const seen=[];
 const tables={customers:[{id:'ours',organization_id:org,name:'Ada Solar',email:null,phone:'0977 1'},{id:'theirs',organization_id:'other-org',name:'Bola Energy',email:'private@example.invalid',phone:null}],
  customer_import_records:earlier.map(index=>({organization_id:org,batch_id:batch,row_key:batch+':'+index,created_at:'2026-12-18T09:00:00Z'}))};
 db.from=table=>{if(!tables[table])return from(table);const filters=[];const q={select(){return q;},eq(k,v){filters.push([k,v]);return q;},in(k,v){filters.push([k,v]);return q;},then(done,fail){seen.push([table,filters]);return Promise.resolve({data:tables[table].filter(r=>filters.every(([k,v])=>Array.isArray(v)?v.includes(r[k]):r[k]===v)),error:null}).then(done,fail);}};return q;};
 db.rpc=async(name,args)=>name==='preview_customer_import'?{data:{rows:args.p_rows.map(row=>({rowIndex:row.rowIndex,duplicate:null})),duplicateCount:0},error:null}:{data:[{result_status:'IMPORTED',customer_id:args.p_row_key,duplicate_customer_id:null}],error:null};
 db.seen=seen;return db;
}
function post(db,url,body){const headers={authorization:'Bearer fixture','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;createResourcesRouter(db).handle({method:'POST',url,headers,body,query:{},header:k=>headers[k.toLowerCase()]},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
test('import preview points out a customer with the same name, only from this business',async()=>{
 const r=await post(importDatabase(),'/customers/import/preview',{rows:[{name:'Ada Solar'},{name:'Bola Energy'},{name:'New One'}]});
 assert.equal(r.status,200);assert.deepEqual(r.data.rows.map(row=>row.nameMatch?.id??null),['ours',null,null]);assert.ok(r.data.rows.every(row=>row.duplicate===null),'a name alone is not treated as the same customer');
});
test('repeating an import says which rows were saved earlier',async()=>{
 const rows=[{name:'One'},{name:'Two'}];
 const first=await post(importDatabase(),'/customers/import',{batchId:batch,rows});assert.deepEqual([first.data.imported,first.data.savedEarlier,first.data.checkedEarlier,first.data.earlierRunAt],[2,0,0,null]);
 const part=await post(importDatabase([0]),'/customers/import',{batchId:batch,rows});assert.deepEqual([part.data.imported,part.data.savedEarlier],[2,1]);
 const again=await post(importDatabase([0,1]),'/customers/import',{batchId:batch,rows});assert.deepEqual([again.data.savedEarlier,again.data.checkedEarlier,again.data.earlierRunAt],[2,2,'2026-12-18T09:00:00Z']);
 assert.deepEqual(again.data.results,first.data.results,'a repeat returns the same saved rows');
});
