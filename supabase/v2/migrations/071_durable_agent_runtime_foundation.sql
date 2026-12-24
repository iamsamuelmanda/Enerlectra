-- 071: durable, tenant-scoped agent run and step orchestration.
-- This migration creates the persistence and lease primitives only. It does not
-- grant an agent authority to execute business actions; action authorization
-- and the existing action/attempt ledger remain the execution boundary.

create table public.agent_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  requested_by_actor_id uuid,
  agent_key text not null check (length(btrim(agent_key)) between 1 and 100),
  objective text not null check (length(btrim(objective)) between 1 and 2000),
  status text not null default 'QUEUED'
    check (status in ('QUEUED','RUNNING','WAITING_APPROVAL','SUCCEEDED','FAILED','CANCELLED','RECOVERY_REQUIRED')),
  idempotency_key text,
  correlation_id uuid,
  causation_id uuid,
  input jsonb not null default '{}'::jsonb check (jsonb_typeof(input) = 'object'),
  result jsonb check (result is null or jsonb_typeof(result) = 'object'),
  error_code text check (error_code is null or length(error_code) <= 120),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 8 check (max_attempts between 1 and 20),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  constraint agent_runs_requester_tenant_fk foreign key (organization_id, requested_by_actor_id)
    references public.memberships(organization_id, actor_id),
  constraint agent_runs_lease_pair_ck check (
    (status = 'RUNNING' and lease_token is not null and lease_expires_at is not null)
    or (status <> 'RUNNING' and lease_token is null and lease_expires_at is null)
  ),
  constraint agent_runs_terminal_time_ck check (
    (status in ('SUCCEEDED','FAILED','CANCELLED') and finished_at is not null)
    or (status not in ('SUCCEEDED','FAILED','CANCELLED') and finished_at is null)
  )
);

create unique index agent_runs_idempotency_uq
  on public.agent_runs (organization_id, agent_key, idempotency_key)
  where idempotency_key is not null;
create index agent_runs_ready_idx
  on public.agent_runs (available_at, created_at)
  where status in ('QUEUED','RECOVERY_REQUIRED','RUNNING');
create index agent_runs_org_history_idx
  on public.agent_runs (organization_id, created_at desc);

create table public.agent_steps (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  agent_run_id uuid not null,
  step_key text not null check (length(btrim(step_key)) between 1 and 120),
  sequence_number integer not null check (sequence_number >= 0),
  step_type text not null check (length(btrim(step_type)) between 1 and 100),
  status text not null default 'PENDING'
    check (status in ('PENDING','CLAIMED','RUNNING','WAITING_APPROVAL','SUCCEEDED','FAILED','CANCELLED','SKIPPED')),
  input jsonb not null default '{}'::jsonb check (jsonb_typeof(input) = 'object'),
  output jsonb check (output is null or jsonb_typeof(output) = 'object'),
  idempotency_key text,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 5 check (max_attempts between 1 and 20),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  error_code text check (error_code is null or length(error_code) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, agent_run_id, step_key),
  unique (organization_id, agent_run_id, sequence_number),
  constraint agent_steps_run_tenant_fk foreign key (organization_id, agent_run_id)
    references public.agent_runs(organization_id, id) on delete cascade,
  constraint agent_steps_lease_pair_ck check (
    (status in ('CLAIMED','RUNNING') and lease_token is not null and lease_expires_at is not null)
    or (status not in ('CLAIMED','RUNNING') and lease_token is null and lease_expires_at is null)
  ),
  constraint agent_steps_terminal_time_ck check (
    (status in ('SUCCEEDED','FAILED','CANCELLED','SKIPPED') and finished_at is not null)
    or (status not in ('SUCCEEDED','FAILED','CANCELLED','SKIPPED') and finished_at is null)
  )
);

create index agent_steps_ready_idx
  on public.agent_steps (organization_id, agent_run_id, sequence_number, available_at)
  where status in ('PENDING','CLAIMED','RUNNING');
create index agent_steps_run_status_idx
  on public.agent_steps (organization_id, agent_run_id, status);

create table public.agent_run_checkpoints (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  agent_run_id uuid not null,
  sequence_number integer not null check (sequence_number >= 0),
  checkpoint jsonb not null check (jsonb_typeof(checkpoint) = 'object'),
  checkpoint_hash text check (checkpoint_hash is null or checkpoint_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, agent_run_id, sequence_number),
  constraint agent_checkpoints_run_tenant_fk foreign key (organization_id, agent_run_id)
    references public.agent_runs(organization_id, id) on delete cascade
);
create index agent_run_checkpoints_latest_idx
  on public.agent_run_checkpoints (organization_id, agent_run_id, sequence_number desc);

