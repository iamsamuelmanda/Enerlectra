-- 234: Connect a payment check to the customer, the money they owe and the
-- token or credit they were meant to receive.
--
-- A payment check used to stand alone: no customer, no amount owed, no record
-- of whether the customer's token or credit arrived. Now it can:
-- 1. name the customer and the collection obligation it pays towards;
-- 2. once matched, apply the settled amount to that obligation through the
--    existing allocate_collection_payment (idempotent per transaction reference);
-- 3. track delivery of the token or credit. A failed delivery opens one
--    high-priority support case for the customer, linked both ways.

alter table public.payment_reconciliation_cases
 add column if not exists customer_id uuid,
 add column if not exists collection_obligation_id uuid,
 add column if not exists collection_allocation_id uuid,
 add column if not exists support_case_id uuid,
 add column if not exists service_delivery_status text not null default 'NOT_TRACKED',
 add column if not exists service_delivery_reference text,
 add column if not exists service_delivery_updated_at timestamptz;

alter table public.payment_reconciliation_cases
 add constraint payment_reconciliation_cases_delivery_status_check
  check (service_delivery_status in ('NOT_TRACKED','PENDING','DELIVERED','FAILED')),
 add constraint payment_reconciliation_cases_delivery_reference_check
  check (service_delivery_reference is null or length(btrim(service_delivery_reference)) between 1 and 200),
 add constraint payment_reconciliation_cases_customer_tenant_fk
  foreign key (organization_id, customer_id) references public.customers(organization_id, id) on delete restrict,
 add constraint payment_reconciliation_cases_obligation_tenant_fk
  foreign key (organization_id, collection_obligation_id) references public.collection_obligations(organization_id, id) on delete restrict,
 add constraint payment_reconciliation_cases_support_case_tenant_fk
  foreign key (organization_id, support_case_id) references public.customer_support_cases(organization_id, id) on delete restrict;

create index if not exists payment_reconciliation_cases_customer_idx
 on public.payment_reconciliation_cases(organization_id, customer_id) where customer_id is not null;
create index if not exists payment_reconciliation_cases_obligation_idx
 on public.payment_reconciliation_cases(organization_id, collection_obligation_id) where collection_obligation_id is not null;
create index if not exists payment_reconciliation_cases_support_case_idx
 on public.payment_reconciliation_cases(organization_id, support_case_id) where support_case_id is not null;

create or replace function public.link_payment_check(
 p_organization_id uuid, p_case_id uuid, p_actor_id uuid, p_customer_id uuid, p_obligation_id uuid
) returns public.payment_reconciliation_cases
language plpgsql security definer set search_path='' as $$
declare v_case public.payment_reconciliation_cases%rowtype; v_obligation public.collection_obligations%rowtype;
begin
 if p_organization_id is null or p_case_id is null or p_actor_id is null then raise exception 'PAYMENT_LINK_INVALID'; end if;
 select * into v_case from public.payment_reconciliation_cases
  where organization_id=p_organization_id and id=p_case_id for update;
 if not found then raise exception 'PAYMENT_CHECK_NOT_FOUND'; end if;
 if v_case.collection_allocation_id is not null then raise exception 'PAYMENT_ALREADY_APPLIED'; end if;
 if p_customer_id is not null and not exists(select 1 from public.customers where organization_id=p_organization_id and id=p_customer_id)
 then raise exception 'PAYMENT_LINK_CUSTOMER_NOT_FOUND'; end if;
 if p_obligation_id is not null then
  select * into v_obligation from public.collection_obligations where organization_id=p_organization_id and id=p_obligation_id;
  if not found then raise exception 'PAYMENT_LINK_OBLIGATION_NOT_FOUND'; end if;
  if p_customer_id is null or v_obligation.customer_id<>p_customer_id then raise exception 'PAYMENT_LINK_OBLIGATION_CUSTOMER_MISMATCH'; end if;
  if v_obligation.currency<>upper(coalesce(v_case.currency,'')) then raise exception 'PAYMENT_LINK_CURRENCY_MISMATCH'; end if;
 end if;
 update public.payment_reconciliation_cases
  set customer_id=p_customer_id, collection_obligation_id=p_obligation_id, last_actor_id=p_actor_id, updated_at=now()
  where organization_id=p_organization_id and id=p_case_id returning * into v_case;
 return v_case;
end;
$$;

