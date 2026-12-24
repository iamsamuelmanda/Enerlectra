-- 218: Require reviewed Support approvals at the durable action boundary
-- and revalidate the reviewer's source-read authority before the effect.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table private.native_support_approval_fences (
 action_id uuid primary key,
 organization_id uuid not null,
 decision_actor_id uuid not null,
 authorized_at timestamptz not null,
 reviewed_target jsonb not null
);
alter table private.native_support_approval_fences enable row level security;
revoke all on private.native_support_approval_fences from public, anon, authenticated, service_role;

create function private.enforce_native_support_action_update()
returns trigger language plpgsql security definer set search_path = '' as $guard$
begin
 if old.action_type is distinct from 'ATTACH_SUPPORT_EVIDENCE'
    and new.action_type is distinct from 'ATTACH_SUPPORT_EVIDENCE' then return new; end if;

 if old.status is not distinct from new.status
    and old.authorized_by_actor_id is not distinct from new.authorized_by_actor_id
    and old.authorized_at is not distinct from new.authorized_at then return new; end if;

 if old.status = 'PROPOSED' and new.status = 'AUTHORIZED' then
   delete from private.native_support_approval_fences f
    where f.action_id=new.id and f.organization_id=new.organization_id
     and f.decision_actor_id=new.authorized_by_actor_id
     and f.authorized_at=new.authorized_at
     and f.reviewed_target=new.target;
   if found then return new; end if;
   raise exception 'NATIVE_SUPPORT_REVIEW_REQUIRED' using errcode='42501';
 end if;

 -- The existing action and worker guards still enforce valid system
 -- transitions, lease ownership, a live approval and actual execution receipts.
 if auth.jwt()->>'role' is distinct from 'service_role'
    or old.authorized_by_actor_id is distinct from new.authorized_by_actor_id
    or old.authorized_at is distinct from new.authorized_at then
   raise exception 'NATIVE_SUPPORT_WORKER_REQUIRED' using errcode='42501';
 end if;
 return new;
end;
$guard$;
revoke all on function private.enforce_native_support_action_update() from public, anon, authenticated, service_role;
create trigger native_support_reviewed_action_update
before update of status, authorized_by_actor_id, authorized_at on public.actions
for each row execute function private.enforce_native_support_action_update();

do $patch$
declare
 approval_oid oid:=pg_catalog.to_regprocedure('public.decide_agent_approval_with_target(uuid,uuid,text,text,jsonb)');
 execution_oid oid:=pg_catalog.to_regprocedure('public.execute_ellie_attach_support_evidence(uuid,uuid,uuid,uuid,uuid,uuid,text)');
 approve_def text;
 execute_def text;
 approve_anchor text:=$anchor$    update public.actions set status='AUTHORIZED',authorized_by_actor_id=v_actor,authorized_at=v_now$anchor$;
 execution_anchor text:=$anchor$ perform private.assert_native_customer_actor(p_organization_id,v_action.authorized_by_actor_id,array['action.authorize','customer.read']);$anchor$;
begin
 if (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc where oid=approval_oid) is distinct from '1e95ea4f19c59602261c1b3abb59ae22'
    or (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc where oid=execution_oid) is distinct from 'bb01fba3dcb61ecdcaa90fa0e78054b1' then
   raise exception 'NATIVE_SUPPORT_REVIEW_BASELINE_CHANGED';
 end if;
 approve_def:=pg_catalog.pg_get_functiondef(approval_oid);
 execute_def:=pg_catalog.pg_get_functiondef(execution_oid);
 if pg_catalog.cardinality(pg_catalog.string_to_array(approve_def,approve_anchor))<>2
    or pg_catalog.cardinality(pg_catalog.string_to_array(execute_def,execution_anchor))<>2 then
   raise exception 'NATIVE_SUPPORT_REVIEW_ANCHOR_CHANGED';
 end if;
 execute pg_catalog.replace(approve_def,approve_anchor,$approval$
    if v_action.action_type='ATTACH_SUPPORT_EVIDENCE' then
      insert into private.native_support_approval_fences
       (action_id,organization_id,decision_actor_id,authorized_at,reviewed_target)
      values(v_action.id,p_organization_id,v_actor,v_now,p_expected_action_target);
    end if;
$approval$||approve_anchor);
 execute pg_catalog.replace(execute_def,execution_anchor,$execution$
 perform private.assert_native_customer_actor(p_organization_id,v_action.authorized_by_actor_id,
  array['action.authorize','customer.read','communication.read']);$execution$);
end;
$patch$;

commit;
