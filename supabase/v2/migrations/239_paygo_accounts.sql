-- 239: Pay-as-you-go accounts.
--
-- PAYGo operators sell a solar home system or appliance on a plan: a deposit,
-- then small payments that each buy days of use until the full price is paid.
-- Until now the payment side lived in payment checks and collections with no
-- account behind it. This adds the account:
-- - paygo_plans: deposit, days included with the deposit, price per day, full price;
-- - paygo_accounts: customer + device + plan, with the plan's prices copied
--   when the account opens, the amount paid, and the date the device is paid up to;
-- - paygo_payments: each payment, the days it bought and the new paid-up date,
--   optionally linked to a payment check (each check can be used once);
-- - paygo_tokens: tokens issued for the account (a hint, never the full code)
--   and how they were delivered.
-- Paying the full price marks the account paid off. A device past its paid-up
-- date is shown as out of credit; the server never pretends it was switched off.

insert into public.permissions (key, description) values
  ('paygo.read', 'See pay-as-you-go plans, accounts, payments and tokens.'),
  ('paygo.write', 'Open pay-as-you-go accounts and record payments and tokens.')
on conflict (key) do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id from public.roles r join public.permissions p on p.key in ('paygo.read','paygo.write')
where r.key in ('OWNER','OPERATOR','FINANCE') on conflict do nothing;
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id from public.roles r join public.permissions p on p.key = 'paygo.read'
where r.key in ('TECHNICIAN','VIEWER') on conflict do nothing;

create table public.paygo_plans (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  product_id uuid,
  deposit_amount numeric(14,2) not null check (deposit_amount >= 0),
  deposit_days integer not null default 0 check (deposit_days between 0 and 3650),
  daily_rate numeric(14,2) not null check (daily_rate > 0),
  full_price numeric(14,2) not null,
  currency text not null default 'ZMW' check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','ARCHIVED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, product_id) references public.stock_products(organization_id, id),
  check (full_price >= deposit_amount and full_price > 0)
);
create unique index paygo_plans_org_name_uq on public.paygo_plans (organization_id, lower(btrim(name)));
create index paygo_plans_product_idx on public.paygo_plans (organization_id, product_id) where product_id is not null;

create table public.paygo_accounts (
  id uuid primary key,
  organization_id uuid not null,
  account_number text not null check (length(btrim(account_number)) between 1 and 40),
  customer_id uuid not null,
  site_id uuid,
  asset_id uuid,
  plan_id uuid not null,
  status text not null default 'AWAITING_DEPOSIT' check (status in ('AWAITING_DEPOSIT','ACTIVE','PAID_OFF','REPOSSESSED','CANCELLED')),
  deposit_amount numeric(14,2) not null,
  deposit_days integer not null,
  daily_rate numeric(14,2) not null,
  full_price numeric(14,2) not null,
  currency text not null,
  amount_paid numeric(14,2) not null default 0 check (amount_paid >= 0),
  paid_until timestamptz,
  activated_at timestamptz,
  paid_off_at timestamptz,
  last_payment_at timestamptz,
  closed_reason text check (closed_reason is null or length(btrim(closed_reason)) between 3 and 1000),
  request_payload jsonb not null check (jsonb_typeof(request_payload) = 'object'),
  created_by_actor_id uuid not null references public.actors(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, customer_id) references public.customers(organization_id, id),
  foreign key (organization_id, site_id) references public.sites(organization_id, id),
  foreign key (organization_id, asset_id) references public.assets(organization_id, id),
  foreign key (organization_id, plan_id) references public.paygo_plans(organization_id, id)
);
create unique index paygo_accounts_number_uq on public.paygo_accounts (organization_id, upper(btrim(account_number)));
create unique index paygo_accounts_live_device_uq on public.paygo_accounts (organization_id, asset_id) where asset_id is not null and status in ('AWAITING_DEPOSIT','ACTIVE');
create index paygo_accounts_customer_idx on public.paygo_accounts (organization_id, customer_id);
create index paygo_accounts_plan_idx on public.paygo_accounts (organization_id, plan_id);
create index paygo_accounts_paid_until_idx on public.paygo_accounts (organization_id, paid_until) where status = 'ACTIVE';
create index paygo_accounts_site_idx on public.paygo_accounts (organization_id, site_id) where site_id is not null;
create index paygo_accounts_actor_fk_idx on public.paygo_accounts (created_by_actor_id);

