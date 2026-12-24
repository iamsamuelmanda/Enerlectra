-- 242: Buying, counting and after-sales, kept as separate jobs.
--
-- Procurement (purchasing.*): purchase orders to a supplier. Ordering is a
--   buying decision; receiving against an order is a storekeeper's job
--   (stock.write), so the person who orders is not automatically the person
--   who receives.
-- Stock-taking: a count is started for one location, counted blind (the
--   counter is not shown the system quantity), submitted, then approved by
--   someone other than the counter. A one-person business can allow
--   self-approval with the existing small-team sign-off policy
--   (area "stock_count"). Approval records the differences as corrections.
-- After-sales:
--   - delivering an invoice takes the goods out of stock;
--   - a credit note for returned or cancelled goods reduces what the customer
--     owes, records any refund due, and can put the goods back into stock
--     (good or faulty);
--   - faulty stock is kept apart and is later repaired, returned to the
--     supplier or scrapped;
--   - a warranty swap returns the faulty unit and installs a replacement at
--     the same site in one step.

-- Shared numbering and vocabulary.
alter table public.sales_document_counters drop constraint sales_document_counters_document_kind_check;
alter table public.sales_document_counters add constraint sales_document_counters_document_kind_check
  check (document_kind in ('QUOTE','INVOICE','PURCHASE_ORDER','STOCK_COUNT','CREDIT_NOTE'));
create or replace function private.next_sales_number(p_organization_id uuid, p_kind text)
returns text language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  insert into public.sales_document_counters (organization_id, document_kind, last_number) values (p_organization_id, p_kind, 1)
  on conflict (organization_id, document_kind) do update set last_number = public.sales_document_counters.last_number + 1
  returning last_number into n;
  return case p_kind when 'QUOTE' then 'Q-' when 'INVOICE' then 'INV-' when 'PURCHASE_ORDER' then 'PO-' when 'STOCK_COUNT' then 'SC-' else 'CN-' end
    || lpad(n::text, 4, '0');
end;
$$;

create or replace function private.derived_uuid(p_seed uuid, p_label text)
returns uuid language sql immutable set search_path = '' as $$
  select pg_catalog.md5(p_seed::text || ':' || p_label)::uuid;
$$;

alter table public.stock_movements drop constraint stock_movements_movement_type_check;
alter table public.stock_movements add constraint stock_movements_movement_type_check
  check (movement_type in ('RECEIVE','TRANSFER','ISSUE','RETURN','ADJUST_IN','ADJUST_OUT','WRITE_OFF','REPAIR','SUPPLIER_RETURN','SCRAP'));
alter table public.stock_movements drop constraint stock_movements_reference_type_check;
alter table public.stock_movements add constraint stock_movements_reference_type_check
  check (reference_type is null or reference_type in ('WORK_ITEM','FIELD_VISIT','INSTALLATION','SUPPORT_CASE','WARRANTY_CLAIM','SUPPLIER','CUSTOMER','OTHER',
    'PURCHASE_ORDER','STOCK_COUNT','INVOICE','CREDIT_NOTE'));
alter table public.stock_units drop constraint stock_units_status_check;
alter table public.stock_units add constraint stock_units_status_check
  check (status in ('IN_STOCK','ISSUED','INSTALLED','FAULTY','WRITTEN_OFF','RETURNED_TO_SUPPLIER'));
alter table public.stock_levels add column faulty_quantity numeric(14,3) not null default 0 check (faulty_quantity >= 0);

-- Faulty returns are counted per location, apart from usable stock.
create or replace function private.count_faulty_return()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.movement_type = 'RETURN' and new.unit_condition = 'FAULTY' then
    insert into public.stock_levels (organization_id, product_id, location_id, quantity, faulty_quantity)
    values (new.organization_id, new.product_id, new.to_location_id, 0, new.quantity)
    on conflict (organization_id, product_id, location_id) do update
      set faulty_quantity = public.stock_levels.faulty_quantity + excluded.faulty_quantity, updated_at = pg_catalog.now();
  end if;
  return new;
end;
$$;
create trigger stock_movements_count_faulty_return after insert on public.stock_movements
for each row execute function private.count_faulty_return();

-- Internal steps reuse record_stock_movement (with a neutral reference) and then
-- name the business document the movement belongs to.
create or replace function private.tag_stock_movement(p_organization_id uuid, p_movement_id uuid, p_type text, p_id uuid)
returns void language sql security definer set search_path = '' as $$
  update public.stock_movements set reference_type = p_type, reference_id = p_id
  where organization_id = p_organization_id and id = p_movement_id;
$$;

insert into public.permissions (key, description) values
  ('purchasing.read', 'See suppliers'' purchase orders.'),
  ('purchasing.write', 'Create, order and cancel purchase orders.')
on conflict (key) do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id from public.roles r join public.permissions p on p.key in ('purchasing.read','purchasing.write')
where r.key in ('OWNER','OPERATOR','FINANCE') on conflict do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id from public.roles r join public.permissions p on p.key = 'purchasing.read'
where r.key in ('TECHNICIAN','VIEWER') on conflict do nothing;

-- PROCUREMENT -----------------------------------------------------------------
create table public.purchase_orders (
  id uuid primary key,
  organization_id uuid not null,
  po_number text not null,
  supplier_party_id uuid not null,
  status text not null default 'DRAFT' check (status in ('DRAFT','ORDERED','PARTLY_RECEIVED','RECEIVED','CLOSED','CANCELLED')),
  expected_on date,
  currency text not null default 'ZMW' check (currency ~ '^[A-Z]{3}$'),
  notes text check (notes is null or length(notes) <= 2000),
  total numeric(14,2) not null default 0,
  ordered_at timestamptz,
  ordered_by_actor_id uuid references public.actors(id),
  closed_reason text check (closed_reason is null or length(btrim(closed_reason)) between 3 and 1000),
  created_by_actor_id uuid not null references public.actors(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, po_number),
  foreign key (organization_id, supplier_party_id) references public.parties(organization_id, id)
);
create index purchase_orders_status_idx on public.purchase_orders (organization_id, status, updated_at desc);
create index purchase_orders_supplier_idx on public.purchase_orders (organization_id, supplier_party_id);
create index purchase_orders_actor_idx on public.purchase_orders (created_by_actor_id);
create index purchase_orders_ordered_by_idx on public.purchase_orders (ordered_by_actor_id) where ordered_by_actor_id is not null;

