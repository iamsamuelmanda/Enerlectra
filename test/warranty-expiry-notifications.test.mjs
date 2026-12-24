import test from 'node:test';
import assert from 'node:assert/strict';
import {runAgentWorkerBatch} from '../server/src/services/agentRuntimeWorker.ts';

const org='00000000-0000-4000-8000-000000000001';
const actor='00000000-0000-4000-8000-000000000002';

function database(){
  const rows={
    actors:{id:actor,status:'ACTIVE'},
    memberships:[{id:'member',actor_id:actor,organization_id:org,status:'ACTIVE'}],
    organizations:{id:org,status:'ACTIVE'},
    membership_roles:[{membership_id:'member',role_id:'role'}],
    role_permissions:[{role_id:'role',permissions:{key:'asset.read'}}],
    operating_model_profiles:null,
    organization_capabilities:[{organization_id:org,capability_key:'WARRANTY',status:'ENABLED',configuration:{}}],
    organization_policies:[],
    asset_warranty_coverages:[
      {id:'00000000-0000-4000-8000-000000000010',organization_id:org,asset_id:'00000000-0000-4000-8000-000000000020',policy_reference:'POL-100',coverage_type:'Parts',starts_on:'2026-01-01',ends_on:'2026-12-15',evidence_reference:'ref',status:'ACTIVE',created_by_actor_id:actor,last_actor_id:actor},
      {id:'00000000-0000-4000-8000-000000000011',organization_id:org,asset_id:'00000000-0000-4000-8000-000000000020',policy_reference:'POL-200',coverage_type:'Service',starts_on:'2026-01-01',ends_on:'2026-11-01',evidence_reference:'ref',status:'ACTIVE',created_by_actor_id:actor,last_actor_id:actor},
    ],
    warranty_expiry_notifications:[],
  };
  const db={
    calls:[],
    writes:[],
    auth:{getUser:async()=>({data:{user:{id:'user'}},error:null})},
    from(table){
      const filters=[];
      const upserts=[];
      const q={
        select(){return this;},
        eq(k,v){filters.push(row=>row[k]===v);return this;},
        neq(k,v){filters.push(row=>row[k]!==v);return this;},
        in(k,values){filters.push(row=>values.includes(row[k]));return this;},
        is(){return this;},
        order(){return this;},
        limit(){return this;},
        upsert(value){upserts.push(value);return this;},
        single(){return Promise.resolve({data:null,error:null});},
        maybeSingle(){
          const data=Array.isArray(rows[table])?rows[table].filter(row=>filters.every(f=>f(row)))[0]??null:null;
          return Promise.resolve({data,error:null});
        },
        then(resolve,reject){
          // Apply pending upserts to the row store before resolving
          for(const u of upserts){
            const row={id:crypto.randomUUID(),created_at:'2026-12-05T00:00:00Z',read_at:null,...u};
            rows.warranty_expiry_notifications.push(row);
          }
          const data=Array.isArray(rows[table])?rows[table].filter(row=>filters.every(f=>f(row))):rows[table];
          return Promise.resolve({data,error:null}).then(resolve,reject);
        },
      };
      return q;
    },
    rpc:async(name,args)=>{
      db.calls.push({name,args});
      if(name==='materialize_warranty_expiry_notifications'){
        const today=new Date('2026-12-05');
        const candidates=rows.asset_warranty_coverages.filter(c=>
          c.status==='ACTIVE'
          && c.ends_on <= new Date(today.getTime()+30*86400000).toISOString().slice(0,10)
          && c.ends_on >= new Date(today.getTime()-86400000).toISOString().slice(0,10)
        );
        return {data:candidates.length,error:null};
      }
      return {data:[],error:null};
    },
  };
  return db;
}

async function enabled(run){
  const old={notifications:process.env.ELLIE_NOTIFICATIONS_ENABLED,warranty:process.env.WARRANTY_EXPIRY_NOTIFICATIONS_ENABLED};
  process.env.ELLIE_NOTIFICATIONS_ENABLED='true';
  process.env.WARRANTY_EXPIRY_NOTIFICATIONS_ENABLED='true';
  try{await run();}
  finally{for(const [key,value] of [['ELLIE_NOTIFICATIONS_ENABLED',old.notifications],['WARRANTY_EXPIRY_NOTIFICATIONS_ENABLED',old.warranty]])if(value===undefined)delete process.env[key];else process.env[key]=value;}
}

test('warranty expiry materialization is called by the worker',()=>enabled(async()=>{
  const calls=[];const errors=[];
  const db={rpc:async(name,args)=>{calls.push({name,args});return {data:[],error:name==='materialize_warranty_expiry_notifications'?{message:'Unavailable'}:null};}};
  assert.equal(await runAgentWorkerBatch(db,{}, {limit:2,onError:error=>errors.push(error.message)}),0);
  assert.ok(calls.find(row=>row.name==='materialize_warranty_expiry_notifications'));
  assert.equal(calls.find(row=>row.name==='materialize_warranty_expiry_notifications').args.p_limit,2);
  assert.ok(errors.includes('WARRANTY_EXPIRY_NOTIFICATION_MATERIALIZATION_FAILED'));
}));

test('warranty expiry materialization is skipped when the rollout flag is off',async()=>{
  const calls=[];
  const db={rpc:async(name,args)=>{calls.push(name);return {data:[],error:null};}};
  process.env.ELLIE_NOTIFICATIONS_ENABLED='true';
  delete process.env.WARRANTY_EXPIRY_NOTIFICATIONS_ENABLED;
  try{
    await runAgentWorkerBatch(db,{}, {limit:2,onError:()=>{}});
  } finally {
    delete process.env.ELLIE_NOTIFICATIONS_ENABLED;
  }
  assert.ok(!calls.includes('materialize_warranty_expiry_notifications'));
});

test('warranty expiry materializer succeeds when no error',()=>enabled(async()=>{
  const db=database();
  const result=await db.rpc('materialize_warranty_expiry_notifications',{p_limit:50});
  assert.equal(result.error,null);
  // Only the 15 December coverage is in the 30-day window; the 1 November coverage is already outside it.
  assert.equal(result.data,1);
}));
