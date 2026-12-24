-- Ensure the append-only completion-evidence record exists even on isolated
-- databases whose historical migration ledger was deliberately pruned.
create table if not exists public.work_item_evidence (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  work_item_id uuid not null,
  evidence_type text not null check (evidence_type in ('COMPLETION_STATEMENT')),
  statement text not null check (length(btrim(statement)) between 10 and 4000),
  source text not null default 'workspace',
  recorded_by_actor_id uuid not null references public.actors(id) on delete restrict,
  recorded_at timestamptz not null default now(),
  foreign key (organization_id,work_item_id) references public.work_items(organization_id,id) on delete restrict,
  unique (organization_id,id)
);
create index if not exists work_item_evidence_org_work_idx
  on public.work_item_evidence(organization_id,work_item_id,recorded_at desc);
alter table public.work_item_evidence enable row level security;
alter table public.work_item_evidence force row level security;
drop policy if exists work_item_evidence_select on public.work_item_evidence;
create policy work_item_evidence_select on public.work_item_evidence for select to authenticated
  using ((select private.has_org_permission(organization_id,'work.read')));
grant select on public.work_item_evidence to authenticated;
grant select,insert on public.work_item_evidence to service_role;
create or replace function private.prevent_work_item_evidence_mutation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  raise exception 'WORK_ITEM_EVIDENCE_APPEND_ONLY' using errcode='42501';
end;
$$;
revoke execute on function private.prevent_work_item_evidence_mutation() from public,anon,authenticated;
drop trigger if exists work_item_evidence_append_only on public.work_item_evidence;
create trigger work_item_evidence_append_only before update or delete on public.work_item_evidence
  for each row execute function private.prevent_work_item_evidence_mutation();
revoke truncate on public.work_item_evidence from service_role;

-- 141: connect action history, execution receipts, verification and derived
-- operational signals to the canonical tenant-scoped observation/event stream.
create unique index if not exists events_org_source_record_unique_idx
  on public.events(organization_id,(provenance->>'source_record_type'),(provenance->>'source_record_id'))
  where provenance ? 'source_record_type' and provenance ? 'source_record_id';

create table if not exists public.operational_signal_occurrences (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  work_item_id uuid not null,
  signal_type text not null check(length(btrim(signal_type)) between 1 and 120),
  signal_key text not null check(length(btrim(signal_key)) between 1 and 240),
  source_due_at timestamptz,
  observed_at timestamptz not null default now(),
  observation_id uuid not null,
  event_id uuid not null,
  created_at timestamptz not null default now(),
  unique(organization_id,id), unique(organization_id,signal_key),
  foreign key(organization_id,work_item_id) references public.work_items(organization_id,id) on delete restrict,
  foreign key(organization_id,observation_id) references public.observations(organization_id,id) on delete restrict,
  foreign key(organization_id,event_id) references public.events(organization_id,id) on delete restrict
);
create index if not exists operational_signal_occurrences_work_idx
  on public.operational_signal_occurrences(organization_id,work_item_id,observed_at desc);
alter table public.operational_signal_occurrences enable row level security;
alter table public.operational_signal_occurrences force row level security;
drop policy if exists operational_signal_occurrences_service_only on public.operational_signal_occurrences;
create policy operational_signal_occurrences_service_only on public.operational_signal_occurrences
  for all to service_role using(true) with check(true);
revoke all on public.operational_signal_occurrences from public,anon,authenticated;
grant all on public.operational_signal_occurrences to service_role;
drop trigger if exists operational_signal_occurrences_append_only on public.operational_signal_occurrences;
create trigger operational_signal_occurrences_append_only before update or delete
  on public.operational_signal_occurrences for each row
  execute function public.reject_agent_evidence_mutation();
revoke truncate on public.operational_signal_occurrences from service_role;

create or replace function public.enqueue_workspace_event_awareness(
  p_organization_id uuid,p_event_id uuid,p_observation_id uuid,p_source text,
  p_source_record_type text,p_source_record_id uuid,p_work_item_id uuid,
  p_action_id uuid,p_correlation_id uuid,p_signal_key text default null
) returns integer language plpgsql security definer set search_path=pg_catalog,public
as $$
declare
  rule public.agent_event_trigger_rules%rowtype;
  event_row public.events%rowtype;
  plan_step jsonb;
  step_index integer;
  run_id uuid;
  dedupe_key text;
  run_input jsonb;
  count_created integer:=0;
