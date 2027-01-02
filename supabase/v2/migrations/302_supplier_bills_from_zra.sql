-- 302: supplier bills and import entries ZRA holds against this business, checked against what was ordered and received.
--
-- A supplier's tax invoice reaches ZRA with our TPIN on it. Until we accept or refuse it, ZRA does not know whether it
-- is ours. The order and the goods received stay the one record of buying (migration 241). This adds only the bill,
-- what a person decided about it, and which of our products each line is.
begin;
set local lock_timeout = '5s';

create table public.tax_supplier_bills (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  connection_id uuid not null,
  kind text not null check (kind in ('PURCHASE','IMPORT')),
  provider_id text not null check (length(provider_id) between 1 and 120),
  -- A supplier's credit or debit note changes money, never stock.
  goods boolean not null default true,
  note text check (note in ('CREDIT','DEBIT')),
  supplier_name text check (length(supplier_name) <= 300),
  supplier_tpin text check (length(supplier_tpin) <= 20),
  bill_number text check (length(bill_number) <= 100),
  bill_date date,
  currency text not null default 'ZMW' check (length(currency) between 3 and 5),
  total numeric(16,4) not null default 0,
  tax numeric(16,4),
  lines jsonb not null check (jsonb_typeof(lines) = 'array'),
  -- NEW: nobody has decided. ACCEPTING/REJECTING: decided, not yet confirmed by the provider. ELSEWHERE: settled on the provider's own site.
  status text not null default 'NEW' check (status in ('NEW','ACCEPTING','ACCEPTED','REJECTING','REJECTED','NEEDS_ATTENTION','ELSEWHERE')),
  problem_code text check (length(problem_code) <= 80),
  problem_said text check (length(problem_said) <= 400),
  purchase_order_id uuid,
  matches jsonb not null default '[]'::jsonb check (jsonb_typeof(matches) = 'array'),
  reason text check (length(reason) <= 300),
  decided_by_actor_id uuid references public.actors(id) on delete set null,
  decided_at timestamptz,
  -- ZRA has been told it is ours. From here it can be finished, not refused.
  reviewed_at timestamptz,
  settled_at timestamptz,
  next_check_at timestamptz not null default now(),
  check_count integer not null default 0 check (check_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, kind, provider_id),
  foreign key (organization_id, connection_id) references public.integration_connections (organization_id, id) on delete cascade,
  foreign key (organization_id, purchase_order_id) references public.purchase_orders (organization_id, id),
  check (status in ('NEW','ELSEWHERE') or decided_at is not null)
);
create index tax_supplier_bills_open_idx on public.tax_supplier_bills (organization_id, updated_at) where status in ('NEW','NEEDS_ATTENTION');
create index tax_supplier_bills_due_idx on public.tax_supplier_bills (connection_id, next_check_at) where status in ('ACCEPTING','REJECTING');
create index tax_supplier_bills_order_idx on public.tax_supplier_bills (organization_id, purchase_order_id) where purchase_order_id is not null;
alter table public.tax_supplier_bills enable row level security;
alter table public.tax_supplier_bills force row level security;
create policy tax_supplier_bills_service_only on public.tax_supplier_bills for all to service_role using (true) with check (true);
revoke all on public.tax_supplier_bills from public, anon, authenticated;
grant all on public.tax_supplier_bills to service_role;

alter table public.tax_connection_runs add column bills_checked_at timestamptz;

-- A person decides. Deciding the same thing again changes nothing; a decision on its way cannot be swapped for another.
create function public.decide_supplier_bill(p_organization_id uuid, p_actor_id uuid, p_bill_id uuid, p_accept boolean, p_order_id uuid default null,
  p_matches jsonb default '[]'::jsonb, p_reason text default null)
