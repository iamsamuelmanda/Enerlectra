-- The system principal requests the action on the human's behalf. Keep the
-- existing verification RPCs, and enforce the same human boundary at both writes.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create function private.support_outcome_verifier_is_independent(
 p_org uuid,p_action uuid,p_verifier uuid,p_receipt uuid
) returns boolean
language plpgsql security invoker set search_path='' as $function$
declare
 v_action public.actions%rowtype;
 v_human_count bigint;
 v_verifier_is_requester boolean;
 v_requester_confirmed boolean;
begin
 select * into v_action from public.actions
  where organization_id=p_org and id=p_action;
 if not found or v_action.action_type<>'ATTACH_SUPPORT_EVIDENCE' then
  return true; -- existing foreign keys and RPCs enforce other action paths
 end if;
 if p_verifier is null or p_verifier in (v_action.requested_by_actor_id,v_action.authorized_by_actor_id) then
  return false;
 end if;
 select count(distinct run.requested_by_actor_id),
        pg_catalog.bool_or(run.requested_by_actor_id=p_verifier),
        pg_catalog.bool_and((v_action.metadata->>'requesterActorId') is not distinct from run.requested_by_actor_id::text)
  into v_human_count,v_verifier_is_requester,v_requester_confirmed
  from public.agent_execution_receipts receipt
  join public.action_attempts attempt on attempt.organization_id=receipt.organization_id
   and attempt.action_id=receipt.action_id and attempt.id=receipt.action_attempt_id
  join public.agent_runs run on run.id=receipt.agent_run_id and run.organization_id=receipt.organization_id
  where receipt.organization_id=p_org and receipt.action_id=p_action
   and (p_receipt is null or receipt.id=p_receipt)
   and receipt.receipt_type='SYSTEM_ACTION_SUCCEEDED' and receipt.evidence->>'status'='SUCCEEDED'
   and attempt.status='SUCCEEDED' and attempt.executor_type='SYSTEM'
   and attempt.metadata->>'agent_run_id'=run.id::text
   and attempt.metadata->>'agent_step_id'=receipt.agent_step_id::text;
 return v_human_count=1 and v_verifier_is_requester is false and v_requester_confirmed is true;
end;
$function$;

create function private.enforce_support_outcome_verification()
returns trigger language plpgsql security definer set search_path='' as $function$
begin
 if new.status='VERIFIED' and new.action_id is not null and
  not private.support_outcome_verifier_is_independent(new.organization_id,new.action_id,new.verified_by_actor_id,null)
 then raise exception 'VERIFICATION_VERIFIER_NOT_INDEPENDENT' using errcode='42501'; end if;
 return new;
end;
$function$;

create function private.enforce_support_receipt_verification()
returns trigger language plpgsql security definer set search_path='' as $function$
declare
 v_action uuid;
 v_verifier uuid;
begin
 select receipt.action_id, verification.verified_by_actor_id into v_action,v_verifier
  from public.agent_execution_receipts receipt
  join public.verifications verification
    on verification.organization_id=receipt.organization_id and verification.id=new.verification_id
  where receipt.organization_id=new.organization_id and receipt.id=new.receipt_id;
 if found and not private.support_outcome_verifier_is_independent(new.organization_id,v_action,v_verifier,new.receipt_id)
 then raise exception 'AGENT_RECEIPT_VERIFIER_NOT_INDEPENDENT' using errcode='42501'; end if;
 return new;
end;
$function$;

revoke all on function private.support_outcome_verifier_is_independent(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function private.enforce_support_outcome_verification() from public,anon,authenticated,service_role;
revoke all on function private.enforce_support_receipt_verification() from public,anon,authenticated,service_role;

create trigger support_outcome_independent_verifier
 before insert or update of status,action_id,organization_id,verified_by_actor_id on public.verifications
 for each row execute function private.enforce_support_outcome_verification();
create trigger support_receipt_independent_verifier
 before insert on public.agent_execution_receipt_verifications
 for each row execute function private.enforce_support_receipt_verification();
commit;
