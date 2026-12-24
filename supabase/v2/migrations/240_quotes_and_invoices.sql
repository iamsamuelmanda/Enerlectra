-- 240: Quote -> sale -> invoice.
--
-- Installers and distributors quote a system, the customer accepts, and an
-- invoice is raised that has to be collected. Enerlectra could only import a
-- quote accepted elsewhere. This adds the native flow:
-- - quotes with lines (product from stock or free text, quantity, unit price,
--   VAT rate), numbered per organisation (Q-0001);
-- - accepting a quote records who accepted it and raises the invoice;
-- - invoices (INV-0001) can also be raised directly for a counter sale;
-- - every invoice creates a collection obligation, so payment follow-up,
--   receipts and payment checks use the existing Collections flow;
-- - an invoice can be voided with a reason only while nothing is paid on it.
-- Totals are worked out in the database from the lines, never trusted from a client.

insert into public.permissions (key, description) values
  ('sales.read', 'See quotes and invoices.'),
  ('sales.write', 'Create and send quotes, record acceptance and raise or void invoices.')
on conflict (key) do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id from public.roles r join public.permissions p on p.key in ('sales.read','sales.write')
where r.key in ('OWNER','OPERATOR','FINANCE') on conflict do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id from public.roles r join public.permissions p on p.key = 'sales.read'
where r.key = 'VIEWER' on conflict do nothing;

create table public.sales_document_counters (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  document_kind text not null check (document_kind in ('QUOTE','INVOICE')),
  last_number integer not null default 0 check (last_number >= 0),
  primary key (organization_id, document_kind)
);

create table public.quotes (
  id uuid primary key,
  organization_id uuid not null,
  quote_number text not null,
  customer_id uuid not null,
  site_id uuid,
  status text not null default 'DRAFT' check (status in ('DRAFT','SENT','ACCEPTED','DECLINED','EXPIRED','CANCELLED')),
  valid_until date,
  currency text not null default 'ZMW' check (currency ~ '^[A-Z]{3}$'),
  notes text check (notes is null or length(notes) <= 4000),
  subtotal numeric(14,2) not null default 0,
  tax_total numeric(14,2) not null default 0,
  total numeric(14,2) not null default 0,
  sent_at timestamptz,
  accepted_at timestamptz,
  accepted_by_name text check (accepted_by_name is null or length(btrim(accepted_by_name)) between 2 and 200),
  acceptance_reference text check (acceptance_reference is null or length(btrim(acceptance_reference)) between 1 and 200),
  closed_reason text check (closed_reason is null or length(closed_reason) <= 1000),
  created_by_actor_id uuid not null references public.actors(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, quote_number),
  foreign key (organization_id, customer_id) references public.customers(organization_id, id),
  foreign key (organization_id, site_id) references public.sites(organization_id, id)
);
create index quotes_customer_idx on public.quotes (organization_id, customer_id, created_at desc);
create index quotes_status_idx on public.quotes (organization_id, status, updated_at desc);
create index quotes_site_idx on public.quotes (organization_id, site_id) where site_id is not null;
create index quotes_actor_fk_idx on public.quotes (created_by_actor_id);

create table public.invoices (
  id uuid primary key,
  organization_id uuid not null,
  invoice_number text not null,
  customer_id uuid not null,
  site_id uuid,
  quote_id uuid,
  status text not null default 'ISSUED' check (status in ('ISSUED','VOID')),
  issue_date date not null default current_date,
  due_date date not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  notes text check (notes is null or length(notes) <= 4000),
  subtotal numeric(14,2) not null,
  tax_total numeric(14,2) not null,
  total numeric(14,2) not null check (total > 0),
  collection_obligation_id uuid not null,
  void_reason text check (void_reason is null or length(btrim(void_reason)) between 3 and 1000),
  request_payload jsonb not null check (jsonb_typeof(request_payload) = 'object'),
  created_by_actor_id uuid not null references public.actors(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, invoice_number),
  unique (organization_id, collection_obligation_id),
  foreign key (organization_id, customer_id) references public.customers(organization_id, id),
  foreign key (organization_id, site_id) references public.sites(organization_id, id),
  foreign key (organization_id, quote_id) references public.quotes(organization_id, id),
  foreign key (organization_id, collection_obligation_id) references public.collection_obligations(organization_id, id),
  check (due_date >= issue_date),
  check ((status = 'VOID') = (void_reason is not null))
);
create unique index invoices_quote_uq on public.invoices (organization_id, quote_id) where quote_id is not null and status <> 'VOID';
create index invoices_customer_idx on public.invoices (organization_id, customer_id, issue_date desc);
create index invoices_site_idx on public.invoices (organization_id, site_id) where site_id is not null;
create index invoices_actor_fk_idx on public.invoices (created_by_actor_id);

