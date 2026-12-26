import assert from 'node:assert/strict';
import test from 'node:test';
import { createCapabilityOperationsRouter } from '../server/src/routes/capabilityOperations.ts';

const ids={user:'c33a6234-4f27-4ff4-a3cd-75f6be460904',actor:'617adf84-3912-4e6c-8739-72654b524e12',organization:'6c0543a9-8ec4-49e5-890b-3c437ec90bba',otherOrganization:'7c0543a9-8ec4-49e5-890b-3c437ec90bba',membership:'0e5c8429-8234-4194-9d8c-c742220492a3',role:'105dc825-a962-46e4-97ce-52e12ecac4a3',site:'807ba5e1-4928-40fb-9a1b-b3e854f34d4f',asset:'0c6d48d9-cae2-461f-88fa-c26bef66b755',customer:'1c6d48d9-cae2-461f-88fa-c26bef66b755',alert:'2c6d48d9-cae2-461f-88fa-c26bef66b755'};

class Query {
  constructor(db,table){this.db=db;this.table=table;this.filters=[];this.mode='select';this.payload=null;}
  select(){return this;} order(){return this;} limit(){return this;}
  eq(k,v){this.filters.push(r=>r?.[k]===v);return this;}
  in(k,v){this.filters.push(r=>v.includes(r?.[k]));return this;}
  lte(k,v){this.filters.push(r=>r?.[k]<=v);return this;}
  gte(k,v){this.filters.push(r=>r?.[k]>=v);return this;}
  is(k,v){this.filters.push(r=>r?.[k]===v);return this;}
  insert(row){this.mode='insert';this.payload=row;return this;}
  update(patch){this.mode='update';this.payload=patch;return this;}
  run(){
    const rows=(this.db.tables[this.table]??=[]);
    if(this.mode==='insert'){const row={id:crypto.randomUUID(),status:'OPEN',created_at:new Date().toISOString(),updated_at:'u1',...this.payload};rows.push(row);this.db.inserts.push([this.table,row]);return [row];}
    const hit=rows.filter(r=>this.filters.every(f=>f(r)));
    if(this.mode==='update'){for(const r of hit)Object.assign(r,this.payload,{updated_at:'u2'});this.db.updates.push([this.table,this.payload,hit.length]);}
    return hit;
  }
  single(){const rows=this.run();return Promise.resolve({data:rows[0]??null,error:rows[0]?null:{message:'none'}});}
  maybeSingle(){return Promise.resolve({data:this.run()[0]??null,error:null});}
  then(a,b){return Promise.resolve({data:this.run(),error:null}).then(a,b);}
}

function databases({permissions=['work.execute','situation.read','customer.read','asset.read','site.read'],capabilities=['MONITORING','CUSTOMER_SUPPORT','WARRANTY']}={}){
  const authDb={tables:{
    actors:[{id:ids.actor,auth_user_id:ids.user,status:'ACTIVE'}],
    memberships:[{id:ids.membership,actor_id:ids.actor,organization_id:ids.organization,role_id:ids.role,status:'ACTIVE'}],
    organizations:[{id:ids.organization,status:'ACTIVE'}],
    membership_roles:[{membership_id:ids.membership,role_id:ids.role,roles:{key:'OWNER'}}],
    role_permissions:permissions.map(key=>({role_id:ids.role,permissions:{key}})),
    operating_model_profiles:[],organization_policies:[],
    organization_capabilities:capabilities.map(capability_key=>({organization_id:ids.organization,capability_key,status:'ENABLED',configuration:{}})),
  },inserts:[],updates:[],auth:{getUser:async()=>({data:{user:{id:ids.user}},error:null})},from(t){return new Query(this,t);}};
  const serviceDb={inserts:[],updates:[],tables:{
    assets:[{id:ids.asset,organization_id:ids.organization,site_id:ids.site,customer_id:ids.customer,manufacturer:'Deye',model:'SUN-5K',serial_number:'D-1'}],
    monitoring_alerts:[{id:ids.alert,organization_id:ids.organization,asset_id:ids.asset,site_id:ids.site,title:'Inverter offline',severity:'HIGH',status:'OPEN',observed_at:'2026-12-24T10:00:00Z',details:{},evidence_class:'VERIFIED_TELEMETRY',updated_at:'u1',owner_id:null}],
    customer_support_cases:[],warranty_claims:[],
    asset_warranty_coverages:[{organization_id:ids.organization,asset_id:ids.asset,policy_reference:'DY-5Y',starts_on:'2026-01-10',ends_on:'2031-01-10',status:'ACTIVE'}],
  },from(t){return new Query(this,t);}};
  return {authDb,serviceDb};
}

const headers={authorization:'Bearer valid-token','x-organization-id':ids.organization,'content-type':'application/json'};
async function call(dbs,path,body={}){
  const router=createCapabilityOperationsRouter(dbs.authDb,dbs.serviceDb);
  const layer=router.stack.find(item=>item.route?.path===path&&item.route.methods.post);
  assert.ok(layer,'route '+path);
  const req={headers,body,query:{},params:{id:ids.alert},header(name){return headers[name.toLowerCase()]??headers[name];}};
  const response={statusCode:200,status(code){this.statusCode=code;return this;},json(payload){this.body=payload;return this;}};
  await layer.route.stack[0].handle(req,response,()=>{});
  return response;
}

