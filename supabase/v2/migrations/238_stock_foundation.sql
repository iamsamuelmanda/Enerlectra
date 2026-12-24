-- 238: Stock. Saleable products, where they are, and every movement.
--
-- Installers, distributors and PAYGo operators hold panels, batteries,
-- inverters and solar home systems in warehouses, shops and vehicles before
-- they become installed equipment. Stock stays distinct from installed assets:
-- - stock_products: what you sell or install (SKU, unit, reorder level, prices,
--   whether each unit has a serial number);
-- - stock_locations: warehouse, shop, vehicle or site store;
-- - stock_levels: quantity on hand per product and location, never negative;
-- - stock_units: one row per serial-numbered unit and where it is now;
-- - stock_movements: the ledger. Every change is a movement with a type,
--   quantity, locations, serials, reference and the person who recorded it.
-- record_stock_movement is the only way to change levels or units. Issuing
-- serial-numbered units to a site registers each one as installed equipment,
-- so a unit can be traced from delivery to the customer's site.

insert into public.permissions (key, description) values
  ('stock.read', 'See products, stock levels, serial numbers and stock movements.'),
  ('stock.write', 'Add products and locations and record stock movements.')
on conflict (key) do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id from public.roles r join public.permissions p on p.key in ('stock.read','stock.write')
where r.key in ('OWNER','OPERATOR') on conflict do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id from public.roles r join public.permissions p on p.key = 'stock.read'
where r.key in ('TECHNICIAN','FINANCE','VIEWER') on conflict do nothing;

