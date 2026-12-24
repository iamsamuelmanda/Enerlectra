import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultAgentStepHandlers } from '../server/src/services/agentRuntimeWorker.ts';

const uid = n => '30000000-0000-4000-8000-' + String(n).padStart(12, '0');
const org = uid(1), actor = uid(2), asset = uid(3), anotherAsset = uid(4), otherOrg = uid(5);
const laterEvent = uid(6), observation = uid(7), action = uid(8), history = uid(9);
const now = new Date(Date.now()-1000).toISOString();

function makeFixture(assetRead, handoff = false, canReadMonitoring = true, validAlertAsset = true, alertCode = 'inverter.fault') {
  const prior = {
    organization_id: org, status: 'ACTIVE', memory_type: 'OUTCOME_PATTERN', knowledge_type: 'OUTCOME',
    scope_key: 'monitoring inverter inspection', statement: 'Monitoring inverter inspection independently verified',
    scope_type: 'ORGANIZATION', resource_refs: [asset], evidence_refs: [uid(10),uid(11)],
    source: 'INDEPENDENT_AGENT_RECEIPT_VERIFICATION', confidence: .95, evidence_strength: .9,
    last_confirmed_at: now, occurrence_count: 1, contradiction_count: 0,
  };
  const tables = {
    actors: [{id:actor, status:'ACTIVE'}],
    memberships: [{id:uid(12), actor_id:actor, organization_id:org,status:'ACTIVE',organizations:{status:'ACTIVE'}}],
    membership_roles: [{membership_id:uid(12), role_id:uid(13)}],
    role_permissions: ['event.read','recommendation.read','organization.manage',...(assetRead?['asset.read']:[]),...(handoff?['work.read']:[]),...(handoff&&canReadMonitoring?['situation.read']:[])].map(
      key => ({role_id:uid(13),permissions:{key}})),
    events: [{ id:laterEvent, organization_id:org, event_type:'MONITORING_INVERTER_ALERT_RECORDED', source:'enerlectra_workspace',
      asset_id:asset, source_observation_id:observation, occurred_at:now, recorded_at:now,
      provenance:{source_record_type:'action_history',source_record_id:history} }],
    actions: [{id:action,organization_id:org,scope_type:'ORGANIZATION',work_item_id:null,requested_by_actor_id:actor}],
    action_history: [{id:history,action_id:action,organization_id:org}],
    intelligence_memories: [
      { ...prior, id:uid(20) },
      { ...prior, id:uid(21), resource_refs:[anotherAsset] },
      { ...prior, id:uid(22), organization_id:otherOrg },
      { ...prior, id:uid(23), contradiction_count:1 },
    ],
  };
  if(handoff){
    const work=uid(40), alert=uid(41);
    tables.events[0]={...tables.events[0],event_type:'WORK_ITEM_CREATED',
      provenance:{source_record_type:'work_item_history',source_record_id:history,
        kind:'native_work_item_history',work_item_history_id:history}};
    tables.work_items=[{id:work,organization_id:org,work_type:'INVESTIGATE',asset_id:asset,site_id:null}];
    tables.work_item_history=[{id:history,work_item_id:work,organization_id:org,event_type:'WORK_ITEM_CREATED'}];
    tables.monitoring_alert_work_links=[{organization_id:org,work_item_id:work,monitoring_alert_id:alert}];
    tables.monitoring_alerts=[{organization_id:org,id:alert,alert_code:alertCode,asset_id:validAlertAsset?asset:anotherAsset,site_id:null}];
  }
  const reads = [];
  const db = {from(table) {
    const clauses = [];
    let offset=0, take = Infinity, countOnly = false, single = false;
    let data = tables[table] ?? [];
    const q = {
      select(_columns, options) { countOnly = options?.head ?? false; return q; },
      eq(key,value) { clauses.push([key,value]); data = data.filter(x => x[key] === value); return q; },
      in(key,values) { data = data.filter(x => values.includes(x[key])); return q; },
      is(key,value) { data = data.filter(x => x[key] === value); return q; },
      lt(key,value) { data=data.filter(x => x[key]!=null && x[key]<value); return q; },
      order() { return q; },
      limit(n) { take = n; return q; },
      range(start,end) { offset=start;take=end+1;return q; },
      textSearch(key,value,options) { clauses.push([key,value,options.type]); return q; },
      maybeSingle() { single = true; return q; },
      then(resolve,reject) {
        reads.push({table,clauses});
        return Promise.resolve({error:null, data:countOnly ? null : single ? data[0] ?? null : data.slice(offset,take), count:data.length}).then(resolve,reject);
      }
    };
    return q;
  }};
  return {db,reads};
}

