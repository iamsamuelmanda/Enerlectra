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
