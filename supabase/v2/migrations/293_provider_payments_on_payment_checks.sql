-- 293: a payment confirmed by a provider follows the same path as every other payment.
-- A business asks for a payment against an amount owed, its own provider account collects it, and the confirmed
-- result reduces that amount once and opens one payment check, where the settlement and its fee are matched.
-- Nothing here moves money: it records what a provider or a merchant statement reported.
begin;

alter table public.integration_mobile_money_collections
  add column environment text check (environment in ('sandbox','production')),
  add column posted_at timestamptz,
  add column posting_note text;
comment on column public.integration_mobile_money_collections.environment is 'Which provider account the request was sent to. Sandbox money is never real.';

alter table public.payment_reconciliation_cases
  add column provider_fee_amount numeric(14,2) check (provider_fee_amount is null or provider_fee_amount >= 0);
comment on column public.payment_reconciliation_cases.provider_fee_amount is 'What the provider kept. Settlement plus fee equals the payment when nothing is missing.';

create unique index if not exists collection_attempts_provider_request_once
  on public.collection_attempts (organization_id, connection_id, provider_reference)
  where connection_id is not null and provider_reference is not null;
create index if not exists mobile_money_collections_waiting_idx
  on public.integration_mobile_money_collections (last_reconciled_at nulls first)
  where status = 'pending' or posted_at is null;

-- Payments finished before this change were never linked to an amount owed; leave them as they are.
update public.integration_mobile_money_collections set posted_at = pg_catalog.now(), posting_note = 'BEFORE_POSTING'
  where status <> 'pending';

