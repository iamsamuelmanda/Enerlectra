-- Domain-owned collections ledger: obligations, attempts, allocations and immutable events.
create table if not exists public.collection_obligations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  customer_id uuid not null,
  external_reference text,
  description text not null check (length(btrim(description)) between 1 and 500),
  amount_due numeric(14,2) not null check (amount_due > 0),
  amount_allocated numeric(14,2) not null default 0 check (amount_allocated >= 0 and amount_allocated <= amount_due),
  currency text not null default 'ZMW' check (currency ~ '^[A-Z]{3}$'),
  due_at timestamptz,
  status text not null default 'OPEN' check (status in ('OPEN','PARTIALLY_PAID','PAID','DISPUTED','WRITTEN_OFF','CANCELLED')),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata)='object'),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id,id),
  foreign key (organization_id,customer_id) references public.customers(organization_id,id)
);
create index if not exists collection_obligations_due_idx
  on public.collection_obligations(organization_id,status,due_at) where status in ('OPEN','PARTIALLY_PAID');
create unique index if not exists collection_obligations_external_ref_idx
  on public.collection_obligations(organization_id,external_reference) where external_reference is not null;

create table if not exists public.collection_attempts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  obligation_id uuid not null,
  connection_id uuid,
  channel text not null check (channel in ('MOBILE_MONEY','BANK_TRANSFER','CASH','CARD','MANUAL')),
  amount_requested numeric(14,2) not null check (amount_requested > 0),
  currency text not null default 'ZMW' check (currency ~ '^[A-Z]{3}$'),
  provider_reference text,
  idempotency_key text not null,
  status text not null default 'CREATED' check (status in ('CREATED','PENDING','SUCCEEDED','FAILED','EXPIRED','CANCELLED','REVIEW_REQUIRED')),
  failure_code text,
  initiated_at timestamptz,
  confirmed_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id,obligation_id) references public.collection_obligations(organization_id,id),
  foreign key (organization_id,connection_id) references public.integration_connections(organization_id,id),
  unique (organization_id,idempotency_key),
  unique (organization_id,id)
);
create index if not exists collection_attempts_obligation_idx
  on public.collection_attempts(organization_id,obligation_id,created_at desc);

create table if not exists public.collection_allocations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  obligation_id uuid not null,
  attempt_id uuid,
  payment_reference text not null,
  amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'ZMW' check (currency ~ '^[A-Z]{3}$'),
  provider text,
  confirmed_at timestamptz not null,
  created_at timestamptz not null default now(),
  foreign key (organization_id,obligation_id) references public.collection_obligations(organization_id,id),
  foreign key (organization_id,attempt_id) references public.collection_attempts(organization_id,id),
  unique (organization_id,payment_reference)
);
create index if not exists collection_allocations_obligation_idx
  on public.collection_allocations(organization_id,obligation_id,confirmed_at desc);

create table if not exists public.collection_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  obligation_id uuid not null,
  attempt_id uuid,
  event_type text not null check (event_type in ('OBLIGATION_CREATED','ATTEMPT_CREATED','ATTEMPT_STATUS_CHANGED','PAYMENT_ALLOCATED','OBLIGATION_DISPUTED','OBLIGATION_CLOSED','EXCEPTION_RAISED')),
  actor_id uuid,
  source text not null check (source in ('USER','PROVIDER','SYSTEM')),
  idempotency_key text,
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload)='object'),
  occurred_at timestamptz not null default now(),
  foreign key (organization_id,obligation_id) references public.collection_obligations(organization_id,id),
  foreign key (organization_id,attempt_id) references public.collection_attempts(organization_id,id),
  unique (organization_id,idempotency_key)
);
create index if not exists collection_events_history_idx
  on public.collection_events(organization_id,obligation_id,occurred_at desc);

-- Collection events are the audit trail, not editable application state.
-- Corrections must be represented by a subsequent compensating event.
create or replace function public.reject_collection_event_mutation()
returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  raise exception 'COLLECTION_EVENT_APPEND_ONLY';
end $$;
drop trigger if exists collection_events_append_only on public.collection_events;
create trigger collection_events_append_only
  before update or delete on public.collection_events
  for each row execute function public.reject_collection_event_mutation();