create table public.purchase_order_lines (
  organization_id uuid not null,
  purchase_order_id uuid not null,
  line_number integer not null check (line_number between 1 and 200),
  product_id uuid not null,
  quantity_ordered numeric(14,3) not null check (quantity_ordered > 0),
  quantity_received numeric(14,3) not null default 0 check (quantity_received >= 0),
  unit_cost numeric(14,2) not null check (unit_cost >= 0),
  primary key (organization_id, purchase_order_id, line_number),
  foreign key (organization_id, purchase_order_id) references public.purchase_orders(organization_id, id) on delete cascade,
  foreign key (organization_id, product_id) references public.stock_products(organization_id, id),
  check (quantity_received <= quantity_ordered)
);
create index purchase_order_lines_product_idx on public.purchase_order_lines (organization_id, product_id);

create table public.purchase_receipts (
  id uuid primary key,
  organization_id uuid not null,
  purchase_order_id uuid not null,
  location_id uuid not null,
  supplier_reference text check (supplier_reference is null or length(supplier_reference) <= 200),
  request_payload jsonb not null,
  received_by_actor_id uuid not null references public.actors(id),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, purchase_order_id) references public.purchase_orders(organization_id, id),
  foreign key (organization_id, location_id) references public.stock_locations(organization_id, id)
);
create index purchase_receipts_order_idx on public.purchase_receipts (organization_id, purchase_order_id);
create index purchase_receipts_actor_idx on public.purchase_receipts (received_by_actor_id);
create index purchase_receipts_location_idx on public.purchase_receipts (organization_id, location_id);

create or replace function public.save_purchase_order(p_organization_id uuid, p_actor_id uuid, p_order_id uuid, p_payload jsonb)
returns public.purchase_orders language plpgsql security definer set search_path = '' set row_security = off as $$
declare po public.purchase_orders%rowtype; supplier uuid; expected date; line jsonb; n integer := 0; qty numeric; cost numeric; product uuid; v_total numeric := 0;
begin
  if p_organization_id is null or p_actor_id is null or p_order_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('supplierId','expectedOn','currency','notes','lines')) then
    raise exception 'PURCHASE_ORDER_INVALID';
  end if;
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'purchasing.write') then raise exception 'PURCHASING_AUTHORITY_REQUIRED'; end if;
  if not exists (select 1 from public.organization_capabilities where organization_id = p_organization_id and capability_key = 'STOCK' and status = 'ENABLED') then
    raise exception 'STOCK_CAPABILITY_REQUIRED';
  end if;
  begin
    supplier := (p_payload->>'supplierId')::uuid;
    expected := nullif(p_payload->>'expectedOn', '')::date;
  exception when others then raise exception 'PURCHASE_ORDER_INVALID';
  end;
  if supplier is null or not exists (select 1 from public.parties where organization_id = p_organization_id and id = supplier) then raise exception 'PURCHASE_SUPPLIER_INVALID'; end if;
  if jsonb_typeof(p_payload->'lines') is distinct from 'array' or jsonb_array_length(p_payload->'lines') not between 1 and 200 then raise exception 'PURCHASE_LINES_REQUIRED'; end if;
  select * into po from public.purchase_orders where organization_id = p_organization_id and id = p_order_id for update;
  if found and po.status <> 'DRAFT' then raise exception 'PURCHASE_ORDER_NOT_DRAFT'; end if;
  if not found then
    insert into public.purchase_orders (id, organization_id, po_number, supplier_party_id, created_by_actor_id)
    values (p_order_id, p_organization_id, private.next_sales_number(p_organization_id, 'PURCHASE_ORDER'), supplier, p_actor_id)
    returning * into po;
  end if;
  delete from public.purchase_order_lines where organization_id = p_organization_id and purchase_order_id = p_order_id;
  for line in select value from jsonb_array_elements(p_payload->'lines') loop
    n := n + 1;
    begin
      product := (line->>'productId')::uuid; qty := (line->>'quantity')::numeric; cost := coalesce((line->>'unitCost')::numeric, 0);
    exception when others then raise exception 'PURCHASE_LINE_INVALID';
    end;
    if product is null or not exists (select 1 from public.stock_products where organization_id = p_organization_id and id = product and status = 'ACTIVE')
      or qty is null or qty <= 0 or qty > 1000000 or qty <> round(qty, 3) or cost < 0 or cost <> round(cost, 2) then
      raise exception 'PURCHASE_LINE_INVALID';
    end if;
    insert into public.purchase_order_lines (organization_id, purchase_order_id, line_number, product_id, quantity_ordered, unit_cost)
    values (p_organization_id, p_order_id, n, product, qty, cost);
    v_total := v_total + round(qty * cost, 2);
  end loop;
  update public.purchase_orders set supplier_party_id = supplier, expected_on = expected, currency = coalesce(nullif(p_payload->>'currency', ''), 'ZMW'),
    notes = nullif(btrim(coalesce(p_payload->>'notes', '')), ''), total = v_total, updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_order_id returning * into po;
  return po;
end;
$$;

create or replace function public.set_purchase_order_status(p_organization_id uuid, p_actor_id uuid, p_order_id uuid, p_status text, p_reason text default null)
returns public.purchase_orders language plpgsql security definer set search_path = '' set row_security = off as $$
declare po public.purchase_orders%rowtype; received boolean;
begin
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'purchasing.write') then raise exception 'PURCHASING_AUTHORITY_REQUIRED'; end if;
  select * into po from public.purchase_orders where organization_id = p_organization_id and id = p_order_id for update;
  if not found then raise exception 'PURCHASE_ORDER_NOT_FOUND'; end if;
  if po.status = p_status then return po; end if;
  received := exists (select 1 from public.purchase_order_lines where organization_id = p_organization_id and purchase_order_id = p_order_id and quantity_received > 0);
  if not ((po.status = 'DRAFT' and p_status in ('ORDERED','CANCELLED'))
       or (po.status = 'ORDERED' and p_status in ('DRAFT','CANCELLED') and not received)
       or (po.status = 'PARTLY_RECEIVED' and p_status = 'CLOSED')) then
    raise exception 'PURCHASE_ORDER_STATUS_INVALID';
  end if;
  if p_status in ('CANCELLED','CLOSED') and (p_reason is null or length(btrim(p_reason)) not between 3 and 1000) then raise exception 'PURCHASE_REASON_REQUIRED'; end if;
  update public.purchase_orders set status = p_status,
    ordered_at = case when p_status = 'ORDERED' then pg_catalog.now() when p_status = 'DRAFT' then null else ordered_at end,
    ordered_by_actor_id = case when p_status = 'ORDERED' then p_actor_id when p_status = 'DRAFT' then null else ordered_by_actor_id end,
    closed_reason = case when p_status in ('CANCELLED','CLOSED') then btrim(p_reason) else closed_reason end, updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_order_id returning * into po;
  return po;
end;
$$;

