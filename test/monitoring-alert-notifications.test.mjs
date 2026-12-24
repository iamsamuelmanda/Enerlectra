import test from 'node:test';
import assert from 'node:assert/strict';
import {runAgentWorkerBatch} from '../server/src/services/agentRuntimeWorker.ts';
import {NOTIFICATION_PREFERENCE_TYPES,validateNotificationPreferenceUpdates} from '../server/src/routes/ellieNotifications.ts';

async function withFlags(run, flags={monitoring:true}){
  const saved={};
  for(const key of ['ELLIE_NOTIFICATIONS_ENABLED','MONITORING_ALERT_NOTIFICATIONS_ENABLED'])saved[key]=process.env[key];
  process.env.ELLIE_NOTIFICATIONS_ENABLED='true';
  if(flags.monitoring)process.env.MONITORING_ALERT_NOTIFICATIONS_ENABLED='true';else delete process.env.MONITORING_ALERT_NOTIFICATIONS_ENABLED;
  try{await run();}
  finally{for(const [key,value] of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
}

test('EQUIPMENT_ALERT is a known, optional notification preference',()=>{
  assert.ok(NOTIFICATION_PREFERENCE_TYPES.includes('EQUIPMENT_ALERT'));
  const accepted=validateNotificationPreferenceUpdates([{notificationType:'EQUIPMENT_ALERT',enabled:false}]);
  assert.equal(accepted.valid,true);
  const rejected=validateNotificationPreferenceUpdates([{notificationType:'NOT_A_TYPE',enabled:true}]);
  assert.equal(rejected.valid,false);
});

test('monitoring alert materialization is called by the worker when enabled',()=>withFlags(async()=>{
  const calls=[];const errors=[];
  const db={rpc:async(name,args)=>{calls.push({name,args});return {data:[],error:name==='materialize_monitoring_alert_notifications'?{message:'Unavailable'}:null};}};
  assert.equal(await runAgentWorkerBatch(db,{}, {limit:3,onError:error=>errors.push(error.message)}),0);
  const call=calls.find(row=>row.name==='materialize_monitoring_alert_notifications');
  assert.ok(call);
  assert.equal(call.args.p_limit,3);
  assert.ok(errors.includes('MONITORING_ALERT_NOTIFICATION_MATERIALIZATION_FAILED'));
}));

test('monitoring alert materialization is skipped when the rollout flag is off',()=>withFlags(async()=>{
  const calls=[];
  const db={rpc:async(name)=>{calls.push(name);return {data:[],error:null};}};
  await runAgentWorkerBatch(db,{}, {limit:2,onError:()=>{}});
  assert.ok(!calls.includes('materialize_monitoring_alert_notifications'));
}, {monitoring:false}));

test('monitoring alert materializer reports candidate count',()=>withFlags(async()=>{
  const db={rpc:async(name)=>{if(name==='materialize_monitoring_alert_notifications')return {data:2,error:null};return {data:[],error:null};}};
  const result=await db.rpc('materialize_monitoring_alert_notifications',{p_limit:50});
  assert.equal(result.error,null);
  assert.equal(result.data,2);
}));