create table public.paygo_payments (
  id uuid primary key,
  organization_id uuid not null,
  account_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  currency text not null,
  received_at timestamptz not null,
  payment_reference text check (payment_reference is null or length(btrim(payment_reference)) between 1 and 120),
  payment_check_id uuid,
  days_bought numeric(10,2) not null,
  paid_until_after timestamptz,
  status_after text not null,
  request_payload jsonb not null check (jsonb_typeof(request_payload) = 'object'),
  recorded_by_actor_id uuid not null references public.actors(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, account_id) references public.paygo_accounts(organization_id, id),
  foreign key (organization_id, payment_check_id) references public.payment_reconciliation_cases(organization_id, id)
);
create unique index paygo_payments_reference_uq on public.paygo_payments (organization_id, upper(btrim(payment_reference))) where payment_reference is not null;
create unique index paygo_payments_check_uq on public.paygo_payments (organization_id, payment_check_id) where payment_check_id is not null;
create index paygo_payments_account_idx on public.paygo_payments (organization_id, account_id, received_at desc);
create index paygo_payments_actor_fk_idx on public.paygo_payments (recorded_by_actor_id);

create table public.paygo_tokens (
  id uuid primary key,
  organization_id uuid not null,
  account_id uuid not null,
  payment_id uuid,
  token_hint text not null check (length(btrim(token_hint)) between 1 and 12),
  days integer check (days is null or days between 0 and 3650),
  delivered_via text not null check (delivered_via in ('SMS','WHATSAPP','CALL','IN_PERSON','PROVIDER')),
  delivery_status text not null default 'SENT' check (delivery_status in ('SENT','CONFIRMED','FAILED')),
  note text check (note is null or length(note) <= 1000),
  issued_by_actor_id uuid not null references public.actors(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, account_id) references public.paygo_accounts(organization_id, id),
  foreign key (organization_id, payment_id) references public.paygo_payments(organization_id, id)
);
create index paygo_tokens_account_idx on public.paygo_tokens (organization_id, account_id, created_at desc);
create index paygo_tokens_payment_idx on public.paygo_tokens (organization_id, payment_id) where payment_id is not null;
create index paygo_tokens_actor_fk_idx on public.paygo_tokens (issued_by_actor_id);

