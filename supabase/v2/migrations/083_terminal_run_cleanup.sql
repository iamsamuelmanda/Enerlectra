-- 083: terminal run release atomically closes residual runtime work.
create or replace function public.release_agent_run(
  p_run_id uuid,
  p_lease_token uuid,
  p_status text,
  p_available_at timestamptz default null,
  p_result jsonb default null,
  p_error_code text default null
)
returns boolean
language plpgsql security invoker set search_path=pg_catalog,public
as $$
declare v_organization_id uuid; v_affected integer;
begin
  if p_status not in ('QUEUED','WAITING_APPROVAL','SUCCEEDED','FAILED','CANCELLED','RECOVERY_REQUIRED') then
    raise exception 'INVALID_AGENT_RUN_RELEASE_STATUS';
  end if;
  if p_result is not null and jsonb_typeof(p_result)<>'object' then raise exception 'INVALID_AGENT_RUN_RESULT'; end if;
  if p_error_code is not null and length(p_error_code)>120 then raise exception 'INVALID_AGENT_RUN_ERROR_CODE'; end if;

  update public.agent_runs
     set status=p_status,lease_token=null,lease_expires_at=null,
         available_at=coalesce(p_available_at,available_at),
         result=coalesce(p_result,result),error_code=p_error_code,
         finished_at=case when p_status in ('SUCCEEDED','FAILED','CANCELLED') then now() else null end,
         updated_at=now()
   where id=p_run_id and status='RUNNING' and lease_token=p_lease_token and lease_expires_at>now()
  returning organization_id into v_organization_id;
  get diagnostics v_affected=row_count;
  if v_affected<>1 then return false; end if;

  if p_status in ('FAILED','CANCELLED') then
    update public.agent_steps set status='CANCELLED',lease_token=null,lease_expires_at=null,
      finished_at=now(),error_code=coalesce(p_error_code,'AGENT_RUN_TERMINAL'),updated_at=now()
     where organization_id=v_organization_id and agent_run_id=p_run_id
       and status in ('PENDING','CLAIMED','RUNNING','WAITING_APPROVAL');
    update public.agent_approval_requests set status='CANCELLED',decided_at=now()
     where organization_id=v_organization_id and agent_run_id=p_run_id and status='PENDING';
    update public.agent_wakeups set status='DEAD_LETTER',lease_token=null,lease_expires_at=null,
      last_error_code=coalesce(p_error_code,'AGENT_RUN_TERMINAL'),updated_at=now()
     where organization_id=v_organization_id and agent_run_id=p_run_id
       and status in ('PENDING','RETRY','PROCESSING');
  end if;
  return true;
end;
$$;
revoke all on function public.release_agent_run(uuid,uuid,text,timestamptz,jsonb,text) from public,anon,authenticated;
grant execute on function public.release_agent_run(uuid,uuid,text,timestamptz,jsonb,text) to service_role;
