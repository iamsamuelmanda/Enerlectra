-- Corrections preserve the original acceptance association and append an
-- attributable withdrawal/restoration. Revisions serialize concurrent reviews.
alter table public.asset_commissioning_records add constraint asset_commissioning_org_id_uq unique(organization_id,id);
create table public.asset_commissioning_corrections (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 record_id uuid not null,
 revision integer not null check(revision>0),
 action text not null check(action in ('WITHDRAW','RESTORE')),
 reason text not null check(length(btrim(reason)) between 10 and 2000),
 request_key uuid not null,
 recorded_by uuid not null references public.actors(id) on delete restrict,
 recorded_at timestamptz not null default clock_timestamp(),
 unique(organization_id,record_id,revision),
 unique(organization_id,request_key),
 foreign key(organization_id,record_id) references public.asset_commissioning_records(organization_id,id) on delete restrict,
 foreign key(organization_id,recorded_by) references public.memberships(organization_id,actor_id) on delete restrict
);
alter table public.asset_commissioning_corrections enable row level security;
alter table public.asset_commissioning_corrections force row level security;
create policy asset_commissioning_corrections_service_read on public.asset_commissioning_corrections
 for select to service_role using(true);
revoke all on public.asset_commissioning_corrections from public,anon,authenticated,service_role;
grant select on public.asset_commissioning_corrections to service_role;
create trigger asset_commissioning_corrections_append_only before update or delete on public.asset_commissioning_corrections
 for each row execute function public.reject_asset_commissioning_mutation();

