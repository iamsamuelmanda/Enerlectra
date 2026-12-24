-- V2 migration 111: independent work creation.
alter table public.work_items alter column situation_id drop not null;

create or replace function public.create_independent_work_item(
  p_organization_id uuid, p_actor_id uuid, p_title text, p_work_type text,
  p_priority text default 'NORMAL', p_description text default null,
  p_customer_id uuid default null, p_site_id uuid default null, p_asset_id uuid default null,
  p_assigned_actor_id uuid default null, p_due_at timestamptz default null,
  p_idempotency_key text default null, p_correlation_id text default null
) returns setof public.work_items language plpgsql security definer set search_path = '' as $function$
declare v_item public.work_items%rowtype;
begin
  if p_organization_id is null or p_actor_id is null then raise exception 'ORGANIZATION_AND_ACTOR_REQUIRED'; end if;
  if p_title is null or pg_catalog.length(pg_catalog.btrim(p_title)) not between 1 and 250 then raise exception 'WORK_TITLE_REQUIRED'; end if;
  if p_work_type not in ('INVESTIGATE','CONTACT_CUSTOMER','VISIT_SITE','RECONCILE_PAYMENT','ESCALATE_EXTERNAL') then raise exception 'INVALID_WORK_TYPE'; end if;
  if p_priority not in ('LOW','NORMAL','HIGH','URGENT') then raise exception 'INVALID_WORK_PRIORITY'; end if;
  if p_idempotency_key is not null and pg_catalog.length(p_idempotency_key) > 200 then raise exception 'INVALID_IDEMPOTENCY_KEY'; end if;
  if not exists (select 1 from public.organizations o where o.id=p_organization_id and o.status='ACTIVE') then raise exception 'ORGANIZATION_NOT_ACTIVE'; end if;
  if not exists (select 1 from public.memberships m join public.actors a on a.id=m.actor_id where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE' and a.status='ACTIVE') then raise exception 'ACTOR_NOT_ACTIVE_MEMBER'; end if;
  if not exists (select 1 from public.memberships m join public.membership_roles mr on mr.membership_id=m.id join public.role_permissions rp on rp.role_id=mr.role_id join public.permissions p on p.id=rp.permission_id where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE' and p.key='work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
  if p_assigned_actor_id is not null then
    if not exists (select 1 from public.memberships m join public.actors a on a.id=m.actor_id where m.organization_id=p_organization_id and m.actor_id=p_assigned_actor_id and m.status='ACTIVE' and a.status='ACTIVE') then raise exception 'ASSIGNED_ACTOR_NOT_ACTIVE_MEMBER'; end if;
    if not exists (select 1 from public.memberships m join public.membership_roles mr on mr.membership_id=m.id join public.role_permissions rp on rp.role_id=mr.role_id join public.permissions p on p.id=rp.permission_id where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE' and p.key='work.assign') then raise exception 'WORK_ASSIGN_PERMISSION_REQUIRED'; end if;
  end if;
  perform pg_catalog.set_config('app.actor_id',p_actor_id::text,true);
  insert into public.work_items (organization_id,situation_id,work_type,status,priority,title,description,customer_id,site_id,asset_id,assigned_actor_id,assigned_at,due_at,created_by_actor_id,correlation_id,idempotency_key)
  values (p_organization_id,null,p_work_type,case when p_assigned_actor_id is null then 'OPEN' else 'ASSIGNED' end,p_priority,pg_catalog.btrim(p_title),nullif(pg_catalog.btrim(coalesce(p_description,'')),''),p_customer_id,p_site_id,p_asset_id,p_assigned_actor_id,case when p_assigned_actor_id is null then null else pg_catalog.now() end,p_due_at,p_actor_id,p_correlation_id,p_idempotency_key)
  on conflict (organization_id,idempotency_key) where idempotency_key is not null do nothing returning * into v_item;
  if v_item.id is null and p_idempotency_key is not null then
    select * into v_item from public.work_items w where w.organization_id=p_organization_id and w.idempotency_key=p_idempotency_key and w.created_by_actor_id=p_actor_id;
    if v_item.id is null then raise exception 'IDEMPOTENCY_KEY_ALREADY_USED'; end if;
  elsif v_item.id is null then raise exception 'WORK_ITEM_CREATE_FAILED'; end if;
  return next v_item;
end;
$function$;

revoke execute on function public.create_independent_work_item(uuid,uuid,text,text,text,text,uuid,uuid,uuid,uuid,timestamptz,text,text) from public,anon,authenticated;
grant execute on function public.create_independent_work_item(uuid,uuid,text,text,text,text,uuid,uuid,uuid,uuid,timestamptz,text,text) to service_role;
