-- 074: immutable execution evidence and cooperative run cancellation.
-- Cancellation is a request while a worker holds a lease. Workers must stop at
-- safe boundaries and call cancel_agent_run_if_requested before further effects.
-- The API must authorize the human actor before calling the service-role RPC.

create or replace function public.reject_agent_evidence_mutation()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  raise exception 'AGENT_EVIDENCE_IS_APPEND_ONLY';
end;
$$;

create trigger agent_run_checkpoints_append_only
before update or delete on public.agent_run_checkpoints
for each row execute function public.reject_agent_evidence_mutation();

create trigger agent_execution_receipts_append_only
before update or delete on public.agent_execution_receipts
for each row execute function public.reject_agent_evidence_mutation();

-- TRUNCATE does not fire row triggers; deny it even to the server role.
revoke truncate on public.agent_run_checkpoints, public.agent_execution_receipts from service_role;

alter table public.agent_runs
  add column cancellation_requested_at timestamptz,
  add column cancellation_requested_by_actor_id uuid,
  add column cancellation_reason text,
  add constraint agent_runs_cancellation_actor_tenant_fk
    foreign key (organization_id, cancellation_requested_by_actor_id)
    references public.memberships(organization_id, actor_id),
  add constraint agent_runs_cancellation_fields_ck check (
    (cancellation_requested_at is null
      and cancellation_requested_by_actor_id is null
      and cancellation_reason is null)
    or
    (cancellation_requested_at is not null
      and cancellation_requested_by_actor_id is not null
      and cancellation_reason is not null
      and length(btrim(cancellation_reason)) between 1 and 1000)
  );

create or replace function public.request_agent_run_cancellation(
  p_run_id uuid,
  p_organization_id uuid,
  p_actor_id uuid,
  p_reason text
)
returns text
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_run public.agent_runs%rowtype;
  v_status text;
begin
  if p_reason is null or length(btrim(p_reason)) not between 1 and 1000 then
    raise exception 'INVALID_AGENT_CANCELLATION_REASON';
  end if;
  if not exists (
    select 1 from public.memberships m
     where m.organization_id = p_organization_id
       and m.actor_id = p_actor_id
  ) then
    raise exception 'AGENT_CANCELLATION_ACTOR_NOT_A_MEMBER';
  end if;

  select * into v_run
    from public.agent_runs
   where id = p_run_id and organization_id = p_organization_id
   for update;

  if not found then return 'NOT_FOUND'; end if;
  if v_run.status in ('SUCCEEDED','FAILED','CANCELLED') then return v_run.status; end if;

  update public.agent_runs
     set cancellation_requested_at = coalesce(cancellation_requested_at, now()),
         cancellation_requested_by_actor_id = coalesce(cancellation_requested_by_actor_id, p_actor_id),
         cancellation_reason = coalesce(cancellation_reason, btrim(p_reason)),
         status = case when status = 'RUNNING' then status else 'CANCELLED' end,
         lease_token = case when status = 'RUNNING' then lease_token else null end,
         lease_expires_at = case when status = 'RUNNING' then lease_expires_at else null end,
         finished_at = case when status = 'RUNNING' then null else now() end,
         updated_at = now()
   where id = p_run_id and organization_id = p_organization_id
  returning status into v_status;

  if v_status = 'CANCELLED' then
    update public.agent_steps
       set status = 'CANCELLED', lease_token = null, lease_expires_at = null,
           finished_at = now(), error_code = 'AGENT_RUN_CANCELLED', updated_at = now()
     where organization_id = p_organization_id and agent_run_id = p_run_id
       and status in ('PENDING','CLAIMED','RUNNING','WAITING_APPROVAL');
    update public.agent_wakeups
       set status = 'DEAD_LETTER', lease_token = null, lease_expires_at = null,
           last_error_code = 'AGENT_RUN_CANCELLED', updated_at = now()
     where organization_id = p_organization_id and agent_run_id = p_run_id
       and status in ('PENDING','RETRY','PROCESSING');
    update public.agent_approval_requests
       set status = 'CANCELLED', decided_at = now()
     where organization_id = p_organization_id and agent_run_id = p_run_id
       and status = 'PENDING';
  end if;

  return v_status;
end;
$$;

create or replace function public.cancel_agent_run_if_requested(
  p_run_id uuid,
  p_lease_token uuid
)
returns boolean
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_org uuid;
  v_affected integer;
begin
  select organization_id into v_org
    from public.agent_runs
   where id = p_run_id
     and status = 'RUNNING'
     and lease_token = p_lease_token
     and lease_expires_at > now()
     and cancellation_requested_at is not null
   for update;

  if not found then return false; end if;

  update public.agent_runs
     set status = 'CANCELLED', lease_token = null, lease_expires_at = null,
         finished_at = now(), error_code = 'AGENT_RUN_CANCELLED', updated_at = now()
   where id = p_run_id and organization_id = v_org
     and status = 'RUNNING' and lease_token = p_lease_token
     and lease_expires_at > now()
     and cancellation_requested_at is not null;
  get diagnostics v_affected = row_count;
  if v_affected <> 1 then return false; end if;

  update public.agent_steps
     set status = 'CANCELLED', lease_token = null, lease_expires_at = null,
         finished_at = now(), error_code = 'AGENT_RUN_CANCELLED', updated_at = now()
   where organization_id = v_org and agent_run_id = p_run_id
     and status in ('PENDING','CLAIMED','RUNNING','WAITING_APPROVAL');
  update public.agent_wakeups
     set status = 'DEAD_LETTER', lease_token = null, lease_expires_at = null,
         last_error_code = 'AGENT_RUN_CANCELLED', updated_at = now()
   where organization_id = v_org and agent_run_id = p_run_id
     and status in ('PENDING','RETRY','PROCESSING');
  update public.agent_approval_requests
     set status = 'CANCELLED', decided_at = now()
   where organization_id = v_org and agent_run_id = p_run_id
     and status = 'PENDING';

  return true;
end;
$$;

revoke all on function public.reject_agent_evidence_mutation() from public, anon, authenticated;
revoke all on function public.request_agent_run_cancellation(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.cancel_agent_run_if_requested(uuid, uuid) from public, anon, authenticated;
grant execute on function public.request_agent_run_cancellation(uuid, uuid, uuid, text) to service_role;
grant execute on function public.cancel_agent_run_if_requested(uuid, uuid) to service_role;
