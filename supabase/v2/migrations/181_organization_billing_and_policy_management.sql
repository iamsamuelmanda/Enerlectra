-- 181: tenant-scoped organisation billing records and immutable payment ledger.
-- Billing is tenant-scoped. Payment records are append-only and recorded only by
-- the authenticated server route after billing.manage has been verified.

create table public.organization_billing_profiles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null unique references public.organizations(id) on delete cascade,
  legal_name text not null default '',
  billing_email text not null default '',
  billing_phone text not null default '',
  tax_identifier text not null default '',
  billing_address text not null default '',
  currency text not null default 'ZMW' check (currency ~ '^[A-Z]{3}$'),
  updated_at timestamptz not null default now()
);

create table public.organization_subscriptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  plan_name text not null check (length(btrim(plan_name)) between 2 and 100),
  billing_interval text not null check (billing_interval in ('QUARTERLY','ANNUAL')),
  amount numeric(14,2) not null check (amount > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'PENDING' check (status in ('PENDING','ACTIVE','PAST_DUE','CANCELLED')),
  current_period_start date not null,
  current_period_end date not null,
  created_by_actor_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (current_period_end > current_period_start),
  unique (organization_id,id),
  foreign key (organization_id,created_by_actor_id)
    references public.memberships(organization_id,actor_id)
);
create unique index organization_subscriptions_one_open_idx
  on public.organization_subscriptions(organization_id)
  where status in ('PENDING','ACTIVE','PAST_DUE');
create index organization_subscriptions_org_created_idx
  on public.organization_subscriptions(organization_id,created_at desc);
create index organization_subscriptions_creator_tenant_idx
  on public.organization_subscriptions(organization_id,created_by_actor_id);

create table public.organization_billing_invoices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  subscription_id uuid,
  invoice_number text not null,
  description text not null check (length(btrim(description)) between 2 and 500),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  amount numeric(14,2) not null check (amount > 0),
  status text not null default 'ISSUED' check (status in ('ISSUED','PARTIALLY_PAID','PAID','VOID')),
  issued_at timestamptz not null default now(),
  due_at timestamptz not null,
  period_start date,
  period_end date,
  paid_at timestamptz,
  created_by_actor_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id,invoice_number),
  unique (organization_id,id),
  foreign key (organization_id,created_by_actor_id)
    references public.memberships(organization_id,actor_id),
  foreign key (organization_id,subscription_id)
    references public.organization_subscriptions(organization_id,id)
);
create index organization_billing_invoices_org_issued_idx
  on public.organization_billing_invoices(organization_id,issued_at desc);
create index organization_billing_invoices_creator_tenant_idx
  on public.organization_billing_invoices(organization_id,created_by_actor_id);
create unique index organization_billing_subscription_period_invoice_idx
  on public.organization_billing_invoices(organization_id,subscription_id,period_start,period_end)
  where subscription_id is not null and status <> 'VOID';

create table public.organization_billing_payments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  invoice_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  payment_method text not null check (payment_method in ('BANK_TRANSFER','MOBILE_MONEY','CASH','CARD','OTHER')),
  reference text,
  notes text not null default '',
  recorded_by_actor_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (organization_id,invoice_id)
    references public.organization_billing_invoices(organization_id,id),
  foreign key (organization_id,recorded_by_actor_id)
    references public.memberships(organization_id,actor_id)
);
create index organization_billing_payments_invoice_idx
  on public.organization_billing_payments(organization_id,invoice_id,created_at desc);
create index organization_billing_payments_actor_tenant_idx
  on public.organization_billing_payments(organization_id,recorded_by_actor_id);
create unique index organization_billing_payments_reference_idx
  on public.organization_billing_payments(organization_id,reference)
  where reference is not null and length(btrim(reference)) > 0;

alter table public.organization_billing_profiles enable row level security;
alter table public.organization_billing_profiles force row level security;
alter table public.organization_subscriptions enable row level security;
alter table public.organization_subscriptions force row level security;
alter table public.organization_billing_invoices enable row level security;
alter table public.organization_billing_invoices force row level security;
alter table public.organization_billing_payments enable row level security;
alter table public.organization_billing_payments force row level security;

create policy organization_billing_profiles_read on public.organization_billing_profiles
  for select to authenticated using (
    private.has_org_permission(organization_id,'billing.read')
    or private.has_org_permission(organization_id,'organization.manage')
  );
create policy organization_billing_profiles_manage on public.organization_billing_profiles
  for all to authenticated using (
    private.has_org_permission(organization_id,'billing.manage')
    or private.has_org_permission(organization_id,'organization.manage')
  ) with check (
    private.has_org_permission(organization_id,'billing.manage')
    or private.has_org_permission(organization_id,'organization.manage')
  );
