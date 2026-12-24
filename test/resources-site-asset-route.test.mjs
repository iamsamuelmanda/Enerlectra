import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import test from 'node:test';
import { createResourcesRouter } from '../server/src/routes/resources.ts';

const ids={user:'c33a6234-4f27-4ff4-a3cd-75f6be460904',actor:'617adf84-3912-4e6c-8739-72654b524e12',organization:'6c0543a9-8ec4-49e5-890b-3c437ec90bba',membership:'0e5c8429-8234-4194-9d8c-c742220492a3',role:'105dc825-a962-46e4-97ce-52e12ecac4a3',site:'807ba5e1-4928-40fb-9a1b-b3e854f34d4f',asset:'0c6d48d9-cae2-461f-88fa-c26bef66b755',customer:'adf81208-5e7f-4453-85a2-8d31a67f24a3'};

class Query {
  constructor(db,table,data){this.db=db;this.table=table;this.data=data;this.filters=[];this.patch=null;this.db.queries.push(this);}
  select(){return this;}
  eq(key,value){this.filters.push([key,value]);return this;}
  in(){return this;}
  is(){return this;}
  update(value){this.patch=value;this.db.updates.push({table:this.table,patch:value,filters:this.filters});return this;}
  insert(value){this.db.audit.push(value);return this;}
  maybeSingle(){
    if(this.table==='assets'&&this.patch===null){this.db.assetReads++;return Promise.resolve({data:this.db.currentAsset,error:null});}
    if(this.patch){
      const result={...this.data,...this.patch};
      if(this.table==='assets')this.db.updatedAsset=result;
      if(this.table==='sites')this.db.updatedSite=result;
      return Promise.resolve({data:result,error:null});
    }
    return Promise.resolve({data:this.data,error:null});
  }
  order(){return this;}
  limit(){return this;}
  then(resolve,reject){const rows=this.db.historyRows[this.table]??this.data;return Promise.resolve({data:rows,error:this.db.historyErrors?.[this.table]??null}).then(resolve,reject);}
}

function database({permissions=['site.write','asset.write'],capabilities=[]}={}){
  const db={queries:[],updates:[],audit:[],assetReads:0,updatedAsset:null,updatedSite:null,historyRows:{},currentAsset:{id:ids.asset,organization_id:ids.organization,site_id:null,customer_id:null,asset_type:'Vehicle',manufacturer:null,model:null,serial_number:'OLD-1',status:'ACTIVE',installed_at:null,metadata:{},created_at:'2026-01-01T00:00:00.000Z',updated_at:'2026-01-01T00:00:00.000Z'}};
  const contextRows={
    actors:{id:ids.actor,auth_user_id:ids.user,status:'ACTIVE'},
    memberships:[{id:ids.membership,organization_id:ids.organization,role_id:ids.role,status:'ACTIVE'}],
    organizations:{id:ids.organization,status:'ACTIVE'},
    membership_roles:[{role_id:ids.role,roles:{key:'OWNER'}}],
    role_permissions:permissions.map(key=>({permissions:{key}})),
    operating_model_profiles:null,organization_capabilities:capabilities.map(capability_key=>({capability_key,status:'ENABLED'})),organization_policies:[],
    customers:{id:ids.customer},sites:{id:ids.site,customer_id:ids.customer},
  };
  db.auth={getUser:async()=>({data:{user:{id:ids.user}},error:null})};
  db.from=(table)=>{
    if(table==='assets')return new Query(db,table,db.currentAsset);
    if(table==='sites')return new Query(db,table,{id:ids.site,organization_id:ids.organization,customer_id:ids.customer,name:'Warehouse',address:'Town',latitude:null,longitude:null,status:'ACTIVE',metadata:{}});
    return new Query(db,table,contextRows[table]??[]);
  };
  return db;
}

async function withServer(db,run){
  const app=express();app.use(express.json());app.use('/api/resources',createResourcesRouter(db));
  const server=app.listen(0);await once(server,'listening');
  try{return await run('http://127.0.0.1:'+server.address().port+'/api/resources');}
  finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
}

const headers={'authorization':'Bearer session-token','x-organization-id':ids.organization,'content-type':'application/json'};

