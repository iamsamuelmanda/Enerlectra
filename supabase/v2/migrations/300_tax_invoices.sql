-- 300: register an invoice with ZRA (Smart Invoice) through the business's own tax invoice account.
--
-- The invoice stays the one record of the sale (migration 240). This adds only what a tax invoice needs:
--   * the customer's TPIN,
--   * how ZRA classes each product, and each kind of work written on an invoice,
--   * which item at the provider each of those is, and the stock last agreed for it,
--   * one registration per invoice and connection, with the receipt ZRA gave,
--   * whose turn it is to do a business's tax work, so two servers never send or count at once.
-- A registration made with a real account can no longer be voided or credited here, because ZRA would not know.
begin;
set local lock_timeout = '5s';

alter table public.customers add column if not exists tpin text check (tpin ~ '^[0-9]{10}$');

-- A product, or a kind of work written by hand such as "Installation labour". Classed once, then remembered.
create table public.tax_item_details (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid,
  -- A fingerprint of the wording, so the same work written the same way is found again.
  description_key text check (description_key ~ '^[0-9a-f]{64}$'),
  label text not null check (length(btrim(label)) between 1 and 300),
  class_code text not null check (class_code ~ '^[0-9]{8}$'),
  class_name text not null check (length(btrim(class_name)) between 1 and 400),
  unit_code text check (unit_code ~ '^[A-Z0-9]{1,3}$'),
  origin_code text check (origin_code ~ '^[A-Z]{2}$'),
  vat_category text not null check (vat_category in ('A','C3','D')),
  updated_by_actor_id uuid references public.actors(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, product_id),
  unique (organization_id, description_key),
  foreign key (organization_id, product_id) references public.stock_products (organization_id, id) on delete cascade,
  check ((product_id is null) <> (description_key is null)),
  -- Goods carry a unit and a country. Work has neither.
  check ((product_id is null) = (unit_code is null) and (product_id is null) = (origin_code is null))
);

create table public.tax_provider_items (
  -- Also sent to the provider as the item's own code, so a lost reply can never create it twice.
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  connection_id uuid not null,
  details_id uuid not null,
  provider_item_id text check (length(provider_item_id) between 1 and 120),
  -- What the provider does not let anyone change afterwards. A different class or unit is a different item.
  signature text not null check (length(signature) between 1 and 100),
  sent_name text, sent_vat_category text,
  create_sent_at timestamptz,
  ready boolean not null default false,
  retired_at timestamptz,
  agreed_quantity numeric(14,3),
  created_at timestamptz not null default now(),
  foreign key (organization_id, connection_id) references public.integration_connections (organization_id, id) on delete cascade,
  foreign key (organization_id, details_id) references public.tax_item_details (organization_id, id) on delete cascade
);
create unique index tax_provider_items_current_idx on public.tax_provider_items (connection_id, details_id) where retired_at is null;
create index tax_provider_items_details_idx on public.tax_provider_items (organization_id, details_id);

create table public.tax_invoices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  invoice_id uuid not null,
  connection_id uuid not null,
  mode text not null check (mode in ('TEST','LIVE')),
  status text not null default 'WAITING' check (status in ('WAITING','SENDING','REGISTERED','NEEDS_ATTENTION','STOPPED')),
  problem_code text check (length(problem_code) <= 80),
  problem_details jsonb not null default '{}'::jsonb check (jsonb_typeof(problem_details) = 'object'),
  attempt integer not null default 1 check (attempt between 1 and 99),
  reference text not null check (length(reference) between 1 and 50),
  exchange_rate numeric(14,4) check (exchange_rate > 0),
  -- Set before the invoice leaves this server. While it is set without a sale, the answer is not known.
  sent_at timestamptz,
  -- The first time this number left here, kept through every retry of it: how a lost reply is told from a stranger's invoice.
  first_sent_at timestamptz,
  sent_payload jsonb check (jsonb_typeof(sent_payload) = 'object'),
  provider_sale_id text check (length(provider_sale_id) between 1 and 120),
  next_check_at timestamptz not null default now(),
  check_count integer not null default 0 check (check_count >= 0),
  receipt_number text, receipt_signature text, internal_data text, receipt_url text,
  taxable_amount numeric(16,4), tax_amount numeric(16,4),
  registered_at timestamptz,
  requested_by_actor_id uuid references public.actors(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, invoice_id),
  unique (connection_id, reference),
  foreign key (organization_id, invoice_id) references public.invoices (organization_id, id) on delete cascade,
  foreign key (organization_id, connection_id) references public.integration_connections (organization_id, id) on delete cascade,
  check (status <> 'REGISTERED' or (provider_sale_id is not null and receipt_number is not null and registered_at is not null)),
  check (status <> 'SENDING' or sent_at is not null)
);
-- One real tax invoice per invoice, whichever account sends it.
create unique index tax_invoices_one_live_idx on public.tax_invoices (organization_id, invoice_id) where mode = 'LIVE' and status <> 'STOPPED';
create index tax_invoices_open_idx on public.tax_invoices (connection_id, next_check_at) where status in ('WAITING','SENDING');
create index tax_invoices_attention_idx on public.tax_invoices (organization_id, updated_at) where status = 'NEEDS_ATTENTION';