do $grants$
declare t text;
begin
  foreach t in array array['paygo_plans','paygo_accounts','paygo_payments','paygo_tokens'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
  end loop;
end $grants$;
grant select, insert, update on public.paygo_plans to service_role;
grant select on public.paygo_accounts, public.paygo_payments, public.paygo_tokens to service_role;

create or replace function private.paygo_guard(p_organization_id uuid, p_actor_id uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'paygo.write') then raise exception 'PAYGO_AUTHORITY_REQUIRED'; end if;
  if not exists (select 1 from public.organization_capabilities where organization_id = p_organization_id and capability_key = 'PAYGO' and status = 'ENABLED') then
    raise exception 'PAYGO_CAPABILITY_REQUIRED';
  end if;
end;
$$;
revoke all on function private.paygo_guard(uuid, uuid) from public, anon, authenticated;

create or replace function public.open_paygo_account(p_organization_id uuid, p_actor_id uuid, p_account_id uuid, p_payload jsonb)
returns public.paygo_accounts language plpgsql security definer set search_path = '' set row_security = off as $$
declare account public.paygo_accounts%rowtype; plan public.paygo_plans%rowtype; normalized jsonb;
  customer uuid; site uuid; asset uuid; number text;
begin
  if p_organization_id is null or p_actor_id is null or p_account_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('customerId','planId','accountNumber','siteId','assetId')) then
    raise exception 'PAYGO_ACCOUNT_INVALID';
  end if;
  perform private.paygo_guard(p_organization_id, p_actor_id);
  begin
    customer := (p_payload->>'customerId')::uuid;
    site := nullif(p_payload->>'siteId', '')::uuid;
    asset := nullif(p_payload->>'assetId', '')::uuid;
    select * into plan from public.paygo_plans where organization_id = p_organization_id and id = (p_payload->>'planId')::uuid;
  exception when invalid_text_representation then raise exception 'PAYGO_ACCOUNT_INVALID';
  end;
  number := nullif(btrim(coalesce(p_payload->>'accountNumber', '')), '');
  if number is null then number := 'PG-' || upper(substr(replace(p_account_id::text, '-', ''), 1, 8)); end if;
  normalized := jsonb_strip_nulls(jsonb_build_object('customerId', customer, 'planId', p_payload->>'planId', 'accountNumber', number, 'siteId', site, 'assetId', asset));
  select * into account from public.paygo_accounts where organization_id = p_organization_id and id = p_account_id;
  if found then
    if account.request_payload <> normalized then raise exception 'PAYGO_REQUEST_CONFLICT'; end if;
    return account;
  end if;
  if plan.id is null or plan.status <> 'ACTIVE' then raise exception 'PAYGO_PLAN_INVALID'; end if;
  if customer is null or not exists (select 1 from public.customers where organization_id = p_organization_id and id = customer and status = 'ACTIVE') then raise exception 'PAYGO_CUSTOMER_INVALID'; end if;
  if site is not null and not exists (select 1 from public.sites where organization_id = p_organization_id and id = site and status = 'ACTIVE' and (customer_id is null or customer_id = customer)) then raise exception 'PAYGO_SITE_INVALID'; end if;
  if asset is not null and not exists (select 1 from public.assets where organization_id = p_organization_id and id = asset and (customer_id is null or customer_id = customer) and (site is null or site_id is null or site_id = site)) then raise exception 'PAYGO_DEVICE_INVALID'; end if;
  insert into public.paygo_accounts (id, organization_id, account_number, customer_id, site_id, asset_id, plan_id, deposit_amount, deposit_days, daily_rate, full_price, currency, request_payload, created_by_actor_id)
  values (p_account_id, p_organization_id, number, customer, site, asset, plan.id, plan.deposit_amount, plan.deposit_days, plan.daily_rate, plan.full_price, plan.currency, normalized, p_actor_id)
  returning * into account;
  return account;
exception when unique_violation then
  if sqlerrm like '%paygo_accounts_number_uq%' then raise exception 'PAYGO_ACCOUNT_NUMBER_TAKEN'; end if;
  if sqlerrm like '%paygo_accounts_live_device_uq%' then raise exception 'PAYGO_DEVICE_ALREADY_ON_ACCOUNT'; end if;
  raise;
end;
$$;

create or replace function public.record_paygo_payment(p_organization_id uuid, p_actor_id uuid, p_payment_id uuid, p_payload jsonb)
returns public.paygo_payments language plpgsql security definer set search_path = '' set row_security = off as $$
declare payment public.paygo_payments%rowtype; account public.paygo_accounts%rowtype; check_row public.payment_reconciliation_cases%rowtype;
  amount numeric; received timestamptz; reference text; check_id uuid; normalized jsonb;
  before_paid numeric; after_paid numeric; days numeric; base timestamptz; new_status text; new_until timestamptz;
