import assert from 'node:assert/strict';
import test from 'node:test';
import { createCapabilityOperationsRouter } from '../server/src/routes/capabilityOperations.ts';

const ids={user:'c33a6234-4f27-4ff4-a3cd-75f6be460904',actor:'617adf84-3912-4e6c-8739-72654b524e12',organization:'6c0543a9-8ec4-49e5-890b-3c437ec90bba',membership:'0e5c8429-8234-4194-9d8c-c742220492a3',role:'105dc825-a962-46e4-97ce-52e12ecac4a3',site:'807ba5e1-4928-40fb-9a1b-b3e854f34d4f',otherSite:'907ba5e1-4928-40fb-9a1b-b3e854f34d4f',asset:'0c6d48d9-cae2-461f-88fa-c26bef66b755'};

class Query {
  constructor(db,table){this.db=db;this.table=table;this.filters=[];this.inserted=null;}
  select(){return this;}
  eq(key,value){this.filters.push(row=>row?.[key]===value);return this;}
  in(key,values){this.filters.push(row=>values.includes(row?.[key]));return this;}
  is(key,value){this.filters.push(row=>row?.[key]===value);return this;}
  upsert(row){this.inserted=row;this.db.upserts.push(row);return this;}
  rows(){const source=this.inserted?[this.inserted]:this.db.tables[this.table]??[];const rows=Array.isArray(source)?source:[source];return rows.filter(row=>this.filters.every(filter=>filter(row)));}
  maybeSingle(){return Promise.resolve({data:this.rows()[0]??null,error:null});}
  then(resolve,reject){return Promise.resolve({data:this.rows(),error:null}).then(resolve,reject);}
}

function databases(){
  const common={
    actors:[{id:ids.actor,auth_user_id:ids.user,status:'ACTIVE'}],
    memberships:[{id:ids.membership,actor_id:ids.actor,organization_id:ids.organization,role_id:ids.role,status:'ACTIVE'}],
    organizations:[{id:ids.organization,status:'ACTIVE'}],
    membership_roles:[{membership_id:ids.membership,role_id:ids.role,roles:{key:'OWNER'}}],
    role_permissions:[{role_id:ids.role,permissions:{key:'work.execute'}},{role_id:ids.role,permissions:{key:'situation.read'}},{role_id:ids.role,permissions:{key:'site.read'}},{role_id:ids.role,permissions:{key:'asset.read'}}],
    operating_model_profiles:[],organization_capabilities:[{organization_id:ids.organization,capability_key:'MONITORING',status:'ENABLED',configuration:{}}],organization_policies:[],
  };
  const authDb={tables:common,auth:{getUser:async()=>({data:{user:{id:ids.user}},error:null})},from(table){return new Query(this,table);}};
  const serviceDb={upserts:[],tables:{sites:[{id:ids.site,organization_id:ids.organization,customer_id:null}],assets:[{id:ids.asset,organization_id:ids.organization,site_id:ids.site,customer_id:null}]},from(table){return new Query(this,table);}};
  return {authDb,serviceDb};
}

const headers={authorization:'Bearer valid-token','x-organization-id':ids.organization,'content-type':'application/json'};
const event={sourceKey:'manual-import',sourceEventId:'evt-1',alertCode:'TEMP_HIGH',title:'Temperature above limit',severity:'HIGH',observedAt:'2026-11-29T08:00:00Z',siteId:ids.site,assetId:ids.asset};

async function postMonitoring(authDb,serviceDb,body){
  const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const layer=router.stack.find(item=>item.route?.path==='/monitoring/events'&&item.route.methods.post);
  const req={headers,body,query:{},params:{},header(name){return headers[name.toLowerCase()]??headers[name];}};
  const response={statusCode:200,status(code){this.statusCode=code;return this;},json(payload){this.body=payload;return this;}};
  await layer.route.stack[0].handle(req,response,()=>{});
  return response;
}

test('monitoring event ingestion validates tenant ownership and linked site equipment before saving',async()=>{
  const {authDb,serviceDb}=databases();
  let response=await postMonitoring(authDb,serviceDb,{...event,siteId:ids.otherSite});
  assert.equal(response.statusCode,422);assert.equal(response.body.code,'CAPABILITY_REFERENCE_NOT_FOUND');
  assert.equal(serviceDb.upserts.length,0);
  serviceDb.tables.assets[0].site_id=ids.otherSite;
  response=await postMonitoring(authDb,serviceDb,event);
  assert.equal(response.statusCode,422);assert.equal(response.body.code,'CAPABILITY_REFERENCE_MISMATCH');
  assert.equal(serviceDb.upserts.length,0);
});

test('monitoring event ingestion saves a tenant linked alert with actor attribution',async()=>{
  const {authDb,serviceDb}=databases();
  const response=await postMonitoring(authDb,serviceDb,event);
  assert.equal(response.statusCode,201);
  const {alert}=response.body;
  assert.equal(alert.organization_id,ids.organization);assert.equal(alert.created_by,ids.actor);assert.equal(alert.site_id,ids.site);assert.equal(alert.asset_id,ids.asset);
  assert.equal(serviceDb.upserts.length,1);
});
