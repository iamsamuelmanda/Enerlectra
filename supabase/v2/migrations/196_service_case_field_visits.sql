-- Native support and warranty cases use the existing Field Service lifecycle.
-- This is a case-to-visit link, not a second execution ledger or capability registry.
create table public.service_case_field_visits (
 organization_id uuid not null,
 source_capability text not null check(source_capability in ('CUSTOMER_SUPPORT','WARRANTY')),
 support_case_id uuid,
 warranty_claim_id uuid,
 source_record_id uuid generated always as (coalesce(support_case_id,warranty_claim_id)) stored,
 field_service_order_id uuid not null,
 request_payload jsonb not null check(jsonb_typeof(request_payload)='object'),
 requested_by_actor_id uuid not null references public.actors(id) on delete restrict,
 created_at timestamptz not null default now(),
 primary key(organization_id,field_service_order_id),
 check((source_capability='CUSTOMER_SUPPORT' and support_case_id is not null and warranty_claim_id is null)
  or (source_capability='WARRANTY' and warranty_claim_id is not null and support_case_id is null)),
 foreign key(organization_id,support_case_id) references public.customer_support_cases(organization_id,id) on delete restrict,
 foreign key(organization_id,warranty_claim_id) references public.warranty_claims(organization_id,id) on delete restrict,
 foreign key(organization_id,field_service_order_id) references public.field_service_orders(organization_id,id) on delete restrict
);
create index service_case_field_visits_source_idx on public.service_case_field_visits(organization_id,source_capability,source_record_id,created_at desc);
create index service_case_field_visits_support_fk_idx on public.service_case_field_visits(organization_id,support_case_id) where support_case_id is not null;
create index service_case_field_visits_warranty_fk_idx on public.service_case_field_visits(organization_id,warranty_claim_id) where warranty_claim_id is not null;
create index service_case_field_visits_actor_fk_idx on public.service_case_field_visits(requested_by_actor_id);
alter table public.service_case_field_visits enable row level security;
alter table public.service_case_field_visits force row level security;
revoke all on public.service_case_field_visits from public,anon,authenticated;
grant select,insert on public.service_case_field_visits to service_role;

create or replace function public.arrange_service_case_field_visit(
 p_organization_id uuid,p_actor_id uuid,p_source_capability text,p_source_id uuid,p_visit_id uuid,p_payload jsonb
) returns public.field_service_orders language plpgsql security invoker set search_path='' as $$
declare source_table text; source_record jsonb; visit public.field_service_orders%rowtype;
 existing_link public.service_case_field_visits%rowtype; site_record public.sites%rowtype; asset_record public.assets%rowtype;
 requested_site uuid; site_id uuid; asset_id uuid; customer_id uuid; assignee uuid; scheduled_start timestamptz; scheduled_end timestamptz;
 purpose text; normalized jsonb; permission_count integer;
