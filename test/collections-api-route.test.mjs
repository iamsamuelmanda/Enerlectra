import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import test from 'node:test';
import {validateNewCollectionObligation} from '../server/src/services/collectionsDomain.ts';
import { createCollectionsRouter } from '../server/src/routes/collections.ts';

const ids={user:'c33a6234-4f27-4ff4-a3cd-75f6be460904',actor:'617adf84-3912-4e6c-8739-72654b524e12',organization:'6c0543a9-8ec4-49e5-890b-3c437ec90bba',membership:'0e5c8429-8234-4194-9d8c-c742220492a3',role:'105dc825-a962-46e4-97ce-52e12ecac4a3',attempt:'dfd02ab5-f9ef-4eba-81a3-4f3d9f188333'};

class Query {
  constructor(data,calls=[]){this.data=data;this.calls=calls;}
  select(){return this;}
  insert(value){this.calls.push({insert:value});this.data={id:'reminder-1',...value,status:'SCHEDULED'};return this;}
  update(value){this.calls.push({update:value});this.data={id:'reminder-1',...value};return this;}
  order(){return this;}
  limit(){return this;}
  single(){return Promise.resolve({data:this.data,error:null});}
  eq(){return this;}
  in(){return this;}
  is(){return this;}
  maybeSingle(){return Promise.resolve({data:this.data,error:null});}
  then(resolve,reject){return Promise.resolve({data:this.data,error:null}).then(resolve,reject);}
}

function authDatabase({permissions=['organization.manage']}={}){
  const rows={
    actors:{id:ids.actor,auth_user_id:ids.user,status:'ACTIVE'},
    memberships:[{id:ids.membership,organization_id:ids.organization,role_id:ids.role,status:'ACTIVE'}],
    organizations:{id:ids.organization,status:'ACTIVE'},
    membership_roles:[{role_id:ids.role,roles:{key:'OWNER'}}],
    role_permissions:permissions.map(key=>({permissions:{key}})),
    operating_model_profiles:null,
    organization_capabilities:[{capability_key:'COLLECTIONS',status:'ENABLED',configuration:{}}],
    organization_policies:[],
  };
  return {auth:{getUser:async()=>({data:{user:{id:ids.user}},error:null})},from:(table)=>new Query(rows[table]??[])};
}

function serviceDatabase(channel='CASH'){
  const calls=[];
  return {
    calls,
    from:(table)=>new Query(table==='collection_attempts'?{id:ids.attempt,channel,status:'CREATED',currency:'ZMW'}:[]),
    rpc:async(name,args)=>{calls.push({name,args});return {data:{allocationId:'allocation-1',idempotent:false,amountAllocated:25.5,outstanding:74.5,status:'PARTIALLY_PAID'},error:null};},
  };
}

async function withServer(authDb,serviceDb,run){
  const app=express();app.use(express.json());app.use('/api/collections',createCollectionsRouter(authDb,serviceDb));
  const server=app.listen(0);await once(server,'listening');
  try{return await run('http://127.0.0.1:'+server.address().port+'/api/collections');}
  finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
}

const body={attemptId:ids.attempt,paymentReference:'RCPT-1042',amount:25.5,currency:'ZMW',confirmedAt:'2026-11-28T10:00:00.000Z'};

