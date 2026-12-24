-- Enforce the existing independent reviewed-approval path at the
-- CREATE_CUSTOMER ledger boundary. Leave the Support trigger and execution
-- guards unchanged; the shared one-use fence remains private.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create function private.enforce_native_customer_reviewed_authorization()
returns trigger
language plpgsql
security definer
set search_path = ''
as $guard$
begin
  delete from private.native_support_approval_fences f
   where f.action_id = new.id
     and f.organization_id = new.organization_id
     and f.decision_actor_id = new.authorized_by_actor_id
     and f.authorized_at = new.authorized_at
     and f.reviewed_target = new.target;
  if not found then
    raise exception 'NATIVE_CUSTOMER_REVIEW_REQUIRED' using errcode = '42501';
  end if;
  return new;
end;
$guard$;

revoke all on function private.enforce_native_customer_reviewed_authorization() from public, anon, authenticated, service_role;
create trigger actions_native_customer_reviewed_authorization
before update of status on public.actions
for each row
when (old.action_type = 'CREATE_CUSTOMER' and old.status = 'PROPOSED' and new.status = 'AUTHORIZED')
execute function private.enforce_native_customer_reviewed_authorization();

-- Arm the existing private fence only where the shared approval transaction
-- already verified membership, independence, exact target and capability.
do $patch$
declare
  approval_oid oid := pg_catalog.to_regprocedure('public.decide_agent_approval_with_target(uuid,uuid,text,text,jsonb)');
  approval_def text;
  approval_anchor text := $anchor$    if v_action.action_type='ATTACH_SUPPORT_EVIDENCE' then
      insert into private.native_support_approval_fences$anchor$;
  reviewed_actions_anchor text := $anchor$    if v_action.action_type in ('ATTACH_SUPPORT_EVIDENCE','CREATE_CUSTOMER') then
      insert into private.native_support_approval_fences$anchor$;
begin
  if (select pg_catalog.md5(prosrc) from pg_catalog.pg_proc where oid = approval_oid)
    is distinct from 'b19a5cf2243e0d78d6d03a8af94d6604' then
    raise exception 'NATIVE_CUSTOMER_REVIEW_AUTHORIZATION_BASELINE_CHANGED';
  end if;
  approval_def := pg_catalog.pg_get_functiondef(approval_oid);
  if pg_catalog.cardinality(pg_catalog.string_to_array(approval_def, approval_anchor)) <> 2 then
    raise exception 'NATIVE_CUSTOMER_REVIEW_AUTHORIZATION_ANCHOR_CHANGED';
  end if;
  execute pg_catalog.replace(approval_def, approval_anchor, reviewed_actions_anchor);
end;
$patch$;

commit;