test('site and equipment details can be updated with permission, tenant scoping and audit records',async()=>{
  const db=database();
  await withServer(db,async(base)=>{
    const site=await fetch(base+'/sites/'+ids.site,{method:'PATCH',headers,body:JSON.stringify({name:'Main office',status:'INACTIVE'})});
    assert.equal(site.status,200);assert.equal((await site.json()).site.name,'Main office');
    const asset=await fetch(base+'/assets/'+ids.asset,{method:'PATCH',headers,body:JSON.stringify({serialNumber:'NEW-22',status:'FAULTED'})});
    assert.equal(asset.status,200);const result=await asset.json();assert.equal(result.asset.serial_number,'NEW-22');assert.equal(result.asset.status,'FAULTED');
  });
  assert.equal(db.updates.length,2);
  assert.deepEqual(db.updates.map(item=>item.filters.find(([key])=>key==='organization_id')?.[1]),[ids.organization,ids.organization]);
  assert.equal(db.updatedSite.name,'Main office');
  assert.equal(db.updatedAsset.serial_number,'NEW-22');
  assert.deepEqual(db.audit.map(item=>item.action),['SITE_UPDATED','ASSET_UPDATED']);
});

test('asset updates reject site and customer mismatches and members without write access',async()=>{
  const db=database();
  await withServer(db,async(base)=>{
    const response=await fetch(base+'/assets/'+ids.asset,{method:'PATCH',headers,body:JSON.stringify({customerId:'1a8a629c-0827-4bf0-9533-8c0c5030c87a',siteId:ids.site})});
    assert.equal(response.status,409);assert.equal((await response.json()).code,'ASSET_SITE_CUSTOMER_MISMATCH');
  });
  assert.equal(db.updates.length,0);
  const noWrite=database({permissions:['site.read','asset.read']});
  await withServer(noWrite,async(base)=>{
    const response=await fetch(base+'/assets/'+ids.asset,{method:'PATCH',headers,body:JSON.stringify({status:'INACTIVE'})});
    assert.equal(response.status,403);assert.equal((await response.json()).permission,'asset.write');
  });
  assert.equal(noWrite.updates.length,0);
});

test('site and equipment activity history is tenant scoped and only returns enabled, permitted records',async()=>{
  const db=database({permissions:['site.read','asset.read','work.read'],capabilities:['MAINTENANCE']});
  db.historyRows.maintenance_plans=[{id:'plan-1',title:'Quarterly service',status:'SCHEDULED',created_at:'2026-02-01T00:00:00.000Z',due_at:'2026-03-01T00:00:00.000Z'}];
  db.historyRows.work_items=[{id:'work-1',title:'Inspect location',status:'OPEN',created_at:'2026-02-02T00:00:00.000Z',due_at:null}];
  await withServer(db,async(base)=>{
    const site=await fetch(base+'/operations-history?siteId='+ids.site,{headers});
    assert.equal(site.status,200);
    const payload=await site.json();
    assert.deepEqual(payload.history.map(item=>item.id),['work-1','plan-1']);
    assert.equal(payload.organizationId,ids.organization);
    assert.equal(payload.history[1].dueAt,'2026-03-01T00:00:00.000Z');
    assert.equal((await fetch(base+'/operations-history?siteId='+ids.site+'&assetId='+ids.asset,{headers})).status,400);
  });
  const noRead=database({permissions:[]});
  await withServer(noRead,async(base)=>{
    const response=await fetch(base+'/operations-history?assetId='+ids.asset,{headers});
    assert.equal(response.status,403);
  });
});


test('customer overview reads native history from enabled domains with tenant and customer filters',async()=>{
  const db=database({permissions:['customer.read','site.read'],capabilities:['CUSTOMER_SUPPORT','WARRANTY','INSTALLATION','CONTRACT_MANAGEMENT']});
  db.historyRows.sites=[];
  db.historyRows.customer_support_cases=[{id:'support-1',title:'Resolved equipment issue',status:'CLOSED',created_at:'2026-02-01T00:00:00Z',updated_at:'2026-02-03T00:00:00Z'}];
  db.historyRows.contracts=[{id:'agreement-1',title:'Service agreement',status:'ACTIVE',created_at:'2026-02-02T00:00:00Z'}];
  await withServer(db,async(base)=>{
    const response=await fetch(base+'/customers/'+ids.customer+'/overview',{headers});
    assert.equal(response.status,200);const body=await response.json();
    assert.deepEqual(body.operations.map(item=>[item.id,item.source,item.status]),[
      ['support-1','CUSTOMER_SUPPORT','CLOSED'],['agreement-1','CONTRACT_MANAGEMENT','ACTIVE']]);
    assert.equal(body.operations[0].occurredAt,'2026-02-03T00:00:00Z');
  });
  const native=db.queries.filter(query=>['customer_support_cases','warranty_claims','installation_orders','contracts'].includes(query.table));
  assert.equal(native.length,4);
  for(const query of native){assert.ok(query.filters.some(([key,value])=>key==='organization_id'&&value===ids.organization));assert.ok(query.filters.some(([key,value])=>key==='customer_id'&&value===ids.customer));}
  assert.equal(db.updates.length,0);
});