test('confirmed manual payment follows tenant authorization into the atomic allocation RPC',async()=>{
  const serviceDb=serviceDatabase();
  await withServer(authDatabase(),serviceDb,async(base)=>{
    const response=await fetch(base+'/obligations/99d076f6-f424-497f-8877-f29c9c5133af/confirm-payment',{method:'POST',headers:{authorization:'Bearer session-token','x-organization-id':ids.organization,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,200);
    assert.equal((await response.json()).allocation.status,'PARTIALLY_PAID');
  });
  assert.equal(serviceDb.calls.length,1);
  assert.equal(serviceDb.calls[0].name,'allocate_collection_payment');
  assert.equal(serviceDb.calls[0].args.p_organization_id,ids.organization);
  assert.equal(serviceDb.calls[0].args.p_actor_id,ids.actor);
  assert.equal(serviceDb.calls[0].args.p_payment_reference,'RCPT-1042');
  assert.equal(serviceDb.calls[0].args.p_provider,null);
});

test('provider collection attempts cannot be manually confirmed and finance authority is enforced',async()=>{
  const providerDb=serviceDatabase('MOBILE_MONEY');
  await withServer(authDatabase(),providerDb,async(base)=>{
    const response=await fetch(base+'/obligations/99d076f6-f424-497f-8877-f29c9c5133af/confirm-payment',{method:'POST',headers:{authorization:'Bearer session-token','x-organization-id':ids.organization,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,409);
    assert.equal((await response.json()).code,'COLLECTION_PROVIDER_CONFIRMATION_REQUIRED');
  });
  assert.equal(providerDb.calls.length,0);
  const noAuthorityDb=serviceDatabase();
  await withServer(authDatabase({permissions:['customer.read']}),noAuthorityDb,async(base)=>{
    const response=await fetch(base+'/obligations/99d076f6-f424-497f-8877-f29c9c5133af/confirm-payment',{method:'POST',headers:{authorization:'Bearer session-token','x-organization-id':ids.organization,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,403);
    assert.equal((await response.json()).code,'MISSING_FINANCIAL_AUTHORITY');
  });
  assert.equal(noAuthorityDb.calls.length,0);
});

test('payment reminders are scheduled for the tenant and resolved with evidence',async()=>{
  const writes=[];
  const serviceDb={
    from(table){
      const query=new Query(table==='collection_obligations'?{id:'obligation-1',status:'OPEN'}:[],writes);
      return query;
    },
    rpc:async()=>({data:null,error:null}),
  };
  const headers={authorization:'Bearer session-token','x-organization-id':ids.organization,'content-type':'application/json'};
  await withServer(authDatabase(),serviceDb,async(base)=>{
    const scheduled=await fetch(base+'/obligations/obligation-1/reminders',{method:'POST',headers,body:JSON.stringify({reminderAt:new Date(Date.now()+3600000).toISOString(),note:'Call customer about the unpaid balance'})});
    assert.equal(scheduled.status,201);
    const resolved=await fetch(base+'/obligations/obligation-1/reminders/reminder-1',{method:'PATCH',headers,body:JSON.stringify({status:'COMPLETED',resolutionNote:'Follow-up call completed',evidenceReference:'call-log-42'})});
    assert.equal(resolved.status,200);
  });
  assert.equal(writes[0].insert.organization_id,ids.organization);
  assert.equal(writes[0].insert.created_by_actor_id,ids.actor);
  assert.equal(writes[1].update.status,'COMPLETED');
  assert.equal(writes[1].update.evidence_reference,'call-log-42');
});

test('remaining decimal balance reaches collection persistence and larger requests stop before it',async()=>{
 const calls=[];
 const obligation={id:'99d076f6-f424-497f-8877-f29c9c5133af',organization_id:ids.organization,customer_id:ids.user,amount_due:'0.30',amount_allocated:'0.01',currency:'ZMW',status:'PARTIALLY_PAID'};
 const db={from:()=>new Query(obligation),rpc:async(name,args)=>{calls.push({name,args});return {data:{id:ids.attempt,status:'CREATED'},error:null};}};
 await withServer(authDatabase(),db,async(base)=>{
  const post=amountRequested=>fetch(base+'/obligations/'+obligation.id+'/attempts',{method:'POST',headers:{authorization:'Bearer session-token','x-organization-id':ids.organization,'content-type':'application/json'},body:JSON.stringify({amountRequested,currency:'ZMW',channel:'CASH',idempotencyKey:'small-balance'})});
  assert.equal((await post(0.29)).status,201);
  assert.equal(calls.length,1);assert.equal(calls[0].args.p_amount_requested,0.29);
  assert.equal((await post(0.30)).status,400);
  assert.equal(calls.length,1);
 });
});

test('receipt amounts match obligation precision without floating-point cent rejection',async()=>{
 const serviceDb=serviceDatabase();
 await withServer(authDatabase(),serviceDb,async(base)=>{
  const post=amount=>fetch(base+'/obligations/99d076f6-f424-497f-8877-f29c9c5133af/confirm-payment',{method:'POST',headers:{authorization:'Bearer session-token','x-organization-id':ids.organization,'content-type':'application/json'},body:JSON.stringify({...body,amount})});
  for(const amount of [1234567.89,0.29]){
   assert.equal(validateNewCollectionObligation({customerId:ids.user,description:'Agreed payment',amountDue:amount,currency:'ZMW'}).amountDue,amount);
   const response=await post(amount);assert.equal(response.status,200,JSON.stringify(await response.json()));
   assert.equal(serviceDb.calls.at(-1).args.p_amount,amount,'receipt amount must reach allocation unchanged');
  }
  const accepted=serviceDb.calls.length;
  for(const amount of [1.001,1234567.891,1e12,0,-1,null,'25.50']){
   const response=await post(amount);assert.equal(response.status,422);assert.equal((await response.json()).code,'COLLECTION_PAYMENT_INVALID');
  }
  assert.equal(serviceDb.calls.length,accepted,'invalid amounts must never reach allocation');
 });
});
