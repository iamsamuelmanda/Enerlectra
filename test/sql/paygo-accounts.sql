-- Designated isolated project only. Roll back every fixture.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();tech uuid:=gen_random_uuid();
 owner_member uuid:=gen_random_uuid();tech_member uuid:=gen_random_uuid();owner_role uuid;tech_role uuid;
 customer uuid:=gen_random_uuid();other_customer uuid:=gen_random_uuid();device uuid:=gen_random_uuid();plan uuid:=gen_random_uuid();
 account uuid:=gen_random_uuid();second uuid:=gen_random_uuid();a public.paygo_accounts%rowtype;p public.paygo_payments%rowtype;
 check_id uuid:=gen_random_uuid();t0 timestamptz:=date_trunc('second',now());
begin
 select id into strict owner_role from public.roles where key='OWNER';
 select id into strict tech_role from public.roles where key='TECHNICIAN';
 insert into public.actors(id) values(owner),(tech);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback paygo',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(owner_member,org,owner,owner_role),(tech_member,org,tech,tech_role);
 insert into public.membership_roles(membership_id,role_id) values(owner_member,owner_role),(tech_member,tech_role) on conflict do nothing;
 insert into public.customers(id,organization_id,name) values(customer,org,'Chanda Mulenga'),(other_customer,org,'Someone else');
 insert into public.assets(id,organization_id,customer_id,asset_type,serial_number) values(device,org,customer,'Solar home system','SHS-0001');
 -- K300 deposit with 7 days, K10 a day, K2,000 to own.
 insert into public.paygo_plans(id,organization_id,name,deposit_amount,deposit_days,daily_rate,full_price) values(plan,org,'Home 80 W',300,7,10,2000);

 begin perform public.open_paygo_account(org,owner,account,jsonb_build_object('customerId',customer,'planId',plan,'assetId',device));raise exception 'Expected capability';
 exception when raise_exception then if sqlerrm<>'PAYGO_CAPABILITY_REQUIRED' then raise;end if;end;
 insert into public.organization_capabilities(organization_id,capability_key,status) values(org,'PAYGO','ENABLED');
 begin perform public.open_paygo_account(org,tech,account,jsonb_build_object('customerId',customer,'planId',plan,'assetId',device));raise exception 'Expected authority';
 exception when raise_exception then if sqlerrm<>'PAYGO_AUTHORITY_REQUIRED' then raise;end if;end;

 a:=public.open_paygo_account(org,owner,account,jsonb_build_object('customerId',customer,'planId',plan,'assetId',device,'accountNumber','LSK-001'));
 assert a.status='AWAITING_DEPOSIT' and a.daily_rate=10 and a.full_price=2000 and a.paid_until is null,'Opened with the plan prices copied';
 assert (public.open_paygo_account(org,owner,account,jsonb_build_object('customerId',customer,'planId',plan,'assetId',device,'accountNumber','LSK-001'))).id=account,'Retry returns the account';
 begin perform public.open_paygo_account(org,owner,second,jsonb_build_object('customerId',customer,'planId',plan,'assetId',device));raise exception 'Expected device in use';
 exception when raise_exception then if sqlerrm<>'PAYGO_DEVICE_ALREADY_ON_ACCOUNT' then raise;end if;end;
 begin perform public.open_paygo_account(org,owner,second,jsonb_build_object('customerId',other_customer,'planId',plan,'assetId',device));raise exception 'Expected device belongs to the customer';
 exception when raise_exception then if sqlerrm<>'PAYGO_DEVICE_INVALID' then raise;end if;end;
 update public.paygo_plans set daily_rate=12 where id=plan;
 assert (select daily_rate from public.paygo_accounts where id=account)=10,'Changing a plan does not change open accounts';

 -- Part of the deposit: still waiting. The rest: 7 days. Then K50 buys 5 more days.
 p:=public.record_paygo_payment(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'amount',200,'receivedAt',t0,'reference','MTN-1'));
 assert p.status_after='AWAITING_DEPOSIT' and p.days_bought=0,'Partial deposit buys no days';
 p:=public.record_paygo_payment(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'amount',150,'receivedAt',t0,'reference','MTN-2'));
 assert p.status_after='ACTIVE' and p.days_bought=12 and p.paid_until_after=t0+interval '12 days','Deposit gives 7 days and the extra K50 five more';
 begin perform public.record_paygo_payment(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'amount',10,'reference','mtn-2'));raise exception 'Expected duplicate reference';
 exception when raise_exception then if sqlerrm<>'PAYGO_PAYMENT_DUPLICATE' then raise;end if;end;

 -- A payment check can be used once, must match the customer and cover the amount.
 insert into public.payment_reconciliation_cases(id,organization_id,provider_transaction_reference,transaction_amount,currency,title,created_by)
 values(check_id,org,'AIRTEL-77',100,'ZMW','Airtel payment',owner);
 begin perform public.record_paygo_payment(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'amount',150,'paymentCheckId',check_id));raise exception 'Expected mismatch';
 exception when raise_exception then if sqlerrm<>'PAYGO_PAYMENT_CHECK_MISMATCH' then raise;end if;end;
 p:=public.record_paygo_payment(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'amount',100,'paymentCheckId',check_id,'receivedAt',t0));
 assert p.paid_until_after=t0+interval '22 days','Ten more days from the current paid-up date';
 assert (select customer_id from public.payment_reconciliation_cases where id=check_id)=customer,'The payment check now names the customer';
 begin perform public.record_paygo_payment(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'amount',100,'paymentCheckId',check_id));raise exception 'Expected check used';
 exception when raise_exception then if sqlerrm<>'PAYGO_PAYMENT_CHECK_USED' then raise;end if;end;

 -- Tokens keep only a hint.
 perform public.record_paygo_token(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'paymentId',p.id,'tokenHint','…4821','days',10,'deliveredVia','SMS'));
 begin perform public.record_paygo_token(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'tokenHint','123456789012345','deliveredVia','SMS'));raise exception 'Expected hint only';
 exception when raise_exception then if sqlerrm<>'PAYGO_TOKEN_HINT_REQUIRED' then raise;end if;end;

 -- Paying the rest marks it paid off; nothing more can be paid.
 p:=public.record_paygo_payment(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'amount',1550));
 assert p.status_after='PAID_OFF' and p.paid_until_after is null,'Paid off';
 assert (select status='PAID_OFF' and amount_paid=2000 and paid_off_at is not null from public.paygo_accounts where id=account),'Account paid off';
 begin perform public.record_paygo_payment(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'amount',10));raise exception 'Expected closed';
 exception when raise_exception then if sqlerrm<>'PAYGO_ACCOUNT_CLOSED' then raise;end if;end;

 -- The device can go on a new account once the old one is closed; repossession needs a reason.
 a:=public.open_paygo_account(org,owner,second,jsonb_build_object('customerId',customer,'planId',plan,'assetId',device));
 begin perform public.close_paygo_account(org,owner,second,'REPOSSESSED','');raise exception 'Expected reason';
 exception when raise_exception then if sqlerrm<>'PAYGO_REASON_REQUIRED' then raise;end if;end;
 a:=public.close_paygo_account(org,owner,second,'REPOSSESSED','No payment for 90 days; collected');
 assert a.status='REPOSSESSED','Repossessed';
 begin update public.paygo_accounts set amount_paid=0 where id=account;raise exception 'Expected direct update refused';
 exception when insufficient_privilege then null;end;
end $test$;
rollback;
