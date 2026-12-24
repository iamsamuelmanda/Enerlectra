-- Record staff evidence on the canonical payment check. This never settles a
-- payment, applies an allocation, or changes token delivery.
alter table public.payment_reconciliation_cases
  add column merchant_account_reference text,
  add column staff_recording_id uuid;

create unique index payment_check_staff_recording_once
  on public.payment_reconciliation_cases (organization_id, staff_recording_id)
  where staff_recording_id is not null;

create unique index payment_check_merchant_reference_once
  on public.payment_reconciliation_cases
  (organization_id, provider_key, merchant_account_reference, provider_transaction_reference)
  where merchant_account_reference is not null;

create function public.record_staff_payment_for_support(
  p_org uuid, p_case uuid, p_actor uuid, p_request uuid, p_obligation uuid,
  p_amount numeric, p_currency text, p_paid_at timestamptz, p_method text,
  p_provider text, p_merchant text, p_reference text
) returns public.payment_reconciliation_cases
language plpgsql security definer set search_path='' as $$
declare
  v_case public.customer_support_cases%rowtype;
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
  select * into v_case from public.customer_support_cases
    where organization_id=p_org and id=p_case for update;
  if not found then raise exception 'STAFF_PAYMENT_SUPPORT_NOT_FOUND'; end if;
  if p_obligation is not null then
    select * into v_due from public.collection_obligations
      where organization_id=p_org and id=p_obligation and customer_id=v_case.customer_id and currency=p_currency;
    if not found then raise exception 'STAFF_PAYMENT_OBLIGATION_MISMATCH'; end if;
  end if;
  v_record:=jsonb_build_object('method',p_method,'paidAt',p_paid_at,'paymentReference',v_reference);
  insert into public.payment_reconciliation_cases (
    organization_id, customer_id, support_case_id, collection_obligation_id,
    transaction_amount, currency, provider_key, merchant_account_reference, provider_transaction_reference,
    staff_recording_id, title, details, created_by, last_actor_id
  ) values (
    p_org,v_case.customer_id,p_case,p_obligation,
    p_amount,p_currency,v_provider,v_merchant,coalesce(v_reference,'staff:'||p_request),
    p_request,'Payment recorded by staff',
    jsonb_build_object('staffRecording',v_record||jsonb_build_object('recordedBy',p_actor,'recordedAt',now())),
    p_actor,p_actor
  ) on conflict do nothing returning * into v_payment;
  if found then return v_payment; end if;
  select * into v_payment from public.payment_reconciliation_cases
    where organization_id=p_org and staff_recording_id=p_request;
  if not found or v_payment.support_case_id is distinct from p_case
    or v_payment.collection_obligation_id is distinct from p_obligation
    or v_payment.created_by is distinct from p_actor or v_payment.transaction_amount is distinct from p_amount
    or v_payment.currency is distinct from p_currency or v_payment.provider_key is distinct from v_provider
    or v_payment.merchant_account_reference is distinct from v_merchant
    or not (v_payment.details->'staffRecording' @> v_record)
  then raise exception 'STAFF_PAYMENT_REFERENCE_CONFLICT'; end if;
  return v_payment;
end
$$;

revoke all on function public.record_staff_payment_for_support(uuid,uuid,uuid,uuid,uuid,numeric,text,timestamptz,text,text,text,text) from public,anon,authenticated;
grant execute on function public.record_staff_payment_for_support(uuid,uuid,uuid,uuid,uuid,numeric,text,timestamptz,text,text,text,text) to service_role;
