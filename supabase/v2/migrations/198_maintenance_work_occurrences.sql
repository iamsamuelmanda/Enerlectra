-- A source link to existing Work, not a second maintenance execution lifecycle.
create table public.maintenance_work_occurrences (
 organization_id uuid not null,
 maintenance_plan_id uuid not null,
 scheduled_for timestamptz not null,
 work_item_id uuid not null,
 next_due_at timestamptz,
 interval_days integer check(interval_days between 1 and 365),
 adopted_legacy boolean not null default false,
 created_by_actor_id uuid not null references public.actors(id) on delete restrict,
 created_at timestamptz not null default now(),
 primary key(organization_id,maintenance_plan_id,scheduled_for),
 unique(organization_id,work_item_id),
 foreign key(organization_id,maintenance_plan_id) references public.maintenance_plans(organization_id,id) on delete restrict,
 foreign key(organization_id,work_item_id) references public.work_items(organization_id,id) on delete restrict,
 check(next_due_at is null or next_due_at>scheduled_for)
);
create index maintenance_work_occurrences_actor_idx on public.maintenance_work_occurrences(created_by_actor_id);
alter table public.maintenance_work_occurrences enable row level security;
alter table public.maintenance_work_occurrences force row level security;
revoke all on public.maintenance_work_occurrences from public,anon,authenticated,service_role;
grant select,insert on public.maintenance_work_occurrences to service_role;
create function private.reject_maintenance_occurrence_mutation() returns trigger language plpgsql security invoker set search_path='' as $$
begin raise exception 'MAINTENANCE_OCCURRENCE_IMMUTABLE';end;
$$;
revoke all on function private.reject_maintenance_occurrence_mutation() from public,anon,authenticated;
create trigger reject_maintenance_occurrence_mutation before update or delete on public.maintenance_work_occurrences
 for each row execute function private.reject_maintenance_occurrence_mutation();

