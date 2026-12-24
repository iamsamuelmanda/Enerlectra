-- 076: bind approval decisions to the tenant resolved by the API request.
revoke all on function public.decide_agent_approval(uuid,text,text) from public, anon, authenticated, service_role;
drop function public.decide_agent_approval(uuid,text,text);

-- 075: human approval decision and run resumption in one transaction.
-- The authenticated actor is resolved from the JWT and must hold the existing
-- action.authorize permission. The action integrity trigger remains authoritative.

create or replace function public.decide_agent_approval(
  p_approval_id uuid,
  p_decision text,
  p_decision_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid;
  v_approval public.agent_approval_requests%rowtype;
  v_run public.agent_runs%rowtype;
  v_action public.actions%rowtype;
  v_wakeup_id uuid;
  v_now timestamptz := now();
begin
  v_actor := private.current_actor_id();
  if v_actor is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
  if p_decision not in ('APPROVED','REJECTED') then raise exception 'INVALID_AGENT_APPROVAL_DECISION'; end if;
  if p_decision_reason is not null and length(p_decision_reason) > 2000 then
    raise exception 'INVALID_AGENT_APPROVAL_REASON';
  end if;

  select * into v_approval
    from public.agent_approval_requests
   where id = p_approval_id
   for update;
  if not found then return jsonb_build_object('status','NOT_FOUND'); end if;

  if not private.is_active_member(v_approval.organization_id) then
    raise exception 'ACTIVE_ORG_MEMBERSHIP_REQUIRED';
  end if;
  if not private.has_org_permission(v_approval.organization_id, 'action.authorize') then
    raise exception 'ACTION_AUTHORIZE_PERMISSION_REQUIRED';
  end if;

  select * into v_run
    from public.agent_runs
   where id = v_approval.agent_run_id
     and organization_id = v_approval.organization_id
   for update;
  if not found then raise exception 'AGENT_APPROVAL_RUN_NOT_FOUND'; end if;
  if v_approval.status <> 'PENDING' then
    return jsonb_build_object('status',v_approval.status,'run_status',v_run.status);
  end if;
  if v_run.status <> 'WAITING_APPROVAL' then
    raise exception 'AGENT_RUN_NOT_WAITING_FOR_APPROVAL';
  end if;

  if v_actor = v_approval.requested_by_actor_id
     or v_actor = v_run.requested_by_actor_id then
    raise exception 'AGENT_APPROVAL_SEPARATION_OF_DUTIES_REQUIRED';
  end if;

  if v_approval.expires_at is not null and v_approval.expires_at <= v_now then
    update public.agent_approval_requests
       set status = 'EXPIRED', decided_at = v_now
     where id = v_approval.id;
    update public.agent_runs
       set status = 'FAILED', error_code = 'AGENT_APPROVAL_EXPIRED',
           finished_at = v_now, updated_at = v_now
     where id = v_run.id and organization_id = v_run.organization_id;
    update public.agent_steps
       set status = case when id = v_approval.agent_step_id then 'FAILED' else 'CANCELLED' end,
           error_code = 'AGENT_APPROVAL_EXPIRED', finished_at = v_now,
           lease_token = null, lease_expires_at = null, updated_at = v_now
     where organization_id = v_run.organization_id and agent_run_id = v_run.id
       and status in ('PENDING','WAITING_APPROVAL','CLAIMED');
    return jsonb_build_object('status','EXPIRED','run_status','FAILED');
  end if;

  if p_decision = 'APPROVED' and v_approval.action_id is not null then
    select * into v_action
      from public.actions
     where id = v_approval.action_id
       and organization_id = v_approval.organization_id
     for update;
    if not found then raise exception 'AGENT_APPROVAL_ACTION_NOT_FOUND'; end if;
    if v_action.status <> 'PROPOSED' then raise exception 'ACTION_NOT_AUTHORIZABLE'; end if;

    update public.actions
       set status = 'AUTHORIZED',
           authorized_by_actor_id = v_actor,
           authorized_at = v_now
     where id = v_action.id and organization_id = v_approval.organization_id
       and status = 'PROPOSED';
  end if;

  update public.agent_approval_requests
     set status = p_decision,
         decision_actor_id = v_actor,
         decision_reason = p_decision_reason,
         decided_at = v_now
   where id = v_approval.id and status = 'PENDING';

  if p_decision = 'APPROVED' then
    update public.agent_runs
       set status = 'QUEUED', available_at = v_now, error_code = null,
           updated_at = v_now
     where id = v_run.id and organization_id = v_run.organization_id;
    if v_approval.agent_step_id is not null then
      update public.agent_steps
         set status = 'PENDING', available_at = v_now, error_code = null,
             finished_at = null, updated_at = v_now
       where id = v_approval.agent_step_id
         and organization_id = v_approval.organization_id
         and agent_run_id = v_approval.agent_run_id
         and status = 'WAITING_APPROVAL';
    end if;
    insert into public.agent_wakeups(
      organization_id, agent_run_id, wakeup_type, deduplication_key, payload
    ) values (
      v_approval.organization_id, v_approval.agent_run_id, 'APPROVAL_DECISION',
      'approval:' || v_approval.id::text || ':decision',
      jsonb_build_object('approval_id',v_approval.id,'decision','APPROVED')
    )
    on conflict (organization_id,deduplication_key) do nothing
    returning id into v_wakeup_id;
    if v_wakeup_id is null then
      select id into v_wakeup_id from public.agent_wakeups
       where organization_id = v_approval.organization_id
         and deduplication_key = 'approval:' || v_approval.id::text || ':decision';
    end if;
    return jsonb_build_object('status','APPROVED','run_status','QUEUED','wakeup_id',v_wakeup_id);
  end if;

  update public.agent_runs
     set status = 'FAILED', error_code = 'AGENT_APPROVAL_REJECTED',
         finished_at = v_now, updated_at = v_now
   where id = v_run.id and organization_id = v_run.organization_id;
  update public.agent_steps
     set status = case when id = v_approval.agent_step_id then 'FAILED' else 'CANCELLED' end,
         error_code = 'AGENT_APPROVAL_REJECTED', finished_at = v_now,
         lease_token = null, lease_expires_at = null, updated_at = v_now
   where organization_id = v_run.organization_id and agent_run_id = v_run.id
     and status in ('PENDING','WAITING_APPROVAL','CLAIMED');
  return jsonb_build_object('status','REJECTED','run_status','FAILED');
end;
$$;

revoke all on function public.decide_agent_approval(uuid,text,text) from public, anon, service_role;
grant execute on function public.decide_agent_approval(uuid,text,text) to authenticated;
