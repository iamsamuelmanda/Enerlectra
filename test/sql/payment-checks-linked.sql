-- Designated isolated project only. Roll back every fixture.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();actor uuid:=gen_random_uuid();member uuid:=gen_random_uuid();role_id uuid;
 customer uuid:=gen_random_uuid();other_customer uuid:=gen_random_uuid();owed uuid:=gen_random_uuid();usd_owed uuid:=gen_random_uuid();
 paid uuid:=gen_random_uuid();partial uuid:=gen_random_uuid();result jsonb;again jsonb;c public.payment_reconciliation_cases%rowtype;
begin
 select id into strict role_id from public.roles where key='OWNER';
 insert into public.actors(id) values(actor);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback payment links',actor);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(member,org,actor,role_id);
 insert into public.membership_roles(membership_id,role_id) values(member,role_id) on conflict do nothing;
 insert into public.organization_capabilities(organization_id,capability_key,status)
 values(org,'PAYMENT_RECONCILIATION','ENABLED'),(org,'COLLECTIONS','ENABLED'),(org,'CUSTOMER_SUPPORT','ENABLED');
 insert into public.customers(id,organization_id,name) values(customer,org,'Mrs Phiri'),(other_customer,org,'Mr Banda');
 insert into public.collection_obligations(id,organization_id,customer_id,description,amount_due,currency,created_by)
 values(owed,org,customer,'Solar home system instalments',1200,'ZMW',actor),(usd_owed,org,customer,'Import deposit',50,'USD',actor);
 insert into public.payment_reconciliation_cases(id,organization_id,provider_key,provider_transaction_reference,transaction_amount,currency,title,status,settlement_amount,settlement_reference,created_by,last_actor_id)
 values(paid,org,'MTN','MP-0001',250,'ZMW','MTN payment MP-0001','MATCHED',250,'SET-1',actor,actor),
       (partial,org,'AIRTEL','AM-0002',300,'ZMW','Airtel payment AM-0002','PARTIALLY_MATCHED',200,'SET-2',actor,actor);

 -- Links are checked: the amount owed must belong to the customer and use the same currency.
 begin perform public.link_payment_check(org,paid,actor,other_customer,owed);raise exception 'Expected customer mismatch';
 exception when raise_exception then if sqlerrm<>'PAYMENT_LINK_OBLIGATION_CUSTOMER_MISMATCH' then raise;end if;end;
 begin perform public.link_payment_check(org,paid,actor,customer,usd_owed);raise exception 'Expected currency mismatch';
 exception when raise_exception then if sqlerrm<>'PAYMENT_LINK_CURRENCY_MISMATCH' then raise;end if;end;
 c:=public.link_payment_check(org,paid,actor,customer,owed);
 assert c.customer_id=customer and c.collection_obligation_id=owed,'Payment linked to customer and amount owed';

 -- A matched payment reduces the balance once, however often it is applied.
 result:=public.apply_payment_check_to_obligation(org,paid,actor);
 assert (result->>'amountApplied')::numeric=250 and (result->>'outstanding')::numeric=950,'K250 applied, K950 left';
 again:=public.apply_payment_check_to_obligation(org,paid,actor);
 assert (again->>'idempotent')::boolean and (again->>'outstanding')::numeric=950,'Applying again changes nothing';
 assert (select collection_allocation_id is not null from public.payment_reconciliation_cases where id=paid),'The payment check records its allocation';
 begin perform public.link_payment_check(org,paid,actor,other_customer,null);raise exception 'Expected locked links';
 exception when raise_exception then if sqlerrm<>'PAYMENT_ALREADY_APPLIED' then raise;end if;end;

 -- A partial match applies only the settled part.
 perform public.link_payment_check(org,partial,actor,customer,owed);
 result:=public.apply_payment_check_to_obligation(org,partial,actor);
 assert (result->>'amountApplied')::numeric=200 and (result->>'outstanding')::numeric=750,'Only the K200 that settled is applied';
 assert (select status='PARTIALLY_PAID' and amount_allocated=450 from public.collection_obligations where id=owed),'Obligation reflects both payments';

 -- Token delivery: pending, then failed, opens one high-priority support case for the customer.
 result:=public.record_payment_service_delivery(org,paid,actor,'PENDING',null,null);
 assert result->'paymentCheck'->>'service_delivery_status'='PENDING' and result->'supportCase'='null'::jsonb,'Pending delivery';
 result:=public.record_payment_service_delivery(org,paid,actor,'FAILED',null,'Customer says no token arrived after 2 days');
 assert result->'supportCase'->>'customer_id'=customer::text and result->'supportCase'->>'priority'='HIGH','Failure opens a case for the customer';
 assert result->'supportCase'->'details'->>'paymentCheckId'=paid::text,'The case points back to the payment';
 assert (select support_case_id=(result->'supportCase'->>'id')::uuid from public.payment_reconciliation_cases where id=paid),'The payment points to the case';
 again:=public.record_payment_service_delivery(org,paid,actor,'FAILED',null,'Still no token');
 assert again->'supportCase'='null'::jsonb,'A second failure does not open another case';
 assert (select count(*)=1 from public.customer_support_cases where organization_id=org),'One case only';
 -- Delivered needs the token or credit reference, and history is kept.
 begin perform public.record_payment_service_delivery(org,paid,actor,'DELIVERED',' ',null);raise exception 'Expected reference';
 exception when raise_exception then if sqlerrm<>'PAYMENT_DELIVERY_INVALID' then raise;end if;end;
 result:=public.record_payment_service_delivery(org,paid,actor,'DELIVERED','TOKEN 4821-0093-7765',null);
 assert result->'paymentCheck'->>'service_delivery_reference'='TOKEN 4821-0093-7765','Token recorded';
 assert jsonb_array_length(result->'paymentCheck'->'details'->'serviceDeliveryHistory')=4,'Every delivery update is kept';
 -- Each linked payment opens its own case when its delivery fails.
 perform public.record_payment_service_delivery(org,partial,actor,'FAILED',null,'Credit not shown on the device');
 assert (select support_case_id is not null from public.payment_reconciliation_cases where id=partial),'Second payment, second case';
 -- A payment with no customer cannot open a case: someone must say whose payment it is first.
 insert into public.payment_reconciliation_cases(id,organization_id,provider_key,provider_transaction_reference,transaction_amount,currency,title,status,created_by,last_actor_id)
 values(gen_random_uuid(),org,'MTN','MP-0003',100,'ZMW','Unknown payer','OPEN',actor,actor) returning * into c;
 begin perform public.record_payment_service_delivery(org,c.id,actor,'FAILED',null,'No token');raise exception 'Expected customer requirement';
 exception when raise_exception then if sqlerrm<>'PAYMENT_DELIVERY_CUSTOMER_REQUIRED' then raise;end if;end;
 assert not has_function_privilege('authenticated','public.apply_payment_check_to_obligation(uuid,uuid,uuid)','EXECUTE'),'Service-only';
 perform set_config('enerlectra.payment_links','link checks, idempotent apply, partial settlement, token delivery and failure case passed',true);
end;
$test$;
select current_setting('enerlectra.payment_links') as verified;
rollback;