create table public.stock_products (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  sku text not null check (length(btrim(sku)) between 1 and 64),
  name text not null check (length(btrim(name)) between 1 and 200),
  category text check (category is null or length(btrim(category)) between 1 and 80),
  unit text not null default 'each' check (length(btrim(unit)) between 1 and 20),
  tracks_serials boolean not null default false,
  reorder_level numeric(14,3) not null default 0 check (reorder_level >= 0),
  unit_cost numeric(14,2) check (unit_cost is null or unit_cost >= 0),
  sale_price numeric(14,2) check (sale_price is null or sale_price >= 0),
  currency text not null default 'ZMW' check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','ARCHIVED')),
  created_by_actor_id uuid references public.actors(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index stock_products_org_sku_uq on public.stock_products (organization_id, lower(btrim(sku)));
create index stock_products_org_name_idx on public.stock_products (organization_id, lower(name));
create index stock_products_actor_fk_idx on public.stock_products (created_by_actor_id);

create table public.stock_locations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  location_type text not null default 'WAREHOUSE' check (location_type in ('WAREHOUSE','SHOP','VEHICLE','SITE_STORE','OTHER')),
  site_id uuid,
  status text not null default 'ACTIVE' check (status in ('ACTIVE','ARCHIVED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, site_id) references public.sites(organization_id, id)
);
create unique index stock_locations_org_name_uq on public.stock_locations (organization_id, lower(btrim(name)));

create table public.stock_levels (
  organization_id uuid not null,
  product_id uuid not null,
  location_id uuid not null,
  quantity numeric(14,3) not null default 0 check (quantity >= 0),
  updated_at timestamptz not null default now(),
  primary key (organization_id, product_id, location_id),
  foreign key (organization_id, product_id) references public.stock_products(organization_id, id) on delete cascade,
  foreign key (organization_id, location_id) references public.stock_locations(organization_id, id) on delete cascade
);
create index stock_levels_location_idx on public.stock_levels (organization_id, location_id);

create table public.stock_movements (
  id uuid primary key,
  organization_id uuid not null,
  product_id uuid not null,
  movement_type text not null check (movement_type in ('RECEIVE','TRANSFER','ISSUE','RETURN','ADJUST_IN','ADJUST_OUT','WRITE_OFF')),
  quantity numeric(14,3) not null check (quantity > 0),
  from_location_id uuid,
  to_location_id uuid,
  serial_numbers text[] not null default '{}',
  unit_condition text check (unit_condition is null or unit_condition in ('GOOD','FAULTY')),
  reference_type text check (reference_type is null or reference_type in ('WORK_ITEM','FIELD_VISIT','INSTALLATION','SUPPORT_CASE','WARRANTY_CLAIM','SUPPLIER','CUSTOMER','OTHER')),
  reference_id uuid,
  reference_text text check (reference_text is null or length(reference_text) <= 200),
  customer_id uuid,
  site_id uuid,
  note text check (note is null or length(note) <= 2000),
  request_payload jsonb not null check (jsonb_typeof(request_payload) = 'object'),
  recorded_by_actor_id uuid not null references public.actors(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, product_id) references public.stock_products(organization_id, id) on delete restrict,
  foreign key (organization_id, from_location_id) references public.stock_locations(organization_id, id) on delete restrict,
  foreign key (organization_id, to_location_id) references public.stock_locations(organization_id, id) on delete restrict,
  foreign key (organization_id, customer_id) references public.customers(organization_id, id),
  foreign key (organization_id, site_id) references public.sites(organization_id, id)
);
create index stock_movements_product_idx on public.stock_movements (organization_id, product_id, created_at desc);
create index stock_movements_reference_idx on public.stock_movements (organization_id, reference_type, reference_id) where reference_id is not null;
create index stock_movements_actor_fk_idx on public.stock_movements (recorded_by_actor_id);
create index stock_movements_from_idx on public.stock_movements (organization_id, from_location_id) where from_location_id is not null;
create index stock_movements_to_idx on public.stock_movements (organization_id, to_location_id) where to_location_id is not null;

create table public.stock_units (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  product_id uuid not null,
  serial_number text not null check (length(btrim(serial_number)) between 1 and 120),
  status text not null check (status in ('IN_STOCK','ISSUED','INSTALLED','FAULTY','WRITTEN_OFF')),
  location_id uuid,
  asset_id uuid,
  last_movement_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, product_id) references public.stock_products(organization_id, id) on delete restrict,
  foreign key (organization_id, location_id) references public.stock_locations(organization_id, id) on delete restrict,
  foreign key (organization_id, asset_id) references public.assets(organization_id, id) on delete set null (asset_id),
  foreign key (organization_id, last_movement_id) references public.stock_movements(organization_id, id),
  check ((status in ('IN_STOCK','FAULTY')) = (location_id is not null))
);
create unique index stock_units_serial_uq on public.stock_units (organization_id, product_id, upper(btrim(serial_number)));
create index stock_units_serial_lookup_idx on public.stock_units (organization_id, upper(btrim(serial_number)));
create index stock_units_location_idx on public.stock_units (organization_id, location_id) where location_id is not null;
create index stock_units_asset_idx on public.stock_units (organization_id, asset_id) where asset_id is not null;
create index stock_units_movement_idx on public.stock_units (organization_id, last_movement_id);

do $grants$
declare t text;
begin
  foreach t in array array['stock_products','stock_locations','stock_levels','stock_movements','stock_units'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
  end loop;
end $grants$;
grant select, insert, update on public.stock_products, public.stock_locations to service_role;
grant select on public.stock_levels, public.stock_movements, public.stock_units to service_role;

create or replace function private.stock_actor_can(p_organization_id uuid, p_actor_id uuid, p_permission text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.memberships m
    join public.actors a on a.id = m.actor_id and a.status = 'ACTIVE'
    join public.organizations o on o.id = m.organization_id and o.status = 'ACTIVE'
    join public.membership_roles mr on mr.membership_id = m.id
    join public.role_permissions rp on rp.role_id = mr.role_id
    join public.permissions p on p.id = rp.permission_id and p.key = p_permission
    where m.organization_id = p_organization_id and m.actor_id = p_actor_id and m.status = 'ACTIVE');
$$;
revoke all on function private.stock_actor_can(uuid, uuid, text) from public, anon, authenticated;

create or replace function private.adjust_stock_level(p_organization_id uuid, p_product_id uuid, p_location_id uuid, p_change numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare v_quantity numeric;
begin
  insert into public.stock_levels (organization_id, product_id, location_id, quantity)
  values (p_organization_id, p_product_id, p_location_id, 0)
  on conflict (organization_id, product_id, location_id) do nothing;
  select quantity into v_quantity from public.stock_levels
  where organization_id = p_organization_id and product_id = p_product_id and location_id = p_location_id for update;
  if v_quantity + p_change < 0 then raise exception 'STOCK_NOT_ENOUGH'; end if;
  update public.stock_levels set quantity = v_quantity + p_change, updated_at = pg_catalog.now()
  where organization_id = p_organization_id and product_id = p_product_id and location_id = p_location_id;
end;
$$;
revoke all on function private.adjust_stock_level(uuid, uuid, uuid, numeric) from public, anon, authenticated;

create or replace function public.record_stock_movement(
  p_organization_id uuid, p_actor_id uuid, p_movement_id uuid, p_payload jsonb
) returns public.stock_movements
language plpgsql security definer set search_path = '' set row_security = off as $$
declare
  movement public.stock_movements%rowtype;
  product public.stock_products%rowtype;
  kind text; qty numeric; from_loc uuid; to_loc uuid; serials text[]; condition text;
  ref_type text; ref_id uuid; ref_text text; note text; install_site uuid; site_customer uuid;
  serial text; unit public.stock_units%rowtype; new_asset uuid; normalized jsonb;
begin
  if p_organization_id is null or p_actor_id is null or p_movement_id is null or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'STOCK_MOVEMENT_INVALID';
  end if;
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'stock.write') then raise exception 'STOCK_AUTHORITY_REQUIRED'; end if;
  perform 1 from public.organization_capabilities where organization_id = p_organization_id and capability_key = 'STOCK' for share;
  if not exists (select 1 from public.organization_capabilities where organization_id = p_organization_id and capability_key = 'STOCK' and status = 'ENABLED') then
    raise exception 'STOCK_CAPABILITY_REQUIRED';
  end if;
  if exists (select 1 from jsonb_object_keys(p_payload) k where k not in
      ('productId','movementType','quantity','fromLocationId','toLocationId','serialNumbers','condition','referenceType','referenceId','referenceText','note','installAtSiteId')) then
    raise exception 'STOCK_MOVEMENT_INVALID';
  end if;
  begin
    kind := p_payload->>'movementType';
    qty := (p_payload->>'quantity')::numeric;
    from_loc := nullif(p_payload->>'fromLocationId', '')::uuid;
    to_loc := nullif(p_payload->>'toLocationId', '')::uuid;
    ref_id := nullif(p_payload->>'referenceId', '')::uuid;
    install_site := nullif(p_payload->>'installAtSiteId', '')::uuid;
    select coalesce(array_agg(distinct btrim(value) order by btrim(value)), '{}') into serials
      from jsonb_array_elements_text(coalesce(p_payload->'serialNumbers', '[]'::jsonb)) where btrim(value) <> '';
  exception when others then raise exception 'STOCK_MOVEMENT_INVALID';
  end;
  condition := coalesce(nullif(p_payload->>'condition', ''), case when kind = 'RETURN' then 'GOOD' end);
  ref_type := nullif(p_payload->>'referenceType', '');
  ref_text := nullif(btrim(coalesce(p_payload->>'referenceText', '')), '');
  note := nullif(btrim(coalesce(p_payload->>'note', '')), '');
  if kind is null or kind not in ('RECEIVE','TRANSFER','ISSUE','RETURN','ADJUST_IN','ADJUST_OUT','WRITE_OFF') then raise exception 'STOCK_MOVEMENT_TYPE_INVALID'; end if;
  if qty is null or qty <= 0 or qty > 1000000 or qty <> round(qty, 3) then raise exception 'STOCK_QUANTITY_INVALID'; end if;
  if condition is not null and (kind <> 'RETURN' or condition not in ('GOOD','FAULTY')) then raise exception 'STOCK_MOVEMENT_INVALID'; end if;
  if (ref_type is null) <> (ref_id is null and ref_text is null) then raise exception 'STOCK_REFERENCE_INVALID'; end if;
  if ref_type is not null and ref_type not in ('WORK_ITEM','FIELD_VISIT','INSTALLATION','SUPPORT_CASE','WARRANTY_CLAIM','SUPPLIER','CUSTOMER','OTHER') then raise exception 'STOCK_REFERENCE_INVALID'; end if;
  if (ref_text is not null and length(ref_text) > 200) or (note is not null and length(note) > 2000) then raise exception 'STOCK_MOVEMENT_INVALID'; end if;
  if install_site is not null and kind <> 'ISSUE' then raise exception 'STOCK_MOVEMENT_INVALID'; end if;

  -- Which locations each movement uses.
  if kind in ('RECEIVE','RETURN','ADJUST_IN') and (to_loc is null or from_loc is not null) then raise exception 'STOCK_LOCATION_REQUIRED'; end if;
  if kind in ('ISSUE','ADJUST_OUT','WRITE_OFF') and (from_loc is null or to_loc is not null) then raise exception 'STOCK_LOCATION_REQUIRED'; end if;
  if kind = 'TRANSFER' and (from_loc is null or to_loc is null or from_loc = to_loc) then raise exception 'STOCK_LOCATION_REQUIRED'; end if;
  if kind in ('ADJUST_IN','ADJUST_OUT','WRITE_OFF') and note is null then raise exception 'STOCK_REASON_REQUIRED'; end if;
  if kind = 'ISSUE' and ref_type is null and install_site is null then raise exception 'STOCK_REFERENCE_REQUIRED'; end if;

  normalized := jsonb_strip_nulls(jsonb_build_object('productId', p_payload->>'productId', 'movementType', kind, 'quantity', qty,
    'fromLocationId', from_loc, 'toLocationId', to_loc, 'serialNumbers', to_jsonb(serials), 'condition', condition,
    'referenceType', ref_type, 'referenceId', ref_id, 'referenceText', ref_text, 'note', note, 'installAtSiteId', install_site));

  select * into movement from public.stock_movements where organization_id = p_organization_id and id = p_movement_id;
  if found then
    if movement.request_payload <> normalized then raise exception 'STOCK_REQUEST_CONFLICT'; end if;
    return movement;
  end if;

  begin
    select * into product from public.stock_products
    where organization_id = p_organization_id and id = (p_payload->>'productId')::uuid for update;
  exception when invalid_text_representation then raise exception 'STOCK_PRODUCT_NOT_FOUND';
  end;
  if not found then raise exception 'STOCK_PRODUCT_NOT_FOUND'; end if;
  if product.status <> 'ACTIVE' and kind in ('RECEIVE','ADJUST_IN') then raise exception 'STOCK_PRODUCT_ARCHIVED'; end if;
  if exists (select 1 from public.stock_locations l where l.organization_id = p_organization_id
      and l.id in (from_loc, to_loc) and l.status <> 'ACTIVE')
    or (from_loc is not null and not exists (select 1 from public.stock_locations where organization_id = p_organization_id and id = from_loc))
    or (to_loc is not null and not exists (select 1 from public.stock_locations where organization_id = p_organization_id and id = to_loc)) then
    raise exception 'STOCK_LOCATION_INVALID';
  end if;

  if product.tracks_serials then
    if qty <> cardinality(serials) then raise exception 'STOCK_SERIALS_REQUIRED'; end if;
  elsif cardinality(serials) > 0 or install_site is not null then
    raise exception 'STOCK_SERIALS_NOT_TRACKED';
  end if;

  if install_site is not null then
    select customer_id into site_customer from public.sites where organization_id = p_organization_id and id = install_site and status = 'ACTIVE';
    if not found then raise exception 'STOCK_SITE_INVALID'; end if;
  end if;
  if ref_id is not null and ref_type in ('WORK_ITEM','FIELD_VISIT','INSTALLATION','SUPPORT_CASE','WARRANTY_CLAIM','CUSTOMER') and not exists (
    select 1 from (
      select id from public.work_items where organization_id = p_organization_id and ref_type = 'WORK_ITEM'
      union all select id from public.field_service_orders where organization_id = p_organization_id and ref_type = 'FIELD_VISIT'
      union all select id from public.installation_orders where organization_id = p_organization_id and ref_type = 'INSTALLATION'
      union all select id from public.customer_support_cases where organization_id = p_organization_id and ref_type = 'SUPPORT_CASE'
      union all select id from public.warranty_claims where organization_id = p_organization_id and ref_type = 'WARRANTY_CLAIM'
      union all select id from public.customers where organization_id = p_organization_id and ref_type = 'CUSTOMER'
    ) r where r.id = ref_id) then
    raise exception 'STOCK_REFERENCE_INVALID';
  end if;

  insert into public.stock_movements (id, organization_id, product_id, movement_type, quantity, from_location_id, to_location_id,
    serial_numbers, unit_condition, reference_type, reference_id, reference_text, customer_id, site_id, note, request_payload, recorded_by_actor_id)
  values (p_movement_id, p_organization_id, product.id, kind, qty, from_loc, to_loc, serials, condition, ref_type, ref_id, ref_text,
    case when ref_type = 'CUSTOMER' then ref_id else site_customer end, install_site, note, normalized, p_actor_id)
  returning * into movement;

  -- Quantities: what leaves a location and what arrives. A faulty return is kept apart from usable stock.
  if from_loc is not null then perform private.adjust_stock_level(p_organization_id, product.id, from_loc, -qty); end if;
  if to_loc is not null and coalesce(condition, 'GOOD') = 'GOOD' then perform private.adjust_stock_level(p_organization_id, product.id, to_loc, qty); end if;

  -- Serial-numbered units follow the same movement.
  foreach serial in array serials loop
    select * into unit from public.stock_units
    where organization_id = p_organization_id and product_id = product.id and upper(serial_number) = upper(serial) for update;
    if kind in ('RECEIVE','ADJUST_IN') then
      if found and unit.status not in ('WRITTEN_OFF') then raise exception 'STOCK_SERIAL_ALREADY_HELD'; end if;
      if found then
        update public.stock_units set status = 'IN_STOCK', location_id = to_loc, asset_id = null, last_movement_id = movement.id, updated_at = pg_catalog.now() where id = unit.id;
      else
        insert into public.stock_units (organization_id, product_id, serial_number, status, location_id, last_movement_id)
        values (p_organization_id, product.id, serial, 'IN_STOCK', to_loc, movement.id);
      end if;
    elsif kind = 'RETURN' then
      if not found or unit.status not in ('ISSUED','INSTALLED') then raise exception 'STOCK_SERIAL_NOT_OUT'; end if;
      update public.stock_units set status = case when condition = 'FAULTY' then 'FAULTY' else 'IN_STOCK' end, location_id = to_loc,
        last_movement_id = movement.id, updated_at = pg_catalog.now() where id = unit.id;
      if unit.asset_id is not null then
        update public.assets set status = case when condition = 'FAULTY' then 'FAULTED' else 'INACTIVE' end, updated_at = pg_catalog.now(),
          metadata = metadata || jsonb_build_object('removedByStockMovement', movement.id)
        where organization_id = p_organization_id and id = unit.asset_id and status = 'ACTIVE';
      end if;
    else
      if not found or unit.status <> 'IN_STOCK' or unit.location_id <> from_loc then raise exception 'STOCK_SERIAL_NOT_AT_LOCATION'; end if;
      if kind = 'TRANSFER' then
        update public.stock_units set location_id = to_loc, last_movement_id = movement.id, updated_at = pg_catalog.now() where id = unit.id;
      elsif kind = 'ISSUE' and install_site is not null then
        insert into public.assets (organization_id, site_id, customer_id, asset_type, model, serial_number, status, installed_at, metadata)
        values (p_organization_id, install_site, site_customer, coalesce(product.category, product.name), product.name, unit.serial_number, 'ACTIVE', pg_catalog.now(),
          jsonb_build_object('source', 'stock', 'stockProductId', product.id, 'stockUnitId', unit.id, 'stockMovementId', movement.id))
        returning id into new_asset;
        update public.stock_units set status = 'INSTALLED', location_id = null, asset_id = new_asset, last_movement_id = movement.id, updated_at = pg_catalog.now() where id = unit.id;
      elsif kind = 'ISSUE' then
        update public.stock_units set status = 'ISSUED', location_id = null, last_movement_id = movement.id, updated_at = pg_catalog.now() where id = unit.id;
      else
        update public.stock_units set status = 'WRITTEN_OFF', location_id = null, last_movement_id = movement.id, updated_at = pg_catalog.now() where id = unit.id;
      end if;
    end if;
  end loop;
  return movement;
exception when unique_violation then
  if sqlerrm like '%assets_org_serial_idx%' then raise exception 'STOCK_SERIAL_ALREADY_INSTALLED'; end if;
  raise;
end;
$$;
revoke all on function public.record_stock_movement(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_stock_movement(uuid, uuid, uuid, jsonb) to service_role;
