-- 078: cancellation RPC revalidates active actor and membership at commit time.
create or replace function public.request_agent_run_cancellation(
  p_run_id uuid, p_organization_id uuid, p_actor_id uuid, p_reason text
)
returns text
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare v_run public.agent_runs%rowtype; v_status text;
begin
  if p_reason is null or length(btrim(p_reason)) not between 1 and 1000 then
    raise exception 'INVALID_AGENT_CANCELLATION_REASON';
  end if;
  if not exists (
    select 1
      from public.memberships m
      join public.actors a on a.id=m.actor_id
     where m.organization_id=p_organization_id
       and m.actor_id=p_actor_id
       and m.status='ACTIVE'
       and a.status='ACTIVE'
  ) then
    raise exception 'AGENT_CANCELLATION_ACTOR_NOT_ACTIVE_MEMBER';
  end if;

  select * into v_run from public.agent_runs
   where id=p_run_id and organization_id=p_organization_id for update;
  if not found then return 'NOT_FOUND'; end if;
  if v_run.status in ('SUCCEEDED','FAILED','CANCELLED') then return v_run.status; end if;

  update public.agent_runs
     set cancellation_requested_at=coalesce(cancellation_requested_at,now()),
         cancellation_requested_by_actor_id=coalesce(cancellation_requested_by_actor_id,p_actor_id),
         cancellation_reason=coalesce(cancellation_reason,btrim(p_reason)),
         status=case when status='RUNNING' then status else 'CANCELLED' end,
         lease_token=case when status='RUNNING' then lease_token else null end,
         lease_expires_at=case when status='RUNNING' then lease_expires_at else null end,
         finished_at=case when status='RUNNING' then null else now() end,
         updated_at=now()
   where id=p_run_id and organization_id=p_organization_id
  returning status into v_status;

  if v_status='CANCELLED' then
    update public.agent_steps set status='CANCELLED',lease_token=null,lease_expires_at=null,
      finished_at=now(),error_code='AGENT_RUN_CANCELLED',updated_at=now()
     where organization_id=p_organization_id and agent_run_id=p_run_id
       and status in ('PENDING','CLAIMED','RUNNING','WAITING_APPROVAL');
    update public.agent_wakeups set status='DEAD_LETTER',lease_token=null,lease_expires_at=null,
      last_error_code='AGENT_RUN_CANCELLED',updated_at=now()
     where organization_id=p_organization_id and agent_run_id=p_run_id
       and status in ('PENDING','RETRY','PROCESSING');
    update public.agent_approval_requests set status='CANCELLED',decided_at=now()
     where organization_id=p_organization_id and agent_run_id=p_run_id and status='PENDING';
  end if;
  return v_status;
end;
$$;
revoke all on function public.request_agent_run_cancellation(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.request_agent_run_cancellation(uuid,uuid,uuid,text) to service_role;
