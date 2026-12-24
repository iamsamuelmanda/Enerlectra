import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const entry=process.env.ENERLECTRA_PGLITE_ENTRY;
if(!entry) throw new Error('Set ENERLECTRA_PGLITE_ENTRY to the local PGlite entry file');
const { PGlite }=await import(pathToFileURL(entry).href);
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const [org,run,action,step,approval,requester,reviewer,caseId,customer,evidence]=Array.from({length:10},(_,i)=>id(i+1));
const target={schemaVersion:1,capabilityKey:'CUSTOMER_SUPPORT',operationKey:'attach_evidence',caseId,
  expectedCustomerId:customer,evidence:{kind:'communication.message',id:evidence}};
test('existing approval transaction binds consent to the exact native case and evidence', async () => {
  const db=new PGlite();
  try {
    await db.exec(`
create schema private;
create table public.agent_approval_requests(id uuid,organization_id uuid,agent_run_id uuid,agent_step_id uuid,
 action_id uuid,status text,requested_by_actor_id uuid,expires_at timestamptz,decided_at timestamptz,
 consequence_class text,decision_actor_id uuid,decision_reason text);
create table public.agent_runs(id uuid,organization_id uuid,status text,requested_by_actor_id uuid,
 error_code text,finished_at timestamptz,updated_at timestamptz,available_at timestamptz);
create table public.actions(id uuid,organization_id uuid,status text,requested_by_actor_id uuid,
 authorized_by_actor_id uuid,authorized_at timestamptz,action_type text,consequence_class text,
 scope_type text,scope_key text,work_item_id uuid,metadata jsonb,target jsonb);
create table public.agent_steps(id uuid,organization_id uuid,agent_run_id uuid,status text,
 output jsonb,error_code text,finished_at timestamptz,lease_token uuid,lease_expires_at timestamptz,
 updated_at timestamptz,available_at timestamptz,started_at timestamptz);
create table public.agent_wakeups(id uuid default gen_random_uuid(),organization_id uuid,agent_run_id uuid,
 wakeup_type text,deduplication_key text,payload jsonb,unique(organization_id,deduplication_key));
create table public.organization_capabilities(organization_id uuid,capability_key text,status text);
create function private.current_actor_id() returns uuid language sql as $$ select '${reviewer}'::uuid $$;
create function private.is_active_member(uuid) returns boolean language sql as $$ select $1='${org}'::uuid $$;
create function private.has_org_permission(uuid,text) returns boolean language sql as $$ select $1='${org}'::uuid and $2='action.authorize' $$;
create function private.assert_native_customer_actor(uuid,uuid,text[]) returns void language plpgsql as
$$ begin if $1<>'${org}'::uuid or $2<>'${reviewer}'::uuid or not($3 @> array['action.authorize','customer.read','communication.read']) then raise exception 'FIXTURE_GRANT_MISMATCH'; end if; end $$;
insert into organization_capabilities values ('${org}','CUSTOMER_SUPPORT','ENABLED');
insert into agent_runs(id,organization_id,status,requested_by_actor_id) values ('${run}','${org}','WAITING_APPROVAL','${requester}');
insert into agent_steps(id,organization_id,agent_run_id,status,output) values ('${step}','${org}','${run}','WAITING_APPROVAL','{"other":"preserved"}');
insert into actions(id,organization_id,status,requested_by_actor_id,action_type,consequence_class,scope_type,scope_key,metadata,target)
 values ('${action}','${org}','PROPOSED','${requester}','ATTACH_SUPPORT_EVIDENCE','OPERATIONAL','ORGANIZATION',
  'customer-support:${caseId}','{"capabilityInvocation":{"capabilityKey":"enerlectra.support","operationKey":"attach_evidence","contractVersion":1}}','${JSON.stringify(target)}');
insert into agent_approval_requests(id,organization_id,agent_run_id,agent_step_id,action_id,status,requested_by_actor_id,consequence_class)
 values ('${approval}','${org}','${run}','${step}','${action}','PENDING','${requester}','OPERATIONAL');
`);
    const baseline=await readFile(new URL('./reviewed-approval-baseline.fixture.sql',import.meta.url),'utf8');
    const patch=await readFile(new URL('./support-reviewed-approval-patch.sql',import.meta.url),'utf8');
    await db.exec(baseline);
    await db.exec(patch);
    const decide=async expected=>(await db.query("select public.decide_agent_approval_with_target($1,$2,'APPROVED',null,$3::jsonb) result",
      [approval,org,expected===null?null:JSON.stringify(expected)])).rows[0].result;
    await assert.rejects(decide(null),/AGENT_APPROVAL_TARGET_REVIEW_REQUIRED/);
    await assert.rejects(decide({...target,evidence:{...target.evidence,id:id(80)}}),/AGENT_APPROVAL_TARGET_CHANGED/);
    assert.equal((await db.query('select status from actions')).rows[0].status,'PROPOSED');
    assert.equal((await decide(target)).status,'APPROVED');
    const row=(await db.query('select output from agent_steps')).rows[0].output;
    assert.deepEqual(row.reviewedNativeTarget,target);
    assert.equal(row.other,'preserved');
    assert.equal((await db.query('select count(*)::int n from agent_wakeups')).rows[0].n,1);
    await assert.rejects(db.exec(patch),/NATIVE_SUPPORT_APPROVAL_BASELINE_CHANGED/);
    await db.exec('rollback');
  } finally {await db.close();}
});
