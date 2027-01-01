-- 298: one payment reference is one payment, however it was typed.
-- "TL-BANK-1" and "tl-bank-1" were two payments on an invoice, so the same money could be counted twice. It was the same
-- for every way of paying: mobile money, bank, cash and card. A provider's answer or a statement line that differed from a
-- colleague's note only in capitals or spaces also made a second payment check.
-- Capitals and spaces no longer matter when references are compared. What people typed is kept, and no record is changed.
begin;
set local lock_timeout = '5s';

create or replace function private.payment_reference_key(p_reference text)
returns text language sql immutable set search_path to '' as $function$
  select nullif(upper(regexp_replace(p_reference, '\s', '', 'g')), '');
$function$;
revoke all on function private.payment_reference_key(text) from public, anon, authenticated, service_role;

-- The server finds a payment check by this. It always follows the reference and cannot be written.
alter table public.payment_reconciliation_cases add column reference_key text
  generated always as (nullif(upper(regexp_replace(provider_transaction_reference, '\s', '', 'g')), '')) stored;
create index payment_checks_reference_key_idx on public.payment_reconciliation_cases (organization_id, reference_key);

drop index if exists public.collection_allocations_reference_any_case_idx;
create index collection_allocations_reference_key_idx
  on public.collection_allocations (organization_id, (nullif(upper(regexp_replace(payment_reference, '\s', '', 'g')), '')));
create index paygo_payments_reference_key_idx
  on public.paygo_payments (organization_id, (nullif(upper(regexp_replace(payment_reference, '\s', '', 'g')), '')));

create or replace function private.payment_counted_once()
returns trigger language plpgsql security definer set search_path to '' set row_security to 'off' as $function$
declare reference text := private.payment_reference_key(new.payment_reference);
begin
  if reference is not null then
    -- Two people saving the same reference at the same moment take turns.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payment-once:' || new.organization_id::text || ':' || reference, 0));
  end if;
  if tg_table_name = 'paygo_payments' then
    if reference is not null and (exists (select 1 from public.collection_allocations a
        where a.organization_id = new.organization_id and nullif(upper(regexp_replace(a.payment_reference, '\s', '', 'g')), '') = reference)
      or exists (select 1 from public.paygo_payments p
        where p.organization_id = new.organization_id and p.id <> new.id and nullif(upper(regexp_replace(p.payment_reference, '\s', '', 'g')), '') = reference)) then
      raise exception 'PAYGO_PAYMENT_DUPLICATE';
    end if;
    if new.payment_check_id is not null and exists (select 1 from public.payment_reconciliation_cases c
        where c.organization_id = new.organization_id and c.id = new.payment_check_id and c.collection_allocation_id is not null) then
      raise exception 'PAYGO_PAYMENT_CHECK_USED';
    end if;
  elsif reference is not null and (exists (select 1 from public.paygo_payments p
      where p.organization_id = new.organization_id and nullif(upper(regexp_replace(p.payment_reference, '\s', '', 'g')), '') = reference)
    or exists (select 1 from public.collection_allocations a
      where a.organization_id = new.organization_id and a.id <> new.id and nullif(upper(regexp_replace(a.payment_reference, '\s', '', 'g')), '') = reference)) then
    raise exception 'COLLECTION_PAYMENT_REFERENCE_CONFLICT';
  end if;
  return new;
end;
$function$;
revoke all on function private.payment_counted_once() from public, anon, authenticated, service_role;