test('customer history excludes unpermitted and disabled domains and rejects foreign customers',async()=>{
  const db=database({permissions:['customer.read'],capabilities:['INSTALLATION']});
  await withServer(db,async(base)=>{
    const response=await fetch(base+'/customers/'+ids.customer+'/overview',{headers});
    assert.equal(response.status,200);assert.deepEqual((await response.json()).operations,[]);
  });
  assert.equal(db.queries.some(query=>['installation_orders','customer_support_cases','contracts'].includes(query.table)),false);
  const foreign=database({permissions:['customer.read'],capabilities:['CUSTOMER_SUPPORT']});
  const from=foreign.from;foreign.from=table=>{const query=from(table);if(table==='customers')query.data=null;return query;};
  await withServer(foreign,async(base)=>{assert.equal((await fetch(base+'/customers/'+ids.customer+'/overview',{headers})).status,404);});
  assert.equal(foreign.queries.some(query=>query.table==='customer_support_cases'),false);
});


test('customer overview handles simultaneous source failures as one recoverable response',async()=>{
  const db=database({permissions:['customer.read','site.read'],capabilities:['CUSTOMER_SUPPORT']});
  db.historyErrors={sites:{message:'Site source temporarily unavailable'},customer_support_cases:{message:'Support source temporarily unavailable'}};
  await withServer(db,async(base)=>{
    const response=await fetch(base+'/customers/'+ids.customer+'/overview',{headers});
    assert.equal(response.status,500);assert.equal((await response.json()).error,'Failed to load customer overview');
  });
});


test('equipment history includes only authorised commissioning handovers for that equipment',async()=>{
  const db=database({permissions:['asset.read','site.read'],capabilities:['COMMISSIONING']});
  db.historyRows.asset_commissioning_records=[{commissioning_run_id:'run-accepted',recorded_at:'2026-12-02T09:00:00Z',commissioning_runs:{title:'Accepted installation checks',status:'ACCEPTED',due_at:null}}];
  await withServer(db,async(base)=>{
    const response=await fetch(base+'/operations-history?assetId='+ids.asset,{headers});
    assert.equal(response.status,200);const body=await response.json();
    assert.deepEqual(body.history.map(item=>[item.id,item.source,item.status]),[['run-accepted','COMMISSIONING','ACCEPTED']]);
  });
  const query=db.queries.find(item=>item.table==='asset_commissioning_records');
  assert.ok(query.filters.some(([key,value])=>key==='organization_id'&&value===ids.organization));
  assert.ok(query.filters.some(([key,value])=>key==='asset_id'&&value===ids.asset));
  const restricted=database({permissions:['asset.read'],capabilities:['COMMISSIONING']});
  await withServer(restricted,async(base)=>{const response=await fetch(base+'/operations-history?assetId='+ids.asset,{headers});assert.deepEqual((await response.json()).history,[]);});
  assert.equal(restricted.queries.some(item=>item.table==='asset_commissioning_records'),false);
});


test('equipment history identifies a withdrawn acceptance link and its correction time',async()=>{
  const db=database({permissions:['asset.read','site.read'],capabilities:['COMMISSIONING']});
  db.historyRows.asset_commissioning_records=[{commissioning_run_id:'run-accepted',recorded_at:'2026-12-01T09:00:00Z',commissioning_runs:{title:'Accepted checks',status:'ACCEPTED',due_at:null},corrections:[{action:'WITHDRAW',revision:1,recorded_at:'2026-12-02T10:00:00Z'}]}];
  await withServer(db,async(base)=>{const response=await fetch(base+'/operations-history?assetId='+ids.asset,{headers});assert.equal(response.status,200);const row=(await response.json()).history[0];assert.equal(row.status,'LINK_WITHDRAWN');assert.equal(row.occurredAt,'2026-12-02T10:00:00Z');});
});


test('site map pin accepts a coordinate pair without overwriting site details',async()=>{
  const db=database();
  const pair={latitude:-15.4167,longitude:28.2833};
  await withServer(db,async(base)=>{
    const path=base+'/sites/'+ids.site+'/location';
    const saved=await fetch(path,{method:'PUT',headers,body:JSON.stringify(pair)});
    assert.equal(saved.status,200);
    const result=await saved.json();
    assert.equal(result.organizationId,ids.organization);
    assert.equal(result.site.latitude,pair.latitude);
    assert.equal(result.site.longitude,pair.longitude);
    assert.equal(result.site.name,'Warehouse');
    const invalid=await fetch(path,{method:'PUT',headers,body:JSON.stringify({latitude:pair.latitude})});
    assert.equal(invalid.status,400);
  });
  assert.equal(db.updates.length,1);
  assert.deepEqual(db.updates[0].patch,pair);
  assert.ok(db.updates[0].filters.some(([k,v])=>k==='organization_id'&&v===ids.organization));
});
