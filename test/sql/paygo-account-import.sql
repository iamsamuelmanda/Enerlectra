-- Designated isolated project only. Roll back every fixture.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();owner_member uuid:=gen_random_uuid();owner_role uuid;
 existing uuid:=gen_random_uuid();device uuid:=gen_random_uuid();plan uuid:=gen_random_uuid();a public.paygo_accounts%rowtype;
 a1 uuid:=gen_random_uuid();a2 uuid:=gen_random_uuid();a3 uuid:=gen_random_uuid();a4 uuid:=gen_random_uuid();until timestamptz:=date_trunc('second',now())+interval '9 days';
begin
 select id into strict owner_role from public.roles where key='OWNER';
 insert into public.actors(id) values(owner);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback paygo import',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(owner_member,org,owner,owner_role);
 insert into public.membership_roles(membership_id,role_id) values(owner_member,owner_role) on conflict do nothing;
 insert into public.organization_capabilities(organization_id,capability_key,status) values(org,'PAYGO','ENABLED');
 insert into public.customers(id,organization_id,name,phone) values(existing,org,'Chanda Mulenga','+260 97 000 0001');
 insert into public.assets(id,organization_id,customer_id,asset_type,serial_number) values(device,org,existing,'Solar home system','SHS-0001');
 insert into public.paygo_plans(id,organization_id,name,deposit_amount,deposit_days,daily_rate,full_price) values(plan,org,'Home 80 W',300,7,10,2000);

 -- Existing customer matched by phone, device by serial, paid-up date kept from the old system.
 a:=public.import_paygo_account(org,owner,a1,jsonb_build_object('customerName','C. Mulenga','phone','+260970000001','accountNumber','OLD-1','planName','home 80 w','amountPaid',650,'paidUntil',until,'deviceSerial','shs 0001'));
 assert a.customer_id=existing and a.asset_id=device and a.status='ACTIVE' and a.amount_paid=650 and a.paid_until=until,'Matched and opened with its balance';
 assert (select payment_reference='OPENING-OLD-1' and amount=650 from public.paygo_payments where account_id=a1),'Opening balance recorded';
 assert (public.import_paygo_account(org,owner,a1,jsonb_build_object('accountNumber','OLD-1','planName','Home 80 W'))).id=a1,'Same id returns the same account';
 -- New customer; paid in full; below deposit.
 a:=public.import_paygo_account(org,owner,a2,jsonb_build_object('customerName','Mwila Phiri','phone','0977 111222','accountNumber','OLD-2','planName','Home 80 W','amountPaid',2000));
 assert a.status='PAID_OFF' and a.paid_until is null and (select name from public.customers where id=a.customer_id)='Mwila Phiri','New customer, paid off';
 a:=public.import_paygo_account(org,owner,a3,jsonb_build_object('customerName','Bwalya','accountNumber','OLD-3','planName','Home 80 W','amountPaid',100));
 assert a.status='AWAITING_DEPOSIT','Below deposit';
 -- Refusals.
 begin perform public.import_paygo_account(org,owner,a4,jsonb_build_object('customerName','X','accountNumber','OLD-1','planName','Home 80 W'));raise exception 'Expected number taken';
 exception when raise_exception then if sqlerrm<>'PAYGO_ACCOUNT_NUMBER_TAKEN' then raise;end if;end;
 begin perform public.import_paygo_account(org,owner,a4,jsonb_build_object('customerName','X','accountNumber','OLD-4','planName','No such plan'));raise exception 'Expected plan';
 exception when raise_exception then if sqlerrm<>'PAYGO_PLAN_INVALID' then raise;end if;end;
 begin perform public.import_paygo_account(org,owner,a4,jsonb_build_object('customerName','X','accountNumber','OLD-4','planName','Home 80 W','amountPaid',500));raise exception 'Expected paid-up date';
 exception when raise_exception then if sqlerrm<>'PAYGO_IMPORT_PAID_UNTIL_REQUIRED' then raise;end if;end;
 begin perform public.import_paygo_account(org,owner,a4,jsonb_build_object('customerName','X','accountNumber','OLD-4','planName','Home 80 W','deviceSerial','NOPE'));raise exception 'Expected device';
 exception when raise_exception then if sqlerrm<>'PAYGO_DEVICE_INVALID' then raise;end if;end;
 assert not exists(select 1 from public.paygo_accounts where id=a4),'Nothing half-saved';
 -- Payments after import continue from the imported paid-up date.
 perform public.record_paygo_payment(org,owner,gen_random_uuid(),jsonb_build_object('accountId',a1,'amount',50,'receivedAt',now()));
 assert (select paid_until=until+interval '5 days' from public.paygo_accounts where id=a1),'Next payment extends the imported date';
end $test$;
rollback;
