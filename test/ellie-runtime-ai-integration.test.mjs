import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const worker = readFileSync(new URL('../server/src/services/agentRuntimeWorker.ts', import.meta.url), 'utf8');

test('agent runtime invokes provider-neutral Ellie reasoning only behind an explicit feature flag', () => {
  assert.match(worker, /PLATFORM_ELLIE_AI_REASONING_ENABLED === 'true'/);
  assert.match(worker, /createInferenceAdapter/);
  assert.match(worker, /runEllieReasoning/);
  assert.match(worker, /DETERMINISTIC_FALLBACK/);
});

test('runtime reasoning tools are tenant-snapshot read-only and permission gated', () => {
  assert.match(worker, /ellie\.inspect_situation/);
  assert.match(worker, /ellie\.inspect_work_item/);
  assert.match(worker, /ellie\.inspect_organizational_intelligence/);
  assert.match(worker, /loadTenantEllieMemories/);
  assert.match(worker, /buildOrganizationalIntelligence/);
  assert.match(worker, /loadOrganizationSnapshot/);
  assert.match(worker, /snapshot: observation\.organizationalIntelligence/);
  assert.match(worker, /operatingContext: typeof \(observation\.organizationalIntelligence/);
  assert.match(worker, /knownUnknowns/);
  assert.match(worker, /recommendation\.read/);
  assert.match(worker, /permission: 'situation\.read'/);
  assert.match(worker, /permission: 'work\.read'/);
  assert.match(worker, /execution: 'READ_ONLY'/);
  assert.match(worker, /reasoningEvidenceRefs/);
  assert.match(worker, /ELLIE_REASONING_EVIDENCE_INVALID/);
});

import { withBackgroundInferenceBudget, buildBoundedBackgroundPacket, estimateBackgroundNeurons, BackgroundInferenceUnavailable } from '../server/src/services/ellieBackgroundBudget.ts';

const model = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const request = { model, messages: [{role:'user',content:'Synthetic operational event only'}], maxTokens:1400 };
const env = { UPSTASH_REDIS_REST_URL:'https://fake.upstash.io', UPSTASH_REDIS_REST_TOKEN:'fixture-not-a-secret' };

test('background budget reserves before each provider call across worker instances, rejects excess and resets on UTC day', async () => {
  const counters = new Map();
  let calls = 0, tick = new Date('2027-01-02T23:59:00Z');
  const fetcher = async (url, options) => {
    assert.equal(String(url),'https://fake.upstash.io/');
    const [cmd,lua,nkeys,key,amount,limit] = JSON.parse(options.body);
    assert.equal(cmd,'EVAL'); assert.equal(nkeys,'1');
    assert.match(lua,/current \+ requested > ceiling/);
    assert.match(lua,/redis.call\('SET'/);
    assert.equal(options.headers.Authorization,'Bearer fixture-not-a-secret');
    assert.equal(options.body.includes('Synthetic operational event only'),false);
    const current = counters.get(key) ?? 0;
    const accepted = current + Number(amount) <= Number(limit);
    if (accepted) counters.set(key,current+Number(amount));
    return {ok:true,json:async()=>({result:accepted?1:0})};
  };
  const adapter = {provider:'cloudflare',complete:async()=>({provider:'cloudflare',model,content:String(++calls)})};
  const cost=estimateBackgroundNeurons(request);
  const settings={...env,PLATFORM_ELLIE_BACKGROUND_DAILY_NEURONS:String(cost*2)};
  const factory=()=>withBackgroundInferenceBudget(adapter,{env:settings,fetcher,now:()=>tick});
  const responses=await Promise.allSettled([factory().complete(request),factory().complete(request),factory().complete(request)]);
  assert.equal(responses.filter(r=>r.status==='fulfilled').length,2);
  assert.equal(calls,2);
  tick=new Date('2027-01-03T00:00:00Z');
  await factory().complete(request); assert.equal(calls,3);
  assert.equal(counters.size,2);
});

test('background provider is never called when budget config, pricing or reservation is unavailable', async () => {
  let calls=0;
  const adapter={provider:'cloudflare',complete:async()=>{calls++;throw Error('must not reach provider')}};
  const good=async()=>({ok:true,json:async()=>({result:1})});
  const denied=[
    [adapter,{env:{},fetcher:good},request],
    [adapter,{env:{...env,PLATFORM_ELLIE_BACKGROUND_DAILY_NEURONS:'2001'},fetcher:good},request],
    [adapter,{env:{...env,PLATFORM_ELLIE_BACKGROUND_DAILY_NEURONS:'0'},fetcher:good},request],
    [adapter,{env:{...env,UPSTASH_REDIS_REST_URL:'https://untrusted.example/'},fetcher:good},request],
    [adapter,{env,fetcher:async()=>{throw Error('uncertain')}},request],
    [adapter,{env,fetcher:async()=>({ok:false})},request],
    [adapter,{env,fetcher:async()=>({ok:true,json:async()=>({result:0})})},request],
    [adapter,{env,fetcher:good},{...request,model:'unknown'}],
    [{...adapter,provider:'another-provider'},{env,fetcher:good},request],
  ];
  for (const [a,options,req] of denied) await assert.rejects(()=>withBackgroundInferenceBudget(a,options).complete(req),BackgroundInferenceUnavailable);
  assert.equal(calls,0);
});

test('both operational and document analysis use the budget wrapper while existing approvals stay intact', () => {
  assert.equal((worker.match(/withBackgroundInferenceBudget\(rawAdapter\)/g)||[]).length,2);
  assert.match(worker,/triggeringEvent \|\| findings.length \|\| independentWorkFindings.length/);
  assert.match(worker,/reason: 'BACKGROUND_INFERENCE_BUDGET_UNAVAILABLE'/);
  assert.match(worker,/reasoningBlockedReason = 'BACKGROUND_INFERENCE_BUDGET_UNAVAILABLE'/);
});

test('Cloudflare background multi-tool response is serialized before it can reach history', async () => {
  let calls=0;
  const adapter={provider:'cloudflare',complete:async req=>{
    assert.ok(req.messages.every(m=>(m.toolCalls?.length??0)<=1));
    assert.match(req.messages[0].content,/at most one tool call/);
    calls++;
    return calls===1?{provider:'cloudflare',model,content:'',toolCalls:[{id:'a',name:'read_one',arguments:'{}'},{id:'b',name:'read_two',arguments:'{}'}]}:{provider:'cloudflare',model,content:'{"summary":"verified"}'};
  }};
  const guarded=withBackgroundInferenceBudget(adapter,{env,fetcher:async()=>({ok:true,json:async()=>({result:1})})});
  const tools=[{type:'function',function:{name:'read_one',description:'read only',parameters:{type:'object'}}}];
  const messages=[{role:'system',content:'Read actual evidence'},{role:'user',content:'Check'}];
  const first=await guarded.complete({...request,messages,tools});
  assert.deepEqual(first.toolCalls.map(c=>c.id),['a']);
  assert.equal((await guarded.complete({...request,tools,messages:[...messages,{role:'assistant',content:'',toolCalls:first.toolCalls},{role:'tool',toolCallId:'a',content:'{}'}]})).content,'{"summary":"verified"}');
  assert.equal(calls,2);
});

test('one-pass packet bounds evidence, preserves IDs and labels omitted work', () => {
  const max=i=>({id:'finding-'+i,severity:'HIGH',reasons:['needs inspection'],evidenceRefs:['ref-'+i],
    readOnlySnapshot:{status:'SUCCEEDED',output:{summary:'🚀'.repeat(9000)}}});
  const packet=buildBoundedBackgroundPacket({organizationalIntelligenceOverview:{text:'x'.repeat(10000)},
    workspaceCapabilityInventory:{text:'y'.repeat(10000)},triggeringEvent:{eventType:'WORK_CHANGED',text:'z'.repeat(10000)},
    organizationEvidence:{status:'DENIED',errorCode:'permission required'},situationFindings:Array.from({length:20},(_,i)=>max(i)),
    independentWorkFindings:Array.from({length:20},(_,i)=>max(i+20)),totalSituations:20,totalWork:20});
  assert.equal(packet.situationFindings.length,3);
  assert.equal(packet.omittedSituations,17);assert.equal(packet.omittedIndependentWork,17);
  assert.deepEqual(packet.situationFindings[0].evidenceRefs,['ref-0']);
  assert.equal(packet.situationFindings[0].readOnlySnapshot.truncated,true);
  assert.ok(Buffer.byteLength(JSON.stringify(packet),'utf8')<=9500);
  assert.match(worker,/registry\.invoke\('ellie\.inspect_situation'/);
  assert.match(worker,/registry: new EllieCapabilityRegistry\(\), context: reasoningContext/);
  assert.match(worker,/maxToolRounds: 1, maxTokens: 800/);
});

test('a model cannot introduce a tool call in a one-pass request without tools', async ()=>{
 const adapter={provider:'cloudflare',complete:async()=>({model,provider:'cloudflare',content:'',toolCalls:[{id:'x',name:'invented',arguments:'{}'}]})};
 const limited=withBackgroundInferenceBudget(adapter,{env,fetcher:async()=>({ok:true,json:async()=>({result:1})})});
 await assert.rejects(()=>limited.complete(request),/ELLIE_BACKGROUND_UNEXPECTED_TOOL_CALL/);
});

import { isRoutineQuietSync, routineAssessmentKey, hasRecentRoutineAssessment, rememberRoutineAssessment } from '../server/src/services/ellieBackgroundAdmission.ts';
import { defaultAgentStepHandlers, processAgentRunWithLease } from '../server/src/services/agentRuntimeWorker.ts';
import { resetEllieInferenceEnvCache } from '../server/src/services/ellieModelSetting.ts';

const organizationId = '123e4567-e89b-42d3-a456-426614174001';
const connectionId = '123e4567-e89b-42d3-a456-426614174002';
const syncRunId = '123e4567-e89b-42d3-a456-426614174003';
const eventId = '123e4567-e89b-42d3-a456-426614174004';
const permissions = new Set(['event.read','organization.read','situation.read','work.read','recommendation.read']);
const priorSuccess = {status:'SUCCEEDED',completed_at:'2027-01-02T10:00:00Z',error_code:null,retry_at:null};
const pulse = {measures:[],worse:[],better:[]};

// Matches the emitted connected occurrence and projected event payload in
// 289_message_activity_events.sql, and the worker's current-run readback.
function syncEvent(type='INTEGRATION_SYNC_STATUS_CHANGED') {
  const start = type === 'INTEGRATION_SYNC_STARTED';
  const payload = {syncRunId,runKind:'INCREMENTAL',status:start?'RUNNING':'SUCCEEDED',
    recordsSeen:start?0:22,recordsCreated:0,recordsUpdated:0,recordsConflicted:0,errorCode:null,retryAt:null};
  return {status:'AVAILABLE',sourceKind:'connected_provider_activity',
    event:{id:eventId,eventType:type,payload:{...payload}},
    sourceActivity:{connection:{id:connectionId,status:'ACTIVE',sync_status:'HEALTHY'},
      occurrence:{source_table:'integration_sync_runs',activity_type:type,connection_id:connectionId,source_record_id:syncRunId,payload},
      record:{id:syncRunId,connection_id:connectionId,run_kind:'INCREMENTAL',status:start?'RUNNING':'SUCCEEDED',
        records_seen:start?0:22,records_created:0,records_updated:0,records_conflicted:0,error_code:null,retry_at:null,
        created_at:'2027-01-02T10:05:00Z',started_at:'2027-01-02T10:05:00Z',completed_at:start?null:'2027-01-02T10:05:02Z'}}};
}
function priorDb(prior=priorSuccess, error=null) {
  const calls=[];
  const db={from(table){
    assert.equal(table,'integration_sync_runs');
    const filters={}; const q={select(){return q;},eq(k,v){filters[k]=v;return q;},
      lt(k,v){filters['lt:'+k]=v;return q;},
      order(k,options){assert.equal(k,'created_at');assert.equal(options.ascending,false);return q;},
      limit(n){assert.equal(n,1);return q;},
      maybeSingle:async()=>{calls.push(filters);return {data:prior,error};}};
    return q;
  }};
  return {db,calls};
}
async function admitted(event=syncEvent(), options={}) {
  const {db,calls}=priorDb(options.prior===undefined?priorSuccess:options.prior,options.error);
  const skipped=await isRoutineQuietSync({serviceDb:db, organizationId, permissions, triggeringEvent:event,
    businessPulse:pulse,findingCount:0,independentWorkCount:0,...options});
  return {skipped,calls};
}
test('healthy incremental starts and empty successful syncs are suppressed only with a proven same-connection predecessor',async()=>{
  for (const type of ['INTEGRATION_SYNC_STARTED','INTEGRATION_SYNC_STATUS_CHANGED']) {
    const {skipped,calls}=await admitted(syncEvent(type));
    assert.equal(skipped,true);
    assert.deepEqual(calls,[{organization_id:organizationId,connection_id:connectionId,'lt:created_at':'2027-01-02T10:05:00Z'}]);
  }
});
test('recovery, first sync, overlapping previous run and unavailable predecessor retain existing reasoning admission', async()=>{
  for (const prior of [null,{...priorSuccess,status:'FAILED'},{...priorSuccess,status:'PARTIAL'},
    {...priorSuccess,status:'RUNNING'},{...priorSuccess,error_code:'FAIL'},
    {...priorSuccess,retry_at:'2027-01-02T10:01:00Z'},{...priorSuccess,completed_at:'2027-01-02T10:06:00Z'}])
    assert.equal((await admitted(syncEvent(),{prior})).skipped,false);
  assert.equal((await admitted(syncEvent(),{error:{code:'UNAVAILABLE'}})).skipped,false);
});
test('new records, failures, recovery, non-incremental sync, provenance disagreement and unknown evidence are never suppressed',async()=>{
  const mutations=[
    e=>{e.event.payload.recordsCreated=1;e.sourceActivity.occurrence.payload.recordsCreated=1;e.sourceActivity.record.records_created=1;},
    e=>{e.event.payload.recordsUpdated=1;},
    e=>{e.sourceActivity.record.records_conflicted=1;},
    e=>{delete e.sourceActivity.occurrence.payload.recordsUpdated;},
    e=>{e.sourceActivity.record.status='FAILED';},
    e=>{e.sourceActivity.record.retry_at='2027-01-02T10:10:00Z';},
    e=>{e.sourceActivity.connection.sync_status='DEGRADED';},
    e=>{e.sourceActivity.record.run_kind='INITIAL';},
    e=>{e.status='RESTRICTED';},
    e=>{e.sourceActivity.occurrence.source_record_id='different-record';},
    e=>{e.sourceActivity.occurrence.payload={truncated:true};},
    e=>{e.event.eventType='COMMUNICATION_MESSAGE_RECEIVED';},
    e=>{e.event.eventType='MONITORING_ALERT_DETECTED';},
    e=>{e.sourceActivity.record.completed_at=null;},
    e=>{e.sourceActivity.record.created_at=null;},
  ];
  for(const mutate of mutations) {const e=syncEvent();mutate(e);assert.equal((await admitted(e)).skipped,false);}
  const advanced=syncEvent('INTEGRATION_SYNC_STARTED');
  advanced.sourceActivity.record.status='FAILED';
  assert.equal((await admitted(advanced)).skipped,false);
});
test('open situations, active work, actionable business pulse or incomplete read permissions override routine admission', async()=>{
  for (const options of [{findingCount:1},{independentWorkCount:1},{businessPulse:null},
    {permissions:new Set(['event.read','organization.read'])},
    {businessPulse:{worse:['declining revenue'],measures:[]}},
    {businessPulse:{worse:[],measures:[{key:'open_serious_alerts',status:'NO_HISTORY',current:1}]}},
    {businessPulse:{worse:[],measures:[{key:'overdue_visits',status:'STEADY',current:1}]}}]) {
    const result=await admitted(syncEvent(),options);
    assert.equal(result.skipped,false);assert.equal(result.calls.length,0);
  }
});

test('budget denial detail is a fixed code, preserves aggregate error, and never calls provider',async()=>{
  let providerCalls=0;
  const adapter={provider:'cloudflare',complete:async()=>{providerCalls++;throw Error('not reached');}};
  const response=(value,status=200)=>async()=>new Response(JSON.stringify(value),{status});
  const fixtures=[
    ['REDIS_TOKEN_MISSING',{env:{}},request],
    ['REDIS_URL_INVALID',{env:{...env,UPSTASH_REDIS_REST_URL:'https://untrusted.test/?secret=secret-value'}},request],
    ['UNSUPPORTED_MODEL',{env},{...request,model:'unpriced-secret-model'}],
    ['INVALID_TOKEN_LIMIT',{env},{...request,maxTokens:0}],
    ['INVALID_DAILY_LIMIT',{env:{...env,PLATFORM_ELLIE_BACKGROUND_DAILY_NEURONS:'2001'}},request],
    ['REQUEST_EXCEEDS_DAILY_LIMIT',{env:{...env,PLATFORM_ELLIE_BACKGROUND_DAILY_NEURONS:'1'}},request],
    ['REDIS_AUTH_REJECTED',{env,fetcher:response({error:'secret-value'},401)},request],
    ['REDIS_RATE_LIMITED',{env,fetcher:response({error:'secret-value'},429)},request],
    ['REDIS_HTTP_ERROR',{env,fetcher:response({error:'secret-value'},503)},request],
    ['REDIS_INVALID_RESPONSE',{env,fetcher:response({result:'1'})},request],
    ['REDIS_COMMAND_REJECTED',{env,fetcher:response({error:'secret-value',result:1})},request],
    ['INVALID_STORED_COUNTER',{env,fetcher:response({result:-1})},request],
    ['DAILY_BUDGET_EXHAUSTED',{env,fetcher:response({result:0})},request],
    ['REDIS_TRANSPORT_ERROR',{env,fetcher:async()=>{throw Error('secret-value');}},request],
  ];
  for(const [detail,opts,req] of fixtures) {
    await assert.rejects(()=>withBackgroundInferenceBudget(adapter,opts).complete(req), err=>{
      assert.ok(err instanceof BackgroundInferenceUnavailable);
      assert.equal(err.message,'ELLIE_BACKGROUND_INFERENCE_BUDGET_UNAVAILABLE');
      assert.equal(err.detail,detail);
      assert.equal(JSON.stringify(err).includes('secret-value'),false);return true;
    });
  }
  assert.equal(providerCalls,0);
});

function workerDb(observation,prior=priorSuccess) {
  const {db:history,calls}=priorDb(prior);
  const answer=(data)=>({data,error:null});
  return {calls,db:{from(table){
    if(table==='integration_sync_runs') return history.from(table);
    let result;
    if(table==='actors')result=answer({id:'actor',status:'ACTIVE'});
    else if(table==='memberships')result=answer({id:'membership',status:'ACTIVE',organizations:[{status:'ACTIVE'}]});
    else if(table==='membership_roles')result=answer([{role_id:'role'}]);
    else if(table==='role_permissions')result=answer([...permissions].map(key=>({permissions:{key}})));
    else if(table==='agent_steps')result=answer({id:'observer-step',step_type:'OBSERVE_OPERATIONAL_STATE',sequence_number:0,status:'SUCCEEDED',output:observation});
    else if(table==='platform_ellie_model')result=answer(null);
    else if(table==='integration_connections')result=answer([]);
    else throw Error('Unexpected query '+table);
    const q={select(){return q;},eq(){return q;},lt(){return q;},in(){return q;},order(){return q;},limit(){return q;},
      maybeSingle:async()=>result,then(resolve,reject){return Promise.resolve(result).then(resolve,reject);}};
    return q;
  }}};
}
test('real analysis handler skips routine model calls, preserves evidence, admits failure recovery and persists safe budget detail',async t=>{
  const before={...process.env};
  t.after(()=>{for(const k of Object.keys(process.env))if(!(k in before))delete process.env[k];Object.assign(process.env,before);resetEllieInferenceEnvCache();});
  Object.assign(process.env,{PLATFORM_ELLIE_AI_REASONING_ENABLED:'true',PLATFORM_ELLIE_INFERENCE_PROVIDER:'cloudflare',
    PLATFORM_ELLIE_CLOUDFLARE_MODEL:model,PLATFORM_ELLIE_BACKGROUND_DAILY_NEURONS:'2000',
    CF_ACCOUNT_ID:'fixture',CF_API_TOKEN:'fixture',UPSTASH_REDIS_REST_URL:'https://fake.upstash.io',UPSTASH_REDIS_REST_TOKEN:'fixture'});
  delete process.env.PLATFORM_ELLIE_INFERENCE_BASE_URL;
  resetEllieInferenceEnvCache();
  let reserveCalls=0,modelCalls=0,rejected=false,providerLimited=false;
  t.mock.method(globalThis,'fetch',async url=>{
    if(String(url)==='https://fake.upstash.io/'){
      reserveCalls++;return new Response(JSON.stringify(rejected?{error:'secret-value'}:{result:1}),{status:rejected?401:200});
    }
    if(String(url)==='https://api.cloudflare.com/client/v4/accounts/fixture/ai/v1/chat/completions'){
      modelCalls++;if(providerLimited)return new Response(JSON.stringify({errors:[{code:4006,message:'fixture provider limit'}]}),{status:429});return new Response(JSON.stringify({model,choices:[{message:{content:'{"summary":"review recovery","situationAssessments":[],"independentWorkAssessments":[]}'}}]}));
    }
    throw Error('Unexpected fixture network destination');
  });
  async function analyze(event,prior=priorSuccess) {
    const observation={organizationId,situations:[],independentWorkItems:[],businessPulse:pulse,triggeringEvent:event};
    const {db}=workerDb(observation,prior);
    return defaultAgentStepHandlers.ANALYZE_OPERATIONAL_STATE({serviceDb:db,run:{id:'run',organization_id:organizationId,requested_by_actor_id:'actor'},
      step:{id:'step',sequence_number:1},signal:new AbortController().signal,assertActive:async()=>{}});
  }
  const quiet=await analyze(syncEvent());
  assert.equal(quiet.status,'SUCCEEDED');assert.equal(quiet.output.reasoningMode,'DETERMINISTIC');
  assert.equal(quiet.output.reasoningSkippedReason,'ROUTINE_SYNC_NO_ACTIONABLE_CHANGE');
  assert.equal(quiet.output.eventAwareness.eventId,eventId);assert.equal(quiet.output.executionPermitted,false);
  assert.deepEqual(quiet.output.findings,[]);assert.deepEqual(quiet.output.independentWorkFindings,[]);
  assert.equal(reserveCalls,0);assert.equal(modelCalls,0);
  const recovered=await analyze(syncEvent(),{...priorSuccess,status:'FAILED'});
  assert.equal(recovered.output.reasoningMode,'MODEL_ASSISTED');
  assert.equal(reserveCalls,1);assert.equal(modelCalls,1);assert.equal(recovered.output.executionPermitted,false);
  rejected=true;
  const denied=await analyze(syncEvent(),{...priorSuccess,status:'FAILED'});
  assert.equal(denied.status,'SUCCEEDED');assert.equal(denied.output.reasoningMode,'DETERMINISTIC_FALLBACK');
  assert.equal(denied.output.reasoningBlockedReason,'BACKGROUND_INFERENCE_BUDGET_UNAVAILABLE');
  assert.equal(denied.output.reasoningBudgetDetail,'REDIS_AUTH_REJECTED');
  assert.equal(JSON.stringify(denied.output).includes('secret-value'),false);
  assert.equal(reserveCalls,2);assert.equal(modelCalls,1);
  rejected=false;providerLimited=true;
  const quota=await analyze(syncEvent(),{...priorSuccess,status:'FAILED'});
  assert.equal(quota.output.reasoningMode,'DETERMINISTIC_FALLBACK');
  assert.equal(quota.output.reasoningBlockedReason,'BACKGROUND_INFERENCE_PROVIDER_RATE_LIMITED');
  assert.equal(quota.output.reasoningBudgetDetail,undefined);
  assert.equal(reserveCalls,3);assert.equal(modelCalls,2);
});


function activeObservation(overrides={}) {
  return {organizationId,observedAt:'2027-01-02T10:06:00Z',situations:[],
    independentWorkItems:[{id:'urgent-work',status:'OPEN',priority:'URGENT',work_type:'INVESTIGATE',title:'Follow up',
      assigned_actor_id:null,due_at:'2027-01-02T10:30:00Z',updated_at:'2027-01-02T10:00:00Z'}],
    businessPulse:{...pulse,measuredAt:'2027-01-02T10:06:00Z'},
    organizationalIntelligence:{generatedAt:'2027-01-02T10:06:00Z',organizationProfile:{profileId:'p'}},
    workspaceCapabilityInventory:{status:'AVAILABLE',connectionsVisible:true,connections:[{lastSyncAt:'2027-01-02T10:05:00Z',readiness:'AVAILABLE'}]},
    triggeringEvent:syncEvent(),...overrides};
}
function stateKey(observation=activeObservation(),other={}) {
  return routineAssessmentKey({organizationId,actorId:'actor',provider:'cloudflare',model,permissions,observation,...other});
}
test('recent successful assessment digest is tenant, actor, model, permissions and state scoped, and expires',()=>{
  const key=stateKey();
  assert.match(key,/^[a-f0-9]{64}$/);
  const same=activeObservation();
  same.observedAt='2027-01-02T10:07:00Z';
  same.organizationalIntelligence.generatedAt=same.observedAt;
  same.businessPulse.measuredAt=same.observedAt;
  same.workspaceCapabilityInventory.connections[0].lastSyncAt=same.observedAt;
  assert.equal(stateKey(same),key);
  assert.equal(hasRecentRoutineAssessment(key,1000),false);
  rememberRoutineAssessment(key,1000);
  assert.equal(hasRecentRoutineAssessment(key,1001),true);
  assert.equal(hasRecentRoutineAssessment(key,1000+30*60_000),false);
  for(const other of [{organizationId:'another-tenant'},{actorId:'other-actor'},{model:'other-model'},{provider:'other-provider'},
    {permissions:new Set([...permissions,'extra'])}]) assert.notEqual(stateKey(activeObservation(),other),key);
  same.independentWorkItems[0].updated_at='2027-01-02T10:05:00Z';
  assert.notEqual(stateKey(same),key);
  assert.notEqual(stateKey(activeObservation({observedAt:'2027-01-02T10:31:00Z'})),key);
  assert.equal(stateKey(activeObservation({situations:[{id:'critical',severity:'CRITICAL',updatedAt:'2027-01-02T10:00:00Z',workItems:[]}]})),null);
  const changed=activeObservation();changed.workspaceCapabilityInventory.connections[0].readiness='PARTIAL';
  assert.notEqual(stateKey(changed),key);
  assert.equal(stateKey(activeObservation({workspaceCapabilityInventory:{status:'PARTIAL'}})),null);
});

test('worker assesses persistent open work once, suppresses only identical recent routine state, and re-admits change or failed reservation',async t=>{
  const before={...process.env};
  t.after(()=>{for(const k of Object.keys(process.env))if(!(k in before))delete process.env[k];Object.assign(process.env,before);resetEllieInferenceEnvCache();});
  Object.assign(process.env,{PLATFORM_ELLIE_AI_REASONING_ENABLED:'true',PLATFORM_ELLIE_INFERENCE_PROVIDER:'cloudflare',
    PLATFORM_ELLIE_CLOUDFLARE_MODEL:model,PLATFORM_ELLIE_BACKGROUND_DAILY_NEURONS:'2000',
    CF_ACCOUNT_ID:'fixture',CF_API_TOKEN:'fixture',UPSTASH_REDIS_REST_URL:'https://fake.upstash.io',UPSTASH_REDIS_REST_TOKEN:'fixture'});
  delete process.env.PLATFORM_ELLIE_INFERENCE_BASE_URL;
  resetEllieInferenceEnvCache();
  let reserveCalls=0,modelCalls=0,denied=true;
  t.mock.method(globalThis,'fetch',async url=>{
    if(String(url)==='https://fake.upstash.io/'){
      reserveCalls++;return new Response(JSON.stringify({result:denied?0:1}));
    }
    if(String(url)==='https://api.cloudflare.com/client/v4/accounts/fixture/ai/v1/chat/completions'){
      modelCalls++;return new Response(JSON.stringify({model,choices:[{message:{content:JSON.stringify({
        summary:'review urgent work',situationAssessments:[],independentWorkAssessments:[{
          workItemId:'urgent-work',rationale:'No assignee',recommendedNextStep:'Review assignment',evidenceRefs:['urgent-work']}]
      })}}]}));
    }
    throw Error('Unexpected fixture network destination');
  });
  async function analyze(observation,confirm=true) {
    const {db}=workerDb(observation);
    const runId='123e4567-e89b-42d3-a456-426614174021', runLease='123e4567-e89b-42d3-a456-426614174022';
    const stepId='123e4567-e89b-42d3-a456-426614174023', stepLease='123e4567-e89b-42d3-a456-426614174024';
    let outcome;
    db.rpc=async(name,args)=>{
      if(name==='cancel_agent_run_if_requested')return {data:false,error:null};
      if(name==='claim_agent_steps')return {data:[{id:stepId,lease_token:stepLease,sequence_number:1,step_type:'ANALYZE_OPERATIONAL_STATE'}],error:null};
      if(name==='start_agent_step'||name==='release_agent_run')return {data:true,error:null};
      if(name==='finish_agent_step'){
        assert.equal('routineAssessmentDigest' in args.p_output,false);
        outcome={status:args.p_status,output:args.p_output};return {data:confirm?'SUCCEEDED':null,error:null};
      }
      throw Error('Unexpected fixture RPC '+name);
    };
    await processAgentRunWithLease(db,{id:runId,organization_id:organizationId,requested_by_actor_id:'second-actor',lease_token:runLease},
      defaultAgentStepHandlers,90,error=>{throw error;});
    return outcome;
  }
  const first=activeObservation();
  const fail=await analyze(first);
  assert.equal(fail.output.reasoningBudgetDetail,'DAILY_BUDGET_EXHAUSTED');
  denied=false;
  const unconfirmed=await analyze(first,false);
  assert.equal(unconfirmed.output.reasoningMode,'MODEL_ASSISTED');
  const success=await analyze(first);
  assert.equal(success.output.reasoningMode,'MODEL_ASSISTED');assert.equal(reserveCalls,3);assert.equal(modelCalls,2);
  const repeat=await analyze(first);
  assert.equal(repeat.output.reasoningSkippedReason,'ROUTINE_SYNC_ALREADY_ASSESSED');
  assert.equal(repeat.output.reasoningMode,'DETERMINISTIC');assert.equal(repeat.output.independentWorkFindings.length,1);
  assert.equal(repeat.output.independentWorkFindings[0].workItemId,'urgent-work');
  assert.equal(repeat.output.executionPermitted,false);assert.equal(modelCalls,2);assert.equal(reserveCalls,3);
  const changed=activeObservation();changed.independentWorkItems[0].updated_at='2027-01-02T10:05:00Z';
  assert.equal((await analyze(changed)).output.reasoningMode,'MODEL_ASSISTED');
  assert.equal(modelCalls,3);
  const message=activeObservation();message.triggeringEvent.event.eventType='COMMUNICATION_MESSAGE_RECEIVED';
  assert.equal((await analyze(message)).output.reasoningMode,'MODEL_ASSISTED');assert.equal(modelCalls,4);
});