create policy organization_subscriptions_read on public.organization_subscriptions
  for select to authenticated using (
    private.has_org_permission(organization_id,'billing.read')
    or private.has_org_permission(organization_id,'organization.manage')
  );
create policy organization_subscriptions_manage on public.organization_subscriptions
  for all to authenticated using (
    private.has_org_permission(organization_id,'billing.manage')
    or private.has_org_permission(organization_id,'organization.manage')
  ) with check (
    private.has_org_permission(organization_id,'billing.manage')
    or private.has_org_permission(organization_id,'organization.manage')
  );
create policy organization_billing_invoices_read on public.organization_billing_invoices
  for select to authenticated using (
    private.has_org_permission(organization_id,'billing.read')
    or private.has_org_permission(organization_id,'organization.manage')
  );
create policy organization_billing_invoices_manage on public.organization_billing_invoices
  for all to authenticated using (
    private.has_org_permission(organization_id,'billing.manage')
    or private.has_org_permission(organization_id,'organization.manage')
  ) with check (
    private.has_org_permission(organization_id,'billing.manage')
    or private.has_org_permission(organization_id,'organization.manage')
  );
create policy organization_billing_payments_read on public.organization_billing_payments
  for select to authenticated using (
    private.has_org_permission(organization_id,'billing.read')
    or private.has_org_permission(organization_id,'organization.manage')
  );

drop policy if exists organization_billing_profiles_manage on public.organization_billing_profiles;
drop policy if exists organization_subscriptions_manage on public.organization_subscriptions;
drop policy if exists organization_billing_invoices_manage on public.organization_billing_invoices;

revoke all on public.organization_billing_profiles,public.organization_subscriptions,
  public.organization_billing_invoices,public.organization_billing_payments from anon,authenticated;
grant select on public.organization_billing_profiles,public.organization_subscriptions,
  public.organization_billing_invoices,public.organization_billing_payments to authenticated;
grant all on public.organization_billing_profiles,public.organization_subscriptions,
  public.organization_billing_invoices,public.organization_billing_payments to service_role;

insert into public.permissions(key,description) values
  ('billing.read','Read organisation billing profile, subscription, invoices and payment records'),
  ('billing.manage','Manage billing profile, subscription and invoice payment records')
on conflict(key) do update set description=excluded.description;

insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.key in ('OWNER','FINANCE') and p.key='billing.read'
on conflict do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where r.key in ('OWNER','FINANCE') and p.key='billing.manage'
on conflict do nothing;

create or replace function public.record_organization_billing_payment(
  p_organization_id uuid,
  p_invoice_id uuid,
  p_amount numeric,
  p_payment_method text,
  p_reference text,
  p_notes text,
  p_actor_id uuid
) returns jsonb
language plpgsql
security definer
set search_path=''
as $function$
declare
  v_invoice public.organization_billing_invoices%rowtype;
  v_paid numeric(14,2);
  v_new_paid numeric(14,2);
  v_remaining numeric(14,2);
  v_payment_id uuid;
  v_status text;
begin
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount,2) then
    raise exception 'BILLING_PAYMENT_AMOUNT_INVALID';
  end if;
  if p_payment_method not in ('BANK_TRANSFER','MOBILE_MONEY','CASH','CARD','OTHER') then
    raise exception 'BILLING_PAYMENT_METHOD_INVALID';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE'
  ) then raise exception 'BILLING_ACTOR_NOT_ACTIVE_MEMBER'; end if;

  select * into v_invoice
  from public.organization_billing_invoices i
  where i.organization_id=p_organization_id and i.id=p_invoice_id
  for update;
  if not found then raise exception 'BILLING_INVOICE_NOT_FOUND'; end if;
  if v_invoice.status='VOID' then raise exception 'BILLING_INVOICE_VOID'; end if;
  if v_invoice.status='PAID' then raise exception 'BILLING_INVOICE_ALREADY_PAID'; end if;

  select coalesce(sum(p.amount),0)::numeric(14,2) into v_paid
  from public.organization_billing_payments p
  where p.organization_id=p_organization_id and p.invoice_id=p_invoice_id;
  v_remaining:=v_invoice.amount-v_paid;
  if p_amount>v_remaining then raise exception 'BILLING_PAYMENT_EXCEEDS_BALANCE'; end if;

  insert into public.organization_billing_payments(
    organization_id,invoice_id,amount,payment_method,reference,notes,recorded_by_actor_id
  ) values (
    p_organization_id,p_invoice_id,p_amount,p_payment_method,
    nullif(pg_catalog.btrim(coalesce(p_reference,'')),''),
    pg_catalog.left(pg_catalog.btrim(coalesce(p_notes,'')),1000),p_actor_id
  ) returning id into v_payment_id;

  v_new_paid:=v_paid+p_amount;
  v_remaining:=v_invoice.amount-v_new_paid;
  v_status:=case when v_remaining=0 then 'PAID' else 'PARTIALLY_PAID' end;
  update public.organization_billing_invoices
  set status=v_status,paid_at=case when v_status='PAID' then pg_catalog.now() else null end,updated_at=pg_catalog.now()
  where id=p_invoice_id and organization_id=p_organization_id;

  if v_status='PAID' and v_invoice.subscription_id is not null then
    update public.organization_subscriptions
    set status='ACTIVE',updated_at=pg_catalog.now()
    where id=v_invoice.subscription_id and organization_id=p_organization_id and status='PENDING';
  end if;

  return pg_catalog.jsonb_build_object(
    'paymentId',v_payment_id,'invoiceId',p_invoice_id,'status',v_status,
    'paidAmount',v_new_paid,'remainingAmount',v_remaining
  );
