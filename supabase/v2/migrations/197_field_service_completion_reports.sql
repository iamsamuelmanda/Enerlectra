-- Native Field Service report history. No parallel Work or verification lifecycle.
create table public.field_service_completion_reports (
 id uuid primary key,
 organization_id uuid not null,
 field_service_order_id uuid not null,
 revision integer not null check(revision>0),
 performed_by_actor_id uuid not null references public.actors(id) on delete restrict,
 recorded_by_actor_id uuid not null references public.actors(id) on delete restrict,
 recording_basis text not null check(recording_basis in ('PERFORMER','REPORTED_TO_MANAGER')),
 body jsonb not null check(jsonb_typeof(body)='object'),
 supersedes_report_id uuid,
 created_at timestamptz not null default now(),
 unique(organization_id,id),
 unique(organization_id,field_service_order_id,id),
 unique(organization_id,field_service_order_id,revision),
 foreign key(organization_id,field_service_order_id) references public.field_service_orders(organization_id,id) on delete restrict,
 foreign key(organization_id,field_service_order_id,supersedes_report_id) references public.field_service_completion_reports(organization_id,field_service_order_id,id) on delete restrict
);
create index field_service_reports_performer_idx on public.field_service_completion_reports(performed_by_actor_id);
create index field_service_reports_recorder_idx on public.field_service_completion_reports(recorded_by_actor_id);
create index field_service_reports_supersedes_idx on public.field_service_completion_reports(organization_id,field_service_order_id,supersedes_report_id) where supersedes_report_id is not null;
alter table public.field_service_completion_reports enable row level security;
alter table public.field_service_completion_reports force row level security;
revoke all on public.field_service_completion_reports from public,anon,authenticated,service_role;
grant select,insert on public.field_service_completion_reports to service_role;
create function private.reject_field_service_report_mutation() returns trigger language plpgsql security invoker set search_path='' as $$
begin raise exception 'VISIT_REPORT_IMMUTABLE';end;
$$;
revoke all on function private.reject_field_service_report_mutation() from public,anon,authenticated;
create trigger reject_field_service_report_mutation before update or delete on public.field_service_completion_reports
 for each row execute function private.reject_field_service_report_mutation();

alter table public.field_service_orders add column latest_completion_report_id uuid,add column completion_report_id uuid,
 add constraint field_service_latest_report_fk foreign key(organization_id,id,latest_completion_report_id)
  references public.field_service_completion_reports(organization_id,field_service_order_id,id) on delete restrict,
 add constraint field_service_completed_report_fk foreign key(organization_id,id,completion_report_id)
  references public.field_service_completion_reports(organization_id,field_service_order_id,id) on delete restrict;
create index field_service_latest_report_fk_idx on public.field_service_orders(organization_id,id,latest_completion_report_id) where latest_completion_report_id is not null;
create index field_service_completed_report_fk_idx on public.field_service_orders(organization_id,id,completion_report_id) where completion_report_id is not null;