returns public.tax_supplier_bills language plpgsql security definer set search_path = '' set row_security = off as $$
declare b public.tax_supplier_bills%rowtype; v_match jsonb; v_line jsonb; v_quantity numeric; v_product uuid; v_clean jsonb := '[]'::jsonb; v_seen text[] := '{}'; v_short record;
begin
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'purchasing.write') then raise exception 'PURCHASING_AUTHORITY_REQUIRED'; end if;
  if p_accept is null or jsonb_typeof(p_matches) is distinct from 'array' then raise exception 'SUPPLIER_BILL_INVALID'; end if;
  -- Two bills for one order are decided one after the other, so the same goods cannot be counted for both.
  if p_order_id is not null then
    perform 1 from public.purchase_orders where organization_id = p_organization_id and id = p_order_id for update;
    if not found then raise exception 'PURCHASE_ORDER_NOT_FOUND'; end if;
  end if;
  select * into b from public.tax_supplier_bills where organization_id = p_organization_id and id = p_bill_id for update;
  if not found then raise exception 'SUPPLIER_BILL_NOT_FOUND'; end if;
  if not exists (select 1 from public.integration_connections c where c.organization_id = p_organization_id and c.id = b.connection_id and c.status = 'ACTIVE') then
    raise exception 'TAX_NOT_CONNECTED';
  end if;
  if (p_accept and b.status in ('ACCEPTING','ACCEPTED')) or (not p_accept and b.status in ('REJECTING','REJECTED')) then return b; end if;
  if b.status not in ('NEW','NEEDS_ATTENTION') then raise exception 'SUPPLIER_BILL_DECIDED'; end if;
  if not p_accept then
    if b.reviewed_at is not null then raise exception 'SUPPLIER_BILL_DECIDED'; end if;
    if length(btrim(coalesce(p_reason, ''))) not between 3 and 300 then raise exception 'SUPPLIER_BILL_REASON_REQUIRED'; end if;
  else
    for v_match in select value from jsonb_array_elements(p_matches) loop
      begin v_quantity := (v_match->>'quantity')::numeric; v_product := (v_match->>'productId')::uuid;
      exception when others then raise exception 'SUPPLIER_BILL_INVALID'; end;
      select value into v_line from jsonb_array_elements(b.lines) where value->>'id' = v_match->>'lineId';
      if v_line is null or not b.goods or v_match->>'lineId' = any(v_seen) or v_quantity is null or v_quantity <= 0 or v_quantity >= 1e9 or v_quantity <> round(v_quantity, 3)
        or not exists (select 1 from public.stock_products p where p.organization_id = p_organization_id and p.id = v_product) then raise exception 'SUPPLIER_BILL_INVALID'; end if;
      if not exists (select 1 from public.tax_item_details d where d.organization_id = p_organization_id and d.product_id = v_product) then raise exception 'SUPPLIER_BILL_DETAILS_NEEDED'; end if;
      v_seen := v_seen || (v_match->>'lineId');
      v_clean := v_clean || jsonb_build_object('lineId', v_match->>'lineId', 'productId', v_product, 'quantity', v_quantity);
    end loop;
    if p_order_id is not null then
      if v_clean = '[]'::jsonb and b.goods then raise exception 'SUPPLIER_BILL_INVALID'; end if;
      -- Only goods that arrived on this order, and that no other bill already covers.
      select w.product_id into v_short from (select (m.value->>'productId')::uuid as product_id, sum((m.value->>'quantity')::numeric) as wanted from jsonb_array_elements(v_clean) m group by 1) w
       where w.wanted > coalesce((select sum(l.quantity_received) from public.purchase_order_lines l where l.organization_id = p_organization_id and l.purchase_order_id = p_order_id and l.product_id = w.product_id), 0)
         - coalesce((select sum((m.value->>'quantity')::numeric) from public.tax_supplier_bills o cross join lateral jsonb_array_elements(o.matches) m
             where o.organization_id = p_organization_id and o.connection_id = b.connection_id and o.purchase_order_id = p_order_id and o.id <> b.id and o.status in ('ACCEPTING','ACCEPTED','NEEDS_ATTENTION')
               and (m.value->>'productId')::uuid = w.product_id), 0) limit 1;
      if found then raise exception 'SUPPLIER_BILL_NOT_RECEIVED'; end if;
    end if;
  end if;
  update public.tax_supplier_bills t set status = case when p_accept then 'ACCEPTING' else 'REJECTING' end, matches = v_clean,
    purchase_order_id = case when p_accept then p_order_id end, reason = case when p_accept then null else btrim(p_reason) end,
    problem_code = null, problem_said = null, decided_by_actor_id = p_actor_id, decided_at = pg_catalog.now(), next_check_at = pg_catalog.now(), check_count = 0, updated_at = pg_catalog.now()
  where t.id = b.id returning * into b;
  insert into public.tax_connection_runs (connection_id, organization_id, next_run_at, wanted_at)
  values (b.connection_id, p_organization_id, pg_catalog.now(), pg_catalog.clock_timestamp())
  on conflict (connection_id) do update set next_run_at = excluded.next_run_at, wanted_at = excluded.wanted_at;
  return b;
end $$;
revoke all on function public.decide_supplier_bill(uuid,uuid,uuid,boolean,uuid,jsonb,text) from public, anon, authenticated;
grant execute on function public.decide_supplier_bill(uuid,uuid,uuid,boolean,uuid,jsonb,text) to service_role;

commit;