-- Receiving is the storekeeper's step: it needs stock.write, not purchasing.write.
create or replace function public.receive_purchase_order(p_organization_id uuid, p_actor_id uuid, p_receipt_id uuid, p_payload jsonb)
returns public.purchase_orders language plpgsql security definer set search_path = '' set row_security = off as $$
declare po public.purchase_orders%rowtype; receipt public.purchase_receipts%rowtype; po_line public.purchase_order_lines%rowtype;
  location uuid; line jsonb; qty numeric; line_no integer; movement uuid; supplier_ref text; outstanding numeric;
begin
  if p_organization_id is null or p_actor_id is null or p_receipt_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('purchaseOrderId','locationId','supplierReference','lines')) then
    raise exception 'PURCHASE_RECEIPT_INVALID';
  end if;
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'stock.write') then raise exception 'STOCK_AUTHORITY_REQUIRED'; end if;
  select * into receipt from public.purchase_receipts where organization_id = p_organization_id and id = p_receipt_id;
  if found then
    select * into po from public.purchase_orders where organization_id = p_organization_id and id = receipt.purchase_order_id;
    return po;
  end if;
  begin
    location := (p_payload->>'locationId')::uuid;
    select * into po from public.purchase_orders where organization_id = p_organization_id and id = (p_payload->>'purchaseOrderId')::uuid for update;
  exception when others then raise exception 'PURCHASE_RECEIPT_INVALID';
  end;
  if po.id is null then raise exception 'PURCHASE_ORDER_NOT_FOUND'; end if;
  if po.status not in ('ORDERED','PARTLY_RECEIVED') then raise exception 'PURCHASE_ORDER_NOT_ORDERED'; end if;
  if jsonb_typeof(p_payload->'lines') is distinct from 'array' or jsonb_array_length(p_payload->'lines') < 1 then raise exception 'PURCHASE_LINES_REQUIRED'; end if;
  supplier_ref := nullif(btrim(coalesce(p_payload->>'supplierReference', '')), '');
  insert into public.purchase_receipts (id, organization_id, purchase_order_id, location_id, supplier_reference, request_payload, received_by_actor_id)
  values (p_receipt_id, p_organization_id, po.id, location, supplier_ref, p_payload, p_actor_id);
  for line in select value from jsonb_array_elements(p_payload->'lines') loop
    begin line_no := (line->>'lineNumber')::integer; qty := (line->>'quantity')::numeric;
    exception when others then raise exception 'PURCHASE_LINE_INVALID';
    end;
    if qty is null or qty <= 0 then continue; end if;
    select * into po_line from public.purchase_order_lines where organization_id = p_organization_id and purchase_order_id = po.id and line_number = line_no for update;
    if not found then raise exception 'PURCHASE_LINE_INVALID'; end if;
    outstanding := po_line.quantity_ordered - po_line.quantity_received;
    if qty > outstanding then raise exception 'PURCHASE_OVER_RECEIPT'; end if;
    movement := private.derived_uuid(p_receipt_id, 'line-' || line_no);
    perform public.record_stock_movement(p_organization_id, p_actor_id, movement, jsonb_strip_nulls(jsonb_build_object(
      'productId', po_line.product_id, 'movementType', 'RECEIVE', 'quantity', qty, 'toLocationId', location,
      'serialNumbers', line->'serialNumbers', 'referenceType', 'OTHER', 'referenceText', po.po_number || coalesce(' / ' || supplier_ref, ''))));
    perform private.tag_stock_movement(p_organization_id, movement, 'PURCHASE_ORDER', po.id);
    update public.purchase_order_lines set quantity_received = quantity_received + qty
    where organization_id = p_organization_id and purchase_order_id = po.id and line_number = line_no;
    update public.stock_products set unit_cost = po_line.unit_cost, updated_at = pg_catalog.now()
    where organization_id = p_organization_id and id = po_line.product_id;
  end loop;
  update public.purchase_orders set status = case when exists (select 1 from public.purchase_order_lines
      where organization_id = p_organization_id and purchase_order_id = po.id and quantity_received < quantity_ordered) then 'PARTLY_RECEIVED' else 'RECEIVED' end,
    updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = po.id returning * into po;
  return po;
end;
$$;

-- STOCK-TAKING -----------------------------------------------------------------
create table public.stock_counts (
  id uuid primary key,
  organization_id uuid not null,
  count_number text not null,
  location_id uuid not null,
  status text not null default 'OPEN' check (status in ('OPEN','SUBMITTED','APPROVED','CANCELLED')),
  note text check (note is null or length(note) <= 1000),
  started_by_actor_id uuid not null references public.actors(id),
  submitted_by_actor_id uuid references public.actors(id),
  submitted_at timestamptz,
  approved_by_actor_id uuid references public.actors(id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, count_number),
  foreign key (organization_id, location_id) references public.stock_locations(organization_id, id)
);
create unique index stock_counts_one_open_per_location on public.stock_counts (organization_id, location_id) where status in ('OPEN','SUBMITTED');
create index stock_counts_started_by_idx on public.stock_counts (started_by_actor_id);
create index stock_counts_submitted_by_idx on public.stock_counts (submitted_by_actor_id) where submitted_by_actor_id is not null;
create index stock_counts_approved_by_idx on public.stock_counts (approved_by_actor_id) where approved_by_actor_id is not null;

create table public.stock_count_lines (
  organization_id uuid not null,
  stock_count_id uuid not null,
  product_id uuid not null,
  counted_quantity numeric(14,3) check (counted_quantity is null or counted_quantity >= 0),
  counted_serials text[],
  system_quantity numeric(14,3),
  variance numeric(14,3),
  counted_by_actor_id uuid references public.actors(id),
  counted_at timestamptz,
  primary key (organization_id, stock_count_id, product_id),
  foreign key (organization_id, stock_count_id) references public.stock_counts(organization_id, id) on delete cascade,
  foreign key (organization_id, product_id) references public.stock_products(organization_id, id)
);
create index stock_count_lines_product_idx on public.stock_count_lines (organization_id, product_id);
create index stock_count_lines_counted_by_idx on public.stock_count_lines (counted_by_actor_id) where counted_by_actor_id is not null;

