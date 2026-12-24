-- 119: atomically persist a connector page and advance its cursor only after durable observations.
create or replace function public.persist_integration_sync_page(
  p_organization_id uuid,
  p_connection_id uuid,
  p_sync_run_id uuid,
  p_resource_key text,
  p_records jsonb,
  p_next_cursor text,
  p_watermark_at timestamptz
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  item jsonb;
  source_id uuid;
  was_inserted boolean;
  inserted_count integer := 0;
  updated_count integer := 0;
  record_hash text;
  external_id text;
  entity text;
begin
  if jsonb_typeof(p_records) <> 'array' or jsonb_array_length(p_records) > 500 then
    raise exception 'INVALID_SYNC_PAGE';
  end if;

  if not exists (
    select 1 from public.integration_sync_runs r
    where r.id = p_sync_run_id and r.organization_id = p_organization_id
      and r.connection_id = p_connection_id and r.status = 'RUNNING'
  ) then raise exception 'SYNC_RUN_NOT_ACTIVE'; end if;

  for item in select value from jsonb_array_elements(p_records)
  loop
    external_id := item->>'externalRecordId';
    entity := item->>'entityType';
    record_hash := item->>'payloadHash';
    if coalesce(external_id,'') = '' or coalesce(entity,'') = ''
      or coalesce(record_hash, '') !~ '^[a-f0-9]{64}$'
      or jsonb_typeof(item->'raw') <> 'object'
      or jsonb_typeof(item->'normalized') <> 'object'
      or jsonb_typeof(item->'fieldProvenance') <> 'object'
    then raise exception 'INVALID_NORMALIZED_SOURCE_RECORD'; end if;

    insert into public.integration_source_records (
      organization_id, connection_id, resource_key, external_record_id, entity_type,
      source_uri, source_created_at, source_updated_at, current_payload_hash,
      current_normalized, adapter_key, adapter_version, transformation_version
    ) values (
      p_organization_id, p_connection_id, p_resource_key, external_id, entity,
      nullif(item->>'sourceUri',''),
      nullif(item->>'sourceCreatedAt','')::timestamptz,
      nullif(item->>'sourceUpdatedAt','')::timestamptz,
      record_hash, item->'normalized', item->>'adapterKey',
      item->>'adapterVersion', item->>'transformationVersion'
    )
    on conflict (organization_id, connection_id, resource_key, external_record_id)
    do update set
      entity_type = excluded.entity_type,
      source_uri = excluded.source_uri,
      source_created_at = excluded.source_created_at,
      source_updated_at = excluded.source_updated_at,
      last_seen_at = now(),
      current_payload_hash = excluded.current_payload_hash,
      current_normalized = excluded.current_normalized,
      adapter_key = excluded.adapter_key,
      adapter_version = excluded.adapter_version,
      transformation_version = excluded.transformation_version,
      updated_at = now()
    returning id, (xmax = 0) into source_id, was_inserted;

    if was_inserted then inserted_count := inserted_count + 1;
    else updated_count := updated_count + 1;
    end if;

    insert into public.integration_record_observations (
      organization_id, source_record_id, sync_run_id, source_updated_at,
      payload_hash, raw_payload, normalized_payload, field_provenance,
      adapter_version, transformation_version
    ) values (
      p_organization_id, source_id, p_sync_run_id,
      nullif(item->>'sourceUpdatedAt','')::timestamptz,
      record_hash, item->'raw', item->'normalized', item->'fieldProvenance',
      item->>'adapterVersion', item->>'transformationVersion'
    );
  end loop;

  insert into public.integration_sync_cursors (
    organization_id, connection_id, resource_key, cursor_value, watermark_at,
    last_successful_run_id, updated_at
  ) values (
    p_organization_id, p_connection_id, p_resource_key, p_next_cursor,
    p_watermark_at, p_sync_run_id, now()
  )
  on conflict (organization_id, connection_id, resource_key)
  do update set cursor_value = excluded.cursor_value,
    watermark_at = excluded.watermark_at,
    last_successful_run_id = excluded.last_successful_run_id,
    updated_at = now();

  update public.integration_sync_runs
     set records_seen = records_seen + inserted_count + updated_count,
         records_created = records_created + inserted_count,
         records_updated = records_updated + updated_count,
         updated_at = now()
   where id = p_sync_run_id and organization_id = p_organization_id;

  return jsonb_build_object('created', inserted_count, 'updated', updated_count, 'cursorAdvanced', true);
end;
$$;

revoke all on function public.persist_integration_sync_page(uuid,uuid,uuid,text,jsonb,text,timestamptz) from public, anon, authenticated;
grant execute on function public.persist_integration_sync_page(uuid,uuid,uuid,text,jsonb,text,timestamptz) to service_role;
