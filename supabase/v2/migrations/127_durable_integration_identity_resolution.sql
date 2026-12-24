-- 126: durable identity-resolution queue for imported customer records.
-- Candidate links are proposals only. No source record is automatically merged into a canonical entity.

create table if not exists public.integration_identity_resolution_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  source_record_id uuid not null,
  status text not null default 'QUEUED'
    check (status in ('QUEUED','PROCESSING','COMPLETED','FAILED','DEAD')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  available_at timestamptz not null default now(),
  locked_at timestamptz,
  error_code text,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, source_record_id)
    references public.integration_source_records(organization_id, id) on delete cascade,
  unique (organization_id, source_record_id)
);
create index if not exists integration_identity_jobs_claim_idx
  on public.integration_identity_resolution_jobs (status, available_at, created_at);

alter table public.integration_identity_resolution_jobs enable row level security;
alter table public.integration_identity_resolution_jobs force row level security;
drop policy if exists integration_identity_resolution_jobs_service_only on public.integration_identity_resolution_jobs;
create policy integration_identity_resolution_jobs_service_only
  on public.integration_identity_resolution_jobs for all to service_role
  using (true) with check (true);
revoke all on public.integration_identity_resolution_jobs from anon, authenticated;
grant all on public.integration_identity_resolution_jobs to service_role;

create or replace function public.enqueue_integration_identity_resolution()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.entity_type <> 'CUSTOMER' then return new; end if;
  if tg_op = 'UPDATE' and new.current_payload_hash is not distinct from old.current_payload_hash
      and new.current_normalized is not distinct from old.current_normalized then
    return new;
  end if;
  insert into public.integration_identity_resolution_jobs (
    organization_id, source_record_id, status, attempt_count, available_at, locked_at, error_code, updated_at
  ) values (
    new.organization_id, new.id, 'QUEUED', 0, now(), null, null, now()
  )
  on conflict (organization_id, source_record_id) do update
    set status = 'QUEUED', attempt_count = 0, available_at = now(),
        locked_at = null, error_code = null, completed_at = null, updated_at = now();
  return new;
end;
$$;

drop trigger if exists integration_source_record_identity_enqueue on public.integration_source_records;
create trigger integration_source_record_identity_enqueue
  after insert or update of current_payload_hash, current_normalized on public.integration_source_records
  for each row execute function public.enqueue_integration_identity_resolution();

create or replace function public.claim_integration_identity_resolution_jobs(
  p_organization_id uuid default null,
  p_limit integer default 50
)
returns setof public.integration_identity_resolution_jobs
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  with candidates as (
    select j.id
    from public.integration_identity_resolution_jobs j
    where (p_organization_id is null or j.organization_id = p_organization_id)
      and (
        (j.status in ('QUEUED','FAILED') and j.available_at <= now())
        or (j.status = 'PROCESSING' and j.locked_at < now() - interval '5 minutes')
      )
    order by j.created_at
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 50), 100))
  )
  update public.integration_identity_resolution_jobs j
    set status = 'PROCESSING', attempt_count = j.attempt_count + 1,
        locked_at = now(), updated_at = now()
  from candidates c
  where j.id = c.id
  returning j.*;
end;
$$;
revoke all on function public.claim_integration_identity_resolution_jobs(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_integration_identity_resolution_jobs(uuid, integer) to service_role;

comment on table public.integration_identity_resolution_jobs is
  'Durable retryable queue for exact-match identity proposals from normalized customer source records. Proposals never auto-merge.';
