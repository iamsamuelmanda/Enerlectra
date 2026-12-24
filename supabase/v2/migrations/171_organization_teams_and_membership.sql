-- 171: tenant-scoped teams and membership administration.
insert into public.permissions(key,description) values
 ('team.read','Read teams and team membership within the organization.'),
 ('team.manage','Create teams and manage their membership.')
on conflict(key) do nothing;

insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.key='OWNER' and p.key in ('team.read','team.manage') on conflict do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.key in ('OPERATOR','TECHNICIAN','FINANCE','VIEWER') and p.key='team.read' on conflict do nothing;

create table public.organization_teams (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 name text not null check(length(btrim(name)) between 1 and 100),
 description text,
 status text not null default 'ACTIVE' check(status in ('ACTIVE','ARCHIVED')),
 created_by_actor_id uuid not null references public.actors(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
create unique index organization_teams_org_name_ci_uidx on public.organization_teams(organization_id,lower(name));
create index organization_teams_org_status_idx on public.organization_teams(organization_id,status,name);

create table public.organization_team_memberships (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 team_id uuid not null,
 actor_id uuid not null,
 membership_role text not null default 'MEMBER' check(membership_role in ('LEAD','MEMBER')),
 status text not null default 'ACTIVE' check(status in ('ACTIVE','REMOVED')),
 added_by_actor_id uuid not null references public.actors(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(organization_id,team_id,actor_id),
 foreign key(organization_id,team_id) references public.organization_teams(organization_id,id) on delete cascade,
 foreign key(organization_id,actor_id) references public.memberships(organization_id,actor_id) on delete cascade
);
create index organization_team_memberships_actor_idx on public.organization_team_memberships(organization_id,actor_id,status);
create index organization_team_memberships_team_idx on public.organization_team_memberships(organization_id,team_id,status);

create table public.organization_team_audit (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 team_id uuid not null,
 actor_id uuid references public.actors(id) on delete set null,
 event_type text not null check(event_type in ('TEAM_CREATED','TEAM_UPDATED','TEAM_ARCHIVED','MEMBER_ADDED','MEMBER_ROLE_CHANGED','MEMBER_REMOVED')),
 subject_actor_id uuid references public.actors(id) on delete set null,
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 occurred_at timestamptz not null default now(),
 foreign key(organization_id,team_id) references public.organization_teams(organization_id,id) on delete restrict
);
create index organization_team_audit_org_time_idx on public.organization_team_audit(organization_id,occurred_at desc);

-- Audit records are immutable; corrections are represented by new events.
create or replace function private.reject_append_only_event_mutation()
returns trigger language plpgsql set search_path=''
as $$
begin
 raise exception 'APPEND_ONLY_EVENT_IMMUTABLE' using errcode='42501';
end;
$$;
revoke all on function private.reject_append_only_event_mutation() from public,anon,authenticated;
create trigger organization_team_audit_immutable
before update or delete on public.organization_team_audit
for each row execute function private.reject_append_only_event_mutation();


create trigger organization_teams_set_updated_at before update on public.organization_teams for each row execute function public.set_updated_at();
create trigger organization_team_memberships_set_updated_at before update on public.organization_team_memberships for each row execute function public.set_updated_at();

alter table public.organization_teams enable row level security;
alter table public.organization_teams force row level security;
alter table public.organization_team_memberships enable row level security;
alter table public.organization_team_memberships force row level security;
alter table public.organization_team_audit enable row level security;
alter table public.organization_team_audit force row level security;

create policy organization_teams_read on public.organization_teams for select to authenticated
using((select private.has_org_permission(organization_id,'team.read')));
create policy organization_team_memberships_read on public.organization_team_memberships for select to authenticated
using((select private.has_org_permission(organization_id,'team.read')));
create policy organization_team_audit_read on public.organization_team_audit for select to authenticated
using((select private.has_org_permission(organization_id,'audit.read')));

revoke all on public.organization_teams,public.organization_team_memberships,public.organization_team_audit from anon,authenticated;
grant select on public.organization_teams,public.organization_team_memberships,public.organization_team_audit to authenticated;
grant select,insert,update,delete on public.organization_teams,public.organization_team_memberships,public.organization_team_audit to service_role;

create or replace function public.server_create_organization_team(p_auth_user_id uuid,p_organization_id uuid,p_name text,p_description text default null)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid; v_team public.organization_teams;
begin
 if p_auth_user_id is null or p_organization_id is null or p_name is null or length(btrim(p_name)) not between 1 and 100 then raise exception 'TEAM_INPUT_INVALID'; end if;
 select a.id into v_actor from public.actors a join public.memberships m on m.actor_id=a.id
 where a.auth_user_id=p_auth_user_id and a.status='ACTIVE' and m.organization_id=p_organization_id and m.status='ACTIVE';
 if v_actor is null then raise exception 'TEAM_ACTOR_NOT_ACTIVE_MEMBER'; end if;
 if not private.actor_has_org_permission(v_actor,p_organization_id,'team.manage') and not private.actor_has_org_permission(v_actor,p_organization_id,'organization.manage') then raise exception 'TEAM_MANAGE_PERMISSION_REQUIRED'; end if;
 if not exists(select 1 from public.organizations where id=p_organization_id and status='ACTIVE') then raise exception 'ORGANIZATION_NOT_ACTIVE'; end if;
 insert into public.organization_teams(organization_id,name,description,created_by_actor_id)
 values(p_organization_id,btrim(p_name),nullif(btrim(p_description),''),v_actor) returning * into v_team;
 insert into public.organization_team_audit(organization_id,team_id,actor_id,event_type,details)
 values(p_organization_id,v_team.id,v_actor,'TEAM_CREATED',jsonb_build_object('name',v_team.name));
 return to_jsonb(v_team);
end $$;

create or replace function public.server_update_organization_team(p_auth_user_id uuid,p_organization_id uuid,p_team_id uuid,p_name text default null,p_description text default null,p_status text default null)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid; v_team public.organization_teams; v_event text;
begin
 select a.id into v_actor from public.actors a join public.memberships m on m.actor_id=a.id
 where a.auth_user_id=p_auth_user_id and a.status='ACTIVE' and m.organization_id=p_organization_id and m.status='ACTIVE';
 if v_actor is null then raise exception 'TEAM_ACTOR_NOT_ACTIVE_MEMBER'; end if;
 if not private.actor_has_org_permission(v_actor,p_organization_id,'team.manage') and not private.actor_has_org_permission(v_actor,p_organization_id,'organization.manage') then raise exception 'TEAM_MANAGE_PERMISSION_REQUIRED'; end if;
 select * into v_team from public.organization_teams where organization_id=p_organization_id and id=p_team_id for update;
 if v_team.id is null then raise exception 'TEAM_NOT_FOUND'; end if;
 if p_status is not null and p_status not in ('ACTIVE','ARCHIVED') then raise exception 'TEAM_STATUS_INVALID'; end if;
 update public.organization_teams set name=coalesce(nullif(btrim(p_name),''),name),
 description=case when p_description is null then description else nullif(btrim(p_description),'') end,
 status=coalesce(p_status,status) where id=p_team_id returning * into v_team;
 v_event:=case when v_team.status='ARCHIVED' then 'TEAM_ARCHIVED' else 'TEAM_UPDATED' end;
 insert into public.organization_team_audit(organization_id,team_id,actor_id,event_type,details)
 values(p_organization_id,v_team.id,v_actor,v_event,jsonb_build_object('name',v_team.name,'status',v_team.status));
 return to_jsonb(v_team);
end $$;

create or replace function public.server_set_organization_team_member(p_auth_user_id uuid,p_organization_id uuid,p_team_id uuid,p_subject_actor_id uuid,p_membership_role text default 'MEMBER',p_operation text default 'ADD')
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor uuid; v_team public.organization_teams; v_row public.organization_team_memberships; v_event text;
begin
 select a.id into v_actor from public.actors a join public.memberships m on m.actor_id=a.id
 where a.auth_user_id=p_auth_user_id and a.status='ACTIVE' and m.organization_id=p_organization_id and m.status='ACTIVE';
 if v_actor is null then raise exception 'TEAM_ACTOR_NOT_ACTIVE_MEMBER'; end if;
 if not private.actor_has_org_permission(v_actor,p_organization_id,'team.manage') and not private.actor_has_org_permission(v_actor,p_organization_id,'organization.manage') then raise exception 'TEAM_MANAGE_PERMISSION_REQUIRED'; end if;
 select * into v_team from public.organization_teams where organization_id=p_organization_id and id=p_team_id and status='ACTIVE' for update;
 if v_team.id is null then raise exception 'TEAM_NOT_FOUND_OR_INACTIVE'; end if;
 if not exists(select 1 from public.memberships m join public.actors a on a.id=m.actor_id where m.organization_id=p_organization_id and m.actor_id=p_subject_actor_id and m.status='ACTIVE' and a.status='ACTIVE') then raise exception 'TEAM_SUBJECT_NOT_ACTIVE_MEMBER'; end if;
 if p_operation='REMOVE' then
  update public.organization_team_memberships set status='REMOVED' where organization_id=p_organization_id and team_id=p_team_id and actor_id=p_subject_actor_id and status='ACTIVE' returning * into v_row;
  if v_row.id is null then raise exception 'TEAM_MEMBER_NOT_FOUND'; end if;
  v_event:='MEMBER_REMOVED';
 elsif p_operation in ('ADD','ROLE') then
  if p_membership_role not in ('LEAD','MEMBER') then raise exception 'TEAM_MEMBER_ROLE_INVALID'; end if;
  insert into public.organization_team_memberships(organization_id,team_id,actor_id,membership_role,status,added_by_actor_id)
  values(p_organization_id,p_team_id,p_subject_actor_id,p_membership_role,'ACTIVE',v_actor)
  on conflict(organization_id,team_id,actor_id) do update set membership_role=excluded.membership_role,status='ACTIVE',added_by_actor_id=v_actor returning * into v_row;
  v_event:=case when p_operation='ROLE' then 'MEMBER_ROLE_CHANGED' else 'MEMBER_ADDED' end;
 else raise exception 'TEAM_OPERATION_INVALID'; end if;
 insert into public.organization_team_audit(organization_id,team_id,actor_id,event_type,subject_actor_id,details)
 values(p_organization_id,p_team_id,v_actor,v_event,p_subject_actor_id,jsonb_build_object('membership_role',v_row.membership_role,'operation',p_operation));
 return to_jsonb(v_row);
end $$;

revoke all on function public.server_create_organization_team(uuid,uuid,text,text) from public,anon,authenticated;
revoke all on function public.server_update_organization_team(uuid,uuid,uuid,text,text,text) from public,anon,authenticated;
revoke all on function public.server_set_organization_team_member(uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.server_create_organization_team(uuid,uuid,text,text) to service_role;
grant execute on function public.server_update_organization_team(uuid,uuid,uuid,text,text,text) to service_role;
grant execute on function public.server_set_organization_team_member(uuid,uuid,uuid,uuid,text,text) to service_role;