create or replace function public.start_stock_count(p_organization_id uuid, p_actor_id uuid, p_count_id uuid, p_payload jsonb)
returns public.stock_counts language plpgsql security definer set search_path = '' set row_security = off as $$
declare sc public.stock_counts%rowtype; location uuid;
begin
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'stock.write') then raise exception 'STOCK_AUTHORITY_REQUIRED'; end if;
  select * into sc from public.stock_counts where organization_id = p_organization_id and id = p_count_id;
  if found then return sc; end if;
  begin location := (p_payload->>'locationId')::uuid; exception when others then raise exception 'STOCK_COUNT_INVALID'; end;
  if location is null or not exists (select 1 from public.stock_locations where organization_id = p_organization_id and id = location and status = 'ACTIVE') then
    raise exception 'STOCK_LOCATION_INVALID';
  end if;
  insert into public.stock_counts (id, organization_id, count_number, location_id, note, started_by_actor_id)
  values (p_count_id, p_organization_id, private.next_sales_number(p_organization_id, 'STOCK_COUNT'), location,
    nullif(btrim(coalesce(p_payload->>'note', '')), ''), p_actor_id)
  returning * into sc;
  -- Every product held at the location, plus every serial-tracked product with units there.
  insert into public.stock_count_lines (organization_id, stock_count_id, product_id)
  select distinct p_organization_id, p_count_id, product_id from (
    select product_id from public.stock_levels where organization_id = p_organization_id and location_id = location and quantity > 0
    union select product_id from public.stock_units where organization_id = p_organization_id and location_id = location and status = 'IN_STOCK') held;
  return sc;
exception when unique_violation then
  if sqlerrm like '%stock_counts_one_open_per_location%' then raise exception 'STOCK_COUNT_ALREADY_OPEN'; end if;
  raise;
end;
$$;

-- Counts are blind: what was counted is recorded without showing what the system expects.
create or replace function public.record_stock_count_line(p_organization_id uuid, p_actor_id uuid, p_count_id uuid, p_payload jsonb)
returns void language plpgsql security definer set search_path = '' set row_security = off as $$
declare sc public.stock_counts%rowtype; product public.stock_products%rowtype; qty numeric; serials text[];
begin
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'stock.write') then raise exception 'STOCK_AUTHORITY_REQUIRED'; end if;
  select * into sc from public.stock_counts where organization_id = p_organization_id and id = p_count_id for update;
  if not found then raise exception 'STOCK_COUNT_NOT_FOUND'; end if;
  if sc.status <> 'OPEN' then raise exception 'STOCK_COUNT_NOT_OPEN'; end if;
  begin
    select * into product from public.stock_products where organization_id = p_organization_id and id = (p_payload->>'productId')::uuid;
    select coalesce(array_agg(distinct btrim(value) order by btrim(value)), '{}') into serials
      from jsonb_array_elements_text(coalesce(p_payload->'serialNumbers', '[]'::jsonb)) where btrim(value) <> '';
    qty := case when product.tracks_serials then cardinality(serials) else (p_payload->>'countedQuantity')::numeric end;
  exception when others then raise exception 'STOCK_COUNT_INVALID';
  end;
  if product.id is null then raise exception 'STOCK_PRODUCT_NOT_FOUND'; end if;
  if qty is null or qty < 0 or qty > 1000000 or qty <> round(qty, 3) then raise exception 'STOCK_QUANTITY_INVALID'; end if;
  insert into public.stock_count_lines (organization_id, stock_count_id, product_id, counted_quantity, counted_serials, counted_by_actor_id, counted_at)
  values (p_organization_id, p_count_id, product.id, qty, case when product.tracks_serials then serials end, p_actor_id, pg_catalog.now())
  on conflict (organization_id, stock_count_id, product_id) do update
    set counted_quantity = excluded.counted_quantity, counted_serials = excluded.counted_serials,
        counted_by_actor_id = excluded.counted_by_actor_id, counted_at = excluded.counted_at;
end;
$$;

create or replace function public.submit_stock_count(p_organization_id uuid, p_actor_id uuid, p_count_id uuid)
returns public.stock_counts language plpgsql security definer set search_path = '' set row_security = off as $$
declare sc public.stock_counts%rowtype;
begin
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'stock.write') then raise exception 'STOCK_AUTHORITY_REQUIRED'; end if;
  select * into sc from public.stock_counts where organization_id = p_organization_id and id = p_count_id for update;
  if not found then raise exception 'STOCK_COUNT_NOT_FOUND'; end if;
  if sc.status = 'SUBMITTED' then return sc; end if;
  if sc.status <> 'OPEN' then raise exception 'STOCK_COUNT_NOT_OPEN'; end if;
  if exists (select 1 from public.stock_count_lines where organization_id = p_organization_id and stock_count_id = p_count_id and counted_quantity is null) then
    raise exception 'STOCK_COUNT_INCOMPLETE';
  end if;
  update public.stock_count_lines l set
    system_quantity = coalesce((select s.quantity from public.stock_levels s where s.organization_id = l.organization_id and s.product_id = l.product_id and s.location_id = sc.location_id), 0),
    variance = l.counted_quantity - coalesce((select s.quantity from public.stock_levels s where s.organization_id = l.organization_id and s.product_id = l.product_id and s.location_id = sc.location_id), 0)
  where l.organization_id = p_organization_id and l.stock_count_id = p_count_id;
  update public.stock_counts set status = 'SUBMITTED', submitted_by_actor_id = p_actor_id, submitted_at = pg_catalog.now(), updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_count_id returning * into sc;
  return sc;
end;
$$;