begin
  if p_organization_id is null or p_actor_id is null or p_payment_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('accountId','amount','receivedAt','reference','paymentCheckId')) then
    raise exception 'PAYGO_PAYMENT_INVALID';
  end if;
  perform private.paygo_guard(p_organization_id, p_actor_id);
  begin
    amount := round((p_payload->>'amount')::numeric, 2);
    received := coalesce(nullif(p_payload->>'receivedAt', '')::timestamptz, pg_catalog.now());
    check_id := nullif(p_payload->>'paymentCheckId', '')::uuid;
    select * into account from public.paygo_accounts where organization_id = p_organization_id and id = (p_payload->>'accountId')::uuid for update;
  exception when others then raise exception 'PAYGO_PAYMENT_INVALID';
  end;
  reference := nullif(btrim(coalesce(p_payload->>'reference', '')), '');
  if amount is null or amount <= 0 or amount > 100000000 then raise exception 'PAYGO_AMOUNT_INVALID'; end if;
  if received > pg_catalog.now() + interval '5 minutes' then raise exception 'PAYGO_PAYMENT_INVALID'; end if;
  normalized := jsonb_strip_nulls(jsonb_build_object('accountId', p_payload->>'accountId', 'amount', amount, 'receivedAt', received, 'reference', reference, 'paymentCheckId', check_id));
  select * into payment from public.paygo_payments where organization_id = p_organization_id and id = p_payment_id;
  if found then
    if payment.request_payload - 'receivedAt' <> normalized - 'receivedAt' then raise exception 'PAYGO_REQUEST_CONFLICT'; end if;
    return payment;
  end if;
  if account.id is null then raise exception 'PAYGO_ACCOUNT_NOT_FOUND'; end if;
  if account.status not in ('AWAITING_DEPOSIT','ACTIVE') then raise exception 'PAYGO_ACCOUNT_CLOSED'; end if;
  if check_id is not null then
    select * into check_row from public.payment_reconciliation_cases where organization_id = p_organization_id and id = check_id for update;
    if not found then raise exception 'PAYGO_PAYMENT_CHECK_INVALID'; end if;
    if check_row.currency <> account.currency or check_row.transaction_amount < amount
      or (check_row.customer_id is not null and check_row.customer_id <> account.customer_id) then raise exception 'PAYGO_PAYMENT_CHECK_MISMATCH'; end if;
  end if;

  before_paid := account.amount_paid;
  after_paid := least(before_paid + amount, account.full_price);
  days := (greatest(after_paid - account.deposit_amount, 0) - greatest(before_paid - account.deposit_amount, 0)) / account.daily_rate
    + case when before_paid < account.deposit_amount and after_paid >= account.deposit_amount then account.deposit_days else 0 end;
  days := round(days, 2);
  if after_paid >= account.full_price then
    new_status := 'PAID_OFF'; new_until := null;
  elsif after_paid >= account.deposit_amount then
    new_status := 'ACTIVE';
    base := greatest(coalesce(account.paid_until, received), received);
    new_until := base + make_interval(secs => (days * 86400)::double precision);
  else
    new_status := 'AWAITING_DEPOSIT'; new_until := null;
  end if;

  insert into public.paygo_payments (id, organization_id, account_id, amount, currency, received_at, payment_reference, payment_check_id, days_bought, paid_until_after, status_after, request_payload, recorded_by_actor_id)
  values (p_payment_id, p_organization_id, account.id, amount, account.currency, received, reference, check_id, days, new_until, new_status, normalized, p_actor_id)
  returning * into payment;
  update public.paygo_accounts set
    amount_paid = before_paid + amount,
    status = new_status,
    paid_until = new_until,
    activated_at = coalesce(activated_at, case when new_status in ('ACTIVE','PAID_OFF') then pg_catalog.now() end),
    paid_off_at = case when new_status = 'PAID_OFF' then pg_catalog.now() else paid_off_at end,
    last_payment_at = greatest(coalesce(last_payment_at, received), received),
    updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = account.id;
  if check_id is not null and check_row.customer_id is null then
    update public.payment_reconciliation_cases set customer_id = account.customer_id, updated_at = pg_catalog.now(), last_actor_id = p_actor_id
    where organization_id = p_organization_id and id = check_id;
  end if;
  return payment;
exception when unique_violation then
  if sqlerrm like '%paygo_payments_reference_uq%' then raise exception 'PAYGO_PAYMENT_DUPLICATE'; end if;
  if sqlerrm like '%paygo_payments_check_uq%' then raise exception 'PAYGO_PAYMENT_CHECK_USED'; end if;
  raise;