begin
  select * into event_row from public.events where organization_id=p_organization_id and id=p_event_id;
  if not found or event_row.source_observation_id is distinct from p_observation_id then
    raise exception 'WORKSPACE_EVENT_EVIDENCE_LINK_REQUIRED';
  end if;
  if p_source_record_type !~ '^[a-z][a-z0-9_]{1,79}$' or p_source_record_id is null then
    raise exception 'WORKSPACE_EVENT_SOURCE_IDENTITY_REQUIRED';
  end if;
  run_input:=jsonb_build_object('source',p_source,'eventId',p_event_id,'observationId',p_observation_id,
    'sourceRecordType',p_source_record_type,'sourceRecordId',p_source_record_id,
    'workItemId',p_work_item_id,'actionId',p_action_id,'signalKey',p_signal_key,
    'provenance',jsonb_build_object('source',p_source,'source_record_type',p_source_record_type,
      'source_record_id',p_source_record_id,'work_item_id',p_work_item_id,'action_id',p_action_id));
  for rule in
    select r.* from public.agent_event_trigger_rules r
     where r.organization_id=p_organization_id and r.enabled and r.connector_key is null
       and (r.event_type=event_row.event_type or (
         r.event_type='*' and not exists (
           select 1 from public.agent_event_trigger_rules exact_rule
            where exact_rule.organization_id=p_organization_id and exact_rule.enabled
              and exact_rule.connector_key is null and exact_rule.event_type=event_row.event_type
         )
       ))
     order by r.id
  loop
    dedupe_key:='native-event:'||p_source_record_id::text||':'||rule.id::text;
    insert into public.agent_runs(organization_id,agent_key,objective,status,idempotency_key,correlation_id,causation_id,input)
    values(p_organization_id,rule.agent_key,rule.objective,'QUEUED',dedupe_key,p_correlation_id,p_event_id,run_input)
    returning id into run_id;
    step_index:=0;
    for plan_step in select value from jsonb_array_elements(rule.plan)
    loop
      if jsonb_typeof(plan_step)<>'object'
        or coalesce(plan_step->>'step_key','') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'
        or coalesce(plan_step->>'step_type','') not in
          ('OBSERVE_OPERATIONAL_STATE','ANALYZE_OPERATIONAL_STATE','PLAN_OPERATIONAL_RESPONSE','REQUEST_APPROVAL')
        or jsonb_typeof(coalesce(plan_step->'input','{}'::jsonb))<>'object'
        or coalesce((plan_step->>'sequence_number')::integer,-1)<>step_index
        or coalesce((plan_step->>'max_attempts')::integer,5) not between 1 and 20
      then raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID'; end if;
      insert into public.agent_steps(organization_id,agent_run_id,step_key,sequence_number,step_type,input,max_attempts)
      values(p_organization_id,run_id,plan_step->>'step_key',step_index,plan_step->>'step_type',
        coalesce(plan_step->'input','{}'::jsonb),coalesce((plan_step->>'max_attempts')::integer,5));
      step_index:=step_index+1;
    end loop;
    if step_index<>4 then raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID'; end if;
    insert into public.agent_wakeups(organization_id,agent_run_id,wakeup_type,deduplication_key,payload)
    values(p_organization_id,run_id,'RUN_READY',dedupe_key,
      jsonb_build_object('eventId',p_event_id,'observationId',p_observation_id,
        'sourceRecordType',p_source_record_type,'sourceRecordId',p_source_record_id,
        'workItemId',p_work_item_id,'actionId',p_action_id,'signalKey',p_signal_key,'triggerRuleId',rule.id));
    count_created:=count_created+1;
  end loop;
  return count_created;