-- A second person approves; the differences become corrections with the count as the reason.
create or replace function public.approve_stock_count(p_organization_id uuid, p_actor_id uuid, p_count_id uuid)
returns public.stock_counts language plpgsql security definer set search_path = '' set row_security = off as $$
declare sc public.stock_counts%rowtype; line record; current_qty numeric; product public.stock_products%rowtype; missing text[]; extra text[]; movement uuid;
begin
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'stock.write') then raise exception 'STOCK_AUTHORITY_REQUIRED'; end if;
  select * into sc from public.stock_counts where organization_id = p_organization_id and id = p_count_id for update;
  if not found then raise exception 'STOCK_COUNT_NOT_FOUND'; end if;
  if sc.status = 'APPROVED' then return sc; end if;
  if sc.status <> 'SUBMITTED' then raise exception 'STOCK_COUNT_NOT_SUBMITTED'; end if;
  if sc.submitted_by_actor_id = p_actor_id and not public.organization_allows_self_signoff(p_organization_id, p_actor_id, 'stock_count') then
    raise exception 'STOCK_COUNT_SECOND_PERSON_REQUIRED';
  end if;
  for line in select * from public.stock_count_lines where organization_id = p_organization_id and stock_count_id = p_count_id order by product_id loop
    select coalesce(quantity, 0) into current_qty from public.stock_levels
    where organization_id = p_organization_id and product_id = line.product_id and location_id = sc.location_id;
    if coalesce(current_qty, 0) <> line.system_quantity then raise exception 'STOCK_COUNT_STALE'; end if;
    if line.variance = 0 then continue; end if;
    select * into product from public.stock_products where organization_id = p_organization_id and id = line.product_id;
    if product.tracks_serials then
      select coalesce(array_agg(u.serial_number), '{}') into missing from public.stock_units u
      where u.organization_id = p_organization_id and u.product_id = line.product_id and u.location_id = sc.location_id and u.status = 'IN_STOCK'
        and not upper(u.serial_number) = any (select upper(x) from unnest(coalesce(line.counted_serials, '{}')) x);
      select coalesce(array_agg(x), '{}') into extra from unnest(coalesce(line.counted_serials, '{}')) x
      where not exists (select 1 from public.stock_units u where u.organization_id = p_organization_id and u.product_id = line.product_id
        and u.location_id = sc.location_id and u.status = 'IN_STOCK' and upper(u.serial_number) = upper(x));
    end if;
    if line.variance < 0 or cardinality(coalesce(missing, '{}')) > 0 then
      movement := private.derived_uuid(p_count_id, 'out-' || line.product_id);
      perform public.record_stock_movement(p_organization_id, p_actor_id, movement, jsonb_strip_nulls(jsonb_build_object('productId', line.product_id,
        'movementType', 'ADJUST_OUT', 'quantity', case when product.tracks_serials then cardinality(missing) else -line.variance end, 'fromLocationId', sc.location_id,
        'serialNumbers', case when product.tracks_serials then to_jsonb(missing) end, 'note', 'Stock count ' || sc.count_number || ': fewer counted than recorded')));
      perform private.tag_stock_movement(p_organization_id, movement, 'STOCK_COUNT', sc.id);
    end if;
    if line.variance > 0 or cardinality(coalesce(extra, '{}')) > 0 then
      movement := private.derived_uuid(p_count_id, 'in-' || line.product_id);
      perform public.record_stock_movement(p_organization_id, p_actor_id, movement, jsonb_strip_nulls(jsonb_build_object('productId', line.product_id,
        'movementType', 'ADJUST_IN', 'quantity', case when product.tracks_serials then cardinality(extra) else line.variance end, 'toLocationId', sc.location_id,
        'serialNumbers', case when product.tracks_serials then to_jsonb(extra) end, 'note', 'Stock count ' || sc.count_number || ': more counted than recorded')));
      perform private.tag_stock_movement(p_organization_id, movement, 'STOCK_COUNT', sc.id);
    end if;
    missing := null; extra := null;
  end loop;
  update public.stock_counts set status = 'APPROVED', approved_by_actor_id = p_actor_id, approved_at = pg_catalog.now(), updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_count_id returning * into sc;
  return sc;
end;
$$;

create or replace function public.cancel_stock_count(p_organization_id uuid, p_actor_id uuid, p_count_id uuid)
returns public.stock_counts language plpgsql security definer set search_path = '' set row_security = off as $$
declare sc public.stock_counts%rowtype;
begin
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'stock.write') then raise exception 'STOCK_AUTHORITY_REQUIRED'; end if;
  update public.stock_counts set status = 'CANCELLED', updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_count_id and status in ('OPEN','SUBMITTED') returning * into sc;
  if not found then raise exception 'STOCK_COUNT_NOT_OPEN'; end if;
  return sc;
end;
$$;

-- FAULTY STOCK: repair, return to the supplier or scrap -------------------------------------
create or replace function public.record_faulty_stock_outcome(p_organization_id uuid, p_actor_id uuid, p_movement_id uuid, p_payload jsonb)
returns public.stock_movements language plpgsql security definer set search_path = '' set row_security = off as $$
declare movement public.stock_movements%rowtype; product public.stock_products%rowtype; location uuid; qty numeric; serials text[]; outcome text;
  kind text; note text; faulty numeric; unit public.stock_units%rowtype; serial text; supplier uuid; normalized jsonb;
begin
  if p_organization_id is null or p_actor_id is null or p_movement_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('productId','locationId','quantity','serialNumbers','outcome','supplierId','note')) then
    raise exception 'STOCK_MOVEMENT_INVALID';
  end if;
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'stock.write') then raise exception 'STOCK_AUTHORITY_REQUIRED'; end if;
  begin
    select * into product from public.stock_products where organization_id = p_organization_id and id = (p_payload->>'productId')::uuid for update;
    location := (p_payload->>'locationId')::uuid;
    supplier := nullif(p_payload->>'supplierId', '')::uuid;
    select coalesce(array_agg(distinct btrim(value) order by btrim(value)), '{}') into serials
      from jsonb_array_elements_text(coalesce(p_payload->'serialNumbers', '[]'::jsonb)) where btrim(value) <> '';
    qty := case when product.tracks_serials then cardinality(serials) else (p_payload->>'quantity')::numeric end;
  exception when others then raise exception 'STOCK_MOVEMENT_INVALID';
  end;
  outcome := p_payload->>'outcome';
  kind := case outcome when 'REPAIRED' then 'REPAIR' when 'RETURNED_TO_SUPPLIER' then 'SUPPLIER_RETURN' when 'SCRAPPED' then 'SCRAP' end;
  note := nullif(btrim(coalesce(p_payload->>'note', '')), '');
  if product.id is null then raise exception 'STOCK_PRODUCT_NOT_FOUND'; end if;
  if kind is null then raise exception 'STOCK_MOVEMENT_TYPE_INVALID'; end if;
  if qty is null or qty <= 0 or qty <> round(qty, 3) then raise exception 'STOCK_QUANTITY_INVALID'; end if;
  if kind = 'SCRAP' and note is null then raise exception 'STOCK_REASON_REQUIRED'; end if;
  if supplier is not null and not exists (select 1 from public.parties where organization_id = p_organization_id and id = supplier) then raise exception 'PURCHASE_SUPPLIER_INVALID'; end if;
  normalized := jsonb_strip_nulls(jsonb_build_object('productId', product.id, 'locationId', location, 'quantity', qty, 'serialNumbers', to_jsonb(serials),
    'outcome', outcome, 'supplierId', supplier, 'note', note));
  select * into movement from public.stock_movements where organization_id = p_organization_id and id = p_movement_id;
  if found then
    if movement.request_payload <> normalized then raise exception 'STOCK_REQUEST_CONFLICT'; end if;
    return movement;
  end if;
  select faulty_quantity into faulty from public.stock_levels
  where organization_id = p_organization_id and product_id = product.id and location_id = location for update;
  if coalesce(faulty, 0) < qty then raise exception 'STOCK_NOT_ENOUGH_FAULTY'; end if;
  insert into public.stock_movements (id, organization_id, product_id, movement_type, quantity, from_location_id, to_location_id, serial_numbers,
    reference_type, reference_id, note, request_payload, recorded_by_actor_id)
  values (p_movement_id, p_organization_id, product.id, kind, qty, location, case when kind = 'REPAIR' then location end, serials,
    case when supplier is not null then 'SUPPLIER' end, null, coalesce(note, case kind when 'REPAIR' then 'Repaired' else 'Returned to the supplier' end),
    normalized, p_actor_id)
  returning * into movement;
  update public.stock_levels set faulty_quantity = faulty_quantity - qty,
    quantity = quantity + case when kind = 'REPAIR' then qty else 0 end, updated_at = pg_catalog.now()
  where organization_id = p_organization_id and product_id = product.id and location_id = location;
  foreach serial in array serials loop
    select * into unit from public.stock_units where organization_id = p_organization_id and product_id = product.id and upper(serial_number) = upper(serial) for update;
    if not found or unit.status <> 'FAULTY' or unit.location_id <> location then raise exception 'STOCK_SERIAL_NOT_FAULTY_HERE'; end if;
    update public.stock_units set status = case kind when 'REPAIR' then 'IN_STOCK' when 'SUPPLIER_RETURN' then 'RETURNED_TO_SUPPLIER' else 'WRITTEN_OFF' end,
      location_id = case when kind = 'REPAIR' then location end, last_movement_id = movement.id, updated_at = pg_catalog.now()
    where id = unit.id;
  end loop;
  return movement;
