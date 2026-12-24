-- 167: durable, tenant-scoped Ellie initiative register.
-- Initiatives are evidence-linked work hypotheses, not execution authority.
create table if not exists public.ellie_initiatives (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  dedupe_key text not null check (length(btrim(dedupe_key)) between 1 and 200),
  initiative_type text not null check (initiative_type in ('SITUATION_RESPONSE','WORK_FOLLOW_UP','OPERATIONAL_IMPROVEMENT','INFORMATION_GAP')),
  source_kind text not null check (source_kind in ('SITUATION','WORK_ITEM','EVENT','OBSERVATION','ORGANIZATION')),
  source_ref uuid,
  title text not null check (length(btrim(title)) between 1 and 240),
  summary text not null check (length(btrim(summary)) between 1 and 2000),
  next_action text not null check (length(btrim(next_action)) between 1 and 1000),
  priority_score integer not null default 0 check (priority_score between 0 and 100),
  severity text not null default 'UNKNOWN' check (severity in ('CRITICAL','HIGH','MEDIUM','LOW','UNKNOWN')),
  status text not null default 'OPEN' check (status in ('OPEN','IN_PROGRESS','WAITING_APPROVAL','BLOCKED','COMPLETED','DISMISSED','STALE')),
  evidence_refs jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence_refs) = 'array' and jsonb_array_length(evidence_refs) <= 50),
  context jsonb not null default '{}'::jsonb check (jsonb_typeof(context) = 'object'),
  capability_key text check (capability_key is null or length(capability_key) <= 120),
  assigned_actor_id uuid,
  created_by_agent_run_id uuid,
  last_detected_by_agent_run_id uuid,
  first_detected_at timestamptz not null default now(),
  last_detected_at timestamptz not null default now(),
  next_review_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, dedupe_key),
  constraint ellie_initiatives_actor_tenant_fk foreign key (organization_id, assigned_actor_id)
    references public.memberships(organization_id, actor_id),
  constraint ellie_initiatives_run_tenant_fk foreign key (organization_id, created_by_agent_run_id)
    references public.agent_runs(organization_id, id),
  constraint ellie_initiatives_last_run_tenant_fk foreign key (organization_id, last_detected_by_agent_run_id)
    references public.agent_runs(organization_id, id),
  constraint ellie_initiatives_resolution_ck check (
    (status in ('COMPLETED','DISMISSED','STALE') and resolved_at is not null)
    or (status not in ('COMPLETED','DISMISSED','STALE') and resolved_at is null)
  )
);
create index if not exists ellie_initiatives_queue_idx
  on public.ellie_initiatives (organization_id, status, priority_score desc, last_detected_at desc);
create index if not exists ellie_initiatives_review_idx
  on public.ellie_initiatives (next_review_at)
  where status in ('OPEN','IN_PROGRESS','WAITING_APPROVAL','BLOCKED');
create index if not exists ellie_initiatives_assignee_fk_idx
  on public.ellie_initiatives (organization_id, assigned_actor_id)
  where assigned_actor_id is not null;
create index if not exists ellie_initiatives_created_run_fk_idx
  on public.ellie_initiatives (organization_id, created_by_agent_run_id)
  where created_by_agent_run_id is not null;
create index if not exists ellie_initiatives_last_run_fk_idx
  on public.ellie_initiatives (organization_id, last_detected_by_agent_run_id)
  where last_detected_by_agent_run_id is not null;

create table if not exists public.ellie_initiative_history (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  initiative_id uuid not null,
  event_type text not null check (event_type in ('DETECTED','REFRESHED','STATUS_CHANGED','ASSIGNED','EVIDENCE_ADDED','RESOLVED')),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  recorded_at timestamptz not null default now(),
  constraint ellie_initiative_history_initiative_fk foreign key (organization_id, initiative_id)
    references public.ellie_initiatives(organization_id, id) on delete cascade
);
create index if not exists ellie_initiative_history_timeline_idx
  on public.ellie_initiative_history (organization_id, initiative_id, recorded_at desc);

create or replace function private.record_ellie_initiative_history()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_type text;
begin
  if tg_op = 'UPDATE' then
    new.created_by_agent_run_id := old.created_by_agent_run_id;
  end if;
  if tg_op = 'INSERT' then
    v_type := 'DETECTED';
  elsif old.status is distinct from new.status then
    v_type := case when new.status in ('COMPLETED','DISMISSED','STALE') then 'RESOLVED' else 'STATUS_CHANGED' end;
  elsif old.assigned_actor_id is distinct from new.assigned_actor_id then
    v_type := 'ASSIGNED';
  elsif old.evidence_refs is distinct from new.evidence_refs then
    v_type := 'EVIDENCE_ADDED';
  else
    v_type := 'REFRESHED';
  end if;

  insert into public.ellie_initiative_history (organization_id, initiative_id, event_type, snapshot)
  values (new.organization_id, new.id, v_type, jsonb_build_object(
    'status', new.status, 'priorityScore', new.priority_score, 'sourceKind', new.source_kind,
    'sourceRef', new.source_ref, 'evidenceRefs', new.evidence_refs,
    'assignedActorId', new.assigned_actor_id, 'nextAction', new.next_action
  ));
  return new;
end;
$function$;

drop trigger if exists ellie_initiatives_history_after_write on public.ellie_initiatives;
create trigger ellie_initiatives_history_after_write
after insert or update on public.ellie_initiatives
for each row execute function private.record_ellie_initiative_history();

alter table public.ellie_initiatives enable row level security;
alter table public.ellie_initiatives force row level security;
alter table public.ellie_initiative_history enable row level security;
alter table public.ellie_initiative_history force row level security;

drop policy if exists ellie_initiatives_service_role on public.ellie_initiatives;
create policy ellie_initiatives_service_role on public.ellie_initiatives
  for all to service_role using (true) with check (true);
drop policy if exists ellie_initiative_history_service_role on public.ellie_initiative_history;
create policy ellie_initiative_history_service_role on public.ellie_initiative_history
  for all to service_role using (true) with check (true);

revoke all on public.ellie_initiatives, public.ellie_initiative_history from anon, authenticated;
grant select, insert, update on public.ellie_initiatives to service_role;
grant select, insert on public.ellie_initiative_history to service_role;
revoke update, delete, truncate on public.ellie_initiative_history from public, anon, authenticated, service_role;