end;
$$;

create or replace function public.record_paygo_token(p_organization_id uuid, p_actor_id uuid, p_token_id uuid, p_payload jsonb)
returns public.paygo_tokens language plpgsql security definer set search_path = '' set row_security = off as $$
declare token public.paygo_tokens%rowtype; account public.paygo_accounts%rowtype; payment_id uuid; hint text; via text; token_days integer;
begin
  if p_organization_id is null or p_actor_id is null or p_token_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('accountId','paymentId','tokenHint','days','deliveredVia','deliveryStatus','note')) then
    raise exception 'PAYGO_TOKEN_INVALID';
  end if;
  perform private.paygo_guard(p_organization_id, p_actor_id);
  select * into token from public.paygo_tokens where organization_id = p_organization_id and id = p_token_id;
  if found then return token; end if;
  begin
    select * into account from public.paygo_accounts where organization_id = p_organization_id and id = (p_payload->>'accountId')::uuid;
    payment_id := nullif(p_payload->>'paymentId', '')::uuid;
    token_days := nullif(p_payload->>'days', '')::integer;
  exception when others then raise exception 'PAYGO_TOKEN_INVALID';
  end;
  if account.id is null then raise exception 'PAYGO_ACCOUNT_NOT_FOUND'; end if;
  if payment_id is not null and not exists (select 1 from public.paygo_payments where organization_id = p_organization_id and id = payment_id and account_id = account.id) then
    raise exception 'PAYGO_TOKEN_INVALID';
  end if;
  hint := btrim(coalesce(p_payload->>'tokenHint', ''));
  -- Keep a hint only: a full unlock code must not sit in Enerlectra.
  if length(hint) not between 1 and 12 then raise exception 'PAYGO_TOKEN_HINT_REQUIRED'; end if;
  via := coalesce(p_payload->>'deliveredVia', 'SMS');
  insert into public.paygo_tokens (id, organization_id, account_id, payment_id, token_hint, days, delivered_via, delivery_status, note, issued_by_actor_id)
  values (p_token_id, p_organization_id, account.id, payment_id, hint, token_days, via, coalesce(p_payload->>'deliveryStatus', 'SENT'),
    nullif(btrim(coalesce(p_payload->>'note', '')), ''), p_actor_id)
  returning * into token;
  return token;
exception when check_violation then raise exception 'PAYGO_TOKEN_INVALID';
end;
$$;

create or replace function public.close_paygo_account(p_organization_id uuid, p_actor_id uuid, p_account_id uuid, p_status text, p_reason text)
returns public.paygo_accounts language plpgsql security definer set search_path = '' set row_security = off as $$
declare account public.paygo_accounts%rowtype;
begin
  perform private.paygo_guard(p_organization_id, p_actor_id);
  if p_status not in ('REPOSSESSED','CANCELLED') then raise exception 'PAYGO_STATUS_INVALID'; end if;
  if p_reason is null or length(btrim(p_reason)) not between 3 and 1000 then raise exception 'PAYGO_REASON_REQUIRED'; end if;
  select * into account from public.paygo_accounts where organization_id = p_organization_id and id = p_account_id for update;
  if not found then raise exception 'PAYGO_ACCOUNT_NOT_FOUND'; end if;
  if account.status = p_status then return account; end if;
  if account.status not in ('AWAITING_DEPOSIT','ACTIVE') then raise exception 'PAYGO_ACCOUNT_CLOSED'; end if;
  update public.paygo_accounts set status = p_status, closed_reason = btrim(p_reason), paid_until = null, updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_account_id returning * into account;
  return account;
end;
$$;

do $fns$
declare f text;
begin
  foreach f in array array['open_paygo_account(uuid,uuid,uuid,jsonb)','record_paygo_payment(uuid,uuid,uuid,jsonb)','record_paygo_token(uuid,uuid,uuid,jsonb)','close_paygo_account(uuid,uuid,uuid,text,text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $fns$;
