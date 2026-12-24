-- Isolated candidate: preserve the existing trigger and all other admission checks.
-- A single-use private row attests that the native admission transaction already
-- validated the leased run, canonical source, native target and current grants.
begin;
set local lock_timeout='1s';
set local statement_timeout='10s';
create table private.native_support_proposal_fences (
 action_id uuid primary key,
 organization_id uuid not null,
 principal_actor_id uuid not null,
 scope_key text not null,
 request_key text not null,
 target jsonb not null,
 metadata jsonb not null
);
alter table private.native_support_proposal_fences enable row level security;
revoke all on private.native_support_proposal_fences from public,anon,authenticated,service_role;

do $patch$
declare
 v_oid oid:=to_regprocedure('private.enforce_action_integrity()');
 v_original text;
 v_anchor text:=$match$    v_has_create := private.has_org_permission(new.organization_id, 'action.create');
    if not v_has_create then raise exception 'ACTION_CREATE_PERMISSION_REQUIRED'; end if;
    if not private.is_active_member(new.organization_id) then raise exception 'ACTIVE_ORG_MEMBERSHIP_REQUIRED'; end if;$match$;
begin
 if (select md5(prosrc) from pg_proc where oid=v_oid) is distinct from '3f48ee93a512982c89eb1a0f25b14f99'
 then raise exception 'NATIVE_SUPPORT_ACTION_GUARD_BASELINE_CHANGED'; end if;
 v_original:=pg_get_functiondef(v_oid);
 -- The first occurrence is the INSERT membership check. Every other
 -- occurrence, including the existing approval decision, stays unchanged.
 if strpos(v_original,v_anchor)=0 or strpos(v_original,v_anchor)>strpos(v_original,'if tg_op = ''UPDATE''') then
  raise exception 'NATIVE_SUPPORT_ACTION_GUARD_ANCHOR_CHANGED';
 end if;
 execute overlay(v_original placing $insert$
    if new.action_type='ATTACH_SUPPORT_EVIDENCE' then
      if not v_is_system or new.work_item_id is not null or new.scope_type is distinct from 'ORGANIZATION'
        or new.consequence_class is distinct from 'OPERATIONAL'
        or v_actor_id is distinct from private.require_ellie_operational_principal(new.organization_id)
      then raise exception 'NATIVE_SUPPORT_PROPOSAL_NOT_ADMITTED' using errcode='42501'; end if;
      delete from private.native_support_proposal_fences f
       where f.action_id=new.id and f.organization_id=new.organization_id and f.principal_actor_id=v_actor_id
        and f.scope_key=new.scope_key and f.request_key=new.idempotency_key
        and f.target=new.target and f.metadata=new.metadata;
      if not found then raise exception 'NATIVE_SUPPORT_PROPOSAL_NOT_ADMITTED' using errcode='42501'; end if;
    else
      v_has_create := private.has_org_permission(new.organization_id, 'action.create');
      if not v_has_create then raise exception 'ACTION_CREATE_PERMISSION_REQUIRED'; end if;
      if not private.is_active_member(new.organization_id) then raise exception 'ACTIVE_ORG_MEMBERSHIP_REQUIRED'; end if;
    end if;$insert$ from strpos(v_original,v_anchor) for length(v_anchor));
end;
$patch$;
commit;
