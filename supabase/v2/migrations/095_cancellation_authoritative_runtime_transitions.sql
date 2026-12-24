-- 095: make cancellation authoritative at the database transition boundary.
-- A worker-side check is necessary for responsiveness, but not sufficient for
-- correctness: cancellation may be requested between that check and a step
-- claim/start or run release.

create or replace function public.claim_agent_steps(
  p_run_id uuid,
  p_run_lease_token uuid,
  p_limit integer default 1,
  p_lease_seconds integer default 60
)
returns setof public.agent_steps
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_run public.agent_runs%rowtype;
begin
  select * into v_run
    from public.agent_runs
   where id = p_run_id
     and status = 'RUNNING'
     and lease_token = p_run_lease_token
     and lease_expires_at > now()
     and cancellation_requested_at is null
   for update;

  if not found then return; end if;

  update public.agent_steps
     set status = 'FAILED',
         lease_token = null,
         lease_expires_at = null,
         error_code = coalesce(error_code, 'AGENT_STEP_ATTEMPTS_EXHAUSTED'),
         finished_at = now(),
         updated_at = now()
   where organization_id = v_run.organization_id
     and agent_run_id = v_run.id
     and status in ('CLAIMED','RUNNING')
     and lease_expires_at <= now()
     and attempt_count >= max_attempts;

  return query
  with candidates as (
    select s.id
      from public.agent_steps s
     where s.organization_id = v_run.organization_id
       and s.agent_run_id = v_run.id
       and (
         (s.status = 'PENDING' and s.available_at <= now())
         or (s.status in ('CLAIMED','RUNNING') and s.lease_expires_at <= now()
             and s.attempt_count < s.max_attempts)
       )
       and not exists (
         select 1
           from public.agent_steps prior
          where prior.organization_id = s.organization_id
            and prior.agent_run_id = s.agent_run_id
            and prior.sequence_number < s.sequence_number
            and prior.status not in ('SUCCEEDED','SKIPPED')
       )
     order by s.sequence_number
     for update skip locked
     limit greatest(1, least(coalesce(p_limit, 1), 10))
  )
  update public.agent_steps s
     set status = 'CLAIMED',
         attempt_count = s.attempt_count + 1,
         lease_token = gen_random_uuid(),
         lease_expires_at = now() + make_interval(secs => greatest(10, least(coalesce(p_lease_seconds, 60), 3600))),
         started_at = coalesce(s.started_at, now()),
         updated_at = now()
    from candidates
   where s.id = candidates.id
  returning s.*;
end;
$$;

create or replace function public.start_agent_step(
  p_run_id uuid,
  p_run_lease_token uuid,
  p_step_id uuid,
  p_step_lease_token uuid
)
returns boolean
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare affected integer;
begin
  update public.agent_steps s
     set status = 'RUNNING',
         updated_at = now()
    from public.agent_runs r
   where s.id = p_step_id
     and s.agent_run_id = p_run_id
     and s.organization_id = r.organization_id
     and r.id = p_run_id
     and r.status = 'RUNNING'
     and r.lease_token = p_run_lease_token
     and r.lease_expires_at > now()
     and r.cancellation_requested_at is null
     and s.status = 'CLAIMED'
     and s.lease_token = p_step_lease_token
     and s.lease_expires_at > now();

  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

-- If cancellation wins the race against a worker's final step transition,
-- releasing the run must not put it back on the queue or mark it successful.
create or replace function public.release_agent_run(
  p_run_id uuid,
  p_lease_token uuid,
  p_status text,
  p_available_at timestamptz default null,
  p_result jsonb default null,
  p_error_code text default null
)
returns boolean
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_organization_id uuid;
  v_affected integer;
  v_final_status text;
begin
  if p_status not in ('QUEUED','WAITING_APPROVAL','SUCCEEDED','FAILED','CANCELLED','RECOVERY_REQUIRED') then
    raise exception 'INVALID_AGENT_RUN_RELEASE_STATUS';
  end if;
  if p_result is not null and jsonb_typeof(p_result) <> 'object' then
    raise exception 'INVALID_AGENT_RUN_RESULT';
  end if;
  if p_error_code is not null and length(p_error_code) > 120 then
    raise exception 'INVALID_AGENT_RUN_ERROR_CODE';
  end if;

  update public.agent_runs
     set status = case
           when cancellation_requested_at is not null
             and p_status in ('QUEUED','WAITING_APPROVAL','SUCCEEDED')
             then 'CANCELLED'
           else p_status
         end,
         lease_token = null,
         lease_expires_at = null,
         available_at = coalesce(p_available_at, available_at),
         result = coalesce(p_result, result),
         error_code = case
           when cancellation_requested_at is not null
             and p_status in ('QUEUED','WAITING_APPROVAL','SUCCEEDED')
             then 'AGENT_RUN_CANCELLED'
           else p_error_code
         end,
         finished_at = case
           when (cancellation_requested_at is not null
                 and p_status in ('QUEUED','WAITING_APPROVAL','SUCCEEDED'))
             or p_status in ('SUCCEEDED','FAILED','CANCELLED')
             then now()
           else null
         end,
         updated_at = now()
   where id = p_run_id
     and status = 'RUNNING'
     and lease_token = p_lease_token
     and lease_expires_at > now()
  returning organization_id, status into v_organization_id, v_final_status;

  get diagnostics v_affected = row_count;
  if v_affected <> 1 then return false; end if;

  if v_final_status in ('FAILED','CANCELLED') then
    update public.agent_steps
       set status = 'CANCELLED',
           lease_token = null,
           lease_expires_at = null,
           finished_at = now(),
           error_code = case when v_final_status = 'CANCELLED'
             then 'AGENT_RUN_CANCELLED'
             else coalesce(p_error_code, 'AGENT_RUN_TERMINAL') end,
           updated_at = now()
     where organization_id = v_organization_id
       and agent_run_id = p_run_id
       and status in ('PENDING','CLAIMED','RUNNING','WAITING_APPROVAL');

    update public.agent_approval_requests
       set status = 'CANCELLED',
           decided_at = now()
     where organization_id = v_organization_id
       and agent_run_id = p_run_id
       and status = 'PENDING';

    update public.agent_wakeups
       set status = 'DEAD_LETTER',
           lease_token = null,
           lease_expires_at = null,
           last_error_code = case when v_final_status = 'CANCELLED'
             then 'AGENT_RUN_CANCELLED'
             else coalesce(p_error_code, 'AGENT_RUN_TERMINAL') end,
           updated_at = now()
     where organization_id = v_organization_id
       and agent_run_id = p_run_id
       and status in ('PENDING','RETRY','PROCESSING');
  end if;

  return true;
end;
$$;

revoke all on function public.claim_agent_steps(uuid,uuid,integer,integer) from public, anon, authenticated;
grant execute on function public.claim_agent_steps(uuid,uuid,integer,integer) to service_role;
revoke all on function public.start_agent_step(uuid,uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.start_agent_step(uuid,uuid,uuid,uuid) to service_role;
revoke all on function public.release_agent_run(uuid,uuid,text,timestamptz,jsonb,text) from public, anon, authenticated;
grant execute on function public.release_agent_run(uuid,uuid,text,timestamptz,jsonb,text) to service_role;
