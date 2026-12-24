-- 069: atomically project a leased normalized signal into immutable evidence.
-- The inbox lease is fenced and acknowledged in the same transaction as both records.

create or replace function public.project_integration_event(
  p_event_id uuid,
  p_lease_token uuid
)
returns table(observation_id uuid, event_id uuid)
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  inbox public.integration_event_inbox%rowtype;
  new_observation_id uuid;
  new_event_id uuid;
begin
  select *
    into inbox
    from public.integration_event_inbox
   where id = p_event_id
     and status = 'PROCESSING'
     and lease_token = p_lease_token
     and lease_expires_at > now()
   for update;

  if not found then
    return;
  end if;

  insert into public.observations (
    organization_id, source, observation_type, observed_at,
    value, provenance, correlation_id
  ) values (
    inbox.organization_id, inbox.connector_key, inbox.event_type,
    inbox.occurred_at, inbox.payload,
    inbox.provenance || jsonb_build_object(
      'connector_key', inbox.connector_key,
      'source_event_id', inbox.source_event_id,
      'inbox_event_id', inbox.id
    ),
    inbox.correlation_id
  )
  returning id into new_observation_id;

  insert into public.events (
    organization_id, event_type, occurred_at, source,
    source_observation_id, payload, provenance, correlation_id
  ) values (
    inbox.organization_id, inbox.event_type, inbox.occurred_at,
    inbox.connector_key, new_observation_id, inbox.payload,
    inbox.provenance || jsonb_build_object(
      'connector_key', inbox.connector_key,
      'source_event_id', inbox.source_event_id,
      'inbox_event_id', inbox.id
    ),
    inbox.correlation_id
  )
  returning id into new_event_id;

  update public.integration_event_inbox
     set status = 'PROCESSED',
         processed_at = now(),
         lease_token = null,
         lease_expires_at = null,
         next_attempt_at = null,
         last_error_code = null,
         updated_at = now()
   where id = inbox.id;

  return query select new_observation_id, new_event_id;
end;
$$;

revoke all on function public.project_integration_event(uuid, uuid) from public, anon, authenticated;
grant insert on public.observations, public.events to service_role;
grant execute on function public.project_integration_event(uuid, uuid) to service_role;