end;
$$;

-- WARRANTY SWAP: take back the faulty unit and install a replacement at the same site ---------
create or replace function public.swap_stock_unit(p_organization_id uuid, p_actor_id uuid, p_swap_id uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' set row_security = off as $$
declare product public.stock_products%rowtype; faulty public.stock_units%rowtype; site uuid; from_loc uuid; return_loc uuid;
  claim uuid; support uuid; ref_type text; ref_id uuid; out_id uuid; in_id uuid; new_asset uuid;
begin
  if p_organization_id is null or p_actor_id is null or p_swap_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('productId','faultySerial','replacementSerial','fromLocationId','returnLocationId','warrantyClaimId','supportCaseId')) then
    raise exception 'STOCK_SWAP_INVALID';
  end if;
  begin
    select * into product from public.stock_products where organization_id = p_organization_id and id = (p_payload->>'productId')::uuid;
    from_loc := (p_payload->>'fromLocationId')::uuid; return_loc := (p_payload->>'returnLocationId')::uuid;
    claim := nullif(p_payload->>'warrantyClaimId', '')::uuid; support := nullif(p_payload->>'supportCaseId', '')::uuid;
  exception when others then raise exception 'STOCK_SWAP_INVALID';
  end;
  if product.id is null or not product.tracks_serials then raise exception 'STOCK_SWAP_INVALID'; end if;
  select * into faulty from public.stock_units where organization_id = p_organization_id and product_id = product.id
    and upper(serial_number) = upper(btrim(coalesce(p_payload->>'faultySerial', '')));
  out_id := private.derived_uuid(p_swap_id, 'faulty-return'); in_id := private.derived_uuid(p_swap_id, 'replacement');
  if exists (select 1 from public.stock_movements where organization_id = p_organization_id and id = in_id) then
    select asset_id into new_asset from public.stock_units where organization_id = p_organization_id and last_movement_id = in_id;
    return jsonb_build_object('returnMovementId', out_id, 'replacementMovementId', in_id, 'replacementAssetId', new_asset);
  end if;
  if faulty.id is null or faulty.status <> 'INSTALLED' or faulty.asset_id is null then raise exception 'STOCK_SWAP_FAULTY_NOT_INSTALLED'; end if;
  select site_id into site from public.assets where organization_id = p_organization_id and id = faulty.asset_id;
  if site is null then raise exception 'STOCK_SWAP_FAULTY_NOT_INSTALLED'; end if;
  ref_type := case when claim is not null then 'WARRANTY_CLAIM' when support is not null then 'SUPPORT_CASE' end;
  ref_id := coalesce(claim, support);
  perform public.record_stock_movement(p_organization_id, p_actor_id, out_id, jsonb_strip_nulls(jsonb_build_object('productId', product.id,
    'movementType', 'RETURN', 'quantity', 1, 'toLocationId', return_loc, 'serialNumbers', jsonb_build_array(faulty.serial_number), 'condition', 'FAULTY',
    'referenceType', coalesce(ref_type, 'OTHER'), 'referenceId', ref_id, 'referenceText', case when ref_type is null then 'Unit swap' end)));
  perform public.record_stock_movement(p_organization_id, p_actor_id, in_id, jsonb_strip_nulls(jsonb_build_object('productId', product.id,
    'movementType', 'ISSUE', 'quantity', 1, 'fromLocationId', from_loc, 'serialNumbers', jsonb_build_array(btrim(coalesce(p_payload->>'replacementSerial', ''))),
    'installAtSiteId', site, 'referenceType', coalesce(ref_type, 'OTHER'), 'referenceId', ref_id, 'referenceText', case when ref_type is null then 'Unit swap' end)));
  select asset_id into new_asset from public.stock_units where organization_id = p_organization_id and last_movement_id = in_id;
  update public.assets set metadata = metadata || jsonb_build_object('replacesAssetId', faulty.asset_id) where organization_id = p_organization_id and id = new_asset;
  update public.assets set metadata = metadata || jsonb_build_object('replacedByAssetId', new_asset) where organization_id = p_organization_id and id = faulty.asset_id;
  return jsonb_build_object('returnMovementId', out_id, 'replacementMovementId', in_id, 'replacementAssetId', new_asset);
end;
$$;

-- SALES AFTER THE INVOICE: delivery out of stock, then credit notes -------------------------
alter table public.sales_document_lines
  add column quantity_delivered numeric(14,3) not null default 0 check (quantity_delivered >= 0),
  add column quantity_credited numeric(14,3) not null default 0 check (quantity_credited >= 0),
  add column quantity_restocked numeric(14,3) not null default 0 check (quantity_restocked >= 0);

create table public.invoice_deliveries (
  id uuid primary key,
  organization_id uuid not null,
  invoice_id uuid not null,
  location_id uuid not null,
  request_payload jsonb not null,
  delivered_by_actor_id uuid not null references public.actors(id),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, invoice_id) references public.invoices(organization_id, id),
  foreign key (organization_id, location_id) references public.stock_locations(organization_id, id)
);
create index invoice_deliveries_invoice_idx on public.invoice_deliveries (organization_id, invoice_id);
create index invoice_deliveries_actor_idx on public.invoice_deliveries (delivered_by_actor_id);
create index invoice_deliveries_location_idx on public.invoice_deliveries (organization_id, location_id);