create table public.sales_document_lines (
  organization_id uuid not null,
  document_kind text not null check (document_kind in ('QUOTE','INVOICE')),
  document_id uuid not null,
  line_number integer not null check (line_number between 1 and 200),
  product_id uuid,
  description text not null check (length(btrim(description)) between 1 and 300),
  quantity numeric(14,3) not null check (quantity > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  tax_rate numeric(5,2) not null default 0 check (tax_rate between 0 and 100),
  line_subtotal numeric(14,2) not null,
  line_tax numeric(14,2) not null,
  primary key (organization_id, document_kind, document_id, line_number),
  foreign key (organization_id, product_id) references public.stock_products(organization_id, id)
);
create index sales_document_lines_product_idx on public.sales_document_lines (organization_id, product_id) where product_id is not null;

do $grants$
declare t text;
begin
  foreach t in array array['sales_document_counters','quotes','invoices','sales_document_lines'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
  end loop;
end $grants$;
grant select on public.quotes, public.invoices, public.sales_document_lines to service_role;

create or replace function private.sales_guard(p_organization_id uuid, p_actor_id uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'sales.write') then raise exception 'SALES_AUTHORITY_REQUIRED'; end if;
  if not exists (select 1 from public.organization_capabilities where organization_id = p_organization_id and capability_key = 'SALES' and status = 'ENABLED') then
    raise exception 'SALES_CAPABILITY_REQUIRED';
  end if;
end;
$$;

create or replace function private.next_sales_number(p_organization_id uuid, p_kind text)
returns text language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  insert into public.sales_document_counters (organization_id, document_kind, last_number) values (p_organization_id, p_kind, 1)
  on conflict (organization_id, document_kind) do update set last_number = public.sales_document_counters.last_number + 1
  returning last_number into n;
  return case p_kind when 'QUOTE' then 'Q-' else 'INV-' end || lpad(n::text, 4, '0');
end;
$$;

-- Replace a document's lines from a JSON array and return its totals.
create or replace function private.write_sales_lines(p_organization_id uuid, p_kind text, p_document_id uuid, p_lines jsonb, out subtotal numeric, out tax_total numeric)
language plpgsql security definer set search_path = '' as $$
declare line jsonb; n integer := 0; qty numeric; price numeric; rate numeric; product uuid; description text; line_sub numeric; line_tax numeric;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 200 then raise exception 'SALES_LINES_REQUIRED'; end if;
  delete from public.sales_document_lines where organization_id = p_organization_id and document_kind = p_kind and document_id = p_document_id;
  subtotal := 0; tax_total := 0;
  for line in select value from jsonb_array_elements(p_lines) loop
    n := n + 1;
    if jsonb_typeof(line) is distinct from 'object' or exists (select 1 from jsonb_object_keys(line) k where k not in ('productId','description','quantity','unitPrice','taxRate')) then
      raise exception 'SALES_LINE_INVALID';
    end if;
    begin
      qty := (line->>'quantity')::numeric; price := (line->>'unitPrice')::numeric; rate := coalesce((line->>'taxRate')::numeric, 0);
      product := nullif(line->>'productId', '')::uuid;
    exception when others then raise exception 'SALES_LINE_INVALID';
    end;
    description := btrim(coalesce(line->>'description', ''));
    if product is not null then
      if description = '' then select name into description from public.stock_products where organization_id = p_organization_id and id = product; end if;
      if not exists (select 1 from public.stock_products where organization_id = p_organization_id and id = product) then raise exception 'SALES_PRODUCT_INVALID'; end if;
    end if;
    if description is null or length(description) not between 1 and 300 or qty is null or qty <= 0 or qty > 1000000 or qty <> round(qty, 3)
      or price is null or price < 0 or price > 1e10 or price <> round(price, 2) or rate < 0 or rate > 100 then
      raise exception 'SALES_LINE_INVALID';
    end if;
    line_sub := round(qty * price, 2);
    line_tax := round(line_sub * rate / 100, 2);
    insert into public.sales_document_lines (organization_id, document_kind, document_id, line_number, product_id, description, quantity, unit_price, tax_rate, line_subtotal, line_tax)
    values (p_organization_id, p_kind, p_document_id, n, product, description, qty, price, rate, line_sub, line_tax);
    subtotal := subtotal + line_sub; tax_total := tax_total + line_tax;
  end loop;
end;
$$;

-- Create a quote, or replace a draft's details and lines.
create or replace function public.save_quote(p_organization_id uuid, p_actor_id uuid, p_quote_id uuid, p_payload jsonb)
returns public.quotes language plpgsql security definer set search_path = '' set row_security = off as $$
declare quote public.quotes%rowtype; customer uuid; site uuid; valid date; totals record; v_currency text;
begin
  if p_organization_id is null or p_actor_id is null or p_quote_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('customerId','siteId','validUntil','currency','notes','lines')) then
    raise exception 'SALES_QUOTE_INVALID';
  end if;
  perform private.sales_guard(p_organization_id, p_actor_id);
  begin
    customer := (p_payload->>'customerId')::uuid;
    site := nullif(p_payload->>'siteId', '')::uuid;
    valid := nullif(p_payload->>'validUntil', '')::date;
  exception when others then raise exception 'SALES_QUOTE_INVALID';
  end;
  v_currency := coalesce(nullif(p_payload->>'currency', ''), 'ZMW');
  if v_currency !~ '^[A-Z]{3}$' then raise exception 'SALES_QUOTE_INVALID'; end if;
  if customer is null or not exists (select 1 from public.customers where organization_id = p_organization_id and id = customer and status = 'ACTIVE') then raise exception 'SALES_CUSTOMER_INVALID'; end if;
  if site is not null and not exists (select 1 from public.sites where organization_id = p_organization_id and id = site and status = 'ACTIVE' and (customer_id is null or customer_id = customer)) then raise exception 'SALES_SITE_INVALID'; end if;
  select * into quote from public.quotes where organization_id = p_organization_id and id = p_quote_id for update;
  if found and quote.status <> 'DRAFT' then raise exception 'SALES_QUOTE_NOT_DRAFT'; end if;
  if not found then
    insert into public.quotes (id, organization_id, quote_number, customer_id, site_id, valid_until, currency, notes, created_by_actor_id)
    values (p_quote_id, p_organization_id, private.next_sales_number(p_organization_id, 'QUOTE'), customer, site, valid, v_currency,
      nullif(btrim(coalesce(p_payload->>'notes', '')), ''), p_actor_id)
    returning * into quote;
  end if;
  select * into totals from private.write_sales_lines(p_organization_id, 'QUOTE', p_quote_id, p_payload->'lines');
  update public.quotes set customer_id = customer, site_id = site, valid_until = valid, currency = v_currency,
    notes = nullif(btrim(coalesce(p_payload->>'notes', '')), ''), subtotal = totals.subtotal, tax_total = totals.tax_total,
    total = totals.subtotal + totals.tax_total, updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_quote_id returning * into quote;
  return quote;
end;
$$;

create or replace function public.set_quote_status(p_organization_id uuid, p_actor_id uuid, p_quote_id uuid, p_status text, p_reason text default null)
returns public.quotes language plpgsql security definer set search_path = '' set row_security = off as $$
declare quote public.quotes%rowtype;
begin
  perform private.sales_guard(p_organization_id, p_actor_id);
  select * into quote from public.quotes where organization_id = p_organization_id and id = p_quote_id for update;
  if not found then raise exception 'SALES_QUOTE_NOT_FOUND'; end if;
  if quote.status = p_status then return quote; end if;
  if not ((quote.status = 'DRAFT' and p_status in ('SENT','CANCELLED'))
       or (quote.status = 'SENT' and p_status in ('DECLINED','EXPIRED','CANCELLED','DRAFT'))) then
    raise exception 'SALES_QUOTE_STATUS_INVALID';
  end if;
  if p_status = 'SENT' and quote.total <= 0 then raise exception 'SALES_LINES_REQUIRED'; end if;
  update public.quotes set status = p_status, sent_at = case when p_status = 'SENT' then pg_catalog.now() else sent_at end,
    closed_reason = case when p_status in ('DECLINED','EXPIRED','CANCELLED') then nullif(btrim(coalesce(p_reason, '')), '') else closed_reason end,
    updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_quote_id returning * into quote;
  return quote;
end;
$$;

-- Raise an invoice (and its collection obligation) from lines.
create or replace function private.raise_invoice(p_organization_id uuid, p_actor_id uuid, p_invoice_id uuid, p_customer uuid, p_site uuid, p_quote uuid,
  p_currency text, p_due date, p_notes text, p_lines jsonb, p_payload jsonb)
returns public.invoices language plpgsql security definer set search_path = '' as $$
declare invoice public.invoices%rowtype; totals record; obligation uuid := gen_random_uuid(); number text;
begin
  if p_due is null or p_due < current_date then raise exception 'SALES_DUE_DATE_INVALID'; end if;
  number := private.next_sales_number(p_organization_id, 'INVOICE');
  select * into totals from private.write_sales_lines(p_organization_id, 'INVOICE', p_invoice_id, p_lines);
  if totals.subtotal + totals.tax_total <= 0 then raise exception 'SALES_TOTAL_INVALID'; end if;
  insert into public.collection_obligations (id, organization_id, customer_id, external_reference, description, amount_due, currency, due_at, status, metadata, created_by)
  values (obligation, p_organization_id, p_customer, number, 'Invoice ' || number, totals.subtotal + totals.tax_total, p_currency,
    (p_due::timestamp + interval '23 hours 59 minutes') at time zone 'Africa/Lusaka', 'OPEN',
    jsonb_build_object('source', 'invoice', 'invoiceId', p_invoice_id), p_actor_id);
  insert into public.invoices (id, organization_id, invoice_number, customer_id, site_id, quote_id, due_date, currency, notes, subtotal, tax_total, total, collection_obligation_id, request_payload, created_by_actor_id)
  values (p_invoice_id, p_organization_id, number, p_customer, p_site, p_quote, p_due, p_currency, p_notes, totals.subtotal, totals.tax_total,
    totals.subtotal + totals.tax_total, obligation, p_payload, p_actor_id)
  returning * into invoice;
  return invoice;
end;
$$;

create or replace function public.accept_quote(p_organization_id uuid, p_actor_id uuid, p_quote_id uuid, p_invoice_id uuid, p_payload jsonb)
returns public.invoices language plpgsql security definer set search_path = '' set row_security = off as $$
declare quote public.quotes%rowtype; invoice public.invoices%rowtype; who text; ref text; due date; lines jsonb;
begin
  if p_invoice_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('acceptedByName','acceptanceReference','dueDate')) then
    raise exception 'SALES_ACCEPTANCE_INVALID';
  end if;
  perform private.sales_guard(p_organization_id, p_actor_id);
  select * into invoice from public.invoices where organization_id = p_organization_id and id = p_invoice_id;
  if found then
    if invoice.quote_id is distinct from p_quote_id then raise exception 'SALES_REQUEST_CONFLICT'; end if;
    return invoice;
  end if;
  select * into quote from public.quotes where organization_id = p_organization_id and id = p_quote_id for update;
  if not found then raise exception 'SALES_QUOTE_NOT_FOUND'; end if;
  if quote.status not in ('SENT','DRAFT') then raise exception 'SALES_QUOTE_STATUS_INVALID'; end if;
  if quote.valid_until is not null and quote.valid_until < current_date then raise exception 'SALES_QUOTE_EXPIRED'; end if;
  who := btrim(coalesce(p_payload->>'acceptedByName', ''));
  if length(who) not between 2 and 200 then raise exception 'SALES_ACCEPTED_BY_REQUIRED'; end if;
  ref := nullif(btrim(coalesce(p_payload->>'acceptanceReference', '')), '');
  begin due := coalesce(nullif(p_payload->>'dueDate', '')::date, current_date + 14);
  exception when others then raise exception 'SALES_DUE_DATE_INVALID';
  end;
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('productId', product_id, 'description', description, 'quantity', quantity, 'unitPrice', unit_price, 'taxRate', tax_rate)) order by line_number), '[]'::jsonb)
    into lines from public.sales_document_lines where organization_id = p_organization_id and document_kind = 'QUOTE' and document_id = p_quote_id;
  invoice := private.raise_invoice(p_organization_id, p_actor_id, p_invoice_id, quote.customer_id, quote.site_id, quote.id, quote.currency, due,
    'From quote ' || quote.quote_number, lines, jsonb_build_object('quoteId', quote.id) || p_payload);
  update public.quotes set status = 'ACCEPTED', accepted_at = pg_catalog.now(), accepted_by_name = who, acceptance_reference = ref, updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_quote_id;
  return invoice;
