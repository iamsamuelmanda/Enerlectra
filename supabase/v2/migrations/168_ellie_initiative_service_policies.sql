-- 168: explicit service-role RLS policies and stable initiative provenance.
-- The tables remain inaccessible to anon/authenticated and all API reads are tenant-resolved.
alter table public.ellie_initiatives
  add column if not exists last_detected_by_agent_run_id uuid;
do $block$
begin
  if not exists (
    select 1 from pg_constraint
    where conname='ellie_initiatives_last_run_tenant_fk'
      and conrelid='public.ellie_initiatives'::regclass
  ) then
    alter table public.ellie_initiatives
      add constraint ellie_initiatives_last_run_tenant_fk
      foreign key (organization_id, last_detected_by_agent_run_id)
      references public.agent_runs(organization_id, id);
  end if;
end;
$block$;

create index if not exists ellie_initiatives_assignee_fk_idx
  on public.ellie_initiatives (organization_id, assigned_actor_id)
  where assigned_actor_id is not null;
create index if not exists ellie_initiatives_created_run_fk_idx
  on public.ellie_initiatives (organization_id, created_by_agent_run_id)
  where created_by_agent_run_id is not null;
create index if not exists ellie_initiatives_last_run_fk_idx
  on public.ellie_initiatives (organization_id, last_detected_by_agent_run_id)
  where last_detected_by_agent_run_id is not null;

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

drop policy if exists ellie_initiatives_service_role on public.ellie_initiatives;
create policy ellie_initiatives_service_role on public.ellie_initiatives
  for all to service_role using (true) with check (true);
drop policy if exists ellie_initiative_history_service_role on public.ellie_initiative_history;
create policy ellie_initiative_history_service_role on public.ellie_initiative_history
  for all to service_role using (true) with check (true);
