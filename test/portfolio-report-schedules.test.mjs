import test from 'node:test';
import assert from 'node:assert/strict';
import {runAgentWorkerBatch} from '../server/src/services/agentRuntimeWorker.ts';
import {runDuePortfolioReportSchedules} from '../server/src/services/portfolioReportScheduler.ts';
import {createEllieNotificationsRouter,NOTIFICATION_PREFERENCE_TYPES,validateNotificationPreferenceUpdates} from '../server/src/routes/ellieNotifications.ts';

const org='00000000-0000-4000-8000-000000000001';
const actor='00000000-0000-4000-8000-000000000002';
const reportId='00000000-0000-4000-8000-000000000010';
const scheduleId='00000000-0000-4000-8000-000000000020';

async function withFlags(run, enabled=true){
  const saved={};
  for(const key of ['ELLIE_NOTIFICATIONS_ENABLED','PORTFOLIO_SCHEDULED_DELIVERY_ENABLED'])saved[key]=process.env[key];
  process.env.ELLIE_NOTIFICATIONS_ENABLED='true';
  if(enabled)process.env.PORTFOLIO_SCHEDULED_DELIVERY_ENABLED='true';else delete process.env.PORTFOLIO_SCHEDULED_DELIVERY_ENABLED;
  try{await run();}
  finally{for(const [key,value] of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;}
}

function schedulerDb(overrides={}){
  const state={
    due:[{id:scheduleId,organization_id:org,report_id:reportId,interval_seconds:3600,next_run_at:'2026-12-05T10:00:00.000Z'}],
    recipients:[{recipient_actor_id:actor,permission_key:'work.read'},{recipient_actor_id:actor,permission_key:'site.read'}],
    report:{id:reportId,title:'Weekly ops',status:'ACTIVE',metrics:['open_work','open_monitoring_alerts'],dimensions:[],filters:{}},
    capabilities:[{capability_key:'PORTFOLIO_REPORTING',status:'ENABLED'},{capability_key:'MONITORING',status:'ENABLED'}],
    workCount:3,alertCount:1,
    deliveries:[],completed:[],tablesRead:[],
    ...overrides,
  };
  const db={
    state,
    rpc:async(name,args)=>{
      if(name==='due_portfolio_report_schedules')return {data:state.due,error:null};
      if(name==='portfolio_report_recipients')return {data:state.recipients,error:null};
      if(name==='complete_portfolio_report_occurrence'){
        state.completed.push(args);
        state.deliveries.push(...args.p_deliveries);
        return {data:true,error:null};
      }
      return {data:null,error:null};
    },
    from(table){
      state.tablesRead.push(table);
      const filters=[];
      const q={
        select(){return this;},
        eq(k,v){filters.push(row=>row[k]===v);return this;},
        in(k,values){filters.push(row=>values.includes(row[k]));return this;},
        gte(){return this;},lt(){return this;},order(){return this;},limit(){return this;},
        maybeSingle(){
          if(table==='portfolio_report_definitions')return Promise.resolve({data:state.report,error:null});
          return Promise.resolve({data:null,error:null});
        },
        single(){return Promise.resolve({data:state.report,error:null});},
        then(resolve,reject){
          if(table==='organization_capabilities')return Promise.resolve({data:state.capabilities,error:null}).then(resolve,reject);
          if(table==='work_items')return Promise.resolve({data:null,error:null,count:state.workCount}).then(resolve,reject);
          if(table==='monitoring_alerts')return Promise.resolve({data:null,error:null,count:state.alertCount}).then(resolve,reject);
          return Promise.resolve({data:[],error:null}).then(resolve,reject);
        },
      };
      return q;
    },
  };
  return db;
}

test('PORTFOLIO_REPORT_DELIVERED is a known, optional notification preference',()=>{
  assert.ok(NOTIFICATION_PREFERENCE_TYPES.includes('PORTFOLIO_REPORT_DELIVERED'));
  assert.equal(validateNotificationPreferenceUpdates([{notificationType:'PORTFOLIO_REPORT_DELIVERED',enabled:false}]).valid,true);
});

test('worker runs due portfolio report schedules when enabled',()=>withFlags(async()=>{
  const calls=[];
  const db={rpc:async(name,args)=>{calls.push(name);return {data:[],error:null};}};
  await runAgentWorkerBatch(db,{}, {limit:5,onError:()=>{}});
  assert.ok(calls.includes('due_portfolio_report_schedules'));
}));

test('worker skips portfolio report schedules when the rollout flag is off',()=>withFlags(async()=>{
  const calls=[];
  const db={rpc:async(name)=>{calls.push(name);return {data:[],error:null};}};
  await runAgentWorkerBatch(db,{}, {limit:5,onError:()=>{}});
  assert.ok(!calls.includes('due_portfolio_report_schedules'));
}, false));

test('a due schedule reminds eligible staff without claiming to have run the report',async()=>{
  const db=schedulerDb();
  const processed=await runDuePortfolioReportSchedules(db,{limit:5,now:new Date('2026-12-05T11:00:00.000Z')});
  assert.equal(processed,1);
  assert.equal(db.state.deliveries.length,1);
  const delivery=db.state.deliveries[0];
  assert.equal(delivery.recipient_actor_id,actor);
  assert.equal(delivery.title,'Portfolio report due');
  assert.match(delivery.body,/to run the saved report/);
  assert.doesNotMatch(delivery.body,/report ready|view the result/i);
  assert.ok(!db.state.tablesRead.includes('work_items'));
  assert.ok(!db.state.tablesRead.includes('monitoring_alerts'));
  assert.match(delivery.body,/current access/);
  assert.doesNotMatch(JSON.stringify(delivery),/Weekly ops|Open work|Open monitoring alerts/);
  assert.equal(db.state.completed.length,1);
  assert.equal(db.state.completed[0].p_schedule_id,scheduleId);
  assert.equal(db.state.completed[0].p_expected_next_run_at,'2026-12-05T10:00:00.000Z');
  assert.equal(db.state.completed[0].p_deliveries.length,1);
});

test('paused report skips delivery but still advances the schedule',async()=>{
  const db=schedulerDb({report:{id:reportId,title:'Weekly ops',status:'PAUSED',metrics:['open_work'],dimensions:[],filters:{}}});
  const processed=await runDuePortfolioReportSchedules(db,{limit:5,now:new Date('2026-12-05T11:00:00.000Z')});
  assert.equal(processed,1);
  assert.equal(db.state.deliveries.length,0);
  assert.equal(db.state.completed.length,1);
});

test('schedule with no eligible recipients advances without delivering',async()=>{
  const db=schedulerDb({recipients:[]});
  const processed=await runDuePortfolioReportSchedules(db,{limit:5,now:new Date('2026-12-05T11:00:00.000Z')});
  assert.equal(processed,1);
  assert.equal(db.state.deliveries.length,0);
  assert.equal(db.state.completed.length,1);
});

test('a mixed-access team gets reminders only for individually eligible staff',async()=>{
  const other='00000000-0000-4000-8000-000000000003';
  const db=schedulerDb({
    report:{id:reportId,status:'ACTIVE',metrics:['customers'],dimensions:[]},
    capabilities:[{capability_key:'PORTFOLIO_REPORTING',status:'ENABLED'},{capability_key:'CUSTOMER_MANAGEMENT',status:'ENABLED'}],
    recipients:[{recipient_actor_id:actor,permission_key:'work.read'},{recipient_actor_id:actor,permission_key:'customer.read'},
      {recipient_actor_id:other,permission_key:'work.read'}],
  });
  assert.equal(await runDuePortfolioReportSchedules(db),1);
  assert.deepEqual(db.state.deliveries.map(delivery=>delivery.recipient_actor_id),[actor]);
  assert.equal(db.state.completed.length,1);
});

test('due-schedule lookup failure is reported through onError',async()=>{
  const errors=[];
  const db={rpc:async()=>({data:null,error:{message:'boom'}})};
  await assert.rejects(runDuePortfolioReportSchedules(db,{onError:error=>errors.push(error)}));
});

test('native notices keep their read state; historical report charts and titles never leak after measure access is revoked', async () => {
  const sources = [
    ['warranty_expiry_notifications','WARRANTY','WARRANTY_EXPIRY','coverage_id'],
    ['monitoring_alert_notifications','MONITORING','EQUIPMENT_ALERT','alert_id'],
    ['portfolio_report_deliveries','PORTFOLIO_REPORTING','PORTFOLIO_REPORT_DELIVERED','report_id'],
    ['collection_overdue_notifications','COLLECTIONS','COLLECTIONS_OVERDUE','obligation_id'],
  ];
  const flags=['ELLIE_NOTIFICATIONS_ENABLED','WARRANTY_EXPIRY_NOTIFICATIONS_ENABLED',
    'MONITORING_ALERT_NOTIFICATIONS_ENABLED','PORTFOLIO_SCHEDULED_DELIVERY_ENABLED','COLLECTIONS_OVERDUE_NOTIFICATIONS_ENABLED'];
  const originalFlags=Object.fromEntries(flags.map(key=>[key,process.env[key]]));
  for(const key of flags)process.env[key]='true';
  const tables={
    actors:[{id:actor,auth_user_id:'session-user',status:'ACTIVE'}],
    memberships:[{id:'membership',actor_id:actor,organization_id:org,status:'ACTIVE'}],
    organizations:[{id:org,status:'ACTIVE'}],
    membership_roles:[{membership_id:'membership',role_id:'test-role',roles:{key:'TEST'}}],
    role_permissions:['recommendation.read','work.read','organization.manage','asset.read','situation.read']
      .map(key=>({role_id:'test-role',permissions:{key}})),
    organization_capabilities:sources.map(([,capability_key])=>({organization_id:org,capability_key,status:'ENABLED'})),
  };
  const generatedAt='2026-12-05T11:00:00Z';
  for(const [index,[table,,notification_type,resource]] of sources.entries()){
    const id='00000000-0000-4000-8000-00000000000'+(index+3);
    const row={id,organization_id:org,recipient_actor_id:actor,notification_type,[resource]:reportId,
      title:'Private report label 441',body:'Protected payment-check count: 441',created_at:generatedAt,read_at:null};
    tables[table]=[row,{...row,id:'foreign-'+id,recipient_actor_id:'other-actor'}];
  }
  const projections=[];
  const db={
    auth:{getUser:async()=>({data:{user:{id:'session-user'}},error:null})},
    from(table){
      const filters=[];
      let fields, patch;
      function run(single){
        const rows=(tables[table]??[]).filter(r=>filters.every(filter=>filter(r)));
        if(patch)rows.forEach(r=>Object.assign(r,patch));
        const records=rows.map(r=>!fields||fields.includes('!')?{...r}:Object.fromEntries(fields.split(',').map(k=>[k.trim(),r[k.trim()]])));
        return {data:single?(records[0]??null):records,error:null};
      }
      return {
        select(v){fields=v;projections.push([table,v]);return this;},
        eq(k,v){filters.push(r=>r[k]===v);return this;},
        neq(k,v){filters.push(r=>r[k]!==v);return this;},
        in(k,v){filters.push(r=>v.includes(r[k]));return this;},
        is(k,v){filters.push(r=>(r[k]??null)===v);return this;},
        order(){return this;},limit(){return this;},
        update(v){patch=v;return this;},
        maybeSingle(){return Promise.resolve(run(true));},
        single(){return Promise.resolve(run(true));},
        then(resolve,reject){return Promise.resolve(run()).then(resolve,reject);},
      };
    },
  };
  const router=createEllieNotificationsRouter(db,db);
  async function call(path,method,params={}){
    const layer=router.stack.find(v=>v.route?.path===path&&v.route.methods[method]);
    const res={statusCode:200,status(n){this.statusCode=n;return this;},json(x){this.body=x;return this;}};
    await layer.route.stack[0].handle({headers:{authorization:'Bearer synthetic','x-organization-id':org},params},res,()=>{});
    assert.equal(res.statusCode,200,JSON.stringify(res.body));
    return res.body;
  }
  try{
    const first=await call('/','get');
    assert.equal(first.notifications.length,4);
    assert.ok(first.notifications.every(n=>n.readAt===null));
    const readAt=new Map();
    for(const item of first.notifications){
      const written=await call('/:notificationId/read','post',{notificationId:item.id});
      assert.ok(written.readAt);
      readAt.set(item.id,written.readAt);
    }
    const reloaded=await call('/','get');
    assert.equal(reloaded.notifications.length,4);
    for(const item of reloaded.notifications)assert.equal(item.readAt,readAt.get(item.id));
    tables.role_permissions=tables.role_permissions.filter(row=>row.permissions.key!=='organization.manage');
    const afterRevoke=await call('/','get');
    const delivery=afterRevoke.notifications.find(n=>n.notificationSource==='portfolio_delivery');
    assert.ok(delivery);
    assert.equal(delivery.readAt,readAt.get(delivery.id));
    assert.match(delivery.body,/current access/);
    assert.doesNotMatch(JSON.stringify(delivery),/441|payment-check|Private report label/);
    tables.role_permissions=tables.role_permissions.filter(row=>row.permissions.key==='asset.read');
    const equipmentOnly=await call('/','get');
    assert.deepEqual(equipmentOnly.notifications.map(n=>n.notification_type),['WARRANTY_EXPIRY']);
    const preferenceView=await call('/preferences','get');
    assert.deepEqual(preferenceView.preferences.map(p=>p.notificationType),['WARRANTY_EXPIRY']);
    for(const [table,select] of projections)if(table==='portfolio_report_deliveries'){
      assert.ok(!select.split(',').some(field=>['title','body','*'].includes(field)));
    }
  }finally{
    for(const key of flags)if(originalFlags[key]===undefined)delete process.env[key];else process.env[key]=originalFlags[key];
  }
});