create function private.normalize_field_service_report(p jsonb) returns jsonb
language plpgsql immutable security invoker set search_path='' as $$
declare m jsonb;e jsonb;a jsonb;materials jsonb:='[]';evidence jsonb:='[]';summary text;description text;unit text;reference text;person text;note text;reason text;quantity numeric;
begin
 if jsonb_typeof(p) is distinct from 'object' or pg_column_size(p)>262144 then raise exception 'VISIT_REPORT_INVALID';end if;
 if exists(select 1 from jsonb_object_keys(p) k where k not in ('workSummary','materialsDisposition','materials','acknowledgement','evidence','correctionReason')) then raise exception 'VISIT_REPORT_INVALID';end if;
 summary:=btrim(p->>'workSummary');
 if jsonb_typeof(p->'workSummary') is distinct from 'string' or coalesce(length(summary),0) not between 10 and 4000
  or p->>'materialsDisposition' is null or p->>'materialsDisposition' not in ('NONE_USED','RECORDED')
  or jsonb_typeof(p->'materials') is distinct from 'array' or jsonb_typeof(p->'evidence') is distinct from 'array'
  or jsonb_typeof(p->'acknowledgement') is distinct from 'object' then raise exception 'VISIT_REPORT_INVALID';end if;
 if jsonb_array_length(p->'materials')>50 or (p->>'materialsDisposition'='NONE_USED' and jsonb_array_length(p->'materials')<>0)
  or (p->>'materialsDisposition'='RECORDED' and jsonb_array_length(p->'materials')=0)
  or jsonb_array_length(p->'evidence') not between 1 and 10 then raise exception 'VISIT_REPORT_INVALID';end if;
 for m in select value from jsonb_array_elements(p->'materials') loop
  if jsonb_typeof(m) is distinct from 'object' then raise exception 'VISIT_REPORT_INVALID';end if;
  if exists(select 1 from jsonb_object_keys(m) k where k not in ('description','quantity','unit','reference'))
   or jsonb_typeof(m->'description') is distinct from 'string' or jsonb_typeof(m->'unit') is distinct from 'string'
   or jsonb_typeof(m->'quantity') is distinct from 'number'
   or (m?'reference' and jsonb_typeof(m->'reference') not in ('string','null')) then raise exception 'VISIT_REPORT_INVALID';end if;
  description:=btrim(m->>'description');unit:=btrim(m->>'unit');reference:=nullif(btrim(m->>'reference'),'');quantity:=(m->>'quantity')::numeric;
  if length(description) not between 1 and 200 or length(unit) not between 1 and 40 or length(reference)>300
   or quantity<=0 or quantity>=1e9 or quantity<>round(quantity,3) then raise exception 'VISIT_REPORT_INVALID';end if;
  materials:=materials||jsonb_build_array(jsonb_build_object('description',description,'quantity',quantity,'unit',unit,'reference',reference));
 end loop;
 a:=p->'acknowledgement';
 if exists(select 1 from jsonb_object_keys(a) k where k not in ('status','personName','note','reference'))
  or jsonb_typeof(a->'status') is distinct from 'string' or a->>'status' not in ('CONFIRMED','DECLINED','UNAVAILABLE','NOT_APPLICABLE')
  or exists(select 1 from jsonb_each(a) f where f.key<>'status' and jsonb_typeof(f.value) not in ('string','null')) then raise exception 'VISIT_REPORT_INVALID';end if;
 person:=nullif(btrim(a->>'personName'),'');note:=nullif(btrim(a->>'note'),'');reference:=nullif(btrim(a->>'reference'),'');
 if length(person)>160 or length(note)>2000 or length(reference)>300
  or (a->>'status'='CONFIRMED' and (person is null or reference is null))
  or (a->>'status'<>'CONFIRMED' and note is null) then raise exception 'VISIT_REPORT_INVALID';end if;
 a:=jsonb_build_object('status',a->>'status','personName',person,'note',note,'reference',reference);
 for e in select value from jsonb_array_elements(p->'evidence') loop
  if jsonb_typeof(e) is distinct from 'object' then raise exception 'VISIT_REPORT_INVALID';end if;
  if exists(select 1 from jsonb_object_keys(e) k where k not in ('type','reference'))
   or jsonb_typeof(e->'type') is distinct from 'string' or jsonb_typeof(e->'reference') is distinct from 'string'
   or length(btrim(e->>'type')) not between 1 and 80 or length(btrim(e->>'reference')) not between 1 and 300 then raise exception 'VISIT_REPORT_INVALID';end if;
  e:=jsonb_build_object('type',btrim(e->>'type'),'reference',btrim(e->>'reference'));
  if exists(select 1 from jsonb_array_elements(evidence) prior where prior=e) then raise exception 'VISIT_REPORT_INVALID';end if;
  evidence:=evidence||jsonb_build_array(e);
 end loop;
 if p?'correctionReason' and jsonb_typeof(p->'correctionReason') not in ('string','null') then raise exception 'VISIT_REPORT_INVALID';end if;
 reason:=nullif(btrim(p->>'correctionReason'),'');if length(reason)>2000 then raise exception 'VISIT_REPORT_INVALID';end if;
 return jsonb_build_object('workSummary',summary,'materialsDisposition',p->>'materialsDisposition','materials',materials,'acknowledgement',a,'evidence',evidence,'correctionReason',reason);
end;
$$;
revoke all on function private.normalize_field_service_report(jsonb) from public,anon,authenticated;
grant execute on function private.normalize_field_service_report(jsonb) to service_role;

