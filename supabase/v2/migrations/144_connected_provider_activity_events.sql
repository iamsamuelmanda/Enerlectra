-- 144: project connected-provider operational records (not only webhook inbox
-- events) into the same canonical evidence stream and provider-specific Ellie rules.

create table if not exists public.connected_activity_occurrences (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  connection_id uuid not null,
  connector_key text not null,
  provider_key text not null,
  source_table text not null check(source_table in (
    'communication_messages','integration_mobile_money_collections',
    'integration_reconciliation_cases','integration_sync_runs'
  )),
  source_record_id uuid not null,
  activity_type text not null,
  occurrence_key text not null,
  state_hash text not null,
  occurred_at timestamptz not null,
  correlation_id uuid,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique(organization_id,id),
  unique(organization_id,occurrence_key),
  foreign key(organization_id,connection_id)
    references public.integration_connections(organization_id,id) on delete restrict
);
create index if not exists connected_activity_occurrences_connection_idx
  on public.connected_activity_occurrences(organization_id,connection_id,occurred_at desc);
create index if not exists connected_activity_occurrences_source_idx
  on public.connected_activity_occurrences(organization_id,source_table,source_record_id,occurred_at desc);
alter table public.connected_activity_occurrences enable row level security;
alter table public.connected_activity_occurrences force row level security;
drop policy if exists connected_activity_occurrences_service_only on public.connected_activity_occurrences;
create policy connected_activity_occurrences_service_only on public.connected_activity_occurrences
  for all to service_role using(true) with check(true);
revoke all on public.connected_activity_occurrences from public,anon,authenticated;
grant all on public.connected_activity_occurrences to service_role;
drop trigger if exists connected_activity_occurrences_append_only on public.connected_activity_occurrences;
create trigger connected_activity_occurrences_append_only before update or delete
  on public.connected_activity_occurrences for each row execute function public.reject_agent_evidence_mutation();
revoke truncate on public.connected_activity_occurrences from service_role;