create table public.agent_wakeups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_run_id uuid not null,
  wakeup_type text not null check (length(btrim(wakeup_type)) between 1 and 100),
  deduplication_key text not null check (length(btrim(deduplication_key)) between 1 and 200),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  status text not null default 'PENDING'
    check (status in ('PENDING','PROCESSING','DELIVERED','RETRY','DEAD_LETTER')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  delivered_at timestamptz,
  last_error_code text check (last_error_code is null or length(last_error_code) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, deduplication_key),
  constraint agent_wakeups_run_tenant_fk foreign key (organization_id, agent_run_id)
    references public.agent_runs(organization_id, id) on delete cascade,
  constraint agent_wakeups_lease_pair_ck check (
    (status = 'PROCESSING' and lease_token is not null and lease_expires_at is not null)
    or (status <> 'PROCESSING' and lease_token is null and lease_expires_at is null)
  ),
  constraint agent_wakeups_delivery_time_ck check (
    (status = 'DELIVERED' and delivered_at is not null)
    or (status <> 'DELIVERED' and delivered_at is null)
  )
);
create index agent_wakeups_ready_idx
  on public.agent_wakeups (available_at, created_at)
  where status in ('PENDING','RETRY','PROCESSING');

create table public.agent_approval_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  agent_run_id uuid not null,
  agent_step_id uuid,
  action_id uuid,
  requested_by_actor_id uuid,
  consequence_class text not null
    check (consequence_class in ('OBSERVATIONAL','COMMUNICATION','OPERATIONAL','FINANCIAL','PHYSICAL','EXTERNAL_SYSTEM')),
  status text not null default 'PENDING'
    check (status in ('PENDING','APPROVED','REJECTED','EXPIRED','CANCELLED')),
  reason text not null check (length(btrim(reason)) between 1 and 2000),
  decision_actor_id uuid,
  decision_reason text,
  expires_at timestamptz,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  constraint agent_approvals_run_tenant_fk foreign key (organization_id, agent_run_id)
    references public.agent_runs(organization_id, id) on delete cascade,
  constraint agent_approvals_step_tenant_fk foreign key (organization_id, agent_step_id)
    references public.agent_steps(organization_id, id),
  constraint agent_approvals_action_tenant_fk foreign key (organization_id, action_id)
    references public.actions(organization_id, id),
  constraint agent_approvals_requester_tenant_fk foreign key (organization_id, requested_by_actor_id)
    references public.memberships(organization_id, actor_id),
  constraint agent_approvals_decider_tenant_fk foreign key (organization_id, decision_actor_id)
    references public.memberships(organization_id, actor_id),
  constraint agent_approvals_decision_ck check (
    (status = 'PENDING' and decision_actor_id is null and decided_at is null)
    or (status in ('APPROVED','REJECTED') and decision_actor_id is not null and decided_at is not null)
    or (status in ('EXPIRED','CANCELLED') and decided_at is not null)
  )
);
create index agent_approval_requests_pending_idx
  on public.agent_approval_requests (organization_id, expires_at, created_at)
  where status = 'PENDING';

create table public.agent_execution_receipts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  agent_run_id uuid not null,
  agent_step_id uuid,
  action_id uuid not null,
  action_attempt_id uuid not null,
  receipt_type text not null check (length(btrim(receipt_type)) between 1 and 100),
  external_reference text,
  result_digest text check (result_digest is null or result_digest ~ '^[a-f0-9]{64}$'),
  evidence jsonb not null default '{}'::jsonb check (jsonb_typeof(evidence) = 'object'),
  recorded_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, action_attempt_id),
  constraint agent_receipts_run_tenant_fk foreign key (organization_id, agent_run_id)
    references public.agent_runs(organization_id, id) on delete restrict,
  constraint agent_receipts_step_tenant_fk foreign key (organization_id, agent_step_id)
    references public.agent_steps(organization_id, id),
  constraint agent_receipts_action_tenant_fk foreign key (organization_id, action_id)
    references public.actions(organization_id, id) on delete restrict,
  constraint agent_receipts_attempt_tenant_fk foreign key (organization_id, action_attempt_id)
    references public.action_attempts(organization_id, id) on delete restrict
);
create index agent_execution_receipts_run_idx
  on public.agent_execution_receipts (organization_id, agent_run_id, recorded_at desc);

-- All runtime state is server-owned. Browser/actor clients cannot read or mutate it
-- directly; tenant-scoped API projections will be added at the application boundary.
do $$
declare t text;
begin
  foreach t in array array[
    'agent_runs','agent_steps','agent_run_checkpoints','agent_wakeups',
    'agent_approval_requests','agent_execution_receipts'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)', t || '_service_only', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- Claim queued/recoverable runs with a fresh fencing token. Expired RUNNING
