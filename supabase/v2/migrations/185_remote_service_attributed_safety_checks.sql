-- Each check is recorded by an identified team member and cannot be edited later.
create table if not exists public.remote_service_safety_checks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  session_id uuid not null,
  check_key text not null check (length(btrim(check_key)) between 1 and 120),
  passed boolean not null,
  evidence jsonb not null check (jsonb_typeof(evidence)='array' and jsonb_array_length(evidence)>0),
  notes text,
  performed_by uuid not null,
  performed_at timestamptz not null default now(),
  unique (organization_id, session_id, check_key),
  foreign key (organization_id,session_id) references public.remote_service_sessions(organization_id,id) on delete cascade,
  foreign key (organization_id,performed_by) references public.memberships(organization_id,actor_id) on delete restrict
);

create index if not exists remote_service_safety_checks_session_idx
  on public.remote_service_safety_checks(organization_id,session_id,performed_at);

alter table public.remote_service_safety_checks enable row level security;
alter table public.remote_service_safety_checks force row level security;
drop policy if exists service_role_all on public.remote_service_safety_checks;
create policy service_role_all on public.remote_service_safety_checks
  for all to service_role using (true) with check (true);
revoke all on public.remote_service_safety_checks from anon, authenticated;
grant select,insert on public.remote_service_safety_checks to service_role;

create or replace function public.reject_remote_service_safety_check_mutation()
returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  raise exception 'remote service safety checks are append-only' using errcode='55000';
end;
$$;
revoke all on function public.reject_remote_service_safety_check_mutation() from public,anon,authenticated;
drop trigger if exists reject_remote_service_safety_check_mutation on public.remote_service_safety_checks;
create trigger reject_remote_service_safety_check_mutation
  before update or delete on public.remote_service_safety_checks
  for each row execute function public.reject_remote_service_safety_check_mutation();