test('a fault opens one customer case for its equipment, filled from the equipment record, and links back',async()=>{
  const dbs=databases();
  const first=await call(dbs,'/monitoring/records/:id/case');
  assert.equal(first.statusCode,201);
  const created=first.body.case;
  assert.equal(created.customer_id,ids.customer);assert.equal(created.asset_id,ids.asset);assert.equal(created.site_id,ids.site);
  assert.equal(created.priority,'HIGH');assert.equal(created.details.monitoringAlertId,ids.alert);
  assert.equal(dbs.serviceDb.tables.monitoring_alerts[0].details.caseId,created.id);
  const again=await call(dbs,'/monitoring/records/:id/case');
  assert.equal(again.statusCode,200);assert.equal(again.body.duplicate,true);assert.equal(again.body.case.id,created.id);
  assert.equal(dbs.serviceDb.tables.customer_support_cases.length,1);
});

test('a fault reuses a case already open for the same equipment instead of opening another',async()=>{
  const dbs=databases();
  dbs.serviceDb.tables.customer_support_cases.push({id:'open-case',organization_id:ids.organization,asset_id:ids.asset,status:'IN_PROGRESS'});
  const response=await call(dbs,'/monitoring/records/:id/case');
  assert.equal(response.body.duplicate,true);assert.equal(response.body.case.id,'open-case');
  assert.equal(dbs.serviceDb.tables.customer_support_cases.length,1);
});

test('fault actions stay inside the workspace and need case and warranty access',async()=>{
  const dbs=databases();
  dbs.serviceDb.tables.monitoring_alerts[0].organization_id=ids.otherOrganization;
  assert.equal((await call(dbs,'/monitoring/records/:id/case')).statusCode,404);
  const noCases=databases({capabilities:['MONITORING','WARRANTY']});
  assert.equal((await call(noCases,'/monitoring/records/:id/case')).statusCode,409);
  const readOnly=databases({permissions:['situation.read','customer.read','asset.read']});
  assert.equal((await call(readOnly,'/monitoring/records/:id/warranty-claim')).statusCode,403);
  assert.equal(readOnly.serviceDb.inserts.length,0);
});

test('a warranty claim is raised only when coverage includes the day of the fault',async()=>{
  const dbs=databases();
  const raised=await call(dbs,'/monitoring/records/:id/warranty-claim');
  assert.equal(raised.statusCode,201);
  assert.equal(raised.body.claim.details.policyReference,'DY-5Y');assert.equal(raised.body.claim.details.serialNumber,'D-1');
  const expired=databases();
  expired.serviceDb.tables.asset_warranty_coverages[0].ends_on='2026-06-01';
  const refused=await call(expired,'/monitoring/records/:id/warranty-claim');
  assert.equal(refused.statusCode,409);assert.equal(refused.body.code,'WARRANTY_NOT_COVERED');
  assert.equal(expired.serviceDb.tables.warranty_claims.length,0);
});

test('recording the fix saves the outcome and cost, and "warranty paid" needs a warranty decision',async()=>{
  const dbs=databases();
  const body={outcome:'Replaced the DC isolator',evidence:[{type:'FIX_EVIDENCE',reference:'Visit report 14'}],cost:{amount:850,currency:'ZMW',borneBy:'WARRANTY'}};
  const refused=await call(dbs,'/monitoring/records/:id/resolution',body);
  assert.equal(refused.statusCode,409);assert.equal(refused.body.code,'WARRANTY_DECISION_REQUIRED');
  dbs.serviceDb.tables.warranty_claims.push({id:'w1',organization_id:ids.organization,asset_id:ids.asset,status:'APPROVED'});
  const saved=await call(dbs,'/monitoring/records/:id/resolution',body);
  assert.equal(saved.statusCode,200);
  const alert=dbs.serviceDb.tables.monitoring_alerts[0];
  assert.equal(alert.status,'RESOLVED');assert.equal(alert.resolution_cost,850);assert.equal(alert.cost_borne_by,'WARRANTY');assert.equal(alert.resolution_currency,'ZMW');
  assert.equal((await call(dbs,'/monitoring/records/:id/resolution',body)).body.code,'EQUIPMENT_FAULT_CLOSED');
  const bad=await call(databases(),'/monitoring/records/:id/resolution',{...body,cost:{amount:-1,currency:'ZMW',borneBy:'CUSTOMER'}});
  assert.equal(bad.body.code,'EQUIPMENT_RESOLUTION_COST_INVALID');
});

test('malformed repair cost fields are rejected without updating the fault, while no cost stays unknown',async()=>{
  const dbs=databases();
  const body={outcome:'Checked equipment',evidence:[{type:'FIX_EVIDENCE',reference:'Visit report 15'}]};
  for(const cost of [[],{amount:'5',currency:'ZMW',borneBy:'CUSTOMER'},{amount:5,currency:['ZMW'],borneBy:'CUSTOMER'},{amount:5,currency:'ZMW',borneBy:['CUSTOMER']}]){
    const result=await call(dbs,'/monitoring/records/:id/resolution',{...body,cost});
    assert.equal(result.statusCode,422);assert.equal(result.body.code,'EQUIPMENT_RESOLUTION_COST_INVALID');
  }
  assert.equal(dbs.serviceDb.updates.length,0);
  const result=await call(dbs,'/monitoring/records/:id/resolution',body);
  assert.equal(result.statusCode,200);
  assert.equal(result.body.record.resolution_cost,null);
  assert.equal(result.body.record.cost_borne_by,null);
});
