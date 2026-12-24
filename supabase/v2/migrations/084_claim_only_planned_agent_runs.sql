-- 084: never claim an unplanned run; plan insertion and worker claiming cannot race.
create or replace function public.claim_agent_runs(
  p_limit integer default 5,
  p_lease_seconds integer default 90
)
returns setof public.agent_runs
language plpgsql security invoker set search_path=pg_catalog,public
as $$
begin
  update public.agent_runs
     set status='FAILED',lease_token=null,lease_expires_at=null,
         error_code=coalesce(error_code,'AGENT_RUN_ATTEMPTS_EXHAUSTED'),
         finished_at=now(),updated_at=now()
   where status='RUNNING' and lease_expires_at<=now() and attempt_count>=max_attempts;

  return query
  with candidates as (
    select r.id from public.agent_runs r
     where (
       (r.status in ('QUEUED','RECOVERY_REQUIRED') and r.available_at<=now())
       or (r.status='RUNNING' and r.lease_expires_at<=now())
     )
       and r.attempt_count<r.max_attempts
       and exists (
         select 1 from public.agent_steps s
          where s.organization_id=r.organization_id and s.agent_run_id=r.id
       )
     order by r.available_at,r.created_at
     for update skip locked
     limit greatest(1,least(coalesce(p_limit,5),50))
  )
  update public.agent_runs r
     set status='RUNNING',attempt_count=r.attempt_count+1,
         lease_token=gen_random_uuid(),
         lease_expires_at=now()+make_interval(secs=>greatest(10,least(coalesce(p_lease_seconds,90),3600))),
         started_at=coalesce(r.started_at,now()),updated_at=now()
    from candidates
   where r.id=candidates.id
  returning r.*;
end;
$$;
revoke all on function public.claim_agent_runs(integer,integer) from public,anon,authenticated;
grant execute on function public.claim_agent_runs(integer,integer) to service_role;
