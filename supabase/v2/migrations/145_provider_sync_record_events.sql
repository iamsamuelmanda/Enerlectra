-- 145: ensure provider records changed by polling/synchronisation also enter
-- operational awareness, even when the provider has no webhook for the change.
alter table public.connected_activity_occurrences
  drop constraint if exists connected_activity_occurrences_source_table_check;
alter table public.connected_activity_occurrences
  add constraint connected_activity_occurrences_source_table_check
  check(source_table in ('communication_messages','integration_mobile_money_collections',
    'integration_reconciliation_cases','integration_sync_runs','integration_source_records'));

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
    if tg_table_name='integration_source_records' and old_value->>'current_payload_hash' is not distinct from row_value->>'current_payload_hash' then return new; end if;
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
  elsif tg_table_name='integration_source_records' then
    -- Polling/synchronisation changes are operational provider activity even
    -- when the provider does not emit webhooks. Avoid duplicating the
    -- specialised WhatsApp-message and mobile-money collection projections.
    if row_value->>'resource_key' in ('whatsapp_messages','mobile_money_collections') then return new; end if;
    activity_type_value:=case when tg_op='INSERT' then 'PROVIDER_RECORD_CREATED' else 'PROVIDER_RECORD_CHANGED' end;
    observed_at_value:=coalesce(nullif(row_value->>'source_updated_at','')::timestamptz,
      nullif(row_value->>'updated_at','')::timestamptz,now());
    state_value:=row_value->>'current_payload_hash';
    safe_payload:=jsonb_build_object('sourceRecordId',source_record_id,
      'resourceKey',row_value->>'resource_key','entityType',row_value->>'entity_type',
      'externalRecordId',row_value->>'external_record_id','sourceUpdatedAt',row_value->>'source_updated_at',
      'payloadHash',row_value->>'current_payload_hash');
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


drop trigger if exists integration_source_records_capture_activity on public.integration_source_records;
create trigger integration_source_records_capture_activity
  after insert or update of current_payload_hash on public.integration_source_records
  for each row execute function public.capture_connected_activity_occurrence();

revoke all on function public.capture_connected_activity_occurrence() from public,anon,authenticated;
