-- In workspace follow-up reminders for unpaid obligations. These never send messages.
create table public.collection_obligation_reminders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  obligation_id uuid not null,
  reminder_at timestamptz not null,
  note text not null check (length(btrim(note)) between 1 and 500),
  status text not null default 'SCHEDULED' check (status in ('SCHEDULED','COMPLETED','CANCELLED')),
  created_by_actor_id uuid not null references public.actors(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_by_actor_id uuid references public.actors(id) on delete restrict,
  resolved_at timestamptz,
  resolution_note text,
  evidence_reference text,
  foreign key (organization_id, obligation_id)
    references public.collection_obligations(organization_id, id) on delete cascade,
  check ((status = 'SCHEDULED' and resolved_at is null and resolved_by_actor_id is null)
      or (status <> 'SCHEDULED' and resolved_at is not null and resolved_by_actor_id is not null
          and length(btrim(coalesce(resolution_note,''))) between 1 and 500
          and length(btrim(coalesce(evidence_reference,''))) between 1 and 500))
);

create index collection_obligation_reminders_due_idx
  on public.collection_obligation_reminders (organization_id, reminder_at)
  where status = 'SCHEDULED';
create index collection_obligation_reminders_obligation_idx
  on public.collection_obligation_reminders (organization_id, obligation_id, reminder_at);

alter table public.collection_obligation_reminders enable row level security;
alter table public.collection_obligation_reminders force row level security;
revoke all on public.collection_obligation_reminders from public, anon, authenticated;
grant select, insert, update on public.collection_obligation_reminders to service_role;

create policy collection_obligation_reminders_service_role
  on public.collection_obligation_reminders for all to service_role
  using (true) with check (true);
