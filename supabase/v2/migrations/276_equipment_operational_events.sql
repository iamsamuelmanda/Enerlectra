-- V2 migration 276: one operational event format for equipment, whatever the brand or channel.
--
-- Equipment reports already land in monitoring_alerts (staff entry, /monitoring/events) and in
-- observations/events (authorized webhooks). This migration makes monitoring_alerts the one
-- asset-linked record for both, and adds what the record could not say before:
--   * where it came from (source_channel, source_connection_id),
--   * how far it can be trusted (evidence_class): only an authenticated connection can carry
--     VERIFIED_TELEMETRY; a signed-in person can record what they saw or what a customer said,
--   * which equipment it names, as reported (manufacturer + serial), and whether that matched,
--   * whether it arrived late or is older than what we already know (stale_reason),
--   * what the fix cost and who carried it.
-- Customer reports that arrive as WhatsApp support cases stay support cases; they are not copied.
-- Nothing here controls equipment.

alter table public.monitoring_alerts
  add column if not exists evidence_class text not null default 'STAFF_OBSERVATION',
  add column if not exists source_channel text not null default 'MANUAL',
  add column if not exists source_connection_id uuid,
  add column if not exists received_at timestamptz not null default now(),
  add column if not exists reported_manufacturer text,
  add column if not exists reported_serial text,
  add column if not exists identity_status text not null default 'NONE',
  add column if not exists stale_reason text,
  add column if not exists resolution_cost numeric(14,2),
  add column if not exists resolution_currency text,
  add column if not exists cost_borne_by text;

-- Existing rows were all entered by signed-in people; keep their real receipt time. This backfill
-- is not a change anyone made to an alert, so it is kept out of the alert history.
alter table public.monitoring_alerts disable trigger capture_capability_operation_event;
update public.monitoring_alerts
   set received_at = created_at,
       identity_status = case when asset_id is null then 'NONE' else 'LINKED' end;
alter table public.monitoring_alerts enable trigger capture_capability_operation_event;

-- A webhook has no person behind it. Its connection is recorded instead.
alter table public.monitoring_alerts alter column created_by drop not null;

alter table public.monitoring_alerts
  add constraint monitoring_alerts_evidence_class_check
    check (evidence_class in ('VERIFIED_TELEMETRY','STAFF_OBSERVATION','CUSTOMER_REPORT')),
  add constraint monitoring_alerts_source_channel_check
    check (source_channel in ('MANUAL','WHATSAPP','WEBHOOK','ADAPTER')),
  add constraint monitoring_alerts_telemetry_needs_connection
    check (evidence_class <> 'VERIFIED_TELEMETRY'
           or (source_channel in ('WEBHOOK','ADAPTER') and source_connection_id is not null)),
  add constraint monitoring_alerts_author_or_connection
    check (created_by is not null or (source_channel in ('WEBHOOK','ADAPTER') and source_connection_id is not null)),
  add constraint monitoring_alerts_identity_status_check
    check (identity_status in ('LINKED','UNMATCHED','MISMATCH','NONE')),
  add constraint monitoring_alerts_stale_reason_check
    check (stale_reason is null or stale_reason in ('DELAYED','OLDER_THAN_LATEST')),
  add constraint monitoring_alerts_reported_identity_length
    check ((reported_manufacturer is null or length(btrim(reported_manufacturer)) between 1 and 120)
       and (reported_serial is null or length(btrim(reported_serial)) between 1 and 120)),
  add constraint monitoring_alerts_resolution_cost_check
    check ((resolution_cost is null and resolution_currency is null and cost_borne_by is null)
       or (resolution_cost >= 0 and resolution_currency ~ '^[A-Z]{3}$'
           and cost_borne_by in ('WARRANTY','CUSTOMER','COMPANY'))),
  add constraint monitoring_alerts_source_connection_tenant_fk
    foreign key (organization_id, source_connection_id)
    references public.integration_connections (organization_id, id) on delete restrict;

create index if not exists monitoring_alerts_asset_observed_idx
  on public.monitoring_alerts (organization_id, asset_id, observed_at desc) where asset_id is not null;
create index if not exists monitoring_alerts_unmatched_idx
  on public.monitoring_alerts (organization_id, reported_serial) where identity_status in ('UNMATCHED','MISMATCH');

-- Any writer (including the generic record form) keeps identity_status honest about asset_id.
create or replace function public.monitoring_alert_identity_guard()
returns trigger language plpgsql security invoker set search_path = '' as $function$
begin
  if new.asset_id is not null then
    new.identity_status := 'LINKED';
  elsif new.identity_status = 'LINKED' then
    new.identity_status := 'NONE';
  end if;
  return new;
end;
$function$;

drop trigger if exists monitoring_alerts_identity_guard on public.monitoring_alerts;
create trigger monitoring_alerts_identity_guard
  before insert or update of asset_id, identity_status on public.monitoring_alerts
  for each row execute function public.monitoring_alert_identity_guard();

