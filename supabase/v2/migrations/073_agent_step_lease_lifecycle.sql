-- 073: lease-fenced, sequential agent-step lifecycle.
-- A worker must hold the current run lease AND the current step lease for every
-- step transition. Steps execute sequentially within a run in sequence_number order.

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
     and s.status = 'CLAIMED'
     and s.lease_token = p_step_lease_token
     and s.lease_expires_at > now();

  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

create or replace function public.finish_agent_step(
  p_run_id uuid,
  p_run_lease_token uuid,
  p_step_id uuid,
  p_step_lease_token uuid,
  p_status text,
  p_output jsonb default null,
  p_error_code text default null,
  p_retry_after_seconds integer default 30
)
returns text
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_result text;
begin
  if p_status not in ('SUCCEEDED','FAILED','WAITING_APPROVAL','PENDING','CANCELLED') then
    raise exception 'INVALID_AGENT_STEP_FINISH_STATUS';
  end if;
  if p_output is not null and jsonb_typeof(p_output) <> 'object' then
    raise exception 'INVALID_AGENT_STEP_OUTPUT';
  end if;
  if p_error_code is not null and length(p_error_code) > 120 then
    raise exception 'INVALID_AGENT_STEP_ERROR_CODE';
  end if;

  update public.agent_steps s
     set status = case
           when p_status = 'PENDING' and s.attempt_count >= s.max_attempts then 'FAILED'
           else p_status
         end,
         output = coalesce(p_output, s.output),
         error_code = p_error_code,
         available_at = case
           when p_status = 'PENDING' and s.attempt_count < s.max_attempts
             then now() + make_interval(secs => greatest(1, least(coalesce(p_retry_after_seconds, 30), 86400)))
           else s.available_at
         end,
         lease_token = null,
         lease_expires_at = null,
         finished_at = case
           when p_status in ('SUCCEEDED','FAILED','CANCELLED')
             or (p_status = 'PENDING' and s.attempt_count >= s.max_attempts)
             then now()
           else null
         end,
         updated_at = now()
    from public.agent_runs r
   where s.id = p_step_id
     and s.agent_run_id = p_run_id
     and s.organization_id = r.organization_id
     and r.id = p_run_id
     and r.status = 'RUNNING'
     and r.lease_token = p_run_lease_token
     and r.lease_expires_at > now()
     and s.status in ('CLAIMED','RUNNING')
     and s.lease_token = p_step_lease_token
     and s.lease_expires_at > now()
  returning s.status into v_result;

  return v_result;
end;
$$;

revoke all on function public.claim_agent_steps(uuid, uuid, integer, integer) from public, anon, authenticated;
revoke all on function public.start_agent_step(uuid, uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.finish_agent_step(uuid, uuid, uuid, uuid, text, jsonb, text, integer) from public, anon, authenticated;
grant execute on function public.claim_agent_steps(uuid, uuid, integer, integer) to service_role;
grant execute on function public.start_agent_step(uuid, uuid, uuid, uuid) to service_role;
grant execute on function public.finish_agent_step(uuid, uuid, uuid, uuid, text, jsonb, text, integer) to service_role;