-- As in 293, except that the payment already noted is found however its reference was typed.
create or replace function public.post_provider_collection(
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
    where organization_id=p_org and reference_key in (private.payment_reference_key(v_ref),private.payment_reference_key(v_collection.reference));
  if v_found=1 then
    select * into v_case from public.payment_reconciliation_cases
      where organization_id=p_org and reference_key in (private.payment_reference_key(v_ref),private.payment_reference_key(v_collection.reference)) for update;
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
revoke all on function public.post_provider_collection(uuid,uuid,text,text,boolean) from public, anon, authenticated;
grant execute on function public.post_provider_collection(uuid,uuid,text,text,boolean) to service_role;

-- A colleague noting a payment that is already noted is told so, instead of leaving finance two to work out.
CREATE OR REPLACE FUNCTION public.record_staff_payment_evidence(p_org uuid, p_source text, p_source_id uuid, p_actor uuid, p_request uuid, p_obligation uuid, p_amount numeric, p_currency text, p_paid_at timestamp with time zone, p_method text, p_provider text, p_merchant text, p_reference text)
 RETURNS payment_reconciliation_cases
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_customer uuid;
  v_case uuid;
  v_obligation uuid:=p_obligation;
  v_due public.collection_obligations%rowtype;
  v_payment public.payment_reconciliation_cases%rowtype;
  v_reference text:=nullif(btrim(p_reference),'');
  v_provider text:=lower(nullif(btrim(p_provider),''));
  v_merchant text:=nullif(btrim(p_merchant),'');
  v_record jsonb;
begin
  if p_org is null or p_actor is null or p_request is null or p_amount is null
    or p_amount not between 0.01 and 999999999999.99 or p_amount<>round(p_amount,2)
    or p_currency is null or p_currency !~ '^[A-Z]{3}$' or p_paid_at is null
    or not isfinite(p_paid_at) or p_paid_at>now()
    or p_method is null or p_method not in ('CASH','MOBILE_MONEY','BANK_TRANSFER','CARD','OTHER')
    or length(v_reference)>160 or length(v_provider)>100 or length(v_merchant)>160
    or (v_merchant is not null and (v_provider is null or v_reference is null))
    or coalesce(v_reference,'') like 'staff:%'
  then raise exception 'STAFF_PAYMENT_INVALID'; end if;
  if p_source='SUPPORT' then
    select customer_id,id into v_customer,v_case from public.customer_support_cases
      where organization_id=p_org and id=p_source_id for update;
  elsif p_source='CUSTOMER' then
    select id into v_customer from public.customers where organization_id=p_org and id=p_source_id for share;
  elsif p_source='INVOICE' then
    if p_obligation is not null then raise exception 'STAFF_PAYMENT_INVALID'; end if;
    select customer_id,collection_obligation_id into v_customer,v_obligation from public.invoices
      where organization_id=p_org and id=p_source_id and status='ISSUED' and currency=p_currency for update;
  else raise exception 'STAFF_PAYMENT_INVALID'; end if;
  if v_customer is null then raise exception 'STAFF_PAYMENT_SOURCE_NOT_FOUND'; end if;
  if v_obligation is not null then
    select * into v_due from public.collection_obligations
      where organization_id=p_org and id=v_obligation and customer_id=v_customer and currency=p_currency;
    if not found then raise exception 'STAFF_PAYMENT_OBLIGATION_MISMATCH'; end if;
  end if;
  v_record:=jsonb_build_object('method',p_method,'paidAt',p_paid_at,'paymentReference',v_reference,'source',p_source,'sourceId',p_source_id);
  if v_reference is not null then
    -- The same payment noted again with other capitals or spaces is still one payment.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payment-note:'||p_org::text||':'||private.payment_reference_key(v_reference),0));
    if exists (select 1 from public.payment_reconciliation_cases c where c.organization_id=p_org
        and c.reference_key=private.payment_reference_key(v_reference) and lower(btrim(c.provider_key)) is not distinct from v_provider
        and private.payment_reference_key(c.merchant_account_reference) is not distinct from private.payment_reference_key(v_merchant)
        and c.staff_recording_id is distinct from p_request)
    then raise exception 'STAFF_PAYMENT_REFERENCE_CONFLICT'; end if;
  end if;
  insert into public.payment_reconciliation_cases (
    organization_id, customer_id, support_case_id, collection_obligation_id,
    transaction_amount, currency, provider_key, merchant_account_reference, provider_transaction_reference,
    staff_recording_id, title, details, created_by, last_actor_id
  ) values (
    p_org,v_customer,v_case,v_obligation,
    p_amount,p_currency,v_provider,v_merchant,coalesce(v_reference,'staff:'||p_request),
    p_request,'Payment recorded by staff',
    jsonb_build_object('staffRecording',v_record||jsonb_build_object('recordedBy',p_actor,'recordedAt',now())),
    p_actor,p_actor
  ) on conflict do nothing returning * into v_payment;
  if found then return v_payment; end if;
  select * into v_payment from public.payment_reconciliation_cases
    where organization_id=p_org and staff_recording_id=p_request;
  if not found or v_payment.support_case_id is distinct from v_case or v_payment.customer_id is distinct from v_customer
    or v_payment.collection_obligation_id is distinct from v_obligation
    or v_payment.created_by is distinct from p_actor or v_payment.transaction_amount is distinct from p_amount
    or v_payment.currency is distinct from p_currency or v_payment.provider_key is distinct from v_provider
    or v_payment.merchant_account_reference is distinct from v_merchant
    or not (v_payment.details->'staffRecording' @>
      case when p_source='SUPPORT' and v_payment.details#>>'{staffRecording,source}' is null then v_record-'source'-'sourceId' else v_record end)
  then raise exception 'STAFF_PAYMENT_REFERENCE_CONFLICT'; end if;
  return v_payment;
end
$function$;

revoke all on function public.record_staff_payment_evidence(uuid,text,uuid,uuid,uuid,uuid,numeric,text,timestamptz,text,text,text,text) from public, anon, authenticated;
grant execute on function public.record_staff_payment_evidence(uuid,text,uuid,uuid,uuid,uuid,numeric,text,timestamptz,text,text,text,text) to service_role;

commit;
