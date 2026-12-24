-- 068: atomic, service-only event inbox worker transitions.
-- Functions are SECURITY INVOKER and executable only by service_role.

create or replace function public.claim_integration_events(
  p_limit integer default 10,
  p_lease_seconds integer default 60,
  p_max_attempts integer default 8
)
returns setof public.integration_event_inbox
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  update public.integration_event_inbox
     set status = 'DEAD_LETTER',
         lease_token = null,
         lease_expires_at = null,
         next_attempt_at = null,
         last_error_code = coalesce(last_error_code, 'LEASE_ATTEMPTS_EXHAUSTED'),
         updated_at = now()
   where status = 'PROCESSING'
     and lease_expires_at <= now()
     and attempt_count >= greatest(1, least(coalesce(p_max_attempts, 8), 20));

  return query
  with candidates as (
    select inbox.id
      from public.integration_event_inbox as inbox
     where (
       (inbox.status in ('RECEIVED', 'RETRY')
        and (inbox.next_attempt_at is null or inbox.next_attempt_at <= now()))
       or
       (inbox.status = 'PROCESSING' and inbox.lease_expires_at <= now())
     )
       and inbox.attempt_count < greatest(1, least(coalesce(p_max_attempts, 8), 20))
     order by coalesce(inbox.next_attempt_at, inbox.received_at), inbox.received_at
     for update skip locked
     limit greatest(1, least(coalesce(p_limit, 10), 100))
  )
  update public.integration_event_inbox as inbox
     set status = 'PROCESSING',
         attempt_count = inbox.attempt_count + 1,
         lease_token = gen_random_uuid(),
         lease_expires_at = now() + make_interval(secs => greatest(10, least(coalesce(p_lease_seconds, 60), 3600))),
         next_attempt_at = null,
         updated_at = now()
    from candidates
   where inbox.id = candidates.id
  returning inbox.*;
end;
$$;

create or replace function public.acknowledge_integration_event(
  p_event_id uuid,
  p_lease_token uuid
)
returns boolean
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  affected integer;
begin
  update public.integration_event_inbox
     set status = 'PROCESSED',
         processed_at = now(),
         lease_token = null,
         lease_expires_at = null,
         next_attempt_at = null,
         last_error_code = null,
         updated_at = now()
   where id = p_event_id
     and status = 'PROCESSING'
     and lease_token = p_lease_token
     and lease_expires_at > now();

  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

create or replace function public.retry_integration_event(
  p_event_id uuid,
  p_lease_token uuid,
  p_error_code text,
  p_retry_after_seconds integer default 60,
  p_max_attempts integer default 8
)
returns text
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  resulting_status text;
begin
  if p_error_code is null or length(btrim(p_error_code)) = 0 or length(p_error_code) > 120 then
    raise exception 'INVALID_INTEGRATION_EVENT_ERROR_CODE';
  end if;

  update public.integration_event_inbox
     set status = case
           when attempt_count >= greatest(1, least(coalesce(p_max_attempts, 8), 20)) then 'DEAD_LETTER'
           else 'RETRY'
         end,
         next_attempt_at = case
           when attempt_count >= greatest(1, least(coalesce(p_max_attempts, 8), 20)) then null
           else now() + make_interval(secs => greatest(1, least(coalesce(p_retry_after_seconds, 60), 86400)))
         end,
         lease_token = null,
         lease_expires_at = null,
         processed_at = null,
         last_error_code = p_error_code,
         updated_at = now()
   where id = p_event_id
     and status = 'PROCESSING'
     and lease_token = p_lease_token
     and lease_expires_at > now()
  returning status into resulting_status;

  return resulting_status;
end;
$$;

revoke all on function public.claim_integration_events(integer, integer, integer) from public, anon, authenticated;
revoke all on function public.acknowledge_integration_event(uuid, uuid) from public, anon, authenticated;
revoke all on function public.retry_integration_event(uuid, uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.claim_integration_events(integer, integer, integer) to service_role;
grant execute on function public.acknowledge_integration_event(uuid, uuid) to service_role;
grant execute on function public.retry_integration_event(uuid, uuid, text, integer, integer) to service_role;
