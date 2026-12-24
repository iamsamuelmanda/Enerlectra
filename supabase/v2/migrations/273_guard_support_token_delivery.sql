-- Provisional number on the payment acceptance candidate only; coordinate with quote review.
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
 -- A delivered token/credit may need a distinct disputed-evidence workflow, not a basic status overwrite.
 if v_case.service_delivery_status='DELIVERED' and
    (p_status<>'DELIVERED' or v_case.service_delivery_reference is distinct from btrim(p_reference))
 then raise exception 'PAYMENT_DELIVERY_ALREADY_RECORDED'; end if;
 if v_case.service_delivery_status = p_status and
    coalesce(v_case.details->'serviceDeliveryHistory'->-1,'{}'::jsonb) @>
       jsonb_build_object('status',p_status,'reference',nullif(btrim(coalesce(p_reference,'')),''),
       'note',nullif(btrim(coalesce(p_note,'')),''),'recordedBy',p_actor_id)
 then return jsonb_build_object('paymentCheck',to_jsonb(v_case),'supportCase',null,'idempotent',true); end if;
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


-- Safe inline Support action. The source case and expected state are checked under the same lock as the write.
create function public.mark_support_payment_token_pending(
 p_org uuid,p_support uuid,p_payment uuid,p_actor uuid,p_expected text,p_request uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_payment public.payment_reconciliation_cases%rowtype; v_history jsonb; v_result jsonb;
begin
 if p_org is null or p_support is null or p_payment is null or p_actor is null or p_request is null
   or p_expected is distinct from 'NOT_TRACKED' then raise exception 'PAYMENT_DELIVERY_INVALID'; end if;
 select * into v_payment from public.payment_reconciliation_cases
   where organization_id=p_org and support_case_id=p_support and id=p_payment for update;
 if not found then raise exception 'PAYMENT_CHECK_NOT_FOUND'; end if;
 v_history:=coalesce(v_payment.details->'serviceDeliveryHistory','[]'::jsonb);
 if v_history @> jsonb_build_array(jsonb_build_object('requestId',p_request,'status','PENDING','recordedBy',p_actor))
 then return jsonb_build_object('idempotent',true,'status',v_payment.service_delivery_status); end if;
 if v_payment.service_delivery_status is distinct from p_expected or v_payment.details#>>'{statementEvidence,status}'='REVERSED'
 then raise exception 'PAYMENT_DELIVERY_STALE';end if;
 v_result:=public.record_payment_service_delivery(p_org,p_payment,p_actor,'PENDING',null,null);
 update public.payment_reconciliation_cases
 set details=jsonb_set(details, array['serviceDeliveryHistory',(jsonb_array_length(v_history))::text,'requestId'],to_jsonb(p_request),true)
 where organization_id=p_org and id=p_payment;
 return jsonb_build_object('idempotent',false,'status','PENDING');
end;
$$;
revoke all on function public.mark_support_payment_token_pending(uuid,uuid,uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.mark_support_payment_token_pending(uuid,uuid,uuid,uuid,text,uuid) to service_role;
