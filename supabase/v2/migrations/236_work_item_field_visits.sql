-- 236: One job list for technicians.
--
-- Maintenance occurrences, monitoring follow-ups, contract actions and Ellie
-- follow-ups create Work items. Work that needs someone on site can now be sent as
-- a Field Service visit, so technicians use one flow for every site job: dispatch,
-- accept, travel, arrive, report, complete. The Work item stays the office record:
-- - arrange_work_field_visit creates the visit from the Work item's site, equipment
--   and customer and assigns the Work item to the same technician;
-- - when the visit completes, the Work item is completed with the visit report's
--   summary as its completion statement (evidence and history are kept);
-- - a failed or cancelled visit leaves the Work item open, so it can be rebooked.
-- This mirrors arrange_service_case_field_visit (migration 196).

create table public.work_item_field_visits (
 organization_id uuid not null,
 work_item_id uuid not null,
 field_service_order_id uuid not null,
 request_payload jsonb not null check(jsonb_typeof(request_payload)='object'),
 requested_by_actor_id uuid not null references public.actors(id) on delete restrict,
 created_at timestamptz not null default now(),
 primary key(organization_id,field_service_order_id),
 foreign key(organization_id,work_item_id) references public.work_items(organization_id,id) on delete restrict,
 foreign key(organization_id,field_service_order_id) references public.field_service_orders(organization_id,id) on delete restrict
);
create index work_item_field_visits_work_idx on public.work_item_field_visits(organization_id,work_item_id,created_at desc);
create index work_item_field_visits_actor_fk_idx on public.work_item_field_visits(requested_by_actor_id);
alter table public.work_item_field_visits enable row level security;
alter table public.work_item_field_visits force row level security;
revoke all on public.work_item_field_visits from public,anon,authenticated;
grant select,insert on public.work_item_field_visits to service_role;

create or replace function public.arrange_work_field_visit(
 p_organization_id uuid,p_actor_id uuid,p_work_item_id uuid,p_visit_id uuid,p_payload jsonb
) returns public.field_service_orders language plpgsql security invoker set search_path='' as $$
declare work public.work_items%rowtype; visit public.field_service_orders%rowtype; existing_link public.work_item_field_visits%rowtype;
 site_record public.sites%rowtype; asset_record public.assets%rowtype; assignee uuid; scheduled_start timestamptz; scheduled_end timestamptz;
 purpose text; normalized jsonb; permission_count integer;
begin
 if p_organization_id is null or p_actor_id is null or p_work_item_id is null or p_visit_id is null then raise exception 'WORK_VISIT_INVALID';end if;
 select count(distinct p.key) into permission_count from public.memberships m
 join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
 join public.organizations o on o.id=m.organization_id and o.status='ACTIVE'
 join public.membership_roles mr on mr.membership_id=m.id join public.role_permissions rp on rp.role_id=mr.role_id
 join public.permissions p on p.id=rp.permission_id and p.key in ('site.read','work.execute','work.assign')
 where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE';
 if permission_count<>3 then raise exception 'WORK_VISIT_AUTHORITY_REQUIRED';end if;
 perform 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='FIELD_SERVICE' for share;
 if not exists(select 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='FIELD_SERVICE' and status='ENABLED')
 then raise exception 'WORK_VISIT_CAPABILITY_REQUIRED';end if;
 if jsonb_typeof(p_payload) is distinct from 'object'
  or exists(select 1 from jsonb_object_keys(p_payload) k where k not in ('purpose','assignedTo','scheduledStart','scheduledEnd'))
  or exists(select 1 from jsonb_each(p_payload) f where jsonb_typeof(f.value) not in ('string','null'))
  or jsonb_typeof(p_payload->'purpose') is distinct from 'string' then raise exception 'WORK_VISIT_INVALID';end if;
 purpose:=btrim(p_payload->>'purpose');
 if length(purpose) not between 1 and 2000 then raise exception 'WORK_VISIT_PURPOSE_REQUIRED';end if;
 begin
  assignee:=nullif(p_payload->>'assignedTo','')::uuid;
  scheduled_start:=nullif(p_payload->>'scheduledStart','')::timestamptz;
  scheduled_end:=nullif(p_payload->>'scheduledEnd','')::timestamptz;
 exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'WORK_VISIT_INVALID';end;
 if assignee is null then raise exception 'WORK_VISIT_TECHNICIAN_REQUIRED';end if;
 if scheduled_start is null or scheduled_end is null or not isfinite(scheduled_start) or not isfinite(scheduled_end) or scheduled_end<=scheduled_start
 then raise exception 'WORK_VISIT_SCHEDULE_INVALID';end if;
 normalized:=jsonb_build_object('purpose',purpose,'assignedTo',assignee,'scheduledStart',scheduled_start,'scheduledEnd',scheduled_end);
 select * into work from public.work_items where organization_id=p_organization_id and id=p_work_item_id for update;
 if not found then raise exception 'WORK_VISIT_WORK_NOT_FOUND';end if;
 select * into existing_link from public.work_item_field_visits where organization_id=p_organization_id and field_service_order_id=p_visit_id;
 if found then
  if existing_link.work_item_id<>p_work_item_id or existing_link.request_payload<>normalized then raise exception 'WORK_VISIT_REQUEST_CONFLICT';end if;
  select * into strict visit from public.field_service_orders where organization_id=p_organization_id and id=p_visit_id;
  return visit;
 end if;
 if work.status in ('COMPLETED','CANCELLED') then raise exception 'WORK_VISIT_WORK_CLOSED';end if;
 if exists(select 1 from public.work_item_field_visits l join public.field_service_orders v
  on v.organization_id=l.organization_id and v.id=l.field_service_order_id
  where l.organization_id=p_organization_id and l.work_item_id=p_work_item_id and v.status not in ('COMPLETED','FAILED','CANCELLED'))
 then raise exception 'WORK_VISIT_ALREADY_OPEN';end if;
 if work.site_id is null then raise exception 'WORK_VISIT_LOCATION_REQUIRED';end if;
 select * into site_record from public.sites where organization_id=p_organization_id and id=work.site_id for share;
 if not found or site_record.status<>'ACTIVE' then raise exception 'WORK_VISIT_LOCATION_INVALID';end if;
 if work.asset_id is not null then
  select * into asset_record from public.assets where organization_id=p_organization_id and id=work.asset_id for share;
  if not found or asset_record.site_id is distinct from work.site_id then raise exception 'WORK_VISIT_EQUIPMENT_INVALID';end if;
 end if;
 if not exists(select 1 from public.memberships m join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
  join public.membership_roles mr on mr.membership_id=m.id join public.role_permissions rp on rp.role_id=mr.role_id
  join public.permissions p on p.id=rp.permission_id and p.key='work.execute'
  where m.organization_id=p_organization_id and m.actor_id=assignee and m.status='ACTIVE') then raise exception 'WORK_VISIT_TECHNICIAN_INVALID';end if;
 insert into public.field_service_orders(id,organization_id,customer_id,site_id,asset_id,assigned_to,scheduled_start,scheduled_end,
  title,details,created_by,last_actor_id)
 values(p_visit_id,p_organization_id,coalesce(work.customer_id,site_record.customer_id),work.site_id,work.asset_id,assignee,scheduled_start,scheduled_end,
  left('Site visit: '||work.title,250),jsonb_build_object('serviceRequest',jsonb_build_object('workItemId',p_work_item_id,'purpose',purpose)),p_actor_id,p_actor_id)
 returning * into visit;
 insert into public.work_item_field_visits(organization_id,work_item_id,field_service_order_id,request_payload,requested_by_actor_id)
 values(p_organization_id,p_work_item_id,p_visit_id,normalized,p_actor_id);
 -- The Work item follows the visit's technician, attributed to the person who arranged it.
 if work.assigned_actor_id is distinct from assignee then
  perform set_config('app.actor_id',p_actor_id::text,true);
  update public.work_items set assigned_actor_id=assignee,assigned_at=now(),status=case when status='OPEN' then 'ASSIGNED' else status end
   where organization_id=p_organization_id and id=p_work_item_id;
 end if;
 return visit;