begin
 if p_source_capability not in ('CUSTOMER_SUPPORT','WARRANTY') or p_source_capability is null
  or p_source_id is null or p_visit_id is null then raise exception 'SERVICE_VISIT_INVALID';end if;
 select count(distinct p.key) into permission_count from public.memberships m
 join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
 join public.organizations o on o.id=m.organization_id and o.status='ACTIVE'
 join public.membership_roles mr on mr.membership_id=m.id join public.role_permissions rp on rp.role_id=mr.role_id
 join public.permissions p on p.id=rp.permission_id and p.key in ('customer.read','site.read','work.execute')
 where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE';
 if permission_count<>3 then raise exception 'SERVICE_VISIT_AUTHORITY_REQUIRED';end if;
 perform 1 from public.organization_capabilities where organization_id=p_organization_id
  and capability_key in (p_source_capability,'FIELD_SERVICE') order by capability_key for share;
 if (select count(*) from public.organization_capabilities where organization_id=p_organization_id
  and capability_key in (p_source_capability,'FIELD_SERVICE') and status='ENABLED')<>2 then raise exception 'SERVICE_VISIT_CAPABILITIES_REQUIRED';end if;
 if jsonb_typeof(p_payload) is distinct from 'object' then raise exception 'SERVICE_VISIT_INVALID';end if;
 if exists(select 1 from jsonb_object_keys(p_payload) k where k not in ('purpose','siteId','assignedTo','scheduledStart','scheduledEnd'))
  or exists(select 1 from jsonb_each(p_payload) f where f.key<>'purpose' and jsonb_typeof(f.value) not in ('string','null'))
  or jsonb_typeof(p_payload->'purpose') is distinct from 'string' then raise exception 'SERVICE_VISIT_INVALID';end if;
 purpose:=btrim(p_payload->>'purpose');
 if length(purpose) not between 1 and 2000 then raise exception 'SERVICE_VISIT_PURPOSE_REQUIRED';end if;
 begin
  requested_site:=nullif(p_payload->>'siteId','')::uuid;
  assignee:=nullif(p_payload->>'assignedTo','')::uuid;
  scheduled_start:=nullif(p_payload->>'scheduledStart','')::timestamptz;
  scheduled_end:=nullif(p_payload->>'scheduledEnd','')::timestamptz;
 exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'SERVICE_VISIT_INVALID';end;
 if (scheduled_start is not null and not isfinite(scheduled_start)) or (scheduled_end is not null and not isfinite(scheduled_end))
  or (scheduled_end is not null and (scheduled_start is null or scheduled_end<=scheduled_start)) then raise exception 'SERVICE_VISIT_SCHEDULE_INVALID';end if;
 normalized:=jsonb_build_object('purpose',purpose,'siteId',requested_site,'assignedTo',assignee,'scheduledStart',scheduled_start,'scheduledEnd',scheduled_end);
 source_table:=case p_source_capability when 'CUSTOMER_SUPPORT' then 'customer_support_cases' else 'warranty_claims' end;
 execute format('select to_jsonb(r) from public.%I r where organization_id=$1 and id=$2 for update',source_table)
  into source_record using p_organization_id,p_source_id;
 if source_record is null then raise exception 'SERVICE_VISIT_SOURCE_NOT_FOUND';end if;
 select * into existing_link from public.service_case_field_visits
  where organization_id=p_organization_id and field_service_order_id=p_visit_id;
 if found then
  if existing_link.source_capability<>p_source_capability or existing_link.source_record_id<>p_source_id or existing_link.request_payload<>normalized then
   raise exception 'SERVICE_VISIT_REQUEST_CONFLICT';end if;
  select * into strict visit from public.field_service_orders where organization_id=p_organization_id and id=p_visit_id;
  return visit;
 end if;
 if (p_source_capability='CUSTOMER_SUPPORT' and source_record->>'status' in ('RESOLVED','CLOSED'))
  or (p_source_capability='WARRANTY' and source_record->>'status' in ('REJECTED','RESOLVED','CLOSED')) then raise exception 'SERVICE_VISIT_SOURCE_CLOSED';end if;
 if exists(select 1 from public.service_case_field_visits l join public.field_service_orders v
  on v.organization_id=l.organization_id and v.id=l.field_service_order_id
  where l.organization_id=p_organization_id and l.source_capability=p_source_capability and l.source_record_id=p_source_id
   and v.status not in ('COMPLETED','FAILED','CANCELLED')) then raise exception 'SERVICE_VISIT_ALREADY_OPEN';end if;
 site_id:=nullif(source_record->>'site_id','')::uuid;asset_id:=nullif(source_record->>'asset_id','')::uuid;
 customer_id:=nullif(source_record->>'customer_id','')::uuid;
 if asset_id is not null then
  select * into asset_record from public.assets where organization_id=p_organization_id and id=asset_id for share;
  if not found then raise exception 'SERVICE_VISIT_EQUIPMENT_INVALID';end if;
 end if;
 if site_id is not null and requested_site is not null and requested_site<>site_id then raise exception 'SERVICE_VISIT_LOCATION_CONFLICT';end if;
 site_id:=coalesce(site_id,requested_site,asset_record.site_id);
 if site_id is null then raise exception 'SERVICE_VISIT_LOCATION_REQUIRED';end if;
 select * into site_record from public.sites where organization_id=p_organization_id and id=site_id for share;
 if not found or site_record.status<>'ACTIVE' then raise exception 'SERVICE_VISIT_LOCATION_INVALID';end if;
 if (customer_id is not null and site_record.customer_id is not null and customer_id<>site_record.customer_id)
  or (asset_record.site_id is not null and asset_record.site_id<>site_id)
  or (customer_id is not null and asset_record.customer_id is not null and customer_id<>asset_record.customer_id)
  or (site_record.customer_id is not null and asset_record.customer_id is not null and site_record.customer_id<>asset_record.customer_id)
 then raise exception 'SERVICE_VISIT_LOCATION_CONFLICT';end if;
 customer_id:=coalesce(customer_id,site_record.customer_id,asset_record.customer_id);
 if assignee is not null then
  if not exists(select 1 from public.memberships m join public.membership_roles mr on mr.membership_id=m.id
   join public.role_permissions rp on rp.role_id=mr.role_id join public.permissions p on p.id=rp.permission_id and p.key='work.assign'
   where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE') then raise exception 'SERVICE_VISIT_ASSIGNMENT_REQUIRED';end if;
  if not exists(select 1 from public.memberships m join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
   join public.membership_roles mr on mr.membership_id=m.id join public.role_permissions rp on rp.role_id=mr.role_id
   join public.permissions p on p.id=rp.permission_id and p.key='work.execute'
   where m.organization_id=p_organization_id and m.actor_id=assignee and m.status='ACTIVE') then raise exception 'SERVICE_VISIT_TECHNICIAN_INVALID';end if;
 end if;
 insert into public.field_service_orders(id,organization_id,customer_id,site_id,asset_id,assigned_to,scheduled_start,scheduled_end,
  title,details,created_by,last_actor_id)
 values(p_visit_id,p_organization_id,customer_id,site_id,asset_id,assignee,scheduled_start,scheduled_end,
  left('Site visit: '||(source_record->>'title'),250),jsonb_build_object('serviceRequest',jsonb_build_object('capability',p_source_capability,'recordId',p_source_id,'purpose',purpose)),p_actor_id,p_actor_id)
 returning * into visit;
 insert into public.service_case_field_visits(organization_id,source_capability,support_case_id,warranty_claim_id,field_service_order_id,request_payload,requested_by_actor_id)
 values(p_organization_id,p_source_capability,case when p_source_capability='CUSTOMER_SUPPORT' then p_source_id end,
  case when p_source_capability='WARRANTY' then p_source_id end,p_visit_id,normalized,p_actor_id);
 execute format('update public.%I set details=details||jsonb_build_object(''lastServiceVisitId'',$1::uuid),last_actor_id=$2 where organization_id=$3 and id=$4',source_table)
  using p_visit_id,p_actor_id,p_organization_id,p_source_id;
 return visit;
end;
$$;
revoke all on function public.arrange_service_case_field_visit(uuid,uuid,text,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.arrange_service_case_field_visit(uuid,uuid,text,uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