create or replace function public.deliver_invoice(p_organization_id uuid, p_actor_id uuid, p_delivery_id uuid, p_payload jsonb)
returns public.invoices language plpgsql security definer set search_path = '' set row_security = off as $$
declare invoice public.invoices%rowtype; delivery public.invoice_deliveries%rowtype; inv_line public.sales_document_lines%rowtype;
  location uuid; install_site uuid; line jsonb; line_no integer; qty numeric; movement uuid;
begin
  if p_organization_id is null or p_actor_id is null or p_delivery_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('invoiceId','locationId','installAtSiteId','lines')) then
    raise exception 'SALES_DELIVERY_INVALID';
  end if;
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'stock.write') then raise exception 'STOCK_AUTHORITY_REQUIRED'; end if;
  select * into delivery from public.invoice_deliveries where organization_id = p_organization_id and id = p_delivery_id;
  if found then select * into invoice from public.invoices where organization_id = p_organization_id and id = delivery.invoice_id; return invoice; end if;
  begin
    select * into invoice from public.invoices where organization_id = p_organization_id and id = (p_payload->>'invoiceId')::uuid for update;
    location := (p_payload->>'locationId')::uuid; install_site := nullif(p_payload->>'installAtSiteId', '')::uuid;
  exception when others then raise exception 'SALES_DELIVERY_INVALID';
  end;
  if invoice.id is null then raise exception 'SALES_INVOICE_NOT_FOUND'; end if;
  if invoice.status <> 'ISSUED' then raise exception 'SALES_INVOICE_VOID'; end if;
  if jsonb_typeof(p_payload->'lines') is distinct from 'array' or jsonb_array_length(p_payload->'lines') < 1 then raise exception 'SALES_LINES_REQUIRED'; end if;
  insert into public.invoice_deliveries (id, organization_id, invoice_id, location_id, request_payload, delivered_by_actor_id)
  values (p_delivery_id, p_organization_id, invoice.id, location, p_payload, p_actor_id);
  for line in select value from jsonb_array_elements(p_payload->'lines') loop
    begin line_no := (line->>'lineNumber')::integer; qty := (line->>'quantity')::numeric;
    exception when others then raise exception 'SALES_LINE_INVALID';
    end;
    if qty is null or qty <= 0 then continue; end if;
    select * into inv_line from public.sales_document_lines where organization_id = p_organization_id and document_kind = 'INVOICE'
      and document_id = invoice.id and line_number = line_no for update;
    if not found or inv_line.product_id is null then raise exception 'SALES_LINE_NOT_STOCK'; end if;
    if qty > inv_line.quantity - inv_line.quantity_delivered then raise exception 'SALES_OVER_DELIVERY'; end if;
    movement := private.derived_uuid(p_delivery_id, 'line-' || line_no);
    perform public.record_stock_movement(p_organization_id, p_actor_id, movement, jsonb_strip_nulls(jsonb_build_object('productId', inv_line.product_id,
      'movementType', 'ISSUE', 'quantity', qty, 'fromLocationId', location, 'serialNumbers', line->'serialNumbers',
      'installAtSiteId', case when line->'serialNumbers' is not null then install_site end,
      'referenceType', 'CUSTOMER', 'referenceId', invoice.customer_id)));
    perform private.tag_stock_movement(p_organization_id, movement, 'INVOICE', invoice.id);
    update public.sales_document_lines set quantity_delivered = quantity_delivered + qty
    where organization_id = p_organization_id and document_kind = 'INVOICE' and document_id = invoice.id and line_number = line_no;
  end loop;
  return invoice;
end;
$$;

create table public.credit_notes (
  id uuid primary key,
  organization_id uuid not null,
  credit_number text not null,
  invoice_id uuid not null,
  customer_id uuid not null,
  reason text not null check (length(btrim(reason)) between 3 and 1000),
  subtotal numeric(14,2) not null,
  tax_total numeric(14,2) not null,
  total numeric(14,2) not null check (total > 0),
  reduced_balance numeric(14,2) not null check (reduced_balance >= 0),
  refund_due numeric(14,2) not null check (refund_due >= 0),
  refund_status text not null check (refund_status in ('NONE','DUE','PAID')),
  refund_reference text check (refund_reference is null or length(btrim(refund_reference)) between 1 and 200),
  refunded_at timestamptz,
  request_payload jsonb not null,
  created_by_actor_id uuid not null references public.actors(id),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, credit_number),
  foreign key (organization_id, invoice_id) references public.invoices(organization_id, id),
  foreign key (organization_id, customer_id) references public.customers(organization_id, id),
  check (reduced_balance + refund_due = total),
  check ((refund_status = 'NONE') = (refund_due = 0))
);
create index credit_notes_invoice_idx on public.credit_notes (organization_id, invoice_id);
create index credit_notes_customer_idx on public.credit_notes (organization_id, customer_id);
create index credit_notes_actor_idx on public.credit_notes (created_by_actor_id);
create index credit_notes_refund_idx on public.credit_notes (organization_id, refund_status) where refund_status = 'DUE';

create or replace function public.create_credit_note(p_organization_id uuid, p_actor_id uuid, p_credit_id uuid, p_payload jsonb)
returns public.credit_notes language plpgsql security definer set search_path = '' set row_security = off as $$
declare note public.credit_notes%rowtype; invoice public.invoices%rowtype; inv_line public.sales_document_lines%rowtype; ob public.collection_obligations%rowtype;
  line jsonb; line_no integer; qty numeric; restock_qty numeric; restock uuid; cond text; reason text; sub numeric := 0; tax numeric := 0; line_sub numeric;
  outstanding numeric; reduce numeric; movement uuid; n integer := 0;