end;
$$;
revoke all on function public.arrange_work_field_visit(uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.arrange_work_field_visit(uuid,uuid,uuid,uuid,jsonb) to service_role;

-- When a linked visit completes, complete its Work item with the visit summary as evidence.
create or replace function public.complete_work_item_from_field_visit()
returns trigger language plpgsql security definer set search_path='' as $$
declare link public.work_item_field_visits%rowtype; work public.work_items%rowtype; technician uuid; statement text; history_id uuid;
begin
 if new.status is not distinct from old.status or new.status<>'COMPLETED' then return new; end if;
 select * into link from public.work_item_field_visits where organization_id=new.organization_id and field_service_order_id=new.id;
 if not found then return new; end if;
 select * into work from public.work_items where organization_id=new.organization_id and id=link.work_item_id for update;
 if not found or work.status in ('COMPLETED','CANCELLED') then return new; end if;
 technician:=coalesce(new.assigned_to,new.last_actor_id);
 statement:=left('Completed by site visit "'||new.title||'": '||coalesce(nullif(btrim(new.outcome),''),'visit report recorded'),4000);
 -- Assignment changes are attributed to the person who arranged the visit; completion to the technician.
 if work.status in ('OPEN','ASSIGNED') then
  perform set_config('app.actor_id',link.requested_by_actor_id::text,true);
  update public.work_items set assigned_actor_id=coalesce(assigned_actor_id,technician),assigned_at=coalesce(assigned_at,now()),status='IN_PROGRESS'
   where organization_id=new.organization_id and id=work.id;
 end if;
 perform set_config('app.actor_id',technician::text,true);
 insert into public.work_item_evidence(organization_id,work_item_id,evidence_type,statement,source,recorded_by_actor_id)
 values(new.organization_id,work.id,'COMPLETION_STATEMENT',statement,'field_visit',technician);
 update public.work_items set status='COMPLETED',completed_at=now() where organization_id=new.organization_id and id=work.id;
 select h.id into history_id from public.work_item_history h
  where h.organization_id=new.organization_id and h.work_item_id=work.id and h.new_status='COMPLETED' order by h.occurred_at desc limit 1;
 if history_id is not null then
  update public.work_item_history set reason=statement,
   metadata=metadata||jsonb_build_object('source','field_visit','fieldServiceOrderId',new.id,'evidenceRecorded',true)
   where id=history_id and organization_id=new.organization_id;
 end if;
 return new;
end;
$$;
revoke all on function public.complete_work_item_from_field_visit() from public,anon,authenticated;

drop trigger if exists complete_work_item_from_field_visit on public.field_service_orders;
create trigger complete_work_item_from_field_visit
 after update of status on public.field_service_orders
 for each row execute function public.complete_work_item_from_field_visit();
notify pgrst,'reload schema';
