-- A finance correction never deletes an allocation. Keep its reference locked
-- against replay, mark it reversed, and append the compensating ledger event.
alter table public.collection_allocations add column reversed_at timestamptz;
alter table public.collection_events drop constraint collection_events_event_type_check;
alter table public.collection_events add constraint collection_events_event_type_check
 check (event_type in ('OBLIGATION_CREATED','ATTEMPT_CREATED','ATTEMPT_STATUS_CHANGED','PAYMENT_ALLOCATED','PAYMENT_REVERSED','OBLIGATION_DISPUTED','OBLIGATION_CLOSED','EXCEPTION_RAISED'));

create function public.correct_reversed_payment_allocation(
 p_org uuid,p_case uuid,p_actor uuid,p_note text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 v_case public.payment_reconciliation_cases%rowtype;
 v_allocation public.collection_allocations%rowtype;
 v_due public.collection_obligations%rowtype;
 v_at timestamptz:=now();
begin
 if p_org is null or p_case is null or p_actor is null or length(btrim(coalesce(p_note,''))) not between 1 and 1000
 then raise exception 'PAYMENT_REVERSAL_INVALID'; end if;
 select * into v_case from public.payment_reconciliation_cases
  where organization_id=p_org and id=p_case for update;
 if not found then raise exception 'PAYMENT_REVERSAL_NOT_FOUND'; end if;
 if v_case.details#>>'{statementEvidence,status}' is distinct from 'REVERSED' or v_case.status<>'DISPUTED'
   or v_case.collection_allocation_id is null or v_case.collection_obligation_id is null
 then raise exception 'PAYMENT_REVERSAL_NOT_POSTED'; end if;
 select * into v_due from public.collection_obligations
  where organization_id=p_org and id=v_case.collection_obligation_id for update;
 if not found then raise exception 'PAYMENT_REVERSAL_NOT_POSTED'; end if;
 select * into v_allocation from public.collection_allocations
  where organization_id=p_org and id=v_case.collection_allocation_id and obligation_id=v_due.id for update;
 if not found or v_allocation.attempt_id is not null or v_allocation.payment_reference is distinct from v_case.provider_transaction_reference
   or v_allocation.currency is distinct from v_case.currency or v_due.customer_id is distinct from v_case.customer_id
 then raise exception 'PAYMENT_REVERSAL_NOT_POSTED'; end if;
 if v_allocation.reversed_at is not null then
  if not exists(select 1 from public.collection_events where organization_id=p_org and idempotency_key='reversal:'||v_allocation.id)
  then raise exception 'PAYMENT_REVERSAL_NOT_POSTED'; end if;
  return jsonb_build_object('idempotent',true,'outstanding',v_due.amount_due-v_due.amount_allocated);
 end if;
 if v_due.amount_allocated<v_allocation.amount or v_due.status not in ('OPEN','PAID','PARTIALLY_PAID')
 then raise exception 'PAYMENT_REVERSAL_OBLIGATION_REVIEW'; end if;
 update public.collection_allocations set reversed_at=v_at where organization_id=p_org and id=v_allocation.id;
 update public.collection_obligations set amount_allocated=amount_allocated-v_allocation.amount,
  status=case when amount_allocated=v_allocation.amount then 'OPEN' else 'PARTIALLY_PAID' end,updated_at=v_at
  where organization_id=p_org and id=v_due.id returning * into v_due;
 insert into public.collection_events(organization_id,obligation_id,event_type,actor_id,source,idempotency_key,payload)
 values(p_org,v_due.id,'PAYMENT_REVERSED',p_actor,'USER','reversal:'||v_allocation.id,
  jsonb_build_object('allocationId',v_allocation.id,'paymentCheckId',p_case,'amount',v_allocation.amount,'currency',v_case.currency,'note',btrim(p_note),'statementEvidence',v_case.details->'statementEvidence'));
 update public.payment_reconciliation_cases set details=details||jsonb_build_object('balanceCorrection',jsonb_build_object('at',v_at,'by',p_actor,'note',btrim(p_note))),
  last_actor_id=p_actor,updated_at=v_at where organization_id=p_org and id=p_case;
 return jsonb_build_object('idempotent',false,'outstanding',v_due.amount_due-v_due.amount_allocated);
end $$;
revoke all on function public.correct_reversed_payment_allocation(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.correct_reversed_payment_allocation(uuid,uuid,uuid,text) to service_role;

-- The original allocation remains in the ledger for audit, but the same
-- payment reference must never register as a usable idempotent success again.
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
    if v_allocation.reversed_at is not null then raise exception 'COLLECTION_PAYMENT_REFERENCE_CONFLICT'; end if;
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