alter table public.collection_obligations enable row level security;
alter table public.collection_obligations force row level security;
alter table public.collection_attempts enable row level security;
alter table public.collection_attempts force row level security;
alter table public.collection_allocations enable row level security;
alter table public.collection_allocations force row level security;
alter table public.collection_events enable row level security;
alter table public.collection_events force row level security;
do $$
declare t text;
begin
  foreach t in array array['collection_obligations','collection_attempts','collection_allocations','collection_events'] loop
    execute format('drop policy if exists %I on public.%I',t||'_service_only',t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)',t||'_service_only',t);
    execute format('revoke all on public.%I from anon, authenticated',t);
    execute format('grant all on public.%I to service_role',t);
  end loop;
end $$;

-- A confirmed provider payment is allocated atomically. Duplicate references are
-- idempotent; over-allocation and cross-tenant links are rejected.
create or replace function public.allocate_collection_payment(
  p_organization_id uuid, p_obligation_id uuid, p_attempt_id uuid,
  p_payment_reference text, p_amount numeric, p_currency text,
  p_provider text, p_confirmed_at timestamptz, p_actor_id uuid default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_obligation public.collection_obligations%rowtype; v_allocation public.collection_allocations%rowtype;
  v_attempt public.collection_attempts%rowtype;
begin
  if p_organization_id is null or p_obligation_id is null
     or length(btrim(coalesce(p_payment_reference,''))) not between 1 and 160
     or p_amount is null or p_amount <= 0 or p_amount <> round(p_amount,2)
     or p_currency is null or p_currency !~ '^[A-Z]{3}$'
     or p_confirmed_at is null then
    raise exception 'COLLECTION_PAYMENT_INVALID';
  end if;
  -- Serialize reuse of a provider reference across different obligations in one tenant.
  perform pg_advisory_xact_lock(hashtextextended(p_organization_id::text || ':' || p_payment_reference,0));
  select * into v_obligation from public.collection_obligations
    where organization_id=p_organization_id and id=p_obligation_id for update;
  if not found then raise exception 'COLLECTION_OBLIGATION_NOT_FOUND'; end if;
  select * into v_allocation from public.collection_allocations
    where organization_id=p_organization_id and payment_reference=p_payment_reference;
  if found then
    if v_allocation.obligation_id <> p_obligation_id or v_allocation.amount <> p_amount
       or v_allocation.currency <> p_currency or v_allocation.attempt_id is distinct from p_attempt_id
       or v_allocation.provider is distinct from p_provider then
      raise exception 'COLLECTION_PAYMENT_REFERENCE_CONFLICT';
    end if;
    return jsonb_build_object('allocationId',v_allocation.id,'idempotent',true,'amountAllocated',v_obligation.amount_allocated,'outstanding',v_obligation.amount_due-v_obligation.amount_allocated,'status',v_obligation.status);
  end if;
  if v_obligation.currency <> p_currency then raise exception 'COLLECTION_CURRENCY_MISMATCH'; end if;
  if v_obligation.status in ('DISPUTED','WRITTEN_OFF','CANCELLED','PAID') then raise exception 'COLLECTION_OBLIGATION_NOT_ALLOCATABLE'; end if;
  if v_obligation.amount_allocated + p_amount > v_obligation.amount_due then raise exception 'COLLECTION_OVER_ALLOCATION'; end if;
  if p_attempt_id is not null then
    select * into v_attempt from public.collection_attempts
      where organization_id=p_organization_id and id=p_attempt_id and obligation_id=p_obligation_id
      for update;
    if not found then raise exception 'COLLECTION_ATTEMPT_NOT_FOUND'; end if;
    if v_attempt.currency <> p_currency then raise exception 'COLLECTION_ATTEMPT_CURRENCY_MISMATCH'; end if;
    if v_attempt.status not in ('CREATED','PENDING') then raise exception 'COLLECTION_ATTEMPT_NOT_ALLOCATABLE'; end if;
    if coalesce((select sum(amount) from public.collection_allocations
        where organization_id=p_organization_id and attempt_id=p_attempt_id),0) + p_amount > v_attempt.amount_requested then
      raise exception 'COLLECTION_ATTEMPT_OVER_ALLOCATION';
    end if;
  end if;
  insert into public.collection_allocations(organization_id,obligation_id,attempt_id,payment_reference,amount,currency,provider,confirmed_at)
    values(p_organization_id,p_obligation_id,p_attempt_id,p_payment_reference,p_amount,p_currency,p_provider,p_confirmed_at)
    returning * into v_allocation;
  update public.collection_obligations set amount_allocated=amount_allocated+p_amount,
    status=case when amount_allocated+p_amount=amount_due then 'PAID' else 'PARTIALLY_PAID' end,updated_at=now()
    where id=p_obligation_id and organization_id=p_organization_id returning * into v_obligation;
  if p_attempt_id is not null then
    update public.collection_attempts a
      set status=case when (
        select coalesce(sum(x.amount),0) from public.collection_allocations x
        where x.organization_id=p_organization_id and x.attempt_id=p_attempt_id
      ) >= a.amount_requested then 'SUCCEEDED' else a.status end,
      confirmed_at=case when (
        select coalesce(sum(x.amount),0) from public.collection_allocations x
        where x.organization_id=p_organization_id and x.attempt_id=p_attempt_id
      ) >= a.amount_requested then p_confirmed_at else a.confirmed_at end,
      updated_at=now()
      where a.id=p_attempt_id and a.organization_id=p_organization_id;
  end if;
  insert into public.collection_events(organization_id,obligation_id,attempt_id,event_type,actor_id,source,idempotency_key,payload)
    values(p_organization_id,p_obligation_id,p_attempt_id,'PAYMENT_ALLOCATED',p_actor_id,case when p_provider is null then 'USER' else 'PROVIDER' end,
      'allocation:'||v_allocation.id::text,jsonb_build_object('allocationId',v_allocation.id,'reference',p_payment_reference,'amount',p_amount,'currency',p_currency));
  return jsonb_build_object('allocationId',v_allocation.id,'idempotent',false,'amountAllocated',v_obligation.amount_allocated,'outstanding',v_obligation.amount_due-v_obligation.amount_allocated,'status',v_obligation.status);
end $$;
revoke all on function public.allocate_collection_payment(uuid,uuid,uuid,text,numeric,text,text,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.allocate_collection_payment(uuid,uuid,uuid,text,numeric,text,text,timestamptz,uuid) to service_role;


-- Create an obligation and its initial audit event in one database transaction.
create or replace function public.create_collection_obligation(
  p_organization_id uuid, p_customer_id uuid, p_actor_id uuid,
  p_description text, p_amount_due numeric, p_currency text,
  p_due_at timestamptz default null, p_external_reference text default null
) returns public.collection_obligations
language plpgsql security definer set search_path=pg_catalog as $$
declare v_obligation public.collection_obligations%rowtype;
begin
  if p_organization_id is null or p_customer_id is null or p_actor_id is null
     or length(btrim(coalesce(p_description,''))) not between 1 and 500
     or p_amount_due is null or p_amount_due <= 0
     or p_amount_due <> round(p_amount_due,2)
     or p_currency !~ '^[A-Z]{3}$'
     or (p_external_reference is not null and length(btrim(p_external_reference)) not between 1 and 160) then
    raise exception 'COLLECTION_OBLIGATION_INVALID';
  end if;
  insert into public.collection_obligations(
    organization_id,customer_id,created_by,description,amount_due,currency,due_at,external_reference
  ) values (
    p_organization_id,p_customer_id,p_actor_id,btrim(p_description),p_amount_due,p_currency,p_due_at,nullif(btrim(p_external_reference),'')
  ) returning * into v_obligation;
  insert into public.collection_events(
    organization_id,obligation_id,event_type,actor_id,source,idempotency_key,payload
  ) values (
    p_organization_id,v_obligation.id,'OBLIGATION_CREATED',p_actor_id,'USER',
    'obligation-created:'||v_obligation.id::text,
    jsonb_build_object('customerId',p_customer_id,'amountDue',p_amount_due,'currency',p_currency)
  );
  return v_obligation;
end $$;
revoke all on function public.create_collection_obligation(uuid,uuid,uuid,text,numeric,text,timestamptz,text) from public,anon,authenticated;
grant execute on function public.create_collection_obligation(uuid,uuid,uuid,text,numeric,text,timestamptz,text) to service_role;


-- Create a collection attempt and its audit event atomically. This records intent;
-- it does not initiate a payment-provider request or imply money was received.
create or replace function public.create_collection_attempt(
  p_organization_id uuid,p_obligation_id uuid,p_actor_id uuid,
  p_amount_requested numeric,p_currency text,p_channel text,p_idempotency_key text
) returns public.collection_attempts
language plpgsql security definer set search_path=pg_catalog as $$
declare v_obligation public.collection_obligations%rowtype;
        v_attempt public.collection_attempts%rowtype;
begin
  if p_organization_id is null or p_obligation_id is null or p_actor_id is null
     or p_amount_requested is null or p_amount_requested<=0
     or p_amount_requested<>round(p_amount_requested,2)
     or p_currency !~ '^[A-Z]{3}$'
     or p_channel not in ('MOBILE_MONEY','BANK_TRANSFER','CASH','CARD','MANUAL')
     or length(btrim(coalesce(p_idempotency_key,''))) not between 1 and 200 then
    raise exception 'COLLECTION_ATTEMPT_INVALID';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_organization_id::text||':attempt:'||p_idempotency_key,0));
  select * into v_obligation from public.collection_obligations
    where organization_id=p_organization_id and id=p_obligation_id for update;
  if not found then raise exception 'COLLECTION_OBLIGATION_NOT_FOUND'; end if;
  select * into v_attempt from public.collection_attempts
    where organization_id=p_organization_id and idempotency_key=p_idempotency_key;
  if found then
    if v_attempt.obligation_id<>p_obligation_id or v_attempt.amount_requested<>p_amount_requested
       or v_attempt.currency<>p_currency or v_attempt.channel<>p_channel then
      raise exception 'COLLECTION_IDEMPOTENCY_CONFLICT';
    end if;
    return v_attempt;
  end if;
  if v_obligation.status in ('DISPUTED','WRITTEN_OFF','CANCELLED','PAID') then raise exception 'COLLECTION_OBLIGATION_NOT_COLLECTABLE'; end if;
  if v_obligation.currency<>p_currency then raise exception 'COLLECTION_CURRENCY_MISMATCH'; end if;
  if p_amount_requested>v_obligation.amount_due-v_obligation.amount_allocated then raise exception 'COLLECTION_ATTEMPT_EXCEEDS_BALANCE'; end if;
  insert into public.collection_attempts(organization_id,obligation_id,channel,amount_requested,currency,idempotency_key,created_by)
    values(p_organization_id,p_obligation_id,p_channel,p_amount_requested,p_currency,p_idempotency_key,p_actor_id)
    returning * into v_attempt;
  insert into public.collection_events(organization_id,obligation_id,attempt_id,event_type,actor_id,source,idempotency_key,payload)
    values(p_organization_id,p_obligation_id,v_attempt.id,'ATTEMPT_CREATED',p_actor_id,'USER',
      'attempt-created:'||v_attempt.id::text,
      jsonb_build_object('amountRequested',p_amount_requested,'currency',p_currency,'channel',p_channel));
  return v_attempt;
end $$;
revoke all on function public.create_collection_attempt(uuid,uuid,uuid,numeric,text,text,text) from public,anon,authenticated;
grant execute on function public.create_collection_attempt(uuid,uuid,uuid,numeric,text,text,text) to service_role;