create table public.tax_connection_runs (
  connection_id uuid primary key,
  organization_id uuid not null,
  next_run_at timestamptz not null default now(),
  wanted_at timestamptz,
  claimed_at timestamptz,
  lease_token uuid,
  lease_expires_at timestamptz,
  failure_count integer not null default 0 check (failure_count >= 0),
  stock_checked_at timestamptz,
  foreign key (organization_id, connection_id) references public.integration_connections (organization_id, id) on delete cascade
);
create index tax_connection_runs_due_idx on public.tax_connection_runs (next_run_at);

do $rls$
declare t text;
begin
  foreach t in array array['tax_item_details','tax_provider_items','tax_invoices','tax_connection_runs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)', t || '_service_only', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $rls$;

-- What ZRA registered never changes afterwards.
create function private.tax_invoice_kept()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'REGISTERED' and (to_jsonb(new) - 'updated_at') is distinct from (to_jsonb(old) - 'updated_at') then
    raise exception 'TAX_INVOICE_REGISTERED';
  end if;
  return new;
end $$;
create trigger tax_invoice_kept before update on public.tax_invoices for each row execute function private.tax_invoice_kept();

-- The number ZRA sees. ZRA turns down a number it has already had for the same taxpayer, from any system and without
-- saying why, and every system starts at INV-0001. Four characters of the connection keep ours apart.
create function private.tax_reference(p_invoice_number text, p_connection_id uuid, p_attempt integer)
returns text language sql immutable set search_path = '' as $$
  select p_invoice_number || '-' || upper(left(p_connection_id::text, 4)) || case when p_attempt > 1 then '-' || p_attempt else '' end
$$;

-- Ask for an invoice to be registered. Asking again while it is on its way, or done, changes nothing.
create function public.request_tax_invoice(p_organization_id uuid, p_actor_id uuid, p_invoice_id uuid, p_connection_id uuid, p_exchange_rate numeric default null)
returns public.tax_invoices language plpgsql security definer set search_path = '' set row_security = off as $$
declare v_invoice public.invoices%rowtype; v_row public.tax_invoices%rowtype; v_mode text; v_attempt integer;
begin
  perform private.sales_guard(p_organization_id, p_actor_id);
  select * into v_invoice from public.invoices where organization_id = p_organization_id and id = p_invoice_id for update;
  if not found then raise exception 'SALES_INVOICE_NOT_FOUND'; end if;
  select c.configuration->>'mode' into v_mode from public.integration_connections c
   where c.organization_id = p_organization_id and c.id = p_connection_id and c.provider_key = 'DIGITAX' and c.status = 'ACTIVE';
  if v_mode is null or v_mode not in ('TEST','LIVE') then raise exception 'TAX_NOT_CONNECTED'; end if;
  select * into v_row from public.tax_invoices where connection_id = p_connection_id and invoice_id = p_invoice_id for update;
  if found and v_row.status in ('WAITING','SENDING','REGISTERED') then return v_row; end if;
  if v_invoice.status <> 'ISSUED' then raise exception 'SALES_INVOICE_VOID'; end if;
  if exists (select 1 from public.credit_notes n where n.organization_id = p_organization_id and n.invoice_id = p_invoice_id) then
    raise exception 'TAX_INVOICE_CREDITED';
  end if;
  if v_mode = 'LIVE' and exists (select 1 from public.tax_invoices o where o.organization_id = p_organization_id and o.invoice_id = p_invoice_id
      and o.mode = 'LIVE' and o.status <> 'STOPPED' and o.connection_id <> p_connection_id) then
    raise exception 'TAX_INVOICE_ELSEWHERE';
  end if;
  if v_row.id is null then
    insert into public.tax_invoices (organization_id, invoice_id, connection_id, mode, reference, exchange_rate, requested_by_actor_id)
    values (p_organization_id, p_invoice_id, p_connection_id, v_mode, private.tax_reference(v_invoice.invoice_number, p_connection_id, 1), p_exchange_rate, p_actor_id)
    returning * into v_row;
  else
    -- A number ZRA turned down is used up. One that never left this server is not.
    v_attempt := v_row.attempt + case when v_row.sent_at is not null then 1 else 0 end;
    update public.tax_invoices t set status = 'WAITING', problem_code = null, problem_details = '{}'::jsonb, attempt = v_attempt,
      reference = private.tax_reference(v_invoice.invoice_number, p_connection_id, v_attempt),
      exchange_rate = coalesce(p_exchange_rate, t.exchange_rate),
      first_sent_at = case when v_attempt > v_row.attempt then null else t.first_sent_at end, sent_at = null, sent_payload = null, provider_sale_id = null,
      next_check_at = pg_catalog.now(), check_count = 0, requested_by_actor_id = p_actor_id, updated_at = pg_catalog.now()
    where t.id = v_row.id returning * into v_row;
  end if;
  insert into public.tax_connection_runs (connection_id, organization_id, next_run_at, wanted_at)
  values (p_connection_id, p_organization_id, pg_catalog.now(), pg_catalog.clock_timestamp())
  on conflict (connection_id) do update set next_run_at = excluded.next_run_at, wanted_at = excluded.wanted_at;
  return v_row;
end $$;

-- One server at a time does the tax work of one business.
create function public.claim_tax_connections(p_limit integer default 3, p_lease_seconds integer default 300)
returns table (connection_id uuid, organization_id uuid, credential_ciphertext text, mode text, lease_token uuid, failure_count integer, stock_checked_at timestamptz)
language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.tax_connection_runs (connection_id, organization_id)
  select c.id, c.organization_id from public.integration_connections c
   where c.provider_key = 'DIGITAX' and c.status = 'ACTIVE' and c.credential_ciphertext is not null
  on conflict on constraint tax_connection_runs_pkey do nothing;
  return query
  with due as (
    select k.connection_id from public.tax_connection_runs k
      join public.integration_connections c on c.organization_id = k.organization_id and c.id = k.connection_id
     where c.provider_key = 'DIGITAX' and c.status = 'ACTIVE' and c.credential_ciphertext is not null and c.sync_status <> 'ERROR'
       and k.next_run_at <= pg_catalog.now()
       and (k.lease_expires_at is null or k.lease_expires_at < pg_catalog.now())
     order by k.next_run_at limit greatest(1, least(coalesce(p_limit,3), 20))
     for update of k skip locked
  ), claimed as (
    update public.tax_connection_runs k set lease_token = gen_random_uuid(), claimed_at = pg_catalog.clock_timestamp(),
      lease_expires_at = pg_catalog.now() + make_interval(secs => greatest(30, least(coalesce(p_lease_seconds,300), 1800)))
      from due where k.connection_id = due.connection_id returning k.*
  )
  select x.connection_id, x.organization_id, c.credential_ciphertext, c.configuration->>'mode', x.lease_token, x.failure_count, x.stock_checked_at
    from claimed x join public.integration_connections c on c.organization_id = x.organization_id and c.id = x.connection_id;
end $$;

create function public.finish_tax_run(p_connection_id uuid, p_lease_token uuid, p_credential_used text, p_error_code text,
  p_next_run_at timestamptz, p_stock_checked boolean, p_sign_in_ended boolean)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare v_org uuid;
begin
  update public.tax_connection_runs k set lease_token = null, lease_expires_at = null,
    -- Someone pressed send while this turn was running: go again straight away.
    next_run_at = case when k.wanted_at > k.claimed_at then pg_catalog.now() else p_next_run_at end,
    failure_count = case when p_error_code is null then 0 else k.failure_count + 1 end,
    stock_checked_at = case when p_stock_checked then pg_catalog.now() else k.stock_checked_at end
  where k.connection_id = p_connection_id and k.lease_token = p_lease_token returning k.organization_id into v_org;
  if v_org is null then return false; end if;
  update public.integration_connections c set
    sync_status = case when p_error_code is null then 'HEALTHY' when p_sign_in_ended then 'ERROR' else 'DEGRADED' end,
    last_error_code = p_error_code, last_sync_at = case when p_error_code is null then pg_catalog.now() else c.last_sync_at end,
    updated_at = pg_catalog.now()
  where c.organization_id = v_org and c.id = p_connection_id and c.status = 'ACTIVE' and c.credential_ciphertext = p_credential_used;
  return true;
end $$;

-- What the provider's count should be. It takes goods off when an invoice is registered; this workspace takes them
-- off when they are handed over. So goods on registered invoices that are still on the shelf are already gone there.
-- For an invoice about to be sent (p_sending), goods handed over early must still be there for it to take off.
create function public.tax_stock_targets(p_organization_id uuid, p_connection_id uuid, p_sending uuid default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with lines as (
    select l.product_id, t.id = p_sending as sending, l.quantity_delivered,
           greatest(l.quantity - l.quantity_delivered - l.quantity_credited, 0) as left_on_shelf
      from public.tax_invoices t
      join public.invoices i on i.organization_id = t.organization_id and i.id = t.invoice_id and i.status = 'ISSUED'
      join public.sales_document_lines l on l.organization_id = i.organization_id and l.document_kind = 'INVOICE' and l.document_id = i.id
     where t.organization_id = p_organization_id and t.connection_id = p_connection_id and l.product_id is not null
       and (t.id is not distinct from p_sending or (t.status in ('SENDING','REGISTERED') and t.sent_at is not null))
  )
  select coalesce(jsonb_object_agg(d.product_id, greatest(0,
      coalesce((select sum(s.quantity) from public.stock_levels s where s.organization_id = d.organization_id and s.product_id = d.product_id), 0)
    - coalesce((select sum(l.left_on_shelf) from lines l where l.product_id = d.product_id and not coalesce(l.sending, false)), 0)
    + coalesce((select sum(l.quantity_delivered) from lines l where l.product_id = d.product_id and l.sending), 0))), '{}'::jsonb)
    from public.tax_item_details d where d.organization_id = p_organization_id and d.product_id is not null
$$;

-- An invoice ZRA holds cannot be quietly voided or credited here. Test registrations never lock a real record.
create function private.tax_invoice_guard()
returns trigger language plpgsql security definer set search_path = '' set row_security = off as $$
declare v_invoice uuid; v_row record; v_credit boolean := tg_table_name = 'credit_notes';
begin
  v_invoice := case when v_credit then (to_jsonb(new)->>'invoice_id')::uuid else (to_jsonb(new)->>'id')::uuid end;
  for v_row in select t.id, t.mode, t.status from public.tax_invoices t
      where t.organization_id = new.organization_id and t.invoice_id = v_invoice for update loop
    if v_row.mode = 'LIVE' and (v_row.status in ('SENDING','REGISTERED') or (v_credit and v_row.status = 'WAITING')) then
      raise exception '%', case when v_credit then 'SALES_TAX_CREDIT_UNAVAILABLE' else 'SALES_TAX_REGISTERED' end;
    end if;
    if v_row.status <> 'REGISTERED' then
      update public.tax_invoices set status = 'STOPPED', updated_at = pg_catalog.now() where id = v_row.id;
    end if;
  end loop;
  return new;
end $$;
create trigger tax_invoice_guard before update of status on public.invoices
  for each row when (new.status = 'VOID' and old.status is distinct from 'VOID') execute function private.tax_invoice_guard();
create trigger tax_invoice_guard before insert on public.credit_notes
  for each row execute function private.tax_invoice_guard();

revoke all on function private.tax_reference(text,uuid,integer), private.tax_invoice_kept(), private.tax_invoice_guard() from public, anon, authenticated, service_role;
revoke all on function public.request_tax_invoice(uuid,uuid,uuid,uuid,numeric), public.claim_tax_connections(integer,integer),
  public.finish_tax_run(uuid,uuid,text,text,timestamptz,boolean,boolean), public.tax_stock_targets(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.request_tax_invoice(uuid,uuid,uuid,uuid,numeric), public.claim_tax_connections(integer,integer),
  public.finish_tax_run(uuid,uuid,text,text,timestamptz,boolean,boolean), public.tax_stock_targets(uuid,uuid,uuid) to service_role;

commit;
