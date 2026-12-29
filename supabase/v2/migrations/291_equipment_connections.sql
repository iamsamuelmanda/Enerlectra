-- 291: one connection layer for equipment makers' own systems, whatever the brand.
--
-- Migration 276 made monitoring_alerts the one equipment record and reserved the ADAPTER channel.
-- This adds what any maker's adapter needs before it can write there:
--   * the devices a connection can see, and which equipment record each one is,
--   * whose turn it is to be checked, so two servers never check one account at once,
--   * what the maker's system says after the first report: it happened again, or it cleared.
-- A cleared alarm is evidence for the person closing the fault. It never closes the fault.
-- Nothing here is specific to a brand, and nothing here controls equipment.
begin;
set local lock_timeout = '5s';

alter table public.monitoring_alerts
  add column if not exists source_cleared_at timestamptz,
  add column if not exists source_last_observed_at timestamptz,
  add column if not exists source_occurrences integer not null default 1 check (source_occurrences >= 1);

create table public.equipment_connection_devices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  connection_id uuid not null,
  external_device_id text not null check (length(btrim(external_device_id)) between 1 and 200),
  external_site_id text check (length(external_site_id) <= 200),
  site_name text check (length(site_name) <= 250),
  -- Null when the maker's system shows another maker's part without saying whose it is.
  manufacturer text check (length(btrim(manufacturer)) between 1 and 120),
  model text check (length(model) <= 200),
  serial_number text check (length(btrim(serial_number)) between 1 and 120),
  device_kind text not null check (device_kind in ('INVERTER','BATTERY','SOLAR_CHARGER','METER','GATEWAY','OTHER')),
  online boolean,
  last_reported_at timestamptz,
  asset_id uuid,
  linked_by uuid references public.actors(id) on delete set null,
  linked_at timestamptz,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (connection_id, external_device_id),
  foreign key (organization_id, connection_id) references public.integration_connections (organization_id, id) on delete cascade,
  foreign key (organization_id, asset_id) references public.assets (organization_id, id) on delete set null (asset_id)
);
create index equipment_connection_devices_asset_idx
  on public.equipment_connection_devices (organization_id, asset_id) where asset_id is not null;

create table public.equipment_connection_checks (
  connection_id uuid primary key,
  organization_id uuid not null,
  next_check_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  failure_count integer not null default 0 check (failure_count >= 0),
  faults_since timestamptz,
  devices_checked_at timestamptz,
  last_success_at timestamptz,
  foreign key (organization_id, connection_id) references public.integration_connections (organization_id, id) on delete cascade
);
create index equipment_connection_checks_due_idx on public.equipment_connection_checks (next_check_at);

do $rls$
declare t text;
begin
  foreach t in array array['equipment_connection_devices','equipment_connection_checks'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)', t || '_service_only', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $rls$;

-- "Victron Energy" and "Victron" are one maker; "Deye" and "Growatt" are not.
create function private.same_equipment_maker(a text, b text)
returns boolean language sql immutable set search_path = '' as $$
  select nullif(btrim(a),'') is null or nullif(btrim(b),'') is null
      or split_part(lower(btrim(a)),' ',1) = split_part(lower(btrim(b)),' ',1)
$$;

-- Take the next accounts due a check. A claim lasts p_lease_seconds; a server that stops frees its turn.
create function public.claim_equipment_connections(p_provider_keys text[], p_limit integer default 3, p_lease_seconds integer default 300)
returns table (connection_id uuid, organization_id uuid, provider_key text, credential_ciphertext text, lease_token uuid,
  faults_since timestamptz, devices_checked_at timestamptz, failure_count integer)