create or replace function public.enqueue_connected_event_awareness(
  p_organization_id uuid,p_event_id uuid,p_observation_id uuid,p_connector_key text,
  p_provider_key text,p_connection_id uuid,p_occurrence_id uuid,p_correlation_id uuid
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
  approval_seen boolean:=false;
begin
  select * into event_row from public.events
   where organization_id=p_organization_id and id=p_event_id;
  if not found or event_row.source_observation_id is distinct from p_observation_id
     or event_row.source is distinct from p_provider_key then
    raise exception 'CONNECTED_EVENT_EVIDENCE_LINK_REQUIRED';
  end if;
  if p_connector_key is null or p_connection_id is null or p_occurrence_id is null then
    raise exception 'CONNECTED_EVENT_SOURCE_IDENTITY_REQUIRED';
  end if;
  run_input:=jsonb_build_object('source','connected_provider_activity','eventId',p_event_id,
    'observationId',p_observation_id,'sourceRecordType','connected_activity_occurrences',
    'sourceRecordId',p_occurrence_id,'connectionId',p_connection_id,
    'connectorKey',p_connector_key,'providerKey',p_provider_key,
    'provenance',jsonb_build_object('connection_id',p_connection_id,'connector_key',p_connector_key,
      'provider_key',p_provider_key,'source_record_id',p_occurrence_id));

  for rule in
    select r.* from public.agent_event_trigger_rules r
     where r.organization_id=p_organization_id and r.enabled
       and (
         (r.connector_key=p_connector_key and (
           r.event_type=event_row.event_type
           or (r.event_type='*' and not exists (
             select 1 from public.agent_event_trigger_rules exact_connector
              where exact_connector.organization_id=p_organization_id and exact_connector.enabled
                and exact_connector.connector_key=p_connector_key and exact_connector.event_type=event_row.event_type
           ))
         ))
         or
         (r.connector_key is null
          and not exists (
            select 1 from public.agent_event_trigger_rules connector_rule
             where connector_rule.organization_id=p_organization_id and connector_rule.enabled
               and connector_rule.connector_key=p_connector_key
               and connector_rule.event_type in (event_row.event_type,'*')
          )
          and (
            r.event_type=event_row.event_type
            or (r.event_type='*' and not exists (
              select 1 from public.agent_event_trigger_rules global_exact
               where global_exact.organization_id=p_organization_id and global_exact.enabled
                 and global_exact.connector_key is null and global_exact.event_type=event_row.event_type
            ))
          )
         )
       )
     order by case when r.connector_key=p_connector_key and r.event_type=event_row.event_type then 0
                   when r.connector_key=p_connector_key then 1
                   when r.event_type=event_row.event_type then 2 else 3 end,r.id
  loop
    if jsonb_typeof(rule.plan)<>'array' or jsonb_array_length(rule.plan) not between 1 and 30 then
      raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID';
    end if;
    dedupe_key:='provider-event:'||p_occurrence_id::text||':'||rule.id::text;
    insert into public.agent_runs(organization_id,agent_key,objective,status,idempotency_key,
      correlation_id,causation_id,input)
    values(p_organization_id,rule.agent_key,rule.objective,'QUEUED',dedupe_key,
      p_correlation_id,p_event_id,run_input) returning id into run_id;

    step_index:=0; approval_seen:=false;
    for plan_step in select value from jsonb_array_elements(rule.plan)
    loop
      if jsonb_typeof(plan_step)<>'object'
        or coalesce(plan_step->>'step_key','') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'
        or coalesce(plan_step->>'step_type','') not in
          ('OBSERVE_OPERATIONAL_STATE','ANALYZE_OPERATIONAL_STATE','PLAN_OPERATIONAL_RESPONSE','REQUEST_APPROVAL','EXECUTE_ACTION')
        or (plan_step->>'step_type'='EXECUTE_ACTION' and not approval_seen)
        or jsonb_typeof(coalesce(plan_step->'input','{}'::jsonb))<>'object'
        or coalesce((plan_step->>'sequence_number')::integer,-1)<>step_index
        or coalesce((plan_step->>'max_attempts')::integer,5) not between 1 and 20
      then raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID'; end if;
      insert into public.agent_steps(organization_id,agent_run_id,step_key,sequence_number,step_type,input,max_attempts)
      values(p_organization_id,run_id,plan_step->>'step_key',step_index,plan_step->>'step_type',
        coalesce(plan_step->'input','{}'::jsonb),coalesce((plan_step->>'max_attempts')::integer,5));
      if plan_step->>'step_type'='REQUEST_APPROVAL' then approval_seen:=true; end if;
      step_index:=step_index+1;
    end loop;
    insert into public.agent_wakeups(organization_id,agent_run_id,wakeup_type,deduplication_key,payload)
    values(p_organization_id,run_id,'RUN_READY',dedupe_key,
      jsonb_build_object('eventId',p_event_id,'observationId',p_observation_id,
        'connectionId',p_connection_id,'connectorKey',p_connector_key,'providerKey',p_provider_key,
        'occurrenceId',p_occurrence_id,'triggerRuleId',rule.id));
    count_created:=count_created+1;
  end loop;
  return count_created;
end;
$$;

create or replace function public.project_connected_activity_occurrence()
returns trigger language plpgsql security definer set search_path=pg_catalog,public
as $$
declare
  observation_id uuid;
  event_id uuid;
  provenance_value jsonb;
begin
  provenance_value:=jsonb_build_object('kind','connected_provider_activity',
    'source_table','connected_activity_occurrences','source_record_type','connected_activity_occurrences',
    'source_record_id',new.id,'connection_id',new.connection_id,'connector_key',new.connector_key,
    'provider_key',new.provider_key,'provider_record_table',new.source_table,
    'provider_record_id',new.source_record_id,'activity_type',new.activity_type,
    'occurrence_key',new.occurrence_key);
  insert into public.observations(organization_id,actor_id,source,observation_type,observed_at,
    value,provenance,correlation_id)
  values(new.organization_id,null,new.provider_key,new.activity_type,new.occurred_at,
    new.payload,provenance_value,new.correlation_id) returning id into observation_id;
  insert into public.events(organization_id,actor_id,event_type,occurred_at,source,
    source_observation_id,payload,provenance,correlation_id)
  values(new.organization_id,null,new.activity_type,new.occurred_at,new.provider_key,
    observation_id,new.payload,provenance_value||jsonb_build_object('observation_id',observation_id),
    new.correlation_id) returning id into event_id;
  perform public.enqueue_connected_event_awareness(new.organization_id,event_id,observation_id,
    new.connector_key,new.provider_key,new.connection_id,new.id,new.correlation_id);
  return new;
end;
$$;

drop trigger if exists connected_activity_occurrences_project_event on public.connected_activity_occurrences;
create trigger connected_activity_occurrences_project_event after insert on public.connected_activity_occurrences
  for each row execute function public.project_connected_activity_occurrence();

create or replace function public.capture_connected_activity_occurrence()
returns trigger language plpgsql security definer set search_path=pg_catalog,public
as $$
declare
  row_value jsonb:=to_jsonb(new);
  old_value jsonb;
  org_id uuid;
  connection_id uuid;
  source_record_id uuid;
  connector_key_value text;
  provider_key_value text;
  activity_type_value text;
  state_value text;
  occurrence_key_value text;
  state_hash_value text;
  observed_at_value timestamptz;
  correlation_uuid uuid;
  safe_payload jsonb;
  occurrence_id uuid;
begin
  if tg_op='UPDATE' then
    old_value:=to_jsonb(old);
    if tg_table_name='communication_messages' and old_value->>'delivery_status' is not distinct from row_value->>'delivery_status' then return new; end if;
    if tg_table_name='integration_mobile_money_collections' and old_value->>'status' is not distinct from row_value->>'status' then return new; end if;
    if tg_table_name='integration_reconciliation_cases' and old_value->>'status' is not distinct from row_value->>'status' then return new; end if;
    if tg_table_name='integration_sync_runs' and old_value->>'status' is not distinct from row_value->>'status' then return new; end if;
  end if;

  org_id:=(row_value->>'organization_id')::uuid;
  source_record_id:=(row_value->>'id')::uuid;
  if tg_table_name='integration_reconciliation_cases' then
    select source.connection_id into connection_id
      from public.integration_source_records source
     where source.organization_id=org_id and source.id=(row_value->>'source_record_id')::uuid;
    if connection_id is null then raise exception 'CONNECTED_RECONCILIATION_SOURCE_NOT_FOUND'; end if;
  else
    connection_id:=(row_value->>'connection_id')::uuid;
  end if;
  select c.connector_key,c.provider_key into connector_key_value,provider_key_value
    from public.integration_connections c
   where c.organization_id=org_id and c.id=connection_id;
  if connector_key_value is null or provider_key_value is null then
    raise exception 'CONNECTED_ACTIVITY_CONNECTION_NOT_FOUND';
  end if;

  if tg_table_name='communication_messages' then
    if tg_op='INSERT' then
      activity_type_value:=case when row_value->>'direction'='INBOUND' then 'COMMUNICATION_MESSAGE_RECEIVED'
        when row_value->>'direction'='OUTBOUND' then 'COMMUNICATION_MESSAGE_SENT'
        else 'COMMUNICATION_MESSAGE_RECORDED' end;
      observed_at_value:=(row_value->>'occurred_at')::timestamptz;
    else
      activity_type_value:='COMMUNICATION_MESSAGE_DELIVERY_STATUS_CHANGED';
      observed_at_value:=coalesce(nullif(row_value->>'updated_at','')::timestamptz,now());
    end if;
    state_value:=concat_ws('|',row_value->>'direction',row_value->>'delivery_status');
    safe_payload:=jsonb_build_object('messageId',source_record_id,'channel',row_value->>'channel',
      'direction',row_value->>'direction','messageType',row_value->>'message_type',
      'deliveryStatus',row_value->>'delivery_status','contactId',row_value->>'contact_id',
      'providerMessageId',row_value->>'provider_message_id');
    correlation_uuid:=nullif(row_value->>'correlation_id','')::uuid;
  elsif tg_table_name='integration_mobile_money_collections' then
    activity_type_value:=case when tg_op='INSERT' then 'MOBILE_MONEY_COLLECTION_CREATED'
      else 'MOBILE_MONEY_COLLECTION_STATUS_CHANGED' end;
    observed_at_value:=case when tg_op='INSERT' then (row_value->>'initiated_at')::timestamptz
      else coalesce(nullif(row_value->>'updated_at','')::timestamptz,now()) end;
    state_value:=row_value->>'status';
    safe_payload:=jsonb_build_object('collectionId',source_record_id,'status',row_value->>'status',
      'operator',row_value->>'operator','currency',row_value->>'currency',
      'initiatedAt',row_value->>'initiated_at','completedAt',row_value->>'completed_at');
  elsif tg_table_name='integration_reconciliation_cases' then
    activity_type_value:=case when tg_op='INSERT' then 'INTEGRATION_RECONCILIATION_CASE_OPENED'
      else 'INTEGRATION_RECONCILIATION_CASE_STATUS_CHANGED' end;
    observed_at_value:=case when tg_op='INSERT' then (row_value->>'created_at')::timestamptz
      else coalesce(nullif(row_value->>'updated_at','')::timestamptz,now()) end;
    state_value:=row_value->>'status';
    safe_payload:=jsonb_build_object('caseId',source_record_id,'status',row_value->>'status',
      'conflictKind',row_value->>'conflict_kind','canonicalEntityType',row_value->>'canonical_entity_type',
      'canonicalEntityId',row_value->>'canonical_entity_id');
  elsif tg_table_name='integration_sync_runs' then
    activity_type_value:=case when tg_op='INSERT' and row_value->>'status'='RUNNING' then 'INTEGRATION_SYNC_STARTED'
      when tg_op='INSERT' then 'INTEGRATION_SYNC_FINISHED'
      else 'INTEGRATION_SYNC_STATUS_CHANGED' end;
    observed_at_value:=case when tg_op='INSERT' then coalesce(nullif(row_value->>'started_at','')::timestamptz,now())
      else coalesce(nullif(row_value->>'completed_at','')::timestamptz,nullif(row_value->>'updated_at','')::timestamptz,now()) end;
    state_value:=row_value->>'status';
    safe_payload:=jsonb_build_object('syncRunId',source_record_id,'runKind',row_value->>'run_kind',
      'status',row_value->>'status','recordsSeen',row_value->>'records_seen',
      'recordsCreated',row_value->>'records_created','recordsUpdated',row_value->>'records_updated',
      'recordsConflicted',row_value->>'records_conflicted','errorCode',row_value->>'error_code',
      'retryAt',row_value->>'retry_at');
  else
    raise exception 'CONNECTED_ACTIVITY_SOURCE_NOT_SUPPORTED';
  end if;

  state_hash_value:=md5(coalesce(activity_type_value,'')||'|'||coalesce(state_value,'')||'|'||
    coalesce(observed_at_value::text,''));
  occurrence_key_value:=tg_table_name||':'||source_record_id::text||':'||activity_type_value||':'||state_hash_value;
  insert into public.connected_activity_occurrences(organization_id,connection_id,connector_key,provider_key,
    source_table,source_record_id,activity_type,occurrence_key,state_hash,occurred_at,correlation_id,payload)
  values(org_id,connection_id,connector_key_value,provider_key_value,tg_table_name,source_record_id,
    activity_type_value,occurrence_key_value,state_hash_value,coalesce(observed_at_value,now()),
    correlation_uuid,coalesce(safe_payload,'{}'::jsonb))
  on conflict(organization_id,occurrence_key) do nothing
  returning id into occurrence_id;
  return new;
end;
$$;

-- Communication history is an optional provider capability. Some canonical
-- deployments do not install the communication_messages projection table;
-- do not make all connected-provider activity migration depend on it.
do $migration$
begin
  if to_regclass('public.communication_messages') is not null then
    execute 'drop trigger if exists communication_messages_capture_activity on public.communication_messages';
    execute 'create trigger communication_messages_capture_activity after insert or update of delivery_status on public.communication_messages for each row execute function public.capture_connected_activity_occurrence()';
  end if;
end;
$migration$;
drop trigger if exists mobile_money_collections_capture_activity on public.integration_mobile_money_collections;
create trigger mobile_money_collections_capture_activity after insert or update of status
  on public.integration_mobile_money_collections for each row execute function public.capture_connected_activity_occurrence();
drop trigger if exists reconciliation_cases_capture_activity on public.integration_reconciliation_cases;
create trigger reconciliation_cases_capture_activity after insert or update of status
  on public.integration_reconciliation_cases for each row execute function public.capture_connected_activity_occurrence();
drop trigger if exists integration_sync_runs_capture_activity on public.integration_sync_runs;
create trigger integration_sync_runs_capture_activity after insert or update of status
  on public.integration_sync_runs for each row execute function public.capture_connected_activity_occurrence();

create or replace function public.bind_agent_trigger_run_creator()
returns trigger language plpgsql security definer set search_path=pg_catalog,public
as $$
declare rule_id uuid; creator uuid;
begin
  if new.idempotency_key like 'integration-event:%:%'
     or new.idempotency_key like 'native-event:%:%'
     or new.idempotency_key like 'provider-event:%:%' then
    rule_id:=split_part(new.idempotency_key,':',3)::uuid;
    select created_by_actor_id into creator from public.agent_event_trigger_rules
     where id=rule_id and organization_id=new.organization_id;
  elsif new.idempotency_key like 'schedule:%:%' then
    rule_id:=split_part(new.idempotency_key,':',2)::uuid;
    select created_by_actor_id into creator from public.agent_schedule_trigger_rules
     where id=rule_id and organization_id=new.organization_id;
  else return new;
  end if;
  if creator is null then raise exception 'AGENT_TRIGGER_CREATOR_REQUIRED'; end if;
  if new.requested_by_actor_id is not null and new.requested_by_actor_id<>creator then
    raise exception 'AGENT_TRIGGER_CREATOR_MISMATCH';
  end if;
  new.requested_by_actor_id:=creator;
  return new;
end;
$$;

create or replace function public.bind_agent_trigger_operating_context()
returns trigger language plpgsql security definer set search_path=pg_catalog,public
as $$
declare run_key text; rule_id uuid; context_snapshot jsonb;
begin
  if new.step_type<>'PLAN_OPERATIONAL_RESPONSE' then return new; end if;
  select idempotency_key into run_key from public.agent_runs
   where id=new.agent_run_id and organization_id=new.organization_id;
  if run_key like 'integration-event:%:%' or run_key like 'native-event:%:%'
     or run_key like 'provider-event:%:%' then
    rule_id:=split_part(run_key,':',3)::uuid;
    select operating_context into context_snapshot from public.agent_event_trigger_rules
     where id=rule_id and organization_id=new.organization_id and enabled;
  elsif run_key like 'schedule:%:%' then
    rule_id:=split_part(run_key,':',2)::uuid;
    select operating_context into context_snapshot from public.agent_schedule_trigger_rules
     where id=rule_id and organization_id=new.organization_id and enabled;
  end if;
  if context_snapshot is null or context_snapshot='{}'::jsonb then
    raise exception 'AGENT_TRIGGER_OPERATING_CONTEXT_REQUIRED';
  end if;
  new.input:=jsonb_set(coalesce(new.input,'{}'::jsonb),'{operatingContext}',context_snapshot,true);
  return new;
end;
$$;

revoke all on function public.enqueue_connected_event_awareness(uuid,uuid,uuid,text,text,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.enqueue_connected_event_awareness(uuid,uuid,uuid,text,text,uuid,uuid,uuid) to service_role;
revoke all on function public.project_connected_activity_occurrence() from public,anon,authenticated;
revoke all on function public.capture_connected_activity_occurrence() from public,anon,authenticated;
revoke all on function public.bind_agent_trigger_run_creator() from public,anon,authenticated;
grant execute on function public.bind_agent_trigger_run_creator() to service_role;
revoke all on function public.bind_agent_trigger_operating_context() from public,anon,authenticated;
grant execute on function public.bind_agent_trigger_operating_context() to service_role;