-- leases are eligible for recovery; stale workers cannot complete a reclaimed run.
create or replace function public.claim_agent_runs(
  p_limit integer default 5,
  p_lease_seconds integer default 90
)
returns setof public.agent_runs
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  update public.agent_runs
     set status = 'FAILED',
         lease_token = null,
         lease_expires_at = null,
         error_code = coalesce(error_code, 'AGENT_RUN_ATTEMPTS_EXHAUSTED'),
         finished_at = now(),
         updated_at = now()
   where status = 'RUNNING'
     and lease_expires_at <= now()
     and attempt_count >= max_attempts;

  return query
  with candidates as (
    select r.id
      from public.agent_runs r
     where (
       (r.status in ('QUEUED','RECOVERY_REQUIRED') and r.available_at <= now())
       or (r.status = 'RUNNING' and r.lease_expires_at <= now())
     )
       and r.attempt_count < r.max_attempts
     order by r.available_at, r.created_at
     for update skip locked
     limit greatest(1, least(coalesce(p_limit, 5), 50))
  )
  update public.agent_runs r
     set status = 'RUNNING',
         attempt_count = r.attempt_count + 1,
         lease_token = gen_random_uuid(),
         lease_expires_at = now() + make_interval(secs => greatest(10, least(coalesce(p_lease_seconds, 90), 3600))),
         started_at = coalesce(r.started_at, now()),
         updated_at = now()
    from candidates
   where r.id = candidates.id
  returning r.*;
end;
$$;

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
declare affected integer;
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
     set status = p_status,
         lease_token = null,
         lease_expires_at = null,
         available_at = coalesce(p_available_at, available_at),
         result = coalesce(p_result, result),
         error_code = p_error_code,
         finished_at = case when p_status in ('SUCCEEDED','FAILED','CANCELLED') then now() else null end,
         updated_at = now()
   where id = p_run_id
     and status = 'RUNNING'
     and lease_token = p_lease_token
     and lease_expires_at > now();

  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

create or replace function public.claim_agent_wakeups(
  p_limit integer default 20,
  p_lease_seconds integer default 60,
  p_max_attempts integer default 8
)
returns setof public.agent_wakeups
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  update public.agent_wakeups
     set status = 'DEAD_LETTER',
         lease_token = null,
         lease_expires_at = null,
         last_error_code = coalesce(last_error_code, 'WAKEUP_ATTEMPTS_EXHAUSTED'),
         updated_at = now()
   where status = 'PROCESSING'
     and lease_expires_at <= now()
     and attempt_count >= greatest(1, least(coalesce(p_max_attempts, 8), 20));

  return query
  with candidates as (
    select w.id
      from public.agent_wakeups w
     where (
       (w.status in ('PENDING','RETRY') and w.available_at <= now())
       or (w.status = 'PROCESSING' and w.lease_expires_at <= now())
     )
       and w.attempt_count < greatest(1, least(coalesce(p_max_attempts, 8), 20))
     order by w.available_at, w.created_at
     for update skip locked
     limit greatest(1, least(coalesce(p_limit, 20), 100))
  )
  update public.agent_wakeups w
     set status = 'PROCESSING',
         attempt_count = w.attempt_count + 1,
         lease_token = gen_random_uuid(),
         lease_expires_at = now() + make_interval(secs => greatest(10, least(coalesce(p_lease_seconds, 60), 3600))),
         updated_at = now()
    from candidates
   where w.id = candidates.id
  returning w.*;
end;
$$;

create or replace function public.finish_agent_wakeup(
  p_wakeup_id uuid,
  p_lease_token uuid,
  p_success boolean,
  p_retry_after_seconds integer default 60,
  p_error_code text default null,
  p_max_attempts integer default 8
)
returns text
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare resulting_status text;
begin
  if not p_success and (p_error_code is null or length(btrim(p_error_code)) = 0 or length(p_error_code) > 120) then
    raise exception 'INVALID_AGENT_WAKEUP_ERROR_CODE';
  end if;

  update public.agent_wakeups
     set status = case
           when p_success then 'DELIVERED'
           when attempt_count >= greatest(1, least(coalesce(p_max_attempts, 8), 20)) then 'DEAD_LETTER'
           else 'RETRY'
         end,
         delivered_at = case when p_success then now() else null end,
         available_at = case when p_success then available_at
           else now() + make_interval(secs => greatest(1, least(coalesce(p_retry_after_seconds, 60), 86400))) end,
         lease_token = null,
         lease_expires_at = null,
         last_error_code = case when p_success then null else p_error_code end,
         updated_at = now()
   where id = p_wakeup_id
     and status = 'PROCESSING'
     and lease_token = p_lease_token
     and lease_expires_at > now()
  returning status into resulting_status;
  return resulting_status;
end;
$$;

revoke all on function public.claim_agent_runs(integer, integer) from public, anon, authenticated;
revoke all on function public.release_agent_run(uuid, uuid, text, timestamptz, jsonb, text) from public, anon, authenticated;
revoke all on function public.claim_agent_wakeups(integer, integer, integer) from public, anon, authenticated;
revoke all on function public.finish_agent_wakeup(uuid, uuid, boolean, integer, text, integer) from public, anon, authenticated;
grant execute on function public.claim_agent_runs(integer, integer) to service_role;
grant execute on function public.release_agent_run(uuid, uuid, text, timestamptz, jsonb, text) to service_role;
grant execute on function public.claim_agent_wakeups(integer, integer, integer) to service_role;
grant execute on function public.finish_agent_wakeup(uuid, uuid, boolean, integer, text, integer) to service_role;
