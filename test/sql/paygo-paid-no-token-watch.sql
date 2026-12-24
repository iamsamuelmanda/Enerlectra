-- "Paid but no token": a recent payment without a sent token opens one case; a token resolves it.
begin;
do $test$
declare org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();owner_member uuid:=gen_random_uuid();owner_role uuid;
 customer uuid:=gen_random_uuid();device uuid:=gen_random_uuid();plan uuid:=gen_random_uuid();account uuid:=gen_random_uuid();
 late public.paygo_payments%rowtype;fresh public.paygo_payments%rowtype;served public.paygo_payments%rowtype;opened integer;c record;
begin
 select id into strict owner_role from public.roles where key='OWNER';
 insert into public.actors(id) values(owner);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback token watch',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(owner_member,org,owner,owner_role);
 insert into public.membership_roles(membership_id,role_id) values(owner_member,owner_role) on conflict do nothing;
 insert into public.customers(id,organization_id,name) values(customer,org,'Chanda Mulenga');
 insert into public.assets(id,organization_id,customer_id,asset_type,serial_number) values(device,org,customer,'Solar home system','SHS-0099');
 insert into public.paygo_plans(id,organization_id,name,deposit_amount,deposit_days,daily_rate,full_price) values(plan,org,'Home 80 W',0,0,10,2000);
 insert into public.organization_capabilities(organization_id,capability_key,status) values(org,'PAYGO','ENABLED');
 perform public.open_paygo_account(org,owner,account,jsonb_build_object('customerId',customer,'planId',plan,'assetId',device,'accountNumber','KBW-014'));

 late:=public.record_paygo_payment(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'amount',100,'receivedAt',now()-interval '40 minutes','reference','MTN-LATE'));
 fresh:=public.record_paygo_payment(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'amount',50,'receivedAt',now()-interval '5 minutes','reference','MTN-FRESH'));
 served:=public.record_paygo_payment(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'amount',70,'receivedAt',now()-interval '50 minutes','reference','MTN-SERVED'));
 perform public.record_paygo_token(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'paymentId',served.id,'tokenHint','…1111','days',7,'deliveredVia','SMS'));
 -- An old imported payment never opens a case.
 perform public.record_paygo_payment(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'amount',30,'receivedAt',now()-interval '20 days','reference','MTN-OLD'));

 opened:=public.paygo_watch_unserved_payments(15);
 assert opened=1, 'Only the late, unserved, recent payment opens a case, got '||opened;
 select * into c from public.customer_support_cases where organization_id=org;
 assert c.priority='HIGH' and c.status='OPEN' and c.owner_id=owner and c.customer_id=customer, 'High priority, owned by who recorded it';
 assert c.details->>'paygo_payment_id'=late.id::text and c.details->>'source'='PAYGO_TOKEN_WATCH', 'Linked to the payment';
 assert c.title like 'Paid ZMW 100.00, no token yet: Chanda Mulenga (KBW-014)%', 'Plain title, got '||c.title;
 assert c.due_at > now() and c.due_at <= now()+interval '31 minutes', 'Due within half an hour';
 assert public.paygo_watch_unserved_payments(15)=0, 'Never opens a second case for the same payment';

 perform public.record_paygo_token(org,owner,gen_random_uuid(),jsonb_build_object('accountId',account,'paymentId',late.id,'tokenHint','…4821','days',10,'deliveredVia','SMS'));
 select * into c from public.customer_support_cases where organization_id=org;
 assert c.status='RESOLVED' and c.resolved_at is not null, 'A sent token resolves the case';
 assert c.outcome like 'Token …%4821 sent to the customer by sms.', 'Outcome names the token, got '||c.outcome;
 assert jsonb_array_length(c.evidence)=1 and c.evidence->0->>'type'='paygo_token', 'Token kept as evidence';
 assert public.paygo_watch_unserved_payments(15)=0, 'A resolved payment is not reopened';
 begin perform public.paygo_watch_unserved_payments(0); raise exception 'Expected invalid minutes';
 exception when raise_exception then if sqlerrm<>'PAYGO_WATCH_MINUTES_INVALID' then raise; end if; end;
 if has_function_privilege('authenticated','public.paygo_watch_unserved_payments(integer)','execute') then raise exception 'Watch must be service-only'; end if;
 raise notice 'paygo paid-no-token watch: ok';
end $test$;
rollback;
