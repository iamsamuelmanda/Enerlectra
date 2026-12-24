-- 172: tenant-scoped work routing rules and team assignment projection.
insert into public.permissions(key,description) values
 ('work.routing.read','Read work routing rules and team assignments.'),
 ('work.routing.manage','Create and manage organization work routing rules.')
on conflict(key) do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.key='OWNER' and p.key in ('work.routing.read','work.routing.manage') on conflict do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.key in ('OPERATOR','TECHNICIAN','FINANCE','VIEWER') and p.key='work.routing.read' on conflict do nothing;

create table public.organization_work_routing_rules (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 name text not null check(length(btrim(name)) between 1 and 120),
 rule_order integer not null default 100 check(rule_order between 1 and 100000),
 work_type text,
 priority text check(priority is null or priority in ('LOW','NORMAL','HIGH','URGENT')),
 site_id uuid,
 customer_id uuid,
 target_team_id uuid not null,
 enabled boolean not null default true,
 created_by_actor_id uuid not null references public.actors(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(organization_id,id),
 foreign key(organization_id,site_id) references public.sites(organization_id,id) on delete restrict,
 foreign key(organization_id,customer_id) references public.customers(organization_id,id) on delete restrict,
 foreign key(organization_id,target_team_id) references public.organization_teams(organization_id,id) on delete restrict
);
create index organization_work_routing_rules_match_idx on public.organization_work_routing_rules(organization_id,enabled,rule_order,work_type,priority);
create table public.work_item_team_assignments (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 work_item_id uuid not null,
 team_id uuid not null,
 routing_rule_id uuid,
 assignment_source text not null check(assignment_source in ('RULE','MANUAL')),
 reason text,
 status text not null default 'ACTIVE' check(status in ('ACTIVE','RELEASED')),
 assigned_by_actor_id uuid references public.actors(id) on delete set null,
 assigned_at timestamptz not null default now(),
 released_at timestamptz,
 unique(organization_id,id),
 foreign key(organization_id,work_item_id) references public.work_items(organization_id,id) on delete restrict,
 foreign key(organization_id,team_id) references public.organization_teams(organization_id,id) on delete restrict,
 foreign key(organization_id,routing_rule_id) references public.organization_work_routing_rules(organization_id,id) on delete restrict,
 check((status='RELEASED')=(released_at is not null))
);
create unique index work_item_team_assignments_one_active_idx on public.work_item_team_assignments(organization_id,work_item_id) where status='ACTIVE';
create index work_item_team_assignments_team_idx on public.work_item_team_assignments(organization_id,team_id,status,assigned_at desc);

create table public.work_item_team_assignment_events (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 assignment_id uuid not null,
 work_item_id uuid not null,
 team_id uuid not null,
 actor_id uuid references public.actors(id) on delete set null,
 event_type text not null check(event_type in ('TEAM_ASSIGNED_BY_RULE','TEAM_ASSIGNED_MANUALLY','TEAM_ASSIGNMENT_RELEASED')),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 occurred_at timestamptz not null default now(),
 foreign key(organization_id,assignment_id) references public.work_item_team_assignments(organization_id,id) on delete restrict,
 foreign key(organization_id,work_item_id) references public.work_items(organization_id,id) on delete restrict,
 foreign key(organization_id,team_id) references public.organization_teams(organization_id,id) on delete restrict
);
create index work_item_team_assignment_events_org_time_idx on public.work_item_team_assignment_events(organization_id,occurred_at desc);

create trigger work_item_team_assignment_events_immutable
before update or delete on public.work_item_team_assignment_events
for each row execute function private.reject_append_only_event_mutation();


alter table public.organization_work_routing_rules enable row level security;
alter table public.organization_work_routing_rules force row level security;
alter table public.work_item_team_assignments enable row level security;
alter table public.work_item_team_assignments force row level security;
alter table public.work_item_team_assignment_events enable row level security;
alter table public.work_item_team_assignment_events force row level security;

create policy organization_work_routing_rules_read on public.organization_work_routing_rules for select to authenticated
using((select private.has_org_permission(organization_id,'work.routing.read')));
create policy work_item_team_assignments_read on public.work_item_team_assignments for select to authenticated
using((select private.has_org_permission(organization_id,'work.read')));
create policy work_item_team_assignment_events_read on public.work_item_team_assignment_events for select to authenticated
using((select private.has_org_permission(organization_id,'work.read')));
revoke all on public.organization_work_routing_rules,public.work_item_team_assignments,public.work_item_team_assignment_events from anon,authenticated;
grant select on public.organization_work_routing_rules,public.work_item_team_assignments,public.work_item_team_assignment_events to authenticated;
grant select,insert,update,delete on public.organization_work_routing_rules,public.work_item_team_assignments,public.work_item_team_assignment_events to service_role;

create or replace function private.route_new_work_item_to_team()
returns trigger language plpgsql security definer set search_path=''
as $$
declare v_rule public.organization_work_routing_rules;
begin
 select r.* into v_rule
 from public.organization_work_routing_rules r
 join public.organization_teams t on t.organization_id=r.organization_id and t.id=r.target_team_id and t.status='ACTIVE'
 where r.organization_id=new.organization_id and r.enabled
  and (r.work_type is null or r.work_type=new.work_type)
  and (r.priority is null or r.priority=new.priority)
  and (r.site_id is null or r.site_id=new.site_id)
  and (r.customer_id is null or r.customer_id=new.customer_id)
 order by r.rule_order asc,r.created_at asc,r.id asc limit 1;
 if v_rule.id is not null then
  insert into public.work_item_team_assignments(organization_id,work_item_id,team_id,routing_rule_id,assignment_source)
  values(new.organization_id,new.id,v_rule.target_team_id,v_rule.id,'RULE')
  on conflict do nothing;
 end if;
 return new;
end $$;
revoke all on function private.route_new_work_item_to_team() from public,anon,authenticated;
create trigger work_items_auto_route_to_team after insert on public.work_items
for each row execute function private.route_new_work_item_to_team();

create or replace function private.record_work_item_team_assignment_event()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
 if tg_op='INSERT' then
  insert into public.work_item_team_assignment_events(organization_id,assignment_id,work_item_id,team_id,actor_id,event_type,details)
  values(new.organization_id,new.id,new.work_item_id,new.team_id,new.assigned_by_actor_id,
   case when new.assignment_source='RULE' then 'TEAM_ASSIGNED_BY_RULE' else 'TEAM_ASSIGNED_MANUALLY' end,
   jsonb_build_object('routing_rule_id',new.routing_rule_id,'source',new.assignment_source,'reason',new.reason));
 elsif new.status='RELEASED' and old.status='ACTIVE' then
  insert into public.work_item_team_assignment_events(organization_id,assignment_id,work_item_id,team_id,actor_id,event_type,details)
  values(new.organization_id,new.id,new.work_item_id,new.team_id,new.assigned_by_actor_id,'TEAM_ASSIGNMENT_RELEASED','{}'::jsonb);
 end if;
 return new;
end $$;
revoke all on function private.record_work_item_team_assignment_event() from public,anon,authenticated;
create trigger work_item_team_assignments_record_event after insert or update on public.work_item_team_assignments
for each row execute function private.record_work_item_team_assignment_event();


create or replace function private.release_team_assignment_on_work_terminal()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
 if new.status in ('COMPLETED','CANCELLED') and old.status is distinct from new.status then
  update public.work_item_team_assignments set status='RELEASED',released_at=pg_catalog.now()
  where organization_id=new.organization_id and work_item_id=new.id and status='ACTIVE';
 end if;
 return new;
end $$;
revoke all on function private.release_team_assignment_on_work_terminal() from public,anon,authenticated;
create trigger work_items_release_team_assignment_on_terminal
after update of status on public.work_items
for each row execute function private.release_team_assignment_on_work_terminal();

create or replace function public.server_create_work_routing_rule(p_auth_user_id uuid,p_organization_id uuid,p_name text,p_rule_order integer,p_work_type text,p_priority text,p_site_id uuid,p_customer_id uuid,p_target_team_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid; v_rule public.organization_work_routing_rules;
begin
 select a.id into v_actor from public.actors a join public.memberships m on m.actor_id=a.id
 where a.auth_user_id=p_auth_user_id and a.status='ACTIVE' and m.organization_id=p_organization_id and m.status='ACTIVE';
 if v_actor is null then raise exception 'ROUTING_ACTOR_NOT_ACTIVE_MEMBER'; end if;
 if not private.actor_has_org_permission(v_actor,p_organization_id,'work.routing.manage') and not private.actor_has_org_permission(v_actor,p_organization_id,'organization.manage') then raise exception 'ROUTING_MANAGE_PERMISSION_REQUIRED'; end if;
 if p_name is null or length(btrim(p_name)) not between 1 and 120 or p_rule_order not between 1 and 100000 then raise exception 'ROUTING_RULE_INPUT_INVALID'; end if;
 if p_priority is not null and p_priority not in ('LOW','NORMAL','HIGH','URGENT') then raise exception 'ROUTING_RULE_INPUT_INVALID'; end if;
 if p_work_type is not null and p_work_type not in ('INVESTIGATE','CONTACT_CUSTOMER','VISIT_SITE','RECONCILE_PAYMENT','ESCALATE_EXTERNAL') then raise exception 'ROUTING_RULE_INPUT_INVALID'; end if;
 if not exists(select 1 from public.organization_teams where organization_id=p_organization_id and id=p_target_team_id and status='ACTIVE') then raise exception 'ROUTING_TEAM_NOT_FOUND'; end if;
 if p_site_id is not null and not exists(select 1 from public.sites where organization_id=p_organization_id and id=p_site_id) then raise exception 'ROUTING_SITE_NOT_FOUND'; end if;
 if p_customer_id is not null and not exists(select 1 from public.customers where organization_id=p_organization_id and id=p_customer_id) then raise exception 'ROUTING_CUSTOMER_NOT_FOUND'; end if;
 insert into public.organization_work_routing_rules(organization_id,name,rule_order,work_type,priority,site_id,customer_id,target_team_id,created_by_actor_id)
 values(p_organization_id,btrim(p_name),p_rule_order,nullif(p_work_type,''),p_priority,p_site_id,p_customer_id,p_target_team_id,v_actor)
 returning * into v_rule;
 return to_jsonb(v_rule);
end $$;

create or replace function public.server_update_work_routing_rule(p_auth_user_id uuid,p_organization_id uuid,p_rule_id uuid,p_name text,p_rule_order integer,p_work_type text,p_priority text,p_site_id uuid,p_customer_id uuid,p_target_team_id uuid,p_enabled boolean)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid; v_rule public.organization_work_routing_rules;
begin
 select a.id into v_actor from public.actors a join public.memberships m on m.actor_id=a.id
 where a.auth_user_id=p_auth_user_id and a.status='ACTIVE' and m.organization_id=p_organization_id and m.status='ACTIVE';
 if v_actor is null then raise exception 'ROUTING_ACTOR_NOT_ACTIVE_MEMBER'; end if;
 if not private.actor_has_org_permission(v_actor,p_organization_id,'work.routing.manage') and not private.actor_has_org_permission(v_actor,p_organization_id,'organization.manage') then raise exception 'ROUTING_MANAGE_PERMISSION_REQUIRED'; end if;
 select * into v_rule from public.organization_work_routing_rules where organization_id=p_organization_id and id=p_rule_id for update;
 if v_rule.id is null then raise exception 'ROUTING_RULE_NOT_FOUND'; end if;
 if p_priority is not null and p_priority not in ('LOW','NORMAL','HIGH','URGENT') then raise exception 'ROUTING_RULE_INPUT_INVALID'; end if;
 if p_work_type is not null and p_work_type not in ('INVESTIGATE','CONTACT_CUSTOMER','VISIT_SITE','RECONCILE_PAYMENT','ESCALATE_EXTERNAL') then raise exception 'ROUTING_RULE_INPUT_INVALID'; end if;
 if not exists(select 1 from public.organization_teams where organization_id=p_organization_id and id=p_target_team_id and status='ACTIVE') then raise exception 'ROUTING_TEAM_NOT_FOUND'; end if;
 update public.organization_work_routing_rules set name=coalesce(nullif(btrim(p_name),''),name),rule_order=coalesce(p_rule_order,rule_order),
 work_type=case when p_work_type is null then work_type else nullif(p_work_type,'') end,priority=p_priority,site_id=p_site_id,customer_id=p_customer_id,target_team_id=p_target_team_id,enabled=coalesce(p_enabled,enabled)
 where id=p_rule_id returning * into v_rule;
 return to_jsonb(v_rule);
end $$;

create or replace function public.server_assign_work_item_team(p_auth_user_id uuid,p_organization_id uuid,p_work_item_id uuid,p_team_id uuid,p_reason text default null)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid; v_assignment public.work_item_team_assignments; v_old public.work_item_team_assignments;
begin
 select a.id into v_actor from public.actors a join public.memberships m on m.actor_id=a.id
 where a.auth_user_id=p_auth_user_id and a.status='ACTIVE' and m.organization_id=p_organization_id and m.status='ACTIVE';
 if v_actor is null then raise exception 'ROUTING_ACTOR_NOT_ACTIVE_MEMBER'; end if;
 if not private.actor_has_org_permission(v_actor,p_organization_id,'work.assign') and not private.actor_has_org_permission(v_actor,p_organization_id,'work.routing.manage') and not private.actor_has_org_permission(v_actor,p_organization_id,'organization.manage') then raise exception 'WORK_TEAM_ASSIGN_NOT_AUTHORIZED'; end if;
 if not exists(select 1 from public.work_items where organization_id=p_organization_id and id=p_work_item_id and status in ('OPEN','ASSIGNED','IN_PROGRESS')) then raise exception 'ROUTING_WORK_ITEM_NOT_FOUND_OR_CLOSED'; end if;
 if not exists(select 1 from public.organization_teams where organization_id=p_organization_id and id=p_team_id and status='ACTIVE') then raise exception 'ROUTING_TEAM_NOT_FOUND'; end if;
 update public.work_item_team_assignments set status='RELEASED',released_at=now(),assigned_by_actor_id=v_actor
 where organization_id=p_organization_id and work_item_id=p_work_item_id and status='ACTIVE' returning * into v_old;
 insert into public.work_item_team_assignments(organization_id,work_item_id,team_id,assignment_source,reason,assigned_by_actor_id)
 values(p_organization_id,p_work_item_id,p_team_id,'MANUAL',nullif(btrim(p_reason),''),v_actor) returning * into v_assignment;
 return to_jsonb(v_assignment);
end $$;

revoke all on function public.server_create_work_routing_rule(uuid,uuid,text,integer,text,text,uuid,uuid,uuid) from public,anon,authenticated;
revoke all on function public.server_update_work_routing_rule(uuid,uuid,uuid,text,integer,text,text,uuid,uuid,uuid,boolean) from public,anon,authenticated;
revoke all on function public.server_assign_work_item_team(uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.server_create_work_routing_rule(uuid,uuid,text,integer,text,text,uuid,uuid,uuid) to service_role;
grant execute on function public.server_update_work_routing_rule(uuid,uuid,uuid,text,integer,text,text,uuid,uuid,uuid,boolean) to service_role;
grant execute on function public.server_assign_work_item_team(uuid,uuid,uuid,uuid,text) to service_role;