end;
$$;

-- A direct sale without a quote (for example over the counter).
create or replace function public.create_invoice(p_organization_id uuid, p_actor_id uuid, p_invoice_id uuid, p_payload jsonb)
returns public.invoices language plpgsql security definer set search_path = '' set row_security = off as $$
declare invoice public.invoices%rowtype; customer uuid; site uuid; due date; v_currency text;
begin
  if p_organization_id is null or p_actor_id is null or p_invoice_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('customerId','siteId','dueDate','currency','notes','lines')) then
    raise exception 'SALES_INVOICE_INVALID';
  end if;
  perform private.sales_guard(p_organization_id, p_actor_id);
  select * into invoice from public.invoices where organization_id = p_organization_id and id = p_invoice_id;
  if found then
    if invoice.request_payload <> p_payload then raise exception 'SALES_REQUEST_CONFLICT'; end if;
    return invoice;
  end if;
  begin
    customer := (p_payload->>'customerId')::uuid; site := nullif(p_payload->>'siteId', '')::uuid;
    due := coalesce(nullif(p_payload->>'dueDate', '')::date, current_date + 14);
  exception when others then raise exception 'SALES_INVOICE_INVALID';
  end;
  v_currency := coalesce(nullif(p_payload->>'currency', ''), 'ZMW');
  if v_currency !~ '^[A-Z]{3}$' then raise exception 'SALES_INVOICE_INVALID'; end if;
  if customer is null or not exists (select 1 from public.customers where organization_id = p_organization_id and id = customer and status = 'ACTIVE') then raise exception 'SALES_CUSTOMER_INVALID'; end if;
  if site is not null and not exists (select 1 from public.sites where organization_id = p_organization_id and id = site and status = 'ACTIVE' and (customer_id is null or customer_id = customer)) then raise exception 'SALES_SITE_INVALID'; end if;
  return private.raise_invoice(p_organization_id, p_actor_id, p_invoice_id, customer, site, null, v_currency, due,
    nullif(btrim(coalesce(p_payload->>'notes', '')), ''), p_payload->'lines', p_payload);