create function public.record_field_service_report(p_organization_id uuid,p_actor_id uuid,p_visit_id uuid,p_report_id uuid,p_payload jsonb)
returns public.field_service_completion_reports language plpgsql security invoker set search_path='' as $$
declare v public.field_service_orders%rowtype;r public.field_service_completion_reports%rowtype;body jsonb;permissions text[];revision integer;
begin
 select array_agg(distinct p.key) into permissions from public.memberships m join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
 join public.organizations o on o.id=m.organization_id and o.status='ACTIVE'
 join public.membership_roles mr on mr.membership_id=m.id join public.role_permissions rp on rp.role_id=mr.role_id join public.permissions p on p.id=rp.permission_id
 where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE';
 if not coalesce(permissions @> array['site.read','work.execute'],false) then raise exception 'VISIT_REPORT_AUTHORITY_REQUIRED';end if;
 perform 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='FIELD_SERVICE' for share;
 if not exists(select 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='FIELD_SERVICE' and status='ENABLED') then raise exception 'CAPABILITY_NOT_ENABLED';end if;
 select * into v from public.field_service_orders where organization_id=p_organization_id and id=p_visit_id for update;
 if not found then raise exception 'FIELD_SERVICE_VISIT_NOT_FOUND';end if;
 if v.assigned_to is null then raise exception 'VISIT_REPORT_ASSIGNEE_REQUIRED';end if;
 if v.assigned_to<>p_actor_id and not permissions @> array['organization.manage'] then raise exception 'VISIT_REPORT_PERFORMER_REQUIRED';end if;
 body:=private.normalize_field_service_report(p_payload);if p_report_id is null then raise exception 'VISIT_REPORT_INVALID';end if;
 select * into r from public.field_service_completion_reports where organization_id=p_organization_id and id=p_report_id;
 if found then
  if r.field_service_order_id<>p_visit_id or r.body<>body then raise exception 'VISIT_REPORT_REQUEST_CONFLICT';end if;
  return r;
 end if;
 if v.status<>'IN_PROGRESS' then raise exception 'VISIT_REPORT_STATUS_REQUIRED';end if;
 if v.latest_completion_report_id is not null and body->>'correctionReason' is null then raise exception 'VISIT_REPORT_CORRECTION_REQUIRED';end if;
 select coalesce(max(f.revision),0)+1 into revision from public.field_service_completion_reports f where f.organization_id=p_organization_id and f.field_service_order_id=p_visit_id;
 insert into public.field_service_completion_reports(id,organization_id,field_service_order_id,revision,performed_by_actor_id,recorded_by_actor_id,recording_basis,body,supersedes_report_id)
 values(p_report_id,p_organization_id,p_visit_id,revision,v.assigned_to,p_actor_id,case when v.assigned_to=p_actor_id then 'PERFORMER' else 'REPORTED_TO_MANAGER' end,body,v.latest_completion_report_id) returning * into r;
 update public.field_service_orders set latest_completion_report_id=r.id,last_actor_id=p_actor_id where organization_id=p_organization_id and id=p_visit_id;
 return r;
end;
$$;
revoke all on function public.record_field_service_report(uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.record_field_service_report(uuid,uuid,uuid,uuid,jsonb) to service_role;

create function public.complete_field_service_visit(p_organization_id uuid,p_actor_id uuid,p_visit_id uuid,p_report_id uuid)
returns public.field_service_orders language plpgsql security invoker set search_path='' as $$
declare v public.field_service_orders%rowtype;r public.field_service_completion_reports%rowtype;permissions text[];
begin
 select array_agg(distinct p.key) into permissions from public.memberships m join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
 join public.organizations o on o.id=m.organization_id and o.status='ACTIVE'
 join public.membership_roles mr on mr.membership_id=m.id join public.role_permissions rp on rp.role_id=mr.role_id join public.permissions p on p.id=rp.permission_id
 where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE';
 if not coalesce(permissions @> array['site.read','work.execute'],false) then raise exception 'VISIT_REPORT_AUTHORITY_REQUIRED';end if;
 perform 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='FIELD_SERVICE' for share;
 if not exists(select 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='FIELD_SERVICE' and status='ENABLED') then raise exception 'CAPABILITY_NOT_ENABLED';end if;
 select * into v from public.field_service_orders where organization_id=p_organization_id and id=p_visit_id for update;
 if not found then raise exception 'FIELD_SERVICE_VISIT_NOT_FOUND';end if;
 if v.assigned_to is null or (v.assigned_to<>p_actor_id and not permissions @> array['organization.manage']) then raise exception 'VISIT_REPORT_PERFORMER_REQUIRED';end if;
 select * into r from public.field_service_completion_reports where organization_id=p_organization_id and field_service_order_id=p_visit_id and id=p_report_id;
 if not found or r.performed_by_actor_id<>v.assigned_to then raise exception 'VISIT_REPORT_NOT_FOUND';end if;
 if v.status='COMPLETED' and v.completion_report_id=p_report_id then return v;end if;
 if v.status<>'IN_PROGRESS' then raise exception 'VISIT_REPORT_STATUS_REQUIRED';end if;
 if v.latest_completion_report_id is distinct from p_report_id then raise exception 'VISIT_REPORT_STALE';end if;
 update public.field_service_orders set status='COMPLETED',outcome=r.body->>'workSummary',
  evidence=(r.body->'evidence')||jsonb_build_array(jsonb_build_object('type','VISIT_REPORT','reference',r.id::text)),
  completion_report_id=r.id,resolved_at=now(),last_actor_id=p_actor_id
 where organization_id=p_organization_id and id=p_visit_id returning * into v;
 return v;
end;
$$;
revoke all on function public.complete_field_service_visit(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.complete_field_service_visit(uuid,uuid,uuid,uuid) to service_role;
notify pgrst,'reload schema';