create function public.schedule_maintenance_occurrence(
 p_organization_id uuid,p_actor_id uuid,p_plan_id uuid,p_scheduled_for timestamptz,p_correlation_id text default null
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare plan public.maintenance_plans%rowtype;work public.work_items%rowtype;occurrence public.maintenance_work_occurrences%rowtype;
 permissions text[];interval_days integer;date_label text;source_key text;v_customer_id uuid;site_customer uuid;equipment public.assets%rowtype;
 next_due timestamptz;legacy boolean:=false;
begin
 select array_agg(distinct p.key) into permissions from public.memberships m
 join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
 join public.organizations o on o.id=m.organization_id and o.status='ACTIVE'
 join public.membership_roles mr on mr.membership_id=m.id
 join public.role_permissions rp on rp.role_id=mr.role_id join public.permissions p on p.id=rp.permission_id
 where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE';
 if not coalesce(permissions @> array['site.read','work.read','work.execute'],false) then raise exception 'MAINTENANCE_WORK_AUTHORITY_REQUIRED';end if;
 perform 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='MAINTENANCE' for share;
 if not exists(select 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='MAINTENANCE' and status='ENABLED') then raise exception 'CAPABILITY_NOT_ENABLED';end if;
 if p_scheduled_for is null or not isfinite(p_scheduled_for) then raise exception 'MAINTENANCE_DATE_REQUIRED';end if;
 perform set_config('app.actor_id',p_actor_id::text,true);
 select * into plan from public.maintenance_plans where organization_id=p_organization_id and id=p_plan_id for update;
 if not found then raise exception 'MAINTENANCE_PLAN_NOT_FOUND';end if;
 select * into occurrence from public.maintenance_work_occurrences
 where organization_id=p_organization_id and maintenance_plan_id=p_plan_id and scheduled_for=p_scheduled_for;
 if found then
  select * into work from public.work_items where organization_id=p_organization_id and id=occurrence.work_item_id;
  if not found then raise exception 'MAINTENANCE_WORK_NOT_FOUND';end if;
  return jsonb_build_object('maintenancePlan',to_jsonb(plan),'work',to_jsonb(work),'occurrence',to_jsonb(occurrence),'created',false);
 end if;
 if plan.status<>'ACTIVE' then raise exception 'MAINTENANCE_PLAN_NOT_ACTIVE';end if;
 if plan.due_at is distinct from p_scheduled_for then raise exception 'MAINTENANCE_PLAN_CHANGED';end if;
 if plan.recurrence is not null and jsonb_typeof(plan.recurrence) not in ('object','null') then raise exception 'MAINTENANCE_RECURRENCE_INVALID';end if;
 if jsonb_typeof(plan.recurrence)='object' and exists(select 1 from jsonb_object_keys(plan.recurrence) as field(key) where key<>'intervalDays') then raise exception 'MAINTENANCE_RECURRENCE_INVALID';end if;
 if coalesce(plan.recurrence ? 'intervalDays',false) then
  if jsonb_typeof(plan.recurrence->'intervalDays') is distinct from 'number' then raise exception 'MAINTENANCE_RECURRENCE_INVALID';end if;
  if (plan.recurrence->>'intervalDays')::numeric not between 1 and 365
   or (plan.recurrence->>'intervalDays')::numeric<>trunc((plan.recurrence->>'intervalDays')::numeric) then raise exception 'MAINTENANCE_RECURRENCE_INVALID';end if;
  interval_days:=(plan.recurrence->>'intervalDays')::integer;
 end if;
 select customer_id into site_customer from public.sites where organization_id=p_organization_id and id=plan.site_id and status='ACTIVE';
 if not found then raise exception 'MAINTENANCE_SITE_UNAVAILABLE';end if;
 v_customer_id:=site_customer;
 if plan.asset_id is not null then
  select * into equipment from public.assets where organization_id=p_organization_id and id=plan.asset_id;
  if not found or equipment.site_id is distinct from plan.site_id
   or (equipment.customer_id is not null and site_customer is not null and equipment.customer_id<>site_customer) then raise exception 'MAINTENANCE_EQUIPMENT_CHANGED';end if;
  v_customer_id:=coalesce(site_customer,equipment.customer_id);
 end if;
 if v_customer_id is not null and not exists(select 1 from public.customers where organization_id=p_organization_id and id=v_customer_id and status='ACTIVE') then raise exception 'MAINTENANCE_CUSTOMER_UNAVAILABLE';end if;
 if plan.owner_id is not null and not permissions @> array['work.assign'] then raise exception 'WORK_ASSIGN_PERMISSION_REQUIRED';end if;
 if plan.owner_id is not null and not exists(select 1 from public.memberships m join public.actors a on a.id=m.actor_id and a.status='ACTIVE' where m.organization_id=p_organization_id and m.actor_id=plan.owner_id and m.status='ACTIVE') then raise exception 'ASSIGNED_ACTOR_NOT_ACTIVE_MEMBER';end if;
 date_label:=to_char(p_scheduled_for at time zone 'UTC','YYYY-MM-DD');
 source_key:='maintenance-occurrence:'||p_plan_id::text||':'||to_char(p_scheduled_for at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
 -- The old endpoint used a date-only key. Retain compatible recorded work.
 select * into work from public.work_items where organization_id=p_organization_id and idempotency_key='maintenance-plan:'||p_plan_id::text||':'||date_label for update;
 if found then
  if work.work_type<>'VISIT_SITE' or work.situation_id is not null
   or work.title<>left('Maintenance: '||plan.title||' · '||date_label,250)
   or work.description is distinct from 'Scheduled from maintenance plan '||p_plan_id::text||'. Planned for '||date_label||'.'
   or work.site_id is distinct from plan.site_id or work.asset_id is distinct from plan.asset_id or work.assigned_actor_id is distinct from plan.owner_id
   or (work.customer_id is not null and work.customer_id is distinct from v_customer_id)
   or exists(select 1 from public.maintenance_work_occurrences where organization_id=p_organization_id and work_item_id=work.id) then raise exception 'MAINTENANCE_WORK_SOURCE_CONFLICT';end if;
  legacy:=true;
 else
  -- A caller cannot claim the new reserved key with unrelated generic work.
  if exists(select 1 from public.work_items where organization_id=p_organization_id and idempotency_key=source_key) then raise exception 'MAINTENANCE_WORK_SOURCE_CONFLICT';end if;
  select * into work from public.create_independent_work_item(p_organization_id,p_actor_id,
   left('Maintenance: '||plan.title||' · '||date_label,250),'VISIT_SITE',case when p_scheduled_for<now() then 'HIGH' else 'NORMAL' end,
   'Scheduled from maintenance plan '||p_plan_id::text||'. Planned for '||date_label||'.',
   v_customer_id,plan.site_id,plan.asset_id,plan.owner_id,p_scheduled_for,source_key,p_correlation_id);
  if not found then raise exception 'MAINTENANCE_WORK_NOT_CONFIRMED';end if;
  if work.work_type<>'VISIT_SITE' or work.situation_id is not null or work.customer_id is distinct from v_customer_id
   or work.site_id is distinct from plan.site_id or work.asset_id is distinct from plan.asset_id
   or work.assigned_actor_id is distinct from plan.owner_id or work.due_at is distinct from p_scheduled_for
   or work.title<>left('Maintenance: '||plan.title||' · '||date_label,250)
   or work.description is distinct from 'Scheduled from maintenance plan '||p_plan_id::text||'. Planned for '||date_label||'.' then raise exception 'MAINTENANCE_WORK_SOURCE_CONFLICT';end if;
 end if;
 next_due:=case when interval_days is null then null else p_scheduled_for+make_interval(secs=>interval_days::double precision*86400) end;
 insert into public.maintenance_work_occurrences(organization_id,maintenance_plan_id,scheduled_for,work_item_id,next_due_at,interval_days,adopted_legacy,created_by_actor_id)
 values(p_organization_id,p_plan_id,p_scheduled_for,work.id,next_due,interval_days,legacy,p_actor_id) returning * into occurrence;
 update public.maintenance_plans set due_at=coalesce(next_due,due_at),
  details=coalesce(details,'{}'::jsonb)||jsonb_build_object('lastGeneratedDueAt',p_scheduled_for,'lastGeneratedWorkItemId',work.id),last_actor_id=p_actor_id
 where organization_id=p_organization_id and id=p_plan_id returning * into plan;
 return jsonb_build_object('maintenancePlan',to_jsonb(plan),'work',to_jsonb(work),'occurrence',to_jsonb(occurrence),'created',true);
end;
$$;
revoke all on function public.schedule_maintenance_occurrence(uuid,uuid,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.schedule_maintenance_occurrence(uuid,uuid,uuid,timestamptz,text) to service_role;
notify pgrst,'reload schema';