-- The one entry point for an equipment report from any channel.
-- Returns {"duplicate": bool, "alert": row}.
create or replace function public.record_equipment_event(
  p_organization_id uuid,
  p_actor_id uuid,
  p_channel text,
  p_evidence_class text,
  p_connection_id uuid,
  p_source_key text,
  p_source_event_id text,
  p_alert_code text,
  p_title text,
  p_severity text,
  p_observed_at timestamptz,
  p_asset_id uuid default null,
  p_manufacturer text default null,
  p_serial text default null,
  p_site_id uuid default null,
  p_details jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security invoker set search_path = '' as $function$
declare
  v_existing public.monitoring_alerts%rowtype;
  v_row public.monitoring_alerts%rowtype;
  v_asset public.assets%rowtype;
  v_identity text := 'NONE';
  v_asset_id uuid := null;
  v_site_id uuid := p_site_id;
  v_stale text := null;
  v_manufacturer text := nullif(btrim(coalesce(p_manufacturer,'')),'');
  v_serial text := nullif(btrim(coalesce(p_serial,'')),'');
  v_severity text := upper(btrim(coalesce(p_severity,'')));
begin
  if p_organization_id is null then raise exception 'EQUIPMENT_EVENT_ORGANIZATION_REQUIRED'; end if;
  if p_channel not in ('MANUAL','WHATSAPP','WEBHOOK','ADAPTER')
     or p_evidence_class not in ('VERIFIED_TELEMETRY','STAFF_OBSERVATION','CUSTOMER_REPORT') then
    raise exception 'EQUIPMENT_EVENT_SOURCE_INVALID';
  end if;
  if p_evidence_class = 'VERIFIED_TELEMETRY' and (p_channel not in ('WEBHOOK','ADAPTER') or p_connection_id is null) then
    raise exception 'EQUIPMENT_TELEMETRY_REQUIRES_CONNECTION';
  end if;
  if p_channel in ('MANUAL','WHATSAPP') and p_actor_id is null then
    raise exception 'EQUIPMENT_EVENT_ACTOR_REQUIRED';
  end if;
  if p_connection_id is not null and not exists (
    select 1 from public.integration_connections c
     where c.organization_id = p_organization_id and c.id = p_connection_id
  ) then
    raise exception 'EQUIPMENT_EVENT_CONNECTION_NOT_FOUND';
  end if;
  if coalesce(btrim(p_source_key),'') = '' or length(p_source_key) > 120
     or coalesce(btrim(p_source_event_id),'') = '' or length(p_source_event_id) > 200
     or coalesce(btrim(p_alert_code),'') = '' or length(p_alert_code) > 120
     or coalesce(btrim(p_title),'') = '' or length(p_title) > 250
     or v_severity not in ('INFO','LOW','MEDIUM','HIGH','CRITICAL')
     or p_observed_at is null
     or (v_manufacturer is not null and length(v_manufacturer) > 120)
     or (v_serial is not null and length(v_serial) > 120)
     or jsonb_typeof(coalesce(p_details,'{}'::jsonb)) <> 'object' then
    raise exception 'EQUIPMENT_EVENT_INVALID';
  end if;
  if p_observed_at > pg_catalog.now() + interval '5 minutes' then
    raise exception 'EQUIPMENT_EVENT_FROM_FUTURE';
  end if;

  -- The same report sent twice is the same report.
  select * into v_existing from public.monitoring_alerts
   where organization_id = p_organization_id
     and source_key = btrim(p_source_key) and source_event_id = btrim(p_source_event_id);
  if found then
    return jsonb_build_object('duplicate', true, 'alert', to_jsonb(v_existing));
  end if;

  -- Identity: an explicit equipment record, or manufacturer + serial as the source reported them.
  if p_asset_id is not null then
    select * into v_asset from public.assets where organization_id = p_organization_id and id = p_asset_id;
    if not found then raise exception 'EQUIPMENT_EVENT_ASSET_NOT_FOUND'; end if;
    if v_serial is not null and v_asset.serial_number is not null and v_asset.serial_number <> v_serial then
      raise exception 'EQUIPMENT_EVENT_IDENTITY_CONFLICT';
    end if;
    v_asset_id := v_asset.id;
    v_identity := 'LINKED';
  elsif v_serial is not null then
    select * into v_asset from public.assets
     where organization_id = p_organization_id and serial_number = v_serial;
    if not found then
      v_identity := 'UNMATCHED';
    elsif v_manufacturer is not null and v_asset.manufacturer is not null
          and lower(btrim(v_asset.manufacturer)) <> lower(v_manufacturer) then
      -- Same serial, different maker: never attach one brand's report to another brand's unit.
      v_identity := 'MISMATCH';
    else
      v_asset_id := v_asset.id;
      v_identity := 'LINKED';
    end if;
  end if;

  if v_asset_id is not null then
    if p_site_id is not null and v_asset.site_id is not null and p_site_id <> v_asset.site_id then
      raise exception 'EQUIPMENT_EVENT_SITE_CONFLICT';
    end if;
    v_site_id := coalesce(v_asset.site_id, p_site_id);
  elsif p_site_id is not null and not exists (
    select 1 from public.sites s where s.organization_id = p_organization_id and s.id = p_site_id
  ) then
    raise exception 'EQUIPMENT_EVENT_SITE_NOT_FOUND';
  end if;

  -- Freshness: a newer report of the same kind for this unit wins; a report that took hours to
  -- arrive is kept but marked late.
  if v_asset_id is not null and exists (
    select 1 from public.monitoring_alerts a
     where a.organization_id = p_organization_id and a.asset_id = v_asset_id
       and a.alert_code = btrim(p_alert_code) and a.observed_at > p_observed_at
  ) then
    v_stale := 'OLDER_THAN_LATEST';
  elsif pg_catalog.now() - p_observed_at > interval '6 hours' then
    v_stale := 'DELAYED';
  end if;

  begin
    insert into public.monitoring_alerts (
      organization_id, site_id, asset_id, source_key, source_event_id, severity, alert_code,
      observed_at, title, details, created_by, last_actor_id, evidence_class, source_channel,
      source_connection_id, received_at, reported_manufacturer, reported_serial,
      identity_status, stale_reason
    ) values (
      p_organization_id, v_site_id, v_asset_id, btrim(p_source_key), btrim(p_source_event_id), v_severity,
      btrim(p_alert_code), p_observed_at, btrim(p_title), coalesce(p_details,'{}'::jsonb), p_actor_id, p_actor_id,
      p_evidence_class, p_channel, p_connection_id, pg_catalog.now(), v_manufacturer, v_serial,
      v_identity, v_stale
    ) returning * into v_row;
  exception when unique_violation then
    select * into v_existing from public.monitoring_alerts
     where organization_id = p_organization_id
       and source_key = btrim(p_source_key) and source_event_id = btrim(p_source_event_id);
    if found then return jsonb_build_object('duplicate', true, 'alert', to_jsonb(v_existing)); end if;
    raise;
  end;

  return jsonb_build_object('duplicate', false, 'alert', to_jsonb(v_row));
end;
$function$;

revoke execute on function public.record_equipment_event(uuid,uuid,text,text,uuid,text,text,text,text,text,timestamptz,uuid,text,text,uuid,jsonb)
  from public, anon, authenticated;
grant execute on function public.record_equipment_event(uuid,uuid,text,text,uuid,text,text,text,text,text,timestamptz,uuid,text,text,uuid,jsonb)
  to service_role;

-- Authorized webhooks: an EQUIPMENT_EVENT that came in through a trusted connection becomes an
-- equipment report in the same transaction that projects it. A manufacturer adapter only has to
-- produce this payload (directly or through the connection's field mappings):
--   { manufacturer, serialNumber, alertCode, title, severity, observedAt?, details? }
create or replace function public.project_equipment_event()
returns trigger language plpgsql security invoker set search_path = '' as $function$
declare
  v_connection uuid;
  v_payload jsonb := coalesce(new.payload,'{}'::jsonb);
  v_observed timestamptz;
begin
  if new.event_type <> 'EQUIPMENT_EVENT' or new.provenance->>'ingress' is distinct from 'authenticated_bearer' then
    return new;
  end if;
  if coalesce(new.provenance->'trusted_connector'->>'connection_id','')
     !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'EQUIPMENT_EVENT_CONNECTION_REQUIRED';
  end if;
  v_connection := (new.provenance->'trusted_connector'->>'connection_id')::uuid;
  begin
    v_observed := coalesce(nullif(coalesce(v_payload->>'observedAt', v_payload->>'observed_at'),'')::timestamptz, new.occurred_at);
  exception when others then
    raise exception 'EQUIPMENT_EVENT_INVALID';
  end;
  if v_payload ? 'details' and jsonb_typeof(v_payload->'details') <> 'object' then
    raise exception 'EQUIPMENT_EVENT_INVALID';
  end if;

  perform public.record_equipment_event(
    new.organization_id, null, 'WEBHOOK', 'VERIFIED_TELEMETRY', v_connection,
    new.source, new.provenance->>'source_event_id',
    coalesce(v_payload->>'alertCode', v_payload->>'alert_code'),
    v_payload->>'title',
    v_payload->>'severity',
    v_observed,
    null,
    v_payload->>'manufacturer',
    coalesce(v_payload->>'serialNumber', v_payload->>'serial_number'),
    null,
    coalesce(v_payload->'details','{}'::jsonb) || jsonb_build_object('eventId', new.id)
  );
  return new;
end;
$function$;

drop trigger if exists events_project_equipment_event on public.events;
create trigger events_project_equipment_event
  after insert on public.events
  for each row when (new.event_type = 'EQUIPMENT_EVENT')
  execute function public.project_equipment_event();
