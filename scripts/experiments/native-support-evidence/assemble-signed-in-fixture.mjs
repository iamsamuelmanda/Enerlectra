import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const dir = new URL('./',import.meta.url);
const read = file => readFile(new URL(file,dir),'utf8');
const withoutOuterTransaction = s => s.replace(/^begin;[ \t]*$/m,'').replace(/^commit;[ \t]*$/m,'');
const functionBody = (s, fn) => {
  const marker='CREATE OR REPLACE FUNCTION '+fn+'(';
  const start=s.indexOf(marker);
  const end=s.indexOf('$function$;',start);
  if(start<0||end<0||s.indexOf(marker,start+marker.length)!==-1) throw new Error('Missing or ambiguous baseline function: '+fn);
  return s.slice(start,end+'$function$;'.length);
};

export async function assembleSupportFixture(runId) {
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(runId)) throw new Error('Use an exact lower-case v4 fixture ID');
  const dbGuard=await read('action-guard-baseline.fixture.sql');
  const approval=await read('reviewed-approval-baseline.fixture.sql');
  const originalGuard=functionBody(dbGuard,'private.enforce_action_integrity');
  const originalApproval=functionBody(approval,'public.decide_agent_approval_with_target');
  const names=[
    'support-evidence-writer.sql','staff-support-evidence-rpc.sql','support-proposal-identity-guard.sql',
    'support-reviewed-approval-patch.sql','admit-native-support-evidence.sql','queue-support-evidence-review.sql',
    'ellie-support-evidence-executor.sql','list-support-evidence-candidates.sql',
  ];
  const parts=await Promise.all(names.map(read));
  const version=createHash('sha256').update('native-support-browser-required-v1\n'+parts.join('\n')).digest('hex');
  const checks=`
if (select max(version) from supabase_migrations.schema_migrations) is distinct from '20261204202005' then
 raise exception 'NATIVE_SUPPORT_TEST_BASELINE_MISMATCH';
end if;`;
  const live=`
create table private.native_support_fixture_marker(
 run_id uuid primary key, code_fingerprint text not null, guard_hash text not null, approval_hash text not null
);
create table private.native_support_fixture_tenants(
 organization_id uuid primary key references public.organizations(id) on delete cascade,
 run_id uuid not null references private.native_support_fixture_marker(run_id) on delete cascade
);
alter table private.native_support_fixture_marker enable row level security;
alter table private.native_support_fixture_tenants enable row level security;
revoke all on private.native_support_fixture_marker,private.native_support_fixture_tenants from public,anon,authenticated,service_role;
insert into private.native_support_fixture_marker
select '${runId}'::uuid,'${version}',
  (select md5(prosrc) from pg_proc where oid=to_regprocedure('private.enforce_action_integrity()')),
  (select md5(prosrc) from pg_proc where oid=to_regprocedure('public.decide_agent_approval_with_target(uuid,uuid,text,text,jsonb)'));
create function public.native_support_fixture_status() returns uuid
language sql stable security definer set search_path='' as $f$
 select run_id from private.native_support_fixture_marker
 where current_setting('request.jwt.claim.role',true)='service_role' or auth.jwt()->>'role'='service_role';
$f$;
create function public.native_support_fixture_browser_required() returns boolean
language sql stable security definer set search_path='' as $fn$
 select exists(select 1 from private.native_support_fixture_marker);
$fn$;
revoke all on function public.native_support_fixture_browser_required() from public,anon,authenticated;
grant execute on function public.native_support_fixture_browser_required() to service_role;
create function public.register_native_support_fixture_tenant(p_run uuid,p_org uuid) returns boolean
language plpgsql security definer set search_path='' as $f$
begin
 if auth.jwt()->>'role' is distinct from 'service_role' or not exists(
  select 1 from private.native_support_fixture_marker where run_id=p_run
 ) or not exists(select 1 from public.organizations where id=p_org and name like 'CI Native Support Harness %')
 then raise exception 'NATIVE_SUPPORT_TEST_TENANT_INVALID'; end if;
 insert into private.native_support_fixture_tenants values(p_org,p_run) on conflict do nothing;
 return true;
end;
$f$;
create function public.native_support_fixture_link_count(p_run uuid,p_org uuid,p_case uuid) returns integer
language plpgsql stable security definer set search_path='' as $f$
begin
 if auth.jwt()->>'role' is distinct from 'service_role' or not exists(
  select 1 from private.native_support_fixture_tenants where organization_id=p_org and run_id=p_run
 ) then raise exception 'NATIVE_SUPPORT_TEST_TENANT_INVALID'; end if;
 return (select count(*)::integer from private.support_case_evidence_links where organization_id=p_org and case_id=p_case);
end;
$f$;
revoke all on function public.native_support_fixture_status(),public.register_native_support_fixture_tenant(uuid,uuid),
 public.native_support_fixture_link_count(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.native_support_fixture_status(),public.register_native_support_fixture_tenant(uuid,uuid),
 public.native_support_fixture_link_count(uuid,uuid,uuid) to service_role;
`;
  const setup=`begin;
set local lock_timeout='1s';
set local statement_timeout='10s';
do $fixture$ begin
 ${checks}
 if to_regclass('private.native_support_fixture_marker') is not null
  or to_regclass('private.support_case_evidence_links') is not null
  or to_regprocedure('public.queue_ellie_support_evidence_review(uuid,uuid,uuid)') is not null
  or to_regprocedure('public.list_support_evidence_candidates(uuid,uuid)') is not null
  or to_regprocedure('public.native_support_fixture_browser_required()') is not null
  or to_regprocedure('private.bind_monitoring_verified_outcome_to_asset()') is not null
  or exists(select 1 from public.organization_capabilities where upper(capability_key::text)='INVENTORY')
  or exists(select 1 from public.organization_policies where policy_key='support_evidence_attachment_enabled')
 then raise exception 'NATIVE_SUPPORT_TEST_BASELINE_OCCUPIED'; end if;
end $fixture$;
${parts.map(withoutOuterTransaction).join('\n')}
${live}
commit;`;
  const teardown=`begin;
set local lock_timeout='1s';
set local statement_timeout='10s';
do $fixture$ begin
 ${checks}
 if not exists(select 1 from private.native_support_fixture_marker
  where run_id='${runId}' and code_fingerprint='${version}'
  and guard_hash=(select md5(prosrc) from pg_proc where oid=to_regprocedure('private.enforce_action_integrity()'))
  and approval_hash=(select md5(prosrc) from pg_proc where oid=to_regprocedure('public.decide_agent_approval_with_target(uuid,uuid,text,text,jsonb)')))
  or exists(select 1 from private.native_support_proposal_fences)
  or exists(select 1 from public.organization_policies where policy_key='support_evidence_attachment_enabled')
  or exists(select 1 from private.support_case_evidence_links l
    where not exists(select 1 from private.native_support_fixture_tenants t
      where t.organization_id=l.organization_id and t.run_id='${runId}'))
 then raise exception 'NATIVE_SUPPORT_TEST_TEARDOWN_REFUSED'; end if;
end $fixture$;
drop function public.native_support_fixture_status();
drop function public.native_support_fixture_browser_required();
drop function public.register_native_support_fixture_tenant(uuid,uuid);
drop function public.native_support_fixture_link_count(uuid,uuid,uuid);
drop function public.queue_ellie_support_evidence_review(uuid,uuid,uuid);
drop function public.list_support_evidence_candidates(uuid,uuid);
drop function public.admit_ellie_native_support_evidence(uuid,uuid,uuid,uuid,uuid,uuid,jsonb);
drop function public.execute_ellie_attach_support_evidence(uuid,uuid,uuid,uuid,uuid,uuid,text);
drop function public.attach_native_support_evidence(uuid,uuid,uuid,text,uuid);
drop function private.attach_support_case_evidence(uuid,uuid,uuid,text,uuid);
drop function private.commit_support_case_evidence(uuid,uuid,uuid,text,uuid,uuid,uuid,timestamptz);
drop function private.lock_support_evidence_source(uuid,text,uuid);
${originalGuard}
${originalApproval}
drop table private.native_support_fixture_tenants;
drop table private.native_support_fixture_marker;
drop table private.native_support_proposal_fences;
drop table private.support_case_evidence_links;
do $fixture$ begin
 if (select md5(prosrc) from pg_proc where oid=to_regprocedure('private.enforce_action_integrity()'))
    is distinct from '3f48ee93a512982c89eb1a0f25b14f99'
  or (select md5(prosrc) from pg_proc where oid=to_regprocedure('public.decide_agent_approval_with_target(uuid,uuid,text,text,jsonb)'))
    is distinct from '4738b0063693d821a7f19feb89cbbd0c'
 then raise exception 'NATIVE_SUPPORT_TEST_RESTORE_FAILED'; end if;
end $fixture$;
commit;`;
  return {setup,teardown,version};
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const [mode,runId]=process.argv.slice(2);
  if(mode!=='setup'&&mode!=='teardown') throw new Error('Choose setup or teardown');
  process.stdout.write((await assembleSupportFixture(runId))[mode]);
}