end;
$$;

create or replace function public.void_invoice(p_organization_id uuid, p_actor_id uuid, p_invoice_id uuid, p_reason text)
returns public.invoices language plpgsql security definer set search_path = '' set row_security = off as $$
declare invoice public.invoices%rowtype; paid numeric;
begin
  perform private.sales_guard(p_organization_id, p_actor_id);
  if p_reason is null or length(btrim(p_reason)) not between 3 and 1000 then raise exception 'SALES_REASON_REQUIRED'; end if;
  select * into invoice from public.invoices where organization_id = p_organization_id and id = p_invoice_id for update;
  if not found then raise exception 'SALES_INVOICE_NOT_FOUND'; end if;
  if invoice.status = 'VOID' then return invoice; end if;
  select amount_allocated into paid from public.collection_obligations where organization_id = p_organization_id and id = invoice.collection_obligation_id for update;
  if paid > 0 then raise exception 'SALES_INVOICE_HAS_PAYMENTS'; end if;
  update public.collection_obligations set status = 'CANCELLED', updated_at = pg_catalog.now(),
    metadata = metadata || jsonb_build_object('voidedInvoice', invoice.invoice_number, 'voidReason', btrim(p_reason))
  where organization_id = p_organization_id and id = invoice.collection_obligation_id;
  update public.invoices set status = 'VOID', void_reason = btrim(p_reason), updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_invoice_id returning * into invoice;
  if invoice.quote_id is not null then
    update public.quotes set status = 'SENT', accepted_at = null, accepted_by_name = null, acceptance_reference = null, updated_at = pg_catalog.now()
    where organization_id = p_organization_id and id = invoice.quote_id and status = 'ACCEPTED';
  end if;
  return invoice;
end;
$$;

do $fns$
declare f text;
begin
  foreach f in array array['private.sales_guard(uuid,uuid)','private.next_sales_number(uuid,text)','private.write_sales_lines(uuid,text,uuid,jsonb)',
    'private.raise_invoice(uuid,uuid,uuid,uuid,uuid,uuid,text,date,text,jsonb,jsonb)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['public.save_quote(uuid,uuid,uuid,jsonb)','public.set_quote_status(uuid,uuid,uuid,text,text)','public.accept_quote(uuid,uuid,uuid,uuid,jsonb)',
    'public.create_invoice(uuid,uuid,uuid,jsonb)','public.void_invoice(uuid,uuid,uuid,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $fns$;