async function observe(db, handoff = false) {
  return defaultAgentStepHandlers.OBSERVE_OPERATIONAL_STATE({
    serviceDb:db, assertActive:async()=>{}, run:{id:uid(30), organization_id:org, requested_by_actor_id:actor,
      input:handoff?{source:'native_workspace_activity',eventId:laterEvent,observationId:observation,
        workItemId:uid(40),sourceRecordType:'work_item_history',sourceRecordId:history}
        :{source:'native_action_activity',eventId:laterEvent,observationId:observation,actionId:action,
        sourceRecordType:'action_history',sourceRecordId:history}}, step:{id:uid(31),input:{}},
  });
}

test('a later canonical Monitoring event automatically includes only the evidenced relevant outcome in worker context', async () => {
  const {db,reads} = makeFixture(true);
  const result = await observe(db);
  assert.equal(result.status,'SUCCEEDED');
  assert.equal(result.output.triggeringEvent.status,'AVAILABLE');
  const claims = result.output.organizationalIntelligence.knowledgeClaims;
  assert.deepEqual(claims.map(x=>x.id),[uid(20)]);
  assert.equal(claims[0].epistemicState,'OUTCOME_EVIDENCED');
  assert.deepEqual(claims[0].evidenceRefs,[uid(10),uid(11)]);
  const call = reads.find(q=>q.table==='intelligence_memories');
  assert.deepEqual(call.clauses.find(q=>q[0]==='organization_id'),['organization_id',org]);
  assert.deepEqual(call.clauses.find(q=>q[0]==='search_document'),['search_document','monitoring OR inverter OR alert','websearch']);
});

test('the next worker observation respects a role that no longer has equipment access', async () => {
  const before = await observe(makeFixture(true).db);
  assert.equal(before.output.organizationalIntelligence.knowledgeClaims.length,1);
  const after = await observe(makeFixture(false).db);
  assert.equal(after.status,'SUCCEEDED');
  assert.equal(after.output.triggeringEvent.status,'AVAILABLE');
  assert.deepEqual(after.output.organizationalIntelligence.knowledgeClaims,[]);
});

test('the real Monitoring work handoff uses its canonical alert category without reading alert prose',async()=>{
  const {db,reads}=makeFixture(true,true);
  const result=await observe(db,true);
  assert.equal(result.status,'SUCCEEDED');
  assert.deepEqual(result.output.organizationalIntelligence.knowledgeClaims.map(x=>x.id),[uid(20)]);
  const lookup=reads.find(x=>x.table==='monitoring_alert_work_links');
  assert.deepEqual(lookup.clauses,[['organization_id',org],['work_item_id',uid(40)]]);
  const memory=reads.find(x=>x.table==='intelligence_memories');
  assert.deepEqual(memory.clauses.find(x=>x[0]==='search_document'),['search_document','monitoring OR inverter OR fault OR investigate','websearch']);
});

test('Monitoring category is not read without native permission or when alert and event assets disagree',async()=>{
  for (const [canRead,validAsset] of [[false,true],[true,false]]){
    const {db,reads}=makeFixture(true,true,canRead,validAsset);
    const result=await observe(db,true);
    assert.equal(result.status,'SUCCEEDED');
    assert.equal(reads.some(x=>x.table==='monitoring_alert_work_links'),canRead);
    const memory=reads.find(x=>x.table==='intelligence_memories');
    assert.deepEqual(memory.clauses.find(x=>x[0]==='search_document'),['search_document','investigate','websearch']);
  }
});

test('valid native alert code punctuation is normalized and category survives an empty token set', async()=>{
  for (const [code,query] of [['inverter fault','monitoring OR inverter OR fault OR investigate'],['# / ?','monitoring OR investigate']]){
    const {db,reads}=makeFixture(true,true,true,true,code);
    const result=await observe(db,true);
    assert.equal(result.status,'SUCCEEDED');
    const memory=reads.find(x=>x.table==='intelligence_memories');
    assert.deepEqual(memory.clauses.find(x=>x[0]==='search_document'),['search_document',query,'websearch']);
  }
});
