import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildEllieInitiativeCandidates } from '../server/src/services/ellieInitiativeEngine.ts';
import { bindNativeWorkEvent, loadNativeEventAttention } from '../server/src/services/ellieNativeEventAttention.ts';

const key = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const [org, source, workId, otherCase, eventId, workerRun, viewer, otherActor] = Array.from({length:8},(_,i)=>key(i+1));
const owner = { organizationId: org, actorId: viewer, permissions: ['recommendation.read','event.read','work.read','situation.read'] };
const dispatcher = { ...owner, permissions: [...owner.permissions, 'work.assign'] };
const trigger = { status:'AVAILABLE', sourceKind:'native_workspace_activity', occurredAt:'2026-12-08T18:00:00Z', eventId,
  sourceWorkItem:{ id:workId,situation_id:source,status:'OPEN' } };
const candidates = buildEllieInitiativeCandidates({ findings:[
  { situationId: source, evidenceRefs:[source,workId], title:'Reported payment, token missing' },
  { situationId: otherCase, evidenceRefs:[otherCase,workId] },
], independentWorkFindings:[] });
function fakeDb(options = {}) {
  const [matched, unrelated] = options.noSignal ? candidates : bindNativeWorkEvent(candidates, trigger);
  const from = x => ({
    id:x.sourceRef, organization_id:org, status:'OPEN',
    source_kind:x.sourceKind, source_ref:x.sourceRef, context:x.context,
    last_detected_by_agent_run_id:workerRun,
    last_detected_at:'2026-12-08T18:00:05Z',
  });
  const rows = {
    ellie_initiatives:[from(matched),from(unrelated),{...from(matched),organization_id:key(900)}],
    situations:[{id:source,organization_id:org,title:'Reported payment, token missing',status:options.situationStatus??'OPEN'}],
    work_items:[{id:workId,organization_id:org,title:'Review receipt',situation_id:source,
      status:options.workStatus??'OPEN',assigned_actor_id: options.unassigned ? null : options.assignedActor??viewer}],
  };
  return { from(table) {
    let found=rows[table];
    const value = (row,field) => field.includes('->') ? row.context?.nativeWorkEvent : row[field];
    const q = {
      select:()=>q,order:()=>q,limit:()=>q,
      eq:(f,v)=>{found=found.filter(r=>value(r,f)===v);return q;},
      in:(f,v)=>{found=found.filter(r=>v.includes(value(r,f)));return q;},
      not:(f,_op,v)=>{found=found.filter(r=>(value(r,f)??null)!==v);return q;},
      then:(resolve,reject)=>Promise.resolve({data:found,error:null}).then(resolve,reject),
    };return q;
  } };
}

test('a provenance-checked native event marks only its linked operational finding', () => {
  const [marked, unrelated] = bindNativeWorkEvent(candidates, trigger);
  assert.equal(marked.context.nativeWorkEvent.eventId, eventId);
  assert.ok(marked.evidenceRefs.includes(eventId));
  assert.equal(unrelated.context.nativeWorkEvent, undefined);
  assert.deepEqual(bindNativeWorkEvent(candidates,{...trigger,status:'PROVENANCE_MISMATCH'}),candidates);
});

test('event-derived sample reaches the current operator with a native record link and no payment claim', async () => {
  const [card,...others] = await loadNativeEventAttention(fakeDb(), owner);
  assert.deepEqual(others, []);
  assert.equal(card.title,'Reported payment, token missing');
  assert.equal(card.href,'/workspace/work/'+workId);
  assert.equal(card.reason,'Assigned to you');
  assert.match(card.nextStep,/check the latest evidence/i);
  assert.equal(card.eventId,undefined);
});

test('unassigned work is for dispatchers only; another owner or a restricted source is not broadcast', async () => {
  assert.deepEqual(await loadNativeEventAttention(fakeDb({unassigned:true}),owner),[]);
  const [card] = await loadNativeEventAttention(fakeDb({unassigned:true}),dispatcher);
  assert.equal(card.reason,'Needs an owner');
  assert.deepEqual(await loadNativeEventAttention(fakeDb({assignedActor:otherActor}),dispatcher),[]);
  assert.deepEqual(await loadNativeEventAttention(fakeDb(),{...owner,permissions:owner.permissions.filter(p=>p!=='event.read')}),[]);
  assert.deepEqual(await loadNativeEventAttention(fakeDb(),{...owner,permissions:owner.permissions.filter(p=>p!=='situation.read')}),[]);
});

test('closed or unobserved records never appear as proactive Home work', async () => {
  for(const options of [{workStatus:'COMPLETED'},{situationStatus:'RESOLVED'},{noSignal:true}]) {
    assert.deepEqual(await loadNativeEventAttention(fakeDb(options),dispatcher),[]);
  }
});

test('Native Home attention does not require global Work or a chat', () => {
  const home = readFileSync(new URL('../client/src/components/HomeExperience.tsx',import.meta.url),'utf8');
  const card = readFileSync(new URL('../client/src/components/HomeEllieAttention.tsx',import.meta.url),'utf8');
  const worker = readFileSync(new URL('../server/src/services/agentRuntimeWorker.ts',import.meta.url),'utf8');
  assert.match(home, /<HomeNeedsAttention/);
  assert.doesNotMatch(home, /<HomeEllieAttention|ellieOpen|Record an issue/);
  assert.match(card,/apiGet<AttentionResponse>\('\/intelligence\/ellie\/home-attention'\)/);
  assert.doesNotMatch(card,/apiPost|apiPatch/);
  assert.match(worker,/bindNativeWorkEvent\(buildEllieInitiativeCandidates/);
});