end;
$$;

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
    select * into w from public.work_items where organization_id=org_id and id=work_item_id;
    if not found then raise exception 'NATIVE_ACTION_EVENT_WORK_ITEM_NOT_FOUND'; end if;
    if coalesce(ah.metadata->>'attempt_id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      select * into at from public.action_attempts where organization_id=org_id and id=(ah.metadata->>'attempt_id')::uuid;
      causation_id:=at.causation_id;
    end if;
    payload:=jsonb_build_object('actionId',a.id,'actionType',a.action_type,'consequenceClass',a.consequence_class,
      'actionStatus',a.status,'workItemId',w.id,'workType',w.work_type,'workTitle',w.title,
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
    select * into w from public.work_items where organization_id=org_id and id=work_item_id;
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

drop trigger if exists work_item_history_project_native_event on public.work_item_history;
create trigger work_item_history_project_native_event after insert on public.work_item_history
  for each row execute function public.project_operational_source_record();
drop trigger if exists action_history_project_operational_event on public.action_history;
create trigger action_history_project_operational_event after insert on public.action_history
  for each row execute function public.project_operational_source_record();
drop trigger if exists agent_execution_receipts_project_operational_event on public.agent_execution_receipts;
create trigger agent_execution_receipts_project_operational_event after insert on public.agent_execution_receipts
  for each row execute function public.project_operational_source_record();
drop trigger if exists verifications_project_operational_event on public.verifications;
create trigger verifications_project_operational_event after insert on public.verifications
  for each row execute function public.project_operational_source_record();
drop trigger if exists work_item_evidence_project_operational_event on public.work_item_evidence;
create trigger work_item_evidence_project_operational_event after insert on public.work_item_evidence
  for each row execute function public.project_operational_source_record();

create or replace function public.materialize_due_operational_signals(p_limit integer default 50)
returns integer language plpgsql security definer set search_path=pg_catalog,public
as $$
declare
  item public.work_items%rowtype;
  occurrence_id uuid; observation_id uuid; event_id uuid;
  signal_key text; correlation_uuid uuid; evidence jsonb; provenance_value jsonb;
  created_count integer:=0; now_value timestamptz:=clock_timestamp();
begin
  if p_limit is null or p_limit<1 or p_limit>500 then raise exception 'OPERATIONAL_SIGNAL_LIMIT_INVALID'; end if;
  for item in
    select w.* from public.work_items w
     where w.status in ('OPEN','ASSIGNED','IN_PROGRESS') and w.due_at is not null and w.due_at<=now_value
       and not exists (
         select 1 from public.operational_signal_occurrences o
          where o.organization_id=w.organization_id
            and o.signal_key='work-item-overdue:'||w.id::text||':'||
              to_char(w.due_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
       )
     order by w.due_at,w.id for update of w skip locked limit p_limit
  loop
    occurrence_id:=gen_random_uuid(); observation_id:=gen_random_uuid(); event_id:=gen_random_uuid();
    signal_key:='work-item-overdue:'||item.id::text||':'||
      to_char(item.due_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
    if coalesce(item.correlation_id,'') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      correlation_uuid:=item.correlation_id::uuid;
    else correlation_uuid:=null; end if;
    evidence:=jsonb_build_object('signalType','WORK_ITEM_DEADLINE_OVERDUE','signalKey',signal_key,
      'workItemId',item.id,'workType',item.work_type,'title',item.title,'status',item.status,
      'priority',item.priority,'assignedActorId',item.assigned_actor_id,'dueAt',item.due_at,
      'detectedAt',now_value,'customerId',item.customer_id,'siteId',item.site_id,'assetId',item.asset_id);
    provenance_value:=jsonb_build_object('kind','derived_operational_signal','source_table','operational_signal_occurrences',
      'source_record_type','operational_signal_occurrences','source_record_id',occurrence_id,
      'signal_key',signal_key,'work_item_id',item.id,'signal_type','WORK_ITEM_DEADLINE_OVERDUE');
    insert into public.observations(id,organization_id,actor_id,source,observation_type,observed_at,
      customer_id,site_id,asset_id,value,provenance,correlation_id)
    values(observation_id,item.organization_id,null,'enerlectra_derived','WORK_ITEM_DEADLINE_OVERDUE',
      now_value,item.customer_id,item.site_id,item.asset_id,evidence,provenance_value,correlation_uuid);
    insert into public.events(id,organization_id,actor_id,event_type,occurred_at,source,
      customer_id,site_id,asset_id,source_observation_id,payload,provenance,correlation_id)
    values(event_id,item.organization_id,null,'WORK_ITEM_DEADLINE_OVERDUE',now_value,'enerlectra_derived',
      item.customer_id,item.site_id,item.asset_id,observation_id,evidence,
      provenance_value||jsonb_build_object('observation_id',observation_id),correlation_uuid);
    insert into public.operational_signal_occurrences(id,organization_id,work_item_id,signal_type,
      signal_key,source_due_at,observed_at,observation_id,event_id)
    values(occurrence_id,item.organization_id,item.id,'WORK_ITEM_DEADLINE_OVERDUE',
      signal_key,item.due_at,now_value,observation_id,event_id);
    perform public.enqueue_workspace_event_awareness(item.organization_id,event_id,observation_id,
      'derived_signal','operational_signal_occurrences',occurrence_id,item.id,null,correlation_uuid,signal_key);
    created_count:=created_count+1;
  end loop;
  return created_count;
end;
$$;

revoke all on function public.enqueue_workspace_event_awareness(uuid,uuid,uuid,text,text,uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.enqueue_workspace_event_awareness(uuid,uuid,uuid,text,text,uuid,uuid,uuid,uuid,text) to service_role;
revoke all on function public.project_operational_source_record() from public,anon,authenticated;
revoke all on function public.materialize_due_operational_signals(integer) from public,anon,authenticated;
grant execute on function public.materialize_due_operational_signals(integer) to service_role;
