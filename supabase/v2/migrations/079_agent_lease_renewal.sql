-- 079: bounded lease renewal for long-running workers.
create or replace function public.renew_agent_run_lease(
  p_run_id uuid, p_lease_token uuid, p_extend_seconds integer default 90
)
returns timestamptz
language plpgsql security invoker set search_path=pg_catalog,public
as $$
declare v_expiry timestamptz;
begin
  update public.agent_runs
     set lease_expires_at=now()+make_interval(secs=>greatest(10,least(coalesce(p_extend_seconds,90),3600))),
         updated_at=now()
   where id=p_run_id and status='RUNNING' and lease_token=p_lease_token
     and lease_expires_at>now() and cancellation_requested_at is null
  returning lease_expires_at into v_expiry;
  return v_expiry;
end;
$$;

create or replace function public.renew_agent_step_lease(
  p_run_id uuid, p_run_lease_token uuid, p_step_id uuid, p_step_lease_token uuid,
  p_extend_seconds integer default 60
)
returns timestamptz
language plpgsql security invoker set search_path=pg_catalog,public
as $$
declare v_expiry timestamptz;
begin
  update public.agent_steps s
     set lease_expires_at=now()+make_interval(secs=>greatest(10,least(coalesce(p_extend_seconds,60),3600))),
         updated_at=now()
    from public.agent_runs r
   where s.id=p_step_id and s.agent_run_id=p_run_id
     and s.organization_id=r.organization_id and r.id=p_run_id
     and r.status='RUNNING' and r.lease_token=p_run_lease_token
     and r.lease_expires_at>now() and r.cancellation_requested_at is null
     and s.status in ('CLAIMED','RUNNING') and s.lease_token=p_step_lease_token
     and s.lease_expires_at>now()
  returning s.lease_expires_at into v_expiry;
  return v_expiry;
end;
$$;

revoke all on function public.renew_agent_run_lease(uuid,uuid,integer) from public,anon,authenticated;
revoke all on function public.renew_agent_step_lease(uuid,uuid,uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.renew_agent_run_lease(uuid,uuid,integer) to service_role;
grant execute on function public.renew_agent_step_lease(uuid,uuid,uuid,uuid,integer) to service_role;
