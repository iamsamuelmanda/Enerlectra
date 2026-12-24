-- 154: restore the lease-independent, evidence-bound completed replay path.
-- Migration 137 replaced the Ellie execution RPC and accidentally moved the
-- completed replay check behind the live run/step lease checks. A completed
-- replay is read-only, but must still bind tenant, action, run, execution step,
-- proposal step, human authorization, system attempt, receipt and work item.

do $$
declare
  v_def text;
  v_marker text := $marker$  select * into v_run
  from public.agent_runs
  where id=p_agent_run_id and organization_id=p_organization_id
    and status='RUNNING' and lease_token=p_run_lease_token
    and lease_expires_at>now() and cancellation_requested_at is null
  for update;
$marker$;
  v_replay text := $replay$  -- A completed replay is read-only and therefore does
  -- not require a live execution lease. Bind every supplied identity to the
  -- original execution and require its durable success evidence.
  select * into v_action
  from public.actions
  where id=p_action_id and organization_id=p_organization_id
  for update;
  if found
     and v_action.action_type='CREATE_FOLLOW_UP_WORK_ITEM'
     and v_action.consequence_class='OPERATIONAL'
     and v_action.status='SUCCEEDED'
     and v_action.authorized_by_actor_id is not null
     and v_action.authorized_at is not null
     and exists (
       select 1 from public.memberships m
       join public.actors a on a.id=m.actor_id
       where m.organization_id=p_organization_id
         and m.actor_id=v_action.authorized_by_actor_id
         and m.status='ACTIVE' and a.status='ACTIVE'
     )
     and exists (
       select 1 from public.agent_runs r
       where r.id=p_agent_run_id and r.organization_id=p_organization_id
     )
     and exists (
       select 1
       from public.agent_steps execution_step
       join public.agent_steps proposal_step
         on proposal_step.id::text=v_action.metadata->>'planStepId'
        and proposal_step.organization_id=p_organization_id
        and proposal_step.agent_run_id=p_agent_run_id
        and proposal_step.step_type='PLAN_OPERATIONAL_RESPONSE'
        and proposal_step.status='SUCCEEDED'
        and proposal_step.sequence_number<execution_step.sequence_number
       where execution_step.id=p_agent_step_id
         and execution_step.organization_id=p_organization_id
         and execution_step.agent_run_id=p_agent_run_id
     )
     and v_action.metadata->>'proposalSource'='ELLIE_EVIDENCE_BACKED_OPERATIONAL_PLAN'
     and v_action.metadata->>'agentRunId'=p_agent_run_id::text
  then
    select * into v_attempt
    from public.action_attempts
    where organization_id=p_organization_id and action_id=p_action_id
      and execution_idempotency_key=p_execution_idempotency_key
      and status='SUCCEEDED' and executor_type='SYSTEM'
    for update;
    if found and exists (
      select 1 from public.agent_execution_receipts receipt
      where receipt.organization_id=p_organization_id
        and receipt.action_attempt_id=v_attempt.id
        and receipt.receipt_type='SYSTEM_ACTION_SUCCEEDED'
    ) then
      select actor_id into v_system_actor_id
      from private.agent_system_principals
      where principal_key='enerlectra.ellie';
      select * into v_source
      from public.work_items
      where organization_id=p_organization_id and id=v_action.work_item_id;
      select * into v_existing
      from public.work_items
      where organization_id=p_organization_id
        and idempotency_key='agent-action:'||p_action_id::text;
      if found and v_source.id is not null
         and v_existing.situation_id=v_source.situation_id
         and v_existing.created_by_actor_id=v_system_actor_id then
        return jsonb_build_object(
          'status','ALREADY_CREATED','work_item_id',v_existing.id,
          'system_actor_id',v_system_actor_id,'action_id',p_action_id
        );
      end if;
    end if;
  end if;

$replay$;
begin
  select pg_get_functiondef('public.execute_ellie_follow_up_work_item(uuid,uuid,uuid,uuid,uuid,uuid,text)'::regprocedure)
    into v_def;
  if position(v_marker in v_def)=0 then
    -- Production may already contain this replay block under its historical
    -- migration identity. Treat that exact implementation as reconciled.
    if position('A completed replay is read-only and therefore does' in v_def)>0 then
      return;
    end if;
    raise exception 'ELLIE_REPLAY_MIGRATION_ANCHOR_NOT_FOUND';
  end if;
  v_def := replace(v_def, v_marker, v_replay || v_marker);
  execute v_def;
end $$;
