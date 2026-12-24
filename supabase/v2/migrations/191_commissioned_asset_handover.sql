-- Bind existing equipment to independently accepted technical evidence, without
-- duplicating the equipment register or inferring a device operation/status.
create table public.asset_commissioning_records (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 asset_id uuid not null,
 commissioning_run_id uuid not null,
 acceptance_id uuid not null,
 recorded_by uuid not null,
 recorded_at timestamptz not null default now(),
 unique(organization_id,asset_id,commissioning_run_id),
 constraint asset_commissioning_records_asset_fk foreign key(organization_id,asset_id)
  references public.assets(organization_id,id) on delete restrict,
 foreign key(organization_id,commissioning_run_id)
  references public.commissioning_runs(organization_id,id) on delete restrict,
 foreign key(organization_id,acceptance_id)
  references public.commissioning_acceptances(organization_id,id) on delete restrict,
 foreign key(organization_id,recorded_by)
  references public.memberships(organization_id,actor_id) on delete restrict
);
create index asset_commissioning_run_idx on public.asset_commissioning_records(organization_id,commissioning_run_id,recorded_at desc,id);
alter table public.asset_commissioning_records enable row level security;
alter table public.asset_commissioning_records force row level security;
create policy asset_commissioning_service_read on public.asset_commissioning_records
 for select to service_role using(true);
revoke all on public.asset_commissioning_records from public,anon,authenticated,service_role;
grant select on public.asset_commissioning_records to service_role;
create function public.reject_asset_commissioning_mutation() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin raise exception 'ASSET_COMMISSIONING_RECORD_IMMUTABLE'; end $$;
create trigger asset_commissioning_append_only before update or delete on public.asset_commissioning_records
 for each row execute function public.reject_asset_commissioning_mutation();
revoke all on function public.reject_asset_commissioning_mutation() from public,anon,authenticated;

create function public.record_commissioned_asset(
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
 if found then return jsonb_build_object('record',to_jsonb(v_record),'duplicate',true); end if;
 if v_asset.site_id is distinct from v_run.site_id then raise exception 'COMMISSIONED_ASSET_SITE_MISMATCH'; end if;
 if v_asset.status='RETIRED' then raise exception 'COMMISSIONED_ASSET_RETIRED'; end if;
 insert into public.asset_commissioning_records(organization_id,asset_id,commissioning_run_id,acceptance_id,recorded_by)
 values(p_organization_id,p_asset_id,p_run_id,v_acceptance.id,p_actor_id) returning * into v_record;
 return jsonb_build_object('record',to_jsonb(v_record),'duplicate',false);
end $$;
revoke all on function public.record_commissioned_asset(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.record_commissioned_asset(uuid,uuid,uuid,uuid) to service_role;