begin
  if p_organization_id is null or p_actor_id is null or p_credit_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('invoiceId','reason','lines','restockLocationId','condition')) then
    raise exception 'SALES_CREDIT_INVALID';
  end if;
  perform private.sales_guard(p_organization_id, p_actor_id);
  select * into note from public.credit_notes where organization_id = p_organization_id and id = p_credit_id;
  if found then return note; end if;
  begin
    select * into invoice from public.invoices where organization_id = p_organization_id and id = (p_payload->>'invoiceId')::uuid for update;
    restock := nullif(p_payload->>'restockLocationId', '')::uuid;
  exception when others then raise exception 'SALES_CREDIT_INVALID';
  end;
  cond := coalesce(nullif(p_payload->>'condition', ''), 'GOOD');
  reason := btrim(coalesce(p_payload->>'reason', ''));
  if invoice.id is null then raise exception 'SALES_INVOICE_NOT_FOUND'; end if;
  if invoice.status <> 'ISSUED' then raise exception 'SALES_INVOICE_VOID'; end if;
  if length(reason) not between 3 and 1000 then raise exception 'SALES_REASON_REQUIRED'; end if;
  if cond not in ('GOOD','FAULTY') then raise exception 'SALES_CREDIT_INVALID'; end if;
  if restock is not null and not private.stock_actor_can(p_organization_id, p_actor_id, 'stock.write') then raise exception 'STOCK_AUTHORITY_REQUIRED'; end if;
  if jsonb_typeof(p_payload->'lines') is distinct from 'array' or jsonb_array_length(p_payload->'lines') < 1 then raise exception 'SALES_LINES_REQUIRED'; end if;
  for line in select value from jsonb_array_elements(p_payload->'lines') loop
    begin line_no := (line->>'lineNumber')::integer; qty := (line->>'quantity')::numeric;
    exception when others then raise exception 'SALES_LINE_INVALID';
    end;
    select * into inv_line from public.sales_document_lines where organization_id = p_organization_id and document_kind = 'INVOICE'
      and document_id = invoice.id and line_number = line_no for update;
    if not found or qty is null or qty <= 0 or qty <> round(qty, 3) then raise exception 'SALES_LINE_INVALID'; end if;
    if qty > inv_line.quantity - inv_line.quantity_credited then raise exception 'SALES_OVER_CREDIT'; end if;
    line_sub := round(qty * inv_line.unit_price, 2);
    sub := sub + line_sub; tax := tax + round(line_sub * inv_line.tax_rate / 100, 2);
    update public.sales_document_lines set quantity_credited = quantity_credited + qty
    where organization_id = p_organization_id and document_kind = 'INVOICE' and document_id = invoice.id and line_number = line_no;
    -- Goods that were delivered can come back into stock with the credit.
    if restock is not null and inv_line.product_id is not null then
      restock_qty := least(qty, inv_line.quantity_delivered - inv_line.quantity_restocked);
      if restock_qty > 0 then
        n := n + 1;
        movement := private.derived_uuid(p_credit_id, 'restock-' || line_no);
        perform public.record_stock_movement(p_organization_id, p_actor_id, movement, jsonb_strip_nulls(jsonb_build_object('productId', inv_line.product_id,
          'movementType', 'RETURN', 'quantity', restock_qty, 'toLocationId', restock, 'condition', cond, 'serialNumbers', line->'serialNumbers',
          'referenceType', 'CUSTOMER', 'referenceId', invoice.customer_id)));
        perform private.tag_stock_movement(p_organization_id, movement, 'CREDIT_NOTE', p_credit_id);
        update public.sales_document_lines set quantity_restocked = quantity_restocked + restock_qty
        where organization_id = p_organization_id and document_kind = 'INVOICE' and document_id = invoice.id and line_number = line_no;
      end if;
    end if;
  end loop;
  -- First reduce what is still owed; anything already paid beyond that is a refund due.
  select * into ob from public.collection_obligations where organization_id = p_organization_id and id = invoice.collection_obligation_id for update;
  outstanding := greatest(ob.amount_due - ob.amount_allocated, 0);
  reduce := least(sub + tax, outstanding);
  if reduce > 0 then
    if ob.amount_due - reduce = 0 then
      update public.collection_obligations set status = 'CANCELLED', updated_at = pg_catalog.now(),
        metadata = metadata || jsonb_build_object('creditedBy', p_credit_id) where organization_id = p_organization_id and id = ob.id;
    else
      update public.collection_obligations set amount_due = amount_due - reduce,
        status = case when amount_allocated >= amount_due - reduce then 'PAID' else status end, updated_at = pg_catalog.now(),
        metadata = metadata || jsonb_build_object('creditedBy', p_credit_id) where organization_id = p_organization_id and id = ob.id;
    end if;
  end if;
  insert into public.credit_notes (id, organization_id, credit_number, invoice_id, customer_id, reason, subtotal, tax_total, total, reduced_balance, refund_due, refund_status, request_payload, created_by_actor_id)
  values (p_credit_id, p_organization_id, private.next_sales_number(p_organization_id, 'CREDIT_NOTE'), invoice.id, invoice.customer_id, reason, sub, tax, sub + tax,
    reduce, sub + tax - reduce, case when sub + tax - reduce > 0 then 'DUE' else 'NONE' end, p_payload, p_actor_id)
  returning * into note;
  return note;
end;
$$;

create or replace function public.record_credit_refund(p_organization_id uuid, p_actor_id uuid, p_credit_id uuid, p_reference text)
returns public.credit_notes language plpgsql security definer set search_path = '' set row_security = off as $$
declare note public.credit_notes%rowtype;
begin
  perform private.sales_guard(p_organization_id, p_actor_id);
  if p_reference is null or length(btrim(p_reference)) not between 1 and 200 then raise exception 'SALES_REFUND_REFERENCE_REQUIRED'; end if;
  select * into note from public.credit_notes where organization_id = p_organization_id and id = p_credit_id for update;
  if not found then raise exception 'SALES_CREDIT_NOT_FOUND'; end if;
  if note.refund_status = 'PAID' then return note; end if;
  if note.refund_status <> 'DUE' then raise exception 'SALES_NO_REFUND_DUE'; end if;
  update public.credit_notes set refund_status = 'PAID', refund_reference = btrim(p_reference), refunded_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_credit_id returning * into note;
  return note;
end;
$$;

-- Rights: tables are read-only to the server; every change goes through a function above.
do $grants$
declare t text; f text;
begin
  foreach t in array array['purchase_orders','purchase_order_lines','purchase_receipts','stock_counts','stock_count_lines','invoice_deliveries','credit_notes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to service_role', t);
  end loop;
  foreach f in array array['private.derived_uuid(uuid,text)','private.count_faulty_return()','private.tag_stock_movement(uuid,uuid,text,uuid)','private.next_sales_number(uuid,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['public.save_purchase_order(uuid,uuid,uuid,jsonb)','public.set_purchase_order_status(uuid,uuid,uuid,text,text)',
    'public.receive_purchase_order(uuid,uuid,uuid,jsonb)','public.start_stock_count(uuid,uuid,uuid,jsonb)','public.record_stock_count_line(uuid,uuid,uuid,jsonb)',
    'public.submit_stock_count(uuid,uuid,uuid)','public.approve_stock_count(uuid,uuid,uuid)','public.cancel_stock_count(uuid,uuid,uuid)',
    'public.record_faulty_stock_outcome(uuid,uuid,uuid,jsonb)','public.swap_stock_unit(uuid,uuid,uuid,jsonb)','public.deliver_invoice(uuid,uuid,uuid,jsonb)',
    'public.create_credit_note(uuid,uuid,uuid,jsonb)','public.record_credit_refund(uuid,uuid,uuid,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $grants$;
notify pgrst,'reload schema';
