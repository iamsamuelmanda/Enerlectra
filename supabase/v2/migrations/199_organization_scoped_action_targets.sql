-- Reconciles recovered organisation-action scope with released native migrations through 198.
-- Peekaboo already has the earlier draft columns; production does not.
-- Reuse the existing action ledger, tenant FK, permissions and trusted execution claim.
-- 199: allow the canonical action ledger to target an organisation-scoped
-- resource without manufacturing a synthetic situation or work item.
--
-- Work-item-scoped behaviour is unchanged. Organisation-scoped actions are
-- restricted to one explicit, immutable target identity and remain subject to
-- every existing lifecycle, tenant-isolation and authorisation guarantee.
--
-- This migration re-declares private.enforce_action_integrity() on top of the
-- current definition from migration 102 (service-role claim compatibility) and
-- adds scope handling. It does not revert the auth.jwt() fallback introduced
-- there, and every identity comparison is NULL-safe so a NULL work_item_id can
-- never silently skip immutability.

alter table public.actions
  add column if not exists scope_type text not null default 'WORK_ITEM',
  add column if not exists scope_key text;

alter table public.actions
  alter column work_item_id drop not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.actions'::regclass
      and conname = 'actions_scope_type_check'
  ) then
    alter table public.actions
      add constraint actions_scope_type_check
      check (scope_type in ('WORK_ITEM','ORGANIZATION'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.actions'::regclass
      and conname = 'actions_target_scope_ck'
  ) then
    alter table public.actions
      add constraint actions_target_scope_ck
      check (
        (scope_type = 'WORK_ITEM'
          and work_item_id is not null
          and scope_key is null)
        or
        (scope_type = 'ORGANIZATION'
          and work_item_id is null
          and scope_key is not null
          and length(btrim(scope_key)) between 1 and 120)
      );
  end if;
end $$;

create index if not exists actions_org_scope_idx
  on public.actions (organization_id, scope_type, scope_key, created_at desc)
  where scope_type = 'ORGANIZATION';

-- actions_work_item_tenant_fk is a composite foreign key whose default
-- MATCH SIMPLE semantics skip validation when work_item_id is NULL, so it
-- continues to protect work-item-scoped rows and does not reject organisation
-- scope. No FK is added for scope_key: the target identity is validated by the
-- executable invocation contract and by the execution function, and a foreign
-- key could not express the (capability_key) vocabulary without coupling the
-- ledger to one domain table.

create or replace function private.enforce_action_integrity()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_actor_id uuid;
  v_has_create boolean;
  v_has_authorize boolean;
  v_is_system boolean;
begin
  v_actor_id := private.current_actor_id();
  v_is_system := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(auth.jwt() ->> 'role', ''), '') = 'service_role';

  if tg_op = 'INSERT' then
    if new.status <> 'PROPOSED' then raise exception 'ACTION_MUST_START_PROPOSED'; end if;
    if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
    if new.requested_by_actor_id is distinct from v_actor_id then raise exception 'ACTION_REQUESTER_MUST_BE_CURRENT_ACTOR'; end if;
    v_has_create := private.has_org_permission(new.organization_id, 'action.create');
    if not v_has_create then raise exception 'ACTION_CREATE_PERMISSION_REQUIRED'; end if;
    if not private.is_active_member(new.organization_id) then raise exception 'ACTIVE_ORG_MEMBERSHIP_REQUIRED'; end if;

    -- The scope triple is validated here as well as by the table CHECK so an
    -- invalid scope fails with a domain error rather than a bare constraint.
    if new.scope_type = 'ORGANIZATION' and (
      new.work_item_id is not null
      or new.scope_key is null
      or length(btrim(new.scope_key)) not between 1 and 120
    ) then raise exception 'ACTION_SCOPE_TARGET_INVALID'; end if;
    if new.scope_type = 'WORK_ITEM' and (
      new.work_item_id is null or new.scope_key is not null
    ) then raise exception 'ACTION_SCOPE_TARGET_INVALID'; end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if old.status in ('SUCCEEDED','FAILED','CANCELLED') then raise exception 'ACTION_TERMINAL_IMMUTABLE'; end if;

    -- Identity is fixed even during authorization. NULL-safe comparison prevents
    -- a combined retarget-and-authorize update. `<>` against a NULL scope field evaluates
    -- to NULL, which would let an organisation-scoped action be retargeted
    -- after authorisation. `is distinct from` closes that hole.
    if (
      old.organization_id is distinct from new.organization_id
      or old.work_item_id is distinct from new.work_item_id
      or old.scope_type is distinct from new.scope_type
      or old.scope_key is distinct from new.scope_key
      or old.action_type is distinct from new.action_type
      or old.consequence_class is distinct from new.consequence_class
      or old.requested_by_actor_id is distinct from new.requested_by_actor_id
      or old.requested_at is distinct from new.requested_at
      or old.idempotency_key is distinct from new.idempotency_key
      or old.target is distinct from new.target
    ) then raise exception 'AUTHORIZED_ACTION_FIELDS_IMMUTABLE'; end if;

    -- Only the authorization transition may establish approval attribution.
    -- Executing, reconciling or cancelling an action cannot replace its approval.
    if not (old.status = 'PROPOSED' and new.status = 'AUTHORIZED') and (
      old.authorized_by_actor_id is distinct from new.authorized_by_actor_id
      or old.authorized_at is distinct from new.authorized_at
      or old.authorization_metadata is distinct from new.authorization_metadata
    ) then raise exception 'AUTHORIZED_ACTION_FIELDS_IMMUTABLE'; end if;

    if old.status = 'PROPOSED' and new.status = 'AUTHORIZED' then
      if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
      v_has_authorize := private.has_org_permission(new.organization_id, 'action.authorize');
      if not v_has_authorize then raise exception 'ACTION_AUTHORIZE_PERMISSION_REQUIRED'; end if;
      if new.authorized_by_actor_id is distinct from v_actor_id then raise exception 'AUTHORIZED_BY_MUST_BE_CURRENT_ACTOR'; end if;
      new.authorized_at := coalesce(new.authorized_at, now());
      new.authorization_metadata := coalesce(new.authorization_metadata, '{}'::jsonb)
        || jsonb_build_object('authorized_status', old.status, 'authorized_at', new.authorized_at,
          'authorized_by_actor_id', v_actor_id, 'action_type', old.action_type,
          'consequence_class', old.consequence_class,
          'scope_type', old.scope_type, 'scope_key', old.scope_key);
      return new;
    end if;

    if old.status = 'PROPOSED' and new.status = 'CANCELLED' then
      if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
      if not private.has_org_permission(new.organization_id, 'action.create') then raise exception 'ACTION_CREATE_PERMISSION_REQUIRED'; end if;
      new.completed_at := coalesce(new.completed_at, now());
      return new;
    end if;

    if old.status = 'AUTHORIZED' and new.status = 'EXECUTING' then
      if not v_is_system then
        if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
        if not private.has_org_permission(new.organization_id, 'work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
      end if;
      new.started_at := coalesce(new.started_at, now());
      return new;
    end if;

    if old.status = 'AUTHORIZED' and new.status = 'CANCELLED' then
      if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
      if not private.has_org_permission(new.organization_id, 'work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
      new.completed_at := coalesce(new.completed_at, now());
      return new;
    end if;

    if old.status = 'EXECUTING' and new.status in ('SUCCEEDED','FAILED','EXECUTION_UNKNOWN') then
      if not v_is_system then
        if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
        if not private.has_org_permission(new.organization_id, 'work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
      end if;
      if new.status in ('SUCCEEDED','FAILED') then new.completed_at := coalesce(new.completed_at, now()); else new.completed_at := null; end if;
      return new;
    end if;

    if old.status = 'EXECUTION_UNKNOWN' and new.status = 'EXECUTING' then
      if not v_is_system then
        if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
        if not private.has_org_permission(new.organization_id, 'work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
      end if;
      new.completed_at := null;
      new.started_at := coalesce(new.started_at, now());
      return new;
    end if;

    if old.status = 'EXECUTION_UNKNOWN' and new.status in ('SUCCEEDED','FAILED') then
      if not v_is_system then
        if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
        if not private.has_org_permission(new.organization_id, 'work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
      end if;
      new.completed_at := coalesce(new.completed_at, now());
      return new;
    end if;

    if old.status = 'EXECUTION_UNKNOWN' and new.status = 'CANCELLED' then
      if not v_is_system then
        if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
        if not private.has_org_permission(new.organization_id, 'work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
      end if;
      new.completed_at := coalesce(new.completed_at, now());
      return new;
    end if;

    raise exception 'INVALID_ACTION_TRANSITION: % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_action_integrity() from public, anon, authenticated;

-- The operational event projection from migration 141 assumed every action had
-- a work item. An organisation-scoped action has none, so redeclare the
-- projection with work-item resolution made optional. The event still records
-- the action, actor and history, and no synthetic work item is created.
create or replace function public.project_operational_source_record()
returns trigger language plpgsql security definer set search_path=pg_catalog,public
as $$
declare
  r jsonb:=to_jsonb(new);
  org_id uuid; source_record_id uuid; work_item_id uuid; action_id uuid; actor_id uuid;
  correlation_id uuid; causation_id uuid; event_type_value text; event_source text;
  source_value text; source_kind text; payload jsonb; provenance jsonb;
  observed_at_value timestamptz; observation_id uuid; event_id uuid;
  w public.work_items%rowtype; a public.actions%rowtype; ah public.action_history%rowtype;
  at public.action_attempts%rowtype; receipt public.agent_execution_receipts%rowtype;
  verification public.verifications%rowtype; work_evidence public.work_item_evidence%rowtype;
  situation public.situations%rowtype;
begin
  org_id:=(r->>'organization_id')::uuid; source_record_id:=(r->>'id')::uuid;
  if tg_table_name='work_item_history' then
    work_item_id:=(r->>'work_item_id')::uuid; actor_id:=nullif(r->>'actor_id','')::uuid;
    event_type_value:=r->>'event_type'; event_source:='enerlectra_workspace';
    source_value:='native_workspace_activity'; source_kind:='native_work_item_history';
    observed_at_value:=(r->>'occurred_at')::timestamptz;
    if (r->>'correlation_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      correlation_id:=(r->>'correlation_id')::uuid;
    end if;
    select * into w from public.work_items where organization_id=org_id and id=work_item_id;
    if not found then raise exception 'NATIVE_WORK_EVENT_WORK_ITEM_NOT_FOUND'; end if;
    payload:=jsonb_build_object('workItemId',w.id,'workType',w.work_type,'title',w.title,'priority',w.priority,
      'status',r->>'new_status','previousStatus',r->>'previous_status','assignedActorId',r->>'new_assigned_actor_id',
      'previousAssignedActorId',r->>'previous_assigned_actor_id','reason',r->>'reason',
      'historyEventType',event_type_value,'historyMetadata',coalesce(r->'metadata','{}'::jsonb));
  elsif tg_table_name='action_history' then
    select * into ah from public.action_history where organization_id=org_id and id=source_record_id;
    action_id:=ah.action_id; actor_id:=ah.actor_id; event_type_value:=ah.event_type;
    event_source:='enerlectra_workspace'; source_value:='native_action_activity';
    source_kind:='native_action_history'; observed_at_value:=ah.occurred_at; correlation_id:=ah.correlation_id;
    select * into a from public.actions where organization_id=org_id and id=action_id;
    if not found then raise exception 'NATIVE_ACTION_EVENT_ACTION_NOT_FOUND'; end if;
    work_item_id:=a.work_item_id;
    if work_item_id is not null then
      select * into w from public.work_items where organization_id=org_id and id=work_item_id;
      if not found then raise exception 'NATIVE_ACTION_EVENT_WORK_ITEM_NOT_FOUND'; end if;
    end if;
    if coalesce(ah.metadata->>'attempt_id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      select * into at from public.action_attempts where organization_id=org_id and id=(ah.metadata->>'attempt_id')::uuid;
      causation_id:=at.causation_id;
    end if;
    payload:=jsonb_build_object('actionId',a.id,'actionType',a.action_type,'consequenceClass',a.consequence_class,
      'actionStatus',a.status,'workItemId',w.id,'workType',w.work_type,'workTitle',w.title,
      'scopeType',a.scope_type,'scopeKey',a.scope_key,
      'historyEventType',ah.event_type,'previousStatus',ah.previous_status,'newStatus',ah.new_status,
      'reason',ah.reason,'historyMetadata',ah.metadata,
      'attempt',case when at.id is null then null else jsonb_build_object('id',at.id,'attemptNumber',at.attempt_number,
        'status',at.status,'executorType',at.executor_type,'externalSystem',at.external_system,
        'externalReference',at.external_reference,'resultCode',at.result_code,'resultSummary',at.result_summary,
        'errorCode',at.error_code,'errorSummary',at.error_summary) end);
  elsif tg_table_name='agent_execution_receipts' then
    select * into receipt from public.agent_execution_receipts where organization_id=org_id and id=source_record_id;
    if not found then raise exception 'EXECUTION_RECEIPT_NOT_FOUND'; end if;
    action_id:=receipt.action_id;
    select * into a from public.actions where organization_id=org_id and id=action_id;
    if not found then raise exception 'EXECUTION_RECEIPT_ACTION_NOT_FOUND'; end if;
    work_item_id:=a.work_item_id;
    if work_item_id is not null then
      select * into w from public.work_items where organization_id=org_id and id=work_item_id;
    end if;
    select * into at from public.action_attempts where organization_id=org_id and id=receipt.action_attempt_id;
    event_type_value:='EXECUTION_RECEIPT_RECORDED'; event_source:='enerlectra_execution';
    source_value:='execution_receipt'; source_kind:='execution_receipt';
    observed_at_value:=receipt.recorded_at; correlation_id:=at.correlation_id; causation_id:=at.causation_id;
    payload:=jsonb_build_object('receiptId',receipt.id,'receiptType',receipt.receipt_type,'actionId',a.id,
      'actionType',a.action_type,'consequenceClass',a.consequence_class,'workItemId',w.id,
      'agentRunId',receipt.agent_run_id,'agentStepId',receipt.agent_step_id,
      'actionAttemptId',receipt.action_attempt_id,'externalReference',receipt.external_reference,
      'resultDigest',receipt.result_digest,'evidence',receipt.evidence);
  elsif tg_table_name='verifications' then
    select * into verification from public.verifications where organization_id=org_id and id=source_record_id;
    if not found then raise exception 'OUTCOME_VERIFICATION_NOT_FOUND'; end if;
    work_item_id:=verification.work_item_id; action_id:=verification.action_id;
    if action_id is not null then
      select * into a from public.actions where organization_id=org_id and id=action_id;
      if not found then raise exception 'OUTCOME_VERIFICATION_ACTION_NOT_FOUND'; end if;
      if work_item_id is null then work_item_id:=a.work_item_id; end if;
    end if;
    if work_item_id is not null then
      select * into w from public.work_items where organization_id=org_id and id=work_item_id;
    elsif verification.situation_id is not null then
      select * into situation from public.situations where organization_id=org_id and id=verification.situation_id;
    end if;
    actor_id:=verification.verified_by_actor_id; event_type_value:='OUTCOME_VERIFICATION_RECORDED';
    event_source:='enerlectra_verification'; source_value:='verification'; source_kind:='outcome_verification';
    observed_at_value:=verification.verified_at; causation_id:=verification.event_id;
    payload:=jsonb_build_object('verificationId',verification.id,'verificationType',verification.verification_type,
      'status',verification.status,'verifiedAt',verification.verified_at,'verifiedByActorId',verification.verified_by_actor_id,
      'workItemId',verification.work_item_id,'actionId',verification.action_id,
      'observationId',verification.observation_id,'eventId',verification.event_id,'result',verification.result);
  elsif tg_table_name='work_item_evidence' then
    select * into work_evidence from public.work_item_evidence where organization_id=org_id and id=source_record_id;
    if not found then raise exception 'WORK_ITEM_EVIDENCE_NOT_FOUND'; end if;
    work_item_id:=work_evidence.work_item_id;
    select * into w from public.work_items where organization_id=org_id and id=work_item_id;
    if not found then raise exception 'WORK_ITEM_EVIDENCE_WORK_NOT_FOUND'; end if;
    actor_id:=work_evidence.recorded_by_actor_id; event_type_value:='WORK_ITEM_EVIDENCE_RECORDED';
    event_source:='enerlectra_workspace'; source_value:='native_workspace_activity';
    source_kind:='native_work_item_evidence'; observed_at_value:=work_evidence.recorded_at;
    payload:=jsonb_build_object('evidenceId',work_evidence.id,'evidenceType',work_evidence.evidence_type,
      'statement',work_evidence.statement,'source',work_evidence.source,'recordedByActorId',work_evidence.recorded_by_actor_id,
      'recordedAt',work_evidence.recorded_at,'workItemId',w.id,'workType',w.work_type,
      'workTitle',w.title,'workStatus',w.status);
  else raise exception 'OPERATIONAL_SOURCE_TABLE_NOT_SUPPORTED';
  end if;

  provenance:=jsonb_build_object('kind',source_kind,'source_table',tg_table_name,
    'source_record_type',tg_table_name,'source_record_id',source_record_id,
    'work_item_id',work_item_id,'action_id',action_id,'actor_id',actor_id);
  if tg_table_name='work_item_history' then
    provenance:=provenance||jsonb_build_object('work_item_history_id',source_record_id);
  end if;
  if correlation_id is null and w.id is not null
     and coalesce(w.correlation_id,'') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    correlation_id:=w.correlation_id::uuid;
  end if;

  insert into public.observations(organization_id,actor_id,source,observation_type,observed_at,
    customer_id,site_id,asset_id,value,provenance,correlation_id)
  values(org_id,actor_id,event_source,event_type_value,coalesce(observed_at_value,now()),
    case when w.id is not null then w.customer_id else situation.customer_id end,
    case when w.id is not null then w.site_id else situation.site_id end,
    case when w.id is not null then w.asset_id else situation.asset_id end,
    payload,provenance,correlation_id) returning id into observation_id;

  insert into public.events(organization_id,actor_id,event_type,occurred_at,source,
    customer_id,site_id,asset_id,source_observation_id,payload,provenance,correlation_id,causation_id)
  values(org_id,actor_id,event_type_value,coalesce(observed_at_value,now()),event_source,
    case when w.id is not null then w.customer_id else situation.customer_id end,
    case when w.id is not null then w.site_id else situation.site_id end,
    case when w.id is not null then w.asset_id else situation.asset_id end,
    observation_id,payload,provenance||jsonb_build_object('observation_id',observation_id),correlation_id,causation_id)
  returning id into event_id;

  perform public.enqueue_workspace_event_awareness(org_id,event_id,observation_id,source_value,
    tg_table_name,source_record_id,work_item_id,action_id,correlation_id,null);
  return new;
end;
$$;

revoke all on function public.project_operational_source_record()
  from public, anon, authenticated;

notify pgrst, 'reload schema';