language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.equipment_connection_checks (connection_id, organization_id)
  select c.id, c.organization_id from public.integration_connections c
   where c.provider_key = any(p_provider_keys) and c.status = 'ACTIVE' and c.credential_ciphertext is not null
  on conflict on constraint equipment_connection_checks_pkey do nothing;

  return query
  with due as (
    select k.connection_id from public.equipment_connection_checks k
      join public.integration_connections c on c.organization_id = k.organization_id and c.id = k.connection_id
     where c.provider_key = any(p_provider_keys) and c.status = 'ACTIVE' and c.credential_ciphertext is not null
       and c.sync_status <> 'ERROR'
       and k.next_check_at <= pg_catalog.now()
       and (k.lease_expires_at is null or k.lease_expires_at < pg_catalog.now())
     order by k.next_check_at
     limit greatest(1, least(coalesce(p_limit,3), 20))
     for update of k skip locked
  ), claimed as (
    update public.equipment_connection_checks k
       set lease_token = gen_random_uuid(),
           lease_expires_at = pg_catalog.now() + make_interval(secs => greatest(30, least(coalesce(p_lease_seconds,300), 1800)))
      from due where k.connection_id = due.connection_id
    returning k.*
  )
  select x.connection_id, x.organization_id, c.provider_key, c.credential_ciphertext, x.lease_token,
         x.faults_since, x.devices_checked_at, x.failure_count
    from claimed x join public.integration_connections c on c.organization_id = x.organization_id and c.id = x.connection_id;
end $$;

-- Close a turn. Only the server holding the turn can close it, and only against the sign-in it used.
create function public.finish_equipment_check(p_connection_id uuid, p_lease_token uuid, p_credential_used text,
  p_error_code text, p_next_check_at timestamptz, p_faults_since timestamptz, p_devices_checked boolean, p_sign_in_ended boolean)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare v_org uuid;
begin
  update public.equipment_connection_checks k set
    lease_token = null, lease_expires_at = null, next_check_at = p_next_check_at,
    failure_count = case when p_error_code is null then 0 else k.failure_count + 1 end,
    faults_since = case when p_error_code is null then coalesce(p_faults_since, k.faults_since) else k.faults_since end,
    devices_checked_at = case when p_error_code is null and p_devices_checked then pg_catalog.now() else k.devices_checked_at end,
    last_success_at = case when p_error_code is null then pg_catalog.now() else k.last_success_at end
  where k.connection_id = p_connection_id and k.lease_token = p_lease_token
  returning k.organization_id into v_org;
  if v_org is null then return false; end if;
  update public.integration_connections c set
    sync_status = case when p_error_code is null then 'HEALTHY' when p_sign_in_ended then 'ERROR' else 'DEGRADED' end,
    last_error_code = p_error_code,
    last_sync_at = case when p_error_code is null then pg_catalog.now() else c.last_sync_at end,
    updated_at = pg_catalog.now()
  where c.organization_id = v_org and c.id = p_connection_id and c.status = 'ACTIVE'
    and c.credential_ciphertext = p_credential_used;
  return true;
end $$;

-- Save the devices an account can see. A device whose serial number is on exactly one equipment record
-- of the same maker is linked to it; anything else waits for a person.
create function public.save_equipment_devices(p_organization_id uuid, p_connection_id uuid, p_devices jsonb)
returns integer language plpgsql security invoker set search_path = '' as $$
declare v_count integer;
begin
  if jsonb_typeof(p_devices) <> 'array' or jsonb_array_length(p_devices) > 1000 then raise exception 'EQUIPMENT_DEVICES_INVALID'; end if;
  insert into public.equipment_connection_devices as d (organization_id, connection_id, external_device_id, external_site_id,
    site_name, manufacturer, model, serial_number, device_kind, online, last_reported_at)
  select p_organization_id, p_connection_id, x.external_device_id, x.external_site_id, x.site_name, x.manufacturer, x.model,
    nullif(btrim(x.serial_number),''), x.device_kind, x.online, x.last_reported_at
  from jsonb_to_recordset(p_devices) as x(external_device_id text, external_site_id text, site_name text, manufacturer text,
    model text, serial_number text, device_kind text, online boolean, last_reported_at timestamptz)
  on conflict (connection_id, external_device_id) do update set
    external_site_id = excluded.external_site_id, site_name = excluded.site_name, manufacturer = excluded.manufacturer,
    model = coalesce(excluded.model, d.model), serial_number = coalesce(excluded.serial_number, d.serial_number),
    device_kind = excluded.device_kind, online = excluded.online,
    last_reported_at = coalesce(excluded.last_reported_at, d.last_reported_at), last_seen_at = pg_catalog.now();
  get diagnostics v_count = row_count;

  update public.equipment_connection_devices d set asset_id = a.id, linked_at = pg_catalog.now()
    from public.assets a
   where d.organization_id = p_organization_id and d.connection_id = p_connection_id and d.asset_id is null
     and d.serial_number is not null and a.organization_id = d.organization_id and a.serial_number = d.serial_number
     and private.same_equipment_maker(a.manufacturer, d.manufacturer);
  return v_count;
