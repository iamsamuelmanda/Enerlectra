import test from 'node:test';
import assert from 'node:assert/strict';
import {runAgentWorkerBatch} from '../server/src/services/agentRuntimeWorker.ts';
import {NOTIFICATION_PREFERENCE_TYPES,validateNotificationPreferenceUpdates,canReadCollectionOverdue} from '../server/src/routes/ellieNotifications.ts';

async function withFlags(run, enabled=true){
  const saved={};
  for(const key of ['ELLIE_NOTIFICATIONS_ENABLED','COLLECTIONS_OVERDUE_NOTIFICATIONS_ENABLED'])saved[key]=process.env[key];
  process.env.ELLIE_NOTIFICATIONS_ENABLED='true';
  if(enabled)process.env.COLLECTIONS_OVERDUE_NOTIFICATIONS_ENABLED='true';else delete process.env.COLLECTIONS_OVERDUE_NOTIFICATIONS_ENABLED;
  try{await run();}
  finally{for(const [key,value] of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
}

test('COLLECTIONS_OVERDUE is a known, optional notification preference',()=>{
  assert.ok(NOTIFICATION_PREFERENCE_TYPES.includes('COLLECTIONS_OVERDUE'));
  assert.equal(validateNotificationPreferenceUpdates([{notificationType:'COLLECTIONS_OVERDUE',enabled:false}]).valid,true);
});

test('overdue reminders require the rollout flag, payments.manage and the Collections capability',()=>withFlags(async()=>{
  const context={permissions:['payments.manage'],operatingContext:{capabilities:['COLLECTIONS']}};
  assert.equal(canReadCollectionOverdue(context),true);
  assert.equal(canReadCollectionOverdue({permissions:['customer.read'],operatingContext:{capabilities:['COLLECTIONS']}}),false);
  assert.equal(canReadCollectionOverdue({permissions:['payments.manage'],operatingContext:{capabilities:[]}}),false);
  process.env.COLLECTIONS_OVERDUE_NOTIFICATIONS_ENABLED='false';
  assert.equal(canReadCollectionOverdue(context),false);
}));

test('collection overdue materialization is called by the worker when enabled',()=>withFlags(async()=>{
  const calls=[];const errors=[];
  const db={rpc:async(name,args)=>{calls.push({name,args});return {data:[],error:name==='materialize_collection_overdue_notifications'?{message:'Unavailable'}:null};}};
  assert.equal(await runAgentWorkerBatch(db,{}, {limit:4,onError:error=>errors.push(error.message)}),0);
  const call=calls.find(row=>row.name==='materialize_collection_overdue_notifications');
  assert.ok(call);
  assert.equal(call.args.p_limit,4);
  assert.ok(errors.includes('COLLECTIONS_OVERDUE_NOTIFICATION_MATERIALIZATION_FAILED'));
}));

test('collection overdue materialization is skipped when the rollout flag is off',()=>withFlags(async()=>{
  const calls=[];
  const db={rpc:async(name)=>{calls.push(name);return {data:[],error:null};}};
  await runAgentWorkerBatch(db,{}, {limit:2,onError:()=>{}});
  assert.ok(!calls.includes('materialize_collection_overdue_notifications'));
}, false));

test('overdue reminders use outstanding at generation and hide old gross-balance notices',async()=>{
 const {readFile}=await import('node:fs/promises');
 const sql=await readFile(new URL('../supabase/v2/migrations/226_collection_overdue_remaining_amount.sql',import.meta.url),'utf8');
 const route=await readFile(new URL('../server/src/routes/ellieNotifications.ts',import.meta.url),'utf8');
 assert.match(sql,/pg_catalog\.to_char\(o\.amount_due-o\.amount_allocated/);
 assert.match(sql,/o\.organization_id=c\.organization_id and o\.id=c\.obligation_id/);
 assert.match(sql,/o\.amount_due>o\.amount_allocated/);
 assert.match(route,/overdueNotice\(item\.title,item\.body\)/);
 const {overdueNotice}=await import('../server/src/services/plainNotice.ts');
 assert.equal(overdueNotice('Payment obligation is 3 days overdue','Amount due: 500.00 ZMW').body,'Open it to see what is still owed.');
});