-- Reserve one request against one amount owed. Only the caller that gets created=true may contact the provider.
create function public.reserve_payment_request(
  p_org uuid, p_obligation uuid, p_actor uuid, p_connection uuid, p_reference text,
  p_amount numeric, p_phone text, p_operator text, p_environment text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_attempt public.collection_attempts%rowtype;
  v_collection public.integration_mobile_money_collections%rowtype;
begin
  if p_environment not in ('sandbox','production') or length(btrim(coalesce(p_reference,''))) not between 1 and 100 then
    raise exception 'PAYMENT_REQUEST_INVALID';
  end if;
  perform 1 from public.integration_connections where organization_id=p_org and id=p_connection and status='ACTIVE';
  if not found then raise exception 'PAYMENT_REQUEST_CONNECTION_NOT_FOUND'; end if;
  -- The amount owed is locked first, so two people asking at once cannot both charge the customer.
  perform 1 from public.collection_obligations where organization_id=p_org and id=p_obligation for update;
  if not found then raise exception 'COLLECTION_OBLIGATION_NOT_FOUND'; end if;

  select * into v_attempt from public.collection_attempts
    where organization_id=p_org and connection_id=p_connection and provider_reference=p_reference;
  if found then
    select * into v_collection from public.integration_mobile_money_collections
      where organization_id=p_org and connection_id=p_connection and reference=p_reference;
    if v_attempt.obligation_id<>p_obligation or v_attempt.amount_requested<>p_amount
      or v_collection.phone is distinct from p_phone or v_collection.operator is distinct from p_operator
    then raise exception 'PAYMENT_REQUEST_CONFLICT'; end if;
    return jsonb_build_object('created',false,'attemptId',v_attempt.id,'status',v_collection.status,'failureReason',v_collection.failure_reason);
  end if;

  if exists (select 1 from public.collection_attempts a
    join public.integration_mobile_money_collections c
      on c.organization_id=a.organization_id and c.connection_id=a.connection_id and c.reference=a.provider_reference
    where a.organization_id=p_org and a.obligation_id=p_obligation and a.status in ('CREATED','PENDING') and c.status in ('pending','pay-offline'))
  then raise exception 'PAYMENT_REQUEST_ALREADY_WAITING'; end if;

  v_attempt := public.create_collection_attempt(p_org,p_obligation,p_actor,p_amount,'ZMW','MOBILE_MONEY','payment-request:'||p_connection||':'||p_reference);
  insert into public.integration_mobile_money_collections
    (organization_id,connection_id,reference,amount,currency,phone,operator,status,environment)
    values (p_org,p_connection,p_reference,p_amount,'ZMW',p_phone,p_operator,'pending',p_environment);
  update public.collection_attempts
    set connection_id=p_connection, provider_reference=p_reference, status='PENDING', initiated_at=now(), updated_at=now()
    where organization_id=p_org and id=v_attempt.id;
  return jsonb_build_object('created',true,'attemptId',v_attempt.id,'status','pending','failureReason',null);
end $$;

-- Record a provider's final answer once. Safe to call again for the same payment.
-- p_test_balance: sandbox money may reduce a balance only in the workspace set aside for testing.
create function public.post_provider_collection(
  p_org uuid, p_connection uuid, p_reference text, p_environment text, p_test_balance boolean default false
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_collection public.integration_mobile_money_collections%rowtype;
  v_connection public.integration_connections%rowtype;
  v_attempt public.collection_attempts%rowtype;
  v_case public.payment_reconciliation_cases%rowtype;
  v_customer uuid; v_obligation uuid; v_actor uuid; v_ref text; v_test boolean; v_found integer; v_id uuid;
  v_note text; v_result jsonb; v_confirmation jsonb; v_name text;
begin
  select * into v_collection from public.integration_mobile_money_collections
    where organization_id=p_org and connection_id=p_connection and reference=p_reference for update;
  if not found then raise exception 'PROVIDER_COLLECTION_NOT_FOUND'; end if;
  if v_collection.status not in ('successful','failed') then return jsonb_build_object('outcome','WAITING'); end if;
  if v_collection.posted_at is not null then
    select id into v_id from public.payment_reconciliation_cases
      where organization_id=p_org and details#>>'{providerConfirmation,collectionId}'=v_collection.id::text;
    return jsonb_build_object('outcome',case when v_collection.status='failed' then 'FAILED' when v_collection.posting_note is null then 'POSTED' else 'REVIEW' end,
      'idempotent',true,'paymentCheckId',v_id,'note',v_collection.posting_note);
  end if;
  select * into strict v_connection from public.integration_connections where organization_id=p_org and id=p_connection;
  select * into v_attempt from public.collection_attempts
    where organization_id=p_org and connection_id=p_connection and provider_reference=p_reference for update;

  if v_collection.status='failed' then
    if v_attempt.id is not null and v_attempt.status in ('CREATED','PENDING') then
      update public.collection_attempts set status='FAILED', failure_code=v_collection.failure_reason, updated_at=now() where id=v_attempt.id;
      insert into public.collection_events(organization_id,obligation_id,attempt_id,event_type,source,idempotency_key,payload)
        values(p_org,v_attempt.obligation_id,v_attempt.id,'ATTEMPT_STATUS_CHANGED','PROVIDER','attempt-failed:'||v_attempt.id,
          jsonb_build_object('status','FAILED','failureCode',v_collection.failure_reason,'provider',v_connection.provider_key));
    end if;
    update public.integration_mobile_money_collections set posted_at=now() where id=v_collection.id;
    return jsonb_build_object('outcome','FAILED','idempotent',false);
  end if;

  v_test := coalesce(v_collection.environment,p_environment,'production')='sandbox';
  v_ref := coalesce(nullif(btrim(v_collection.provider_reference),''),v_collection.reference);
  if v_attempt.id is not null then
    v_obligation := v_attempt.obligation_id; v_actor := v_attempt.created_by;
    select customer_id into v_customer from public.collection_obligations where organization_id=p_org and id=v_obligation;
  end if;
  if v_actor is null then
    select m.actor_id into v_actor from public.memberships m
      join public.membership_roles mr on mr.membership_id=m.id join public.roles r on r.id=mr.role_id
      where m.organization_id=p_org and m.status='ACTIVE' and r.key='OWNER' order by m.created_at limit 1;
  end if;
  v_confirmation := jsonb_build_object('collectionId',v_collection.id,'connectionId',p_connection,'requestReference',v_collection.reference,
    'providerReference',v_collection.provider_reference,'operator',v_collection.operator,'confirmedAt',coalesce(v_collection.completed_at,now()),
    'recordedAt',now(),'testMoney',v_test);
  v_name := case v_collection.operator when 'mtn' then 'MTN MoMo' when 'airtel' then 'Airtel Money' else 'Zamtel Kwacha' end;

  -- The same payment may already be here: noted by staff, or on an imported statement. Use that record, not a second one.
  perform pg_advisory_xact_lock(hashtextextended(p_org::text||':'||v_ref,0));
  select count(*) into v_found from public.payment_reconciliation_cases
    where organization_id=p_org and provider_transaction_reference in (v_ref,v_collection.reference);
  if v_found=1 then
    select * into v_case from public.payment_reconciliation_cases
      where organization_id=p_org and provider_transaction_reference in (v_ref,v_collection.reference) for update;
    if v_case.transaction_amount<>v_collection.amount or v_case.currency<>v_collection.currency
      or v_case.details ? 'providerConfirmation' or v_case.details#>>'{statementEvidence,status}'='REVERSED'
      or (v_customer is not null and v_case.customer_id is not null and v_case.customer_id<>v_customer)
      or (v_obligation is not null and v_case.collection_obligation_id is not null and v_case.collection_obligation_id<>v_obligation)
      or v_test
    then v_note := 'REFERENCE_ALREADY_USED'; v_case := null; end if;
  elsif v_found>1 then v_note := 'REFERENCE_ALREADY_USED'; end if;

  if v_case.id is not null then
    update public.payment_reconciliation_cases
      set details=details||jsonb_build_object('providerConfirmation',v_confirmation),
        customer_id=coalesce(customer_id,v_customer), collection_obligation_id=coalesce(collection_obligation_id,v_obligation), updated_at=now()
      where id=v_case.id returning * into v_case;
  else
    insert into public.payment_reconciliation_cases(id,organization_id,provider_key,provider_transaction_reference,transaction_amount,currency,
        title,details,customer_id,collection_obligation_id,created_by,last_actor_id)
      values(v_collection.id,p_org,v_connection.provider_key,
        case when v_note is null then v_ref else v_collection.reference end,v_collection.amount,v_collection.currency,
        case when v_test then 'Test payment · ' else '' end||v_name||' · '||v_ref,
        jsonb_build_object('providerConfirmation',v_confirmation),v_customer,v_obligation,v_actor,v_actor)
      returning * into v_case;
  end if;

  if v_attempt.id is not null then
    if v_note is null and v_case.collection_allocation_id is null and (not v_test or p_test_balance) then
      begin
        v_result := public.allocate_collection_payment(p_org,v_obligation,v_attempt.id,v_case.provider_transaction_reference,
          v_collection.amount,v_collection.currency,v_connection.provider_key,coalesce(v_collection.completed_at,now()),null);
        update public.payment_reconciliation_cases set collection_allocation_id=(v_result->>'allocationId')::uuid where id=v_case.id;
      exception when raise_exception then
        -- The money is real even when the balance cannot take it, for example when it was already paid another way.
        v_note := sqlerrm;
      end;
    else
      update public.collection_attempts set status='SUCCEEDED', confirmed_at=coalesce(v_collection.completed_at,now()), updated_at=now()
        where id=v_attempt.id and v_note is null;
    end if;
    if v_note is not null then
      update public.collection_attempts set status='REVIEW_REQUIRED', updated_at=now() where id=v_attempt.id;
      insert into public.collection_events(organization_id,obligation_id,attempt_id,event_type,source,idempotency_key,payload)
        values(p_org,v_obligation,v_attempt.id,'EXCEPTION_RAISED','PROVIDER','payment-review:'||v_collection.id,
          jsonb_build_object('reason',v_note,'paymentCheckId',v_case.id,'amount',v_collection.amount,'currency',v_collection.currency));
    end if;
  end if;
  update public.payment_reconciliation_cases
    set details=details||jsonb_build_object('providerConfirmation',v_confirmation||jsonb_build_object('reviewReason',v_note)) where id=v_case.id;
  update public.integration_mobile_money_collections set posted_at=now(), posting_note=v_note where id=v_collection.id;
  return jsonb_build_object('outcome',case when v_note is null then 'POSTED' else 'REVIEW' end,'idempotent',false,
    'paymentCheckId',v_case.id,'applied',v_result is not null,'note',v_note);
end $$;

-- What the customer paid comes off what they owe. The provider's fee is the business's cost, not the customer's debt.
create or replace function public.apply_payment_check_to_obligation(
 p_organization_id uuid, p_case_id uuid, p_actor_id uuid
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_case public.payment_reconciliation_cases%rowtype; v_amount numeric; v_result jsonb; v_due public.collection_obligations%rowtype;
begin
 select * into v_case from public.payment_reconciliation_cases
  where organization_id=p_organization_id and id=p_case_id for update;
 if not found then raise exception 'PAYMENT_CHECK_NOT_FOUND'; end if;
 if v_case.collection_obligation_id is null then raise exception 'PAYMENT_APPLY_OBLIGATION_REQUIRED'; end if;
 -- A payment the provider confirmed is applied when it arrives. Asking again changes nothing.
 if v_case.collection_allocation_id is not null and v_case.details ? 'providerConfirmation' then
  select * into v_due from public.collection_obligations where organization_id=p_organization_id and id=v_case.collection_obligation_id;
  return jsonb_build_object('allocationId',v_case.collection_allocation_id,'idempotent',true,'amountAllocated',v_due.amount_allocated,
   'outstanding',v_due.amount_due-v_due.amount_allocated,'status',v_due.status,'amountApplied',v_case.transaction_amount);
 end if;
 if v_case.details#>>'{providerConfirmation,testMoney}'='true' then raise exception 'PAYMENT_APPLY_TEST_MONEY'; end if;
 if v_case.status not in ('MATCHED','PARTIALLY_MATCHED','RESOLVED') or v_case.settlement_amount is null then
  raise exception 'PAYMENT_APPLY_NOT_SETTLED';
 end if;
 -- Only money that actually settled is applied: the full amount for a match, the settled part for a partial match.
 v_amount:=least(v_case.settlement_amount+coalesce(v_case.provider_fee_amount,0), v_case.transaction_amount);
 v_result:=public.allocate_collection_payment(p_organization_id, v_case.collection_obligation_id, null,
  v_case.provider_transaction_reference, v_amount, upper(v_case.currency), v_case.provider_key, now(), p_actor_id);
 update public.payment_reconciliation_cases
  set collection_allocation_id=(v_result->>'allocationId')::uuid, last_actor_id=p_actor_id, updated_at=now()
  where organization_id=p_organization_id and id=p_case_id and collection_allocation_id is distinct from (v_result->>'allocationId')::uuid;
 return v_result||jsonb_build_object('amountApplied', v_amount);
end;
$$;

-- A reversal can also undo a payment that came from a provider request.
create or replace function public.correct_reversed_payment_allocation(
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
 if not found or (v_allocation.attempt_id is not null and not v_case.details ? 'providerConfirmation') or v_allocation.payment_reference is distinct from v_case.provider_transaction_reference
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
 insert into public.collection_events(organization_id,obligation_id,attempt_id,event_type,actor_id,source,idempotency_key,payload)
 values(p_org,v_due.id,v_allocation.attempt_id,'PAYMENT_REVERSED',p_actor,'USER','reversal:'||v_allocation.id,
  jsonb_build_object('allocationId',v_allocation.id,'paymentCheckId',p_case,'amount',v_allocation.amount,'currency',v_case.currency,'note',btrim(p_note),'statementEvidence',v_case.details->'statementEvidence'));
 update public.payment_reconciliation_cases set details=details||jsonb_build_object('balanceCorrection',jsonb_build_object('at',v_at,'by',p_actor,'note',btrim(p_note))),
  last_actor_id=p_actor,updated_at=v_at where organization_id=p_org and id=p_case;
 return jsonb_build_object('idempotent',false,'outstanding',v_due.amount_due-v_due.amount_allocated);
end $$;

revoke all on function public.reserve_payment_request(uuid,uuid,uuid,uuid,text,numeric,text,text,text) from public,anon,authenticated;
revoke all on function public.post_provider_collection(uuid,uuid,text,text,boolean) from public,anon,authenticated;
grant execute on function public.reserve_payment_request(uuid,uuid,uuid,uuid,text,numeric,text,text,text) to service_role;
grant execute on function public.post_provider_collection(uuid,uuid,text,text,boolean) to service_role;

commit;