end $$;

-- One fault from a maker's system. The same fault again within a day is one record that happened again,
-- so an alarm that flickers does not fill Home. Returns {"alertId","created","changed"}.
create function public.record_connected_fault(p_organization_id uuid, p_connection_id uuid, p_external_device_id text,
  p_source_event_id text, p_code text, p_title text, p_severity text, p_observed_at timestamptz, p_cleared_at timestamptz,
  p_details jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_device public.equipment_connection_devices%rowtype;
  v_asset public.assets%rowtype;
  v_row public.monitoring_alerts%rowtype;
  v_result jsonb;
  v_source text := 'connection:' || p_connection_id::text;
begin
  select * into v_device from public.equipment_connection_devices
   where organization_id = p_organization_id and connection_id = p_connection_id and external_device_id = p_external_device_id
   for update;
  if not found then raise exception 'EQUIPMENT_DEVICE_NOT_FOUND'; end if;
  if p_observed_at is null or p_observed_at > pg_catalog.now() + interval '5 minutes'
     or (p_cleared_at is not null and p_cleared_at < p_observed_at) then raise exception 'EQUIPMENT_EVENT_INVALID'; end if;

  select * into v_row from public.monitoring_alerts m
   where m.organization_id = p_organization_id and m.source_connection_id = p_connection_id
     and m.details->>'deviceId' = v_device.id::text and m.alert_code = btrim(p_code)
     and (m.source_event_id = btrim(p_source_event_id)
       or (m.status in ('OPEN','ACKNOWLEDGED','INVESTIGATING','ESCALATED')
         and p_observed_at >= m.observed_at
         and p_observed_at < coalesce(m.source_last_observed_at, m.observed_at) + interval '24 hours'))
   order by (m.source_event_id = btrim(p_source_event_id)) desc, m.observed_at desc limit 1 for update;

  if found then
    if p_observed_at < coalesce(v_row.source_last_observed_at, v_row.observed_at) then
      return jsonb_build_object('alertId', v_row.id, 'created', false, 'changed', false);
    end if;
    if p_observed_at = coalesce(v_row.source_last_observed_at, v_row.observed_at)
       and p_cleared_at is not distinct from v_row.source_cleared_at then
      return jsonb_build_object('alertId', v_row.id, 'created', false, 'changed', false);
    end if;
    update public.monitoring_alerts m set
      source_occurrences = m.source_occurrences + case when p_observed_at > coalesce(v_row.source_last_observed_at, v_row.observed_at) then 1 else 0 end,
      source_last_observed_at = p_observed_at, source_cleared_at = p_cleared_at, updated_at = pg_catalog.now()
    where m.id = v_row.id and m.organization_id = p_organization_id;
    return jsonb_build_object('alertId', v_row.id, 'created', false, 'changed', true);
  end if;

  if v_device.asset_id is not null then
    select * into v_asset from public.assets where organization_id = p_organization_id and id = v_device.asset_id;
  end if;
  v_result := public.record_equipment_event(p_organization_id, null, 'ADAPTER', 'VERIFIED_TELEMETRY', p_connection_id,
    v_source, p_source_event_id, p_code, p_title, p_severity, p_observed_at, v_device.asset_id, v_device.manufacturer,
    case when v_asset.id is not null and v_asset.serial_number is distinct from v_device.serial_number then null else v_device.serial_number end,
    null, coalesce(p_details,'{}'::jsonb) || jsonb_build_object('deviceId', v_device.id, 'deviceName', v_device.model, 'siteName', v_device.site_name));
  update public.monitoring_alerts m set source_last_observed_at = p_observed_at, source_cleared_at = p_cleared_at
   where m.organization_id = p_organization_id and m.id = (v_result->'alert'->>'id')::uuid;
  return jsonb_build_object('alertId', v_result->'alert'->>'id', 'created', not (v_result->>'duplicate')::boolean, 'changed', false);
end $$;

-- A person says which equipment record a device is. Faults already received for it move with it.
create function public.link_equipment_device(p_organization_id uuid, p_actor_id uuid, p_device_id uuid, p_asset_id uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_device public.equipment_connection_devices%rowtype; v_asset public.assets%rowtype; v_moved integer := 0;
begin
  select * into v_device from public.equipment_connection_devices where organization_id = p_organization_id and id = p_device_id for update;
  if not found then raise exception 'EQUIPMENT_DEVICE_NOT_FOUND'; end if;
  if p_asset_id is null then
    update public.equipment_connection_devices set asset_id = null, linked_by = p_actor_id, linked_at = pg_catalog.now() where id = v_device.id;
    return jsonb_build_object('deviceId', v_device.id, 'assetId', null, 'faultsLinked', 0);
  end if;
  select * into v_asset from public.assets where organization_id = p_organization_id and id = p_asset_id;
  if not found then raise exception 'EQUIPMENT_EVENT_ASSET_NOT_FOUND'; end if;
  if not private.same_equipment_maker(v_asset.manufacturer, v_device.manufacturer) then raise exception 'EQUIPMENT_LINK_MAKER_MISMATCH'; end if;
  if v_asset.serial_number is not null and v_device.serial_number is not null and v_asset.serial_number <> v_device.serial_number then
    raise exception 'EQUIPMENT_LINK_SERIAL_MISMATCH';
  end if;
  update public.equipment_connection_devices set asset_id = p_asset_id, linked_by = p_actor_id, linked_at = pg_catalog.now() where id = v_device.id;
  update public.monitoring_alerts m set asset_id = p_asset_id, site_id = coalesce(v_asset.site_id, m.site_id),
      last_actor_id = p_actor_id, updated_at = pg_catalog.now()
   where m.organization_id = p_organization_id and m.source_connection_id = v_device.connection_id
     and m.details->>'deviceId' = v_device.id::text and m.asset_id is null;
  get diagnostics v_moved = row_count;
  return jsonb_build_object('deviceId', v_device.id, 'assetId', p_asset_id, 'faultsLinked', v_moved);
end $$;

do $grants$
declare f text;
begin
  foreach f in array array[
    'public.claim_equipment_connections(text[],integer,integer)',
    'public.finish_equipment_check(uuid,uuid,text,text,timestamptz,timestamptz,boolean,boolean)',
    'public.save_equipment_devices(uuid,uuid,jsonb)',
    'public.record_connected_fault(uuid,uuid,text,text,text,text,text,timestamptz,timestamptz,jsonb)',
    'public.link_equipment_device(uuid,uuid,uuid,uuid)',
    'private.same_equipment_maker(text,text)'] loop
    execute 'revoke all on function ' || f || ' from public, anon, authenticated';
    execute 'grant execute on function ' || f || ' to service_role';
  end loop;
end $grants$;

commit;