create function public.correct_commissioned_asset(
 p_organization_id uuid,p_run_id uuid,p_record_id uuid,p_actor_id uuid,
 p_action text,p_reason text,p_expected_revision integer,p_request_key uuid
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_record public.asset_commissioning_records%rowtype; v_run public.commissioning_runs%rowtype;
 v_asset public.assets%rowtype; v_previous public.asset_commissioning_corrections%rowtype;
 v_correction public.asset_commissioning_corrections%rowtype; v_revision integer; v_active boolean;
begin
 if p_action is null or p_action not in ('WITHDRAW','RESTORE') or p_reason is null
  or length(btrim(p_reason)) not between 10 and 2000 or p_expected_revision is null
  or p_expected_revision<0 or p_expected_revision>=2147483647 or p_request_key is null
 then raise exception 'ASSET_HANDOVER_CORRECTION_INVALID'; end if;
 if (select count(distinct p.key) from public.memberships m
  join public.actors a on a.id=m.actor_id join public.organizations o on o.id=m.organization_id
  join public.membership_roles mr on mr.membership_id=m.id
  join public.role_permissions rp on rp.role_id=mr.role_id join public.permissions p on p.id=rp.permission_id
  where m.organization_id=p_organization_id and m.actor_id=p_actor_id
   and m.status='ACTIVE' and a.status='ACTIVE' and o.status='ACTIVE'
   and p.key in ('organization.manage','asset.write','work.execute'))<>3
 then raise exception 'ASSET_HANDOVER_CORRECTION_PERMISSION_REQUIRED'; end if;
 if not exists(select 1 from public.organization_capabilities where organization_id=p_organization_id
  and capability_key='COMMISSIONING' and status='ENABLED')
 then raise exception 'COMMISSIONING_NOT_ENABLED'; end if;
 select * into v_record from public.asset_commissioning_records where organization_id=p_organization_id
  and commissioning_run_id=p_run_id and id=p_record_id;
 if not found then raise exception 'ASSET_HANDOVER_RECORD_NOT_FOUND'; end if;
 -- Same lock order as recording a handover: run, equipment, then association.
 select * into v_run from public.commissioning_runs where organization_id=p_organization_id and id=p_run_id for update;
 select * into v_asset from public.assets where organization_id=p_organization_id and id=v_record.asset_id for update;
 perform 1 from public.asset_commissioning_records where organization_id=p_organization_id and id=p_record_id for update;
 select * into v_correction from public.asset_commissioning_corrections
  where organization_id=p_organization_id and request_key=p_request_key;
 if found then
  if v_correction.record_id<>p_record_id or v_correction.action<>p_action
   or v_correction.reason<>btrim(p_reason) or v_correction.revision<>p_expected_revision+1
  then raise exception 'ASSET_HANDOVER_REQUEST_KEY_REUSED'; end if;
  return jsonb_build_object('correction',to_jsonb(v_correction),'duplicate',true);
 end if;
 select * into v_previous from public.asset_commissioning_corrections
  where organization_id=p_organization_id and record_id=p_record_id order by revision desc limit 1;
 v_revision:=coalesce(v_previous.revision,0);
 v_active:=v_previous.action is null or v_previous.action='RESTORE';
 if v_revision<>p_expected_revision then raise exception 'ASSET_HANDOVER_RECORD_CHANGED'; end if;
 if (p_action='WITHDRAW' and not v_active) or (p_action='RESTORE' and v_active)
 then raise exception 'ASSET_HANDOVER_CORRECTION_STATE_INVALID'; end if;
 if p_action='RESTORE' then
  if v_run.status<>'ACCEPTED' or not exists(select 1 from public.commissioning_acceptances
   where organization_id=p_organization_id and id=v_record.acceptance_id and commissioning_run_id=p_run_id)
  then raise exception 'COMMISSIONING_ACCEPTANCE_REQUIRED'; end if;
  if v_asset.site_id is distinct from v_run.site_id then raise exception 'COMMISSIONED_ASSET_SITE_MISMATCH'; end if;
  if v_asset.status='RETIRED' then raise exception 'COMMISSIONED_ASSET_RETIRED'; end if;
 end if;
 insert into public.asset_commissioning_corrections(organization_id,record_id,revision,action,reason,request_key,recorded_by)
 values(p_organization_id,p_record_id,v_revision+1,p_action,btrim(p_reason),p_request_key,p_actor_id)
 on conflict(organization_id,request_key) do nothing returning * into v_correction;
 if not found then raise exception 'ASSET_HANDOVER_REQUEST_KEY_REUSED'; end if;
 return jsonb_build_object('correction',to_jsonb(v_correction),'duplicate',false);
end $$;
revoke all on function public.correct_commissioned_asset(uuid,uuid,uuid,uuid,text,text,integer,uuid) from public,anon,authenticated;
grant execute on function public.correct_commissioned_asset(uuid,uuid,uuid,uuid,text,text,integer,uuid) to service_role;

create or replace function public.record_commissioned_asset(
 p_organization_id uuid,p_run_id uuid,p_asset_id uuid,p_actor_id uuid
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_run public.commissioning_runs%rowtype; v_asset public.assets%rowtype;
 v_acceptance public.commissioning_acceptances%rowtype; v_record public.asset_commissioning_records%rowtype;
begin
 -- Service-only entry point still verifies the supplied actor's current authority.
 if (select count(distinct p.key) from public.memberships m
  join public.actors a on a.id=m.actor_id
  join public.organizations o on o.id=m.organization_id
  join public.membership_roles mr on mr.membership_id=m.id
  join public.role_permissions rp on rp.role_id=mr.role_id
  join public.permissions p on p.id=rp.permission_id
  where m.organization_id=p_organization_id and m.actor_id=p_actor_id
   and m.status='ACTIVE' and a.status='ACTIVE' and o.status='ACTIVE'
   and p.key in ('asset.write','work.execute'))<>2
 then raise exception 'COMMISSIONED_ASSET_PERMISSION_REQUIRED'; end if;
 if not exists(select 1 from public.organization_capabilities where organization_id=p_organization_id
  and capability_key='COMMISSIONING' and status='ENABLED')
 then raise exception 'COMMISSIONING_NOT_ENABLED'; end if;
 select * into v_run from public.commissioning_runs
  where organization_id=p_organization_id and id=p_run_id for update;
 if not found then raise exception 'COMMISSIONING_RUN_NOT_FOUND'; end if;
 if v_run.status<>'ACCEPTED' then raise exception 'COMMISSIONING_ACCEPTANCE_REQUIRED'; end if;
 select * into v_acceptance from public.commissioning_acceptances
  where organization_id=p_organization_id and commissioning_run_id=p_run_id;
 if not found then raise exception 'COMMISSIONING_ACCEPTANCE_REQUIRED'; end if;
 select * into v_asset from public.assets where organization_id=p_organization_id and id=p_asset_id for update;
 if not found then raise exception 'COMMISSIONED_ASSET_NOT_FOUND'; end if;
 select * into v_record from public.asset_commissioning_records where organization_id=p_organization_id
  and asset_id=p_asset_id and commissioning_run_id=p_run_id;
 if found then
  if (select action from public.asset_commissioning_corrections where organization_id=p_organization_id
   and record_id=v_record.id order by revision desc limit 1)='WITHDRAW'
  then raise exception 'COMMISSIONED_ASSET_LINK_WITHDRAWN'; end if;
  return jsonb_build_object('record',to_jsonb(v_record),'duplicate',true);
 end if;
 if v_asset.site_id is distinct from v_run.site_id then raise exception 'COMMISSIONED_ASSET_SITE_MISMATCH'; end if;
 if v_asset.status='RETIRED' then raise exception 'COMMISSIONED_ASSET_RETIRED'; end if;
 insert into public.asset_commissioning_records(organization_id,asset_id,commissioning_run_id,acceptance_id,recorded_by)
 values(p_organization_id,p_asset_id,p_run_id,v_acceptance.id,p_actor_id) returning * into v_record;
 return jsonb_build_object('record',to_jsonb(v_record),'duplicate',false);
end $$;
revoke all on function public.record_commissioned_asset(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.record_commissioned_asset(uuid,uuid,uuid,uuid) to service_role;