end
$function$;
revoke all on function public.record_organization_billing_payment(uuid,uuid,numeric,text,text,text,uuid) from public,anon,authenticated;
grant execute on function public.record_organization_billing_payment(uuid,uuid,numeric,text,text,text,uuid) to service_role;

create trigger organization_billing_payments_immutable
  before update or delete on public.organization_billing_payments
  for each row execute function private.reject_append_only_event_mutation();


-- Issue and renew a subscription invoice in one transaction. Locking the
-- subscription serializes concurrent renewal requests and prevents a period
-- from advancing without its corresponding invoice.
create or replace function public.issue_organization_subscription_invoice(
  p_organization_id uuid,
  p_subscription_id uuid,
  p_actor_id uuid,
  p_due_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path=pg_catalog
as $function$
declare
  v_subscription public.organization_subscriptions%rowtype;
  v_existing public.organization_billing_invoices%rowtype;
  v_invoice public.organization_billing_invoices%rowtype;
  v_period_start date;
  v_period_end date;
  v_invoice_number text;
begin
  if not exists (
    select 1 from public.memberships m
    where m.organization_id=p_organization_id
      and m.actor_id=p_actor_id
      and m.status='ACTIVE'
  ) then
    raise exception 'BILLING_ACTOR_NOT_ACTIVE_MEMBER';
  end if;

  select * into v_subscription
  from public.organization_subscriptions s
  where s.organization_id=p_organization_id and s.id=p_subscription_id
  for update;

  if not found then raise exception 'BILLING_SUBSCRIPTION_NOT_FOUND'; end if;
  if v_subscription.status not in ('PENDING','ACTIVE','PAST_DUE') then
    raise exception 'BILLING_SUBSCRIPTION_STATUS_INVALID';
  end if;

  v_period_start:=v_subscription.current_period_start;
  v_period_end:=v_subscription.current_period_end;

  select * into v_existing
  from public.organization_billing_invoices i
  where i.organization_id=p_organization_id
    and i.subscription_id=p_subscription_id
    and i.period_start=v_period_start
    and i.period_end=v_period_end
    and i.status<>'VOID'
  for update;

  if found then
    if v_existing.status<>'PAID' then
      raise exception 'BILLING_PERIOD_ALREADY_INVOICED';
    end if;

    v_period_start:=v_subscription.current_period_end;
    v_period_end:=case
      when v_subscription.billing_interval='QUARTERLY'
        then (v_period_start + interval '3 months')::date
      else (v_period_start + interval '1 year')::date
    end;

    update public.organization_subscriptions
    set current_period_start=v_period_start,
        current_period_end=v_period_end,
        updated_at=pg_catalog.now()
    where organization_id=p_organization_id and id=p_subscription_id;
  end if;

  v_invoice_number:='ENE-' || extract(year from current_date)::text || '-' ||
    upper(substr(replace(gen_random_uuid()::text,'-',''),1,10));

  insert into public.organization_billing_invoices(
    organization_id,subscription_id,invoice_number,description,currency,amount,
    status,due_at,period_start,period_end,created_by_actor_id
  ) values (
    p_organization_id,p_subscription_id,v_invoice_number,
    v_subscription.plan_name || ' — ' || lower(v_subscription.billing_interval) || ' subscription',
    v_subscription.currency,v_subscription.amount,'ISSUED',
    coalesce(p_due_at,pg_catalog.now()+interval '14 days'),
    v_period_start,v_period_end,p_actor_id
  ) returning * into v_invoice;

  return pg_catalog.to_jsonb(v_invoice);
end
$function$;

revoke all on function public.issue_organization_subscription_invoice(uuid,uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.issue_organization_subscription_invoice(uuid,uuid,uuid,timestamptz) to service_role;