create or replace function public.apply_payment_check_to_obligation(
 p_organization_id uuid, p_case_id uuid, p_actor_id uuid
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_case public.payment_reconciliation_cases%rowtype; v_amount numeric; v_result jsonb;
begin
 select * into v_case from public.payment_reconciliation_cases
  where organization_id=p_organization_id and id=p_case_id for update;
 if not found then raise exception 'PAYMENT_CHECK_NOT_FOUND'; end if;
 if v_case.collection_obligation_id is null then raise exception 'PAYMENT_APPLY_OBLIGATION_REQUIRED'; end if;
 if v_case.status not in ('MATCHED','PARTIALLY_MATCHED','RESOLVED') or v_case.settlement_amount is null then
  raise exception 'PAYMENT_APPLY_NOT_SETTLED';
 end if;
 -- Only money that actually settled is applied: the full amount for a match, the settled part for a partial match.
 v_amount:=least(v_case.settlement_amount, v_case.transaction_amount);
 v_result:=public.allocate_collection_payment(p_organization_id, v_case.collection_obligation_id, null,
  v_case.provider_transaction_reference, v_amount, upper(v_case.currency), v_case.provider_key, now(), p_actor_id);
 update public.payment_reconciliation_cases
  set collection_allocation_id=(v_result->>'allocationId')::uuid, last_actor_id=p_actor_id, updated_at=now()
  where organization_id=p_organization_id and id=p_case_id and collection_allocation_id is distinct from (v_result->>'allocationId')::uuid;
 return v_result||jsonb_build_object('amountApplied', v_amount);
end;
$$;

create or replace function public.record_payment_service_delivery(
 p_organization_id uuid, p_case_id uuid, p_actor_id uuid, p_status text, p_reference text, p_note text
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_case public.payment_reconciliation_cases%rowtype; v_support public.customer_support_cases%rowtype;
begin
 if p_status not in ('PENDING','DELIVERED','FAILED')
  or p_status='DELIVERED' and length(btrim(coalesce(p_reference,''))) not between 1 and 200
  or p_status='FAILED' and length(btrim(coalesce(p_note,''))) not between 1 and 2000
 then raise exception 'PAYMENT_DELIVERY_INVALID'; end if;
 select * into v_case from public.payment_reconciliation_cases
  where organization_id=p_organization_id and id=p_case_id for update;
 if not found then raise exception 'PAYMENT_CHECK_NOT_FOUND'; end if;
 if p_status='FAILED' and v_case.support_case_id is null then
  if v_case.customer_id is null then raise exception 'PAYMENT_DELIVERY_CUSTOMER_REQUIRED'; end if;
  if not exists(select 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='CUSTOMER_SUPPORT' and status='ENABLED')
  then raise exception 'PAYMENT_DELIVERY_SUPPORT_NOT_ENABLED'; end if;
  insert into public.customer_support_cases(organization_id,customer_id,category,priority,title,details,status,created_by,owner_id,last_actor_id)
  values(p_organization_id,v_case.customer_id,'PAYMENT_NOT_CREDITED','HIGH',
   left('Paid but no token or credit: '||v_case.provider_transaction_reference,250),
   jsonb_build_object('paymentCheckId',v_case.id,'paymentReference',v_case.provider_transaction_reference,
    'amount',v_case.transaction_amount,'currency',v_case.currency,'deliveryNote',btrim(p_note)),
   'OPEN',p_actor_id,p_actor_id,p_actor_id)
  returning * into v_support;
 end if;
 update public.payment_reconciliation_cases
  set service_delivery_status=p_status,
      service_delivery_reference=case when p_status='DELIVERED' then btrim(p_reference) else service_delivery_reference end,
      service_delivery_updated_at=now(),
      support_case_id=coalesce(support_case_id, v_support.id),
      details=details||jsonb_build_object('serviceDeliveryHistory',
       coalesce(details->'serviceDeliveryHistory','[]'::jsonb)||jsonb_build_array(jsonb_build_object(
        'status',p_status,'reference',nullif(btrim(coalesce(p_reference,'')),''),'note',nullif(btrim(coalesce(p_note,'')),''),
        'recordedAt',now(),'recordedBy',p_actor_id))),
      last_actor_id=p_actor_id, updated_at=now()
  where organization_id=p_organization_id and id=p_case_id returning * into v_case;
 return jsonb_build_object('paymentCheck',to_jsonb(v_case),'supportCase',case when v_support.id is null then null else to_jsonb(v_support) end);
end;
$$;

revoke all on function public.link_payment_check(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated;
revoke all on function public.apply_payment_check_to_obligation(uuid,uuid,uuid) from public,anon,authenticated;
revoke all on function public.record_payment_service_delivery(uuid,uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.link_payment_check(uuid,uuid,uuid,uuid,uuid) to service_role;
grant execute on function public.apply_payment_check_to_obligation(uuid,uuid,uuid) to service_role;
grant execute on function public.record_payment_service_delivery(uuid,uuid,uuid,text,text,text) to service_role;
