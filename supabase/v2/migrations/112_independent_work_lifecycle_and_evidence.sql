-- V2 migration 112: governed independent-work lifecycle and outcome evidence.
create table public.work_item_evidence (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  work_item_id uuid not null,
  evidence_type text not null check (evidence_type in ('COMPLETION_STATEMENT')),
  statement text not null check (length(btrim(statement)) between 10 and 4000),
  source text not null default 'workspace',
  recorded_by_actor_id uuid not null references public.actors(id) on delete restrict,
  recorded_at timestamptz not null default now(),
  foreign key (organization_id,work_item_id) references public.work_items(organization_id,id) on delete restrict,
  unique (organization_id,id)
);
create index work_item_evidence_org_work_idx on public.work_item_evidence(organization_id,work_item_id,recorded_at desc);
alter table public.work_item_evidence enable row level security;
alter table public.work_item_evidence force row level security;
create policy work_item_evidence_select on public.work_item_evidence for select to authenticated
using ((select private.has_org_permission(organization_id,'work.read')));
grant select on public.work_item_evidence to authenticated;
grant select,insert on public.work_item_evidence to service_role;

create or replace function private.prevent_work_item_evidence_mutation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'WORK_ITEM_EVIDENCE_APPEND_ONLY' using errcode='42501';
end;
$$;
revoke execute on function private.prevent_work_item_evidence_mutation() from public,anon,authenticated;
create trigger work_item_evidence_append_only before update or delete on public.work_item_evidence
for each row execute function private.prevent_work_item_evidence_mutation();

create or replace function public.transition_independent_work_item(
  p_organization_id uuid, p_actor_id uuid, p_work_item_id uuid,
  p_new_status text, p_reason text default null, p_correlation_id text default null
) returns setof public.work_items
language plpgsql security definer set search_path = '' as $function$
declare v_item public.work_items%rowtype; v_history_id uuid;
begin
  if p_organization_id is null or p_actor_id is null or p_work_item_id is null then raise exception 'WORK_ITEM_CONTEXT_REQUIRED'; end if;
  if p_new_status not in ('IN_PROGRESS','COMPLETED','CANCELLED') then raise exception 'WORK_ITEM_INVALID_STATUS_TRANSITION'; end if;
  if p_new_status in ('COMPLETED','CANCELLED') and pg_catalog.length(pg_catalog.btrim(coalesce(p_reason,''))) not between 10 and 4000 then raise exception 'WORK_ITEM_OUTCOME_REQUIRED'; end if;
  if not exists (
    select 1 from public.organizations o join public.memberships m on m.organization_id=o.id
    join public.actors a on a.id=m.actor_id
    where o.id=p_organization_id and o.status='ACTIVE' and m.actor_id=p_actor_id and m.status='ACTIVE' and a.status='ACTIVE'
  ) then raise exception 'WORK_ITEM_ACTOR_NOT_ACTIVE_MEMBER'; end if;
  perform pg_catalog.set_config('app.actor_id',p_actor_id::text,true);
  if not private.has_org_permission(p_organization_id,'work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
  select * into v_item from public.work_items w
    where w.id=p_work_item_id and w.organization_id=p_organization_id
    for update;
  if v_item.id is null then raise exception 'WORK_ITEM_NOT_FOUND'; end if;
  if v_item.status='OPEN' and p_new_status='IN_PROGRESS' then
    if not private.has_org_permission(p_organization_id,'work.assign') then raise exception 'WORK_ITEM_ASSIGN_PERMISSION_REQUIRED'; end if;
    update public.work_items set status='ASSIGNED',assigned_actor_id=p_actor_id,assigned_at=pg_catalog.now()
      where id=p_work_item_id and organization_id=p_organization_id returning * into v_item;
  end if;
  if not (
    (v_item.status='ASSIGNED' and p_new_status in ('IN_PROGRESS','CANCELLED')) or
    (v_item.status='IN_PROGRESS' and p_new_status in ('COMPLETED','CANCELLED')) or
    (v_item.status='OPEN' and p_new_status='CANCELLED')
  ) then raise exception 'WORK_ITEM_INVALID_STATUS_TRANSITION'; end if;
  if p_new_status='COMPLETED' then
    insert into public.work_item_evidence(organization_id,work_item_id,evidence_type,statement,source,recorded_by_actor_id)
    values(p_organization_id,p_work_item_id,'COMPLETION_STATEMENT',pg_catalog.btrim(p_reason),'workspace',p_actor_id);
  end if;
  update public.work_items set status=p_new_status,
    completed_at=case when p_new_status='COMPLETED' then pg_catalog.now() else null end
    where id=p_work_item_id and organization_id=p_organization_id
    returning * into v_item;
  select h.id into v_history_id from public.work_item_history h
    where h.organization_id=p_organization_id and h.work_item_id=p_work_item_id and h.new_status=p_new_status
    order by h.occurred_at desc limit 1;
  if v_history_id is not null then
    update public.work_item_history set reason=pg_catalog.btrim(coalesce(p_reason,'')),
      metadata=metadata || pg_catalog.jsonb_build_object('source','workspace','evidenceRecorded',p_new_status='COMPLETED')
      where id=v_history_id and organization_id=p_organization_id;
  end if;
  return next v_item;
end;
$function$;
revoke execute on function public.transition_independent_work_item(uuid,uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.transition_independent_work_item(uuid,uuid,uuid,text,text,text) to service_role;
