-- Isolated Peekaboo acceptance only. Every fixture change is rolled back.
begin;
set local role service_role;
do $test$
declare org uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); member uuid:=gen_random_uuid(); role_id uuid;
 party uuid:=gen_random_uuid(); customer uuid:=gen_random_uuid(); contract uuid:=gen_random_uuid(); term uuid:=gen_random_uuid(); spare uuid:=gen_random_uuid();
 payload jsonb:='{"title":"Final agreed instalment","amountDue":100.25,"currency":"ZMW","dueDate":"2026-12-31","agreementReference":"Signed agreement clause 4"}';
 t public.contract_payment_terms%rowtype; repeated public.contract_payment_terms%rowtype; debt public.collection_obligations%rowtype;
begin
 select id into strict role_id from public.roles where key='OWNER';
 insert into public.actors(id) values(actor),(outsider);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback contract payments',actor);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(member,org,actor,role_id);
 insert into public.membership_roles(membership_id,role_id) values(member,role_id) on conflict do nothing;
 insert into public.organization_capabilities(organization_id,capability_key,status) values(org,'CONTRACT_MANAGEMENT','ENABLED'),(org,'COLLECTIONS','ENABLED');
 insert into public.parties(id,organization_id,party_kind,display_name) values(party,org,'ORGANIZATION','CI payer');
 insert into public.customers(id,organization_id,name,party_id) values(customer,org,'CI payer',party);
 insert into public.contracts(id,organization_id,customer_id,created_by,title,contract_type) values(contract,org,customer,actor,'CI agreement','SERVICE');
 select * into t from public.change_contract_payment_term(org,contract,actor,term,'CREATE',payload);
 select * into repeated from public.change_contract_payment_term(org,contract,actor,term,'CREATE',payload);
 assert t.id=repeated.id and t.amount_due=100.25,'Create must persist an exact amount and idempotent identity';
 begin
  perform public.change_contract_payment_term(org,contract,actor,term,'CREATE',payload||'{"amountDue":101}');raise exception 'Expected conflict';
 exception when raise_exception then if sqlerrm<>'CONTRACT_PAYMENT_TERM_CONFLICT' then raise;end if;end;
 begin
  perform public.change_contract_payment_term(org,contract,actor,term,'ISSUE','{}');raise exception 'Expected draft guard';
 exception when raise_exception then if sqlerrm<>'CONTRACT_PAYMENT_ACTIVE_REQUIRED' then raise;end if;end;
 begin
  perform public.change_contract_payment_term(org,contract,outsider,term,'ISSUE','{}');raise exception 'Expected authority guard';
 exception when raise_exception then if sqlerrm<>'CONTRACT_PAYMENT_AUTHORITY_REQUIRED' then raise;end if;end;
 begin
  perform public.change_contract_payment_term(org,contract,actor,spare,'CREATE',payload||'{"dueDate":"2026-02-30"}');raise exception 'Expected invalid date';
 exception when raise_exception then if sqlerrm<>'CONTRACT_PAYMENT_INVALID' then raise;end if;end;
 begin
  perform public.change_contract_payment_term(org,contract,actor,spare,'CREATE',payload||'{"amountDue":1.001}');raise exception 'Expected invalid precision';
 exception when raise_exception then if sqlerrm<>'CONTRACT_PAYMENT_INVALID' then raise;end if;end;
 update public.contracts set status='ACTIVE',last_actor_id=actor where id=contract;
 update public.organization_capabilities set status='DISABLED' where organization_id=org and capability_key='COLLECTIONS';
 begin
  perform public.change_contract_payment_term(org,contract,actor,term,'ISSUE','{}');raise exception 'Expected disabled guard';
 exception when raise_exception then if sqlerrm<>'COLLECTIONS_NOT_ENABLED' then raise;end if;end;
 update public.organization_capabilities set status='ENABLED' where organization_id=org and capability_key='COLLECTIONS';
 select * into t from public.change_contract_payment_term(org,contract,actor,term,'ISSUE','{}');
 select * into repeated from public.change_contract_payment_term(org,contract,actor,term,'ISSUE','{}');
 assert t.collection_obligation_id=repeated.collection_obligation_id,'Repeated issuance must reuse the existing obligation';
 assert (select count(*)=1 from public.collection_obligations where organization_id=org),'Issuance must not duplicate financial records';
 select * into debt from public.collection_obligations where organization_id=org and id=t.collection_obligation_id;
 assert debt.customer_id=customer and debt.amount_due=100.25 and debt.metadata->>'contractId'=contract::text,'Ledger must retain the source/customer/amount';
 assert (select count(*)=1 from public.collection_events where organization_id=org and event_type='OBLIGATION_CREATED'),'Existing creation event must be reused';
 begin
  update public.contract_payment_terms set amount_due=101 where organization_id=org and id=term;raise exception 'Expected immutable amount';
 exception when raise_exception then if sqlerrm<>'CONTRACT_PAYMENT_TERM_IMMUTABLE' then raise;end if;end;
 perform public.allocate_collection_payment(org,debt.id,null,'CI partial receipt',40.25,'ZMW',null,now(),actor);
 assert (select amount_allocated=40.25 and status='PARTIALLY_PAID' from public.collection_obligations where id=debt.id),'Partial receipt must use the existing allocation ledger';
 perform public.allocate_collection_payment(org,debt.id,null,'CI final receipt',60,'ZMW',null,now(),actor);
 assert (select amount_allocated=100.25 and status='PAID' from public.collection_obligations where id=debt.id),'Final receipt must close the outstanding balance';
 perform public.change_contract_payment_term(org,contract,actor,spare,'CREATE',payload);
 perform public.change_contract_payment_term(org,contract,actor,spare,'CANCEL','{"note":"Superseded by a signed amendment"}');
 begin
  perform public.change_contract_payment_term(org,contract,actor,spare,'ISSUE','{}');raise exception 'Expected cancelled guard';
 exception when raise_exception then if sqlerrm<>'CONTRACT_PAYMENT_CANCELLED' then raise;end if;end;
 assert not has_function_privilege('authenticated','public.change_contract_payment_term(uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE'),'RPC must remain service-only';
 assert not has_table_privilege('anon','public.contract_payment_terms','SELECT'),'Financial schedule must not be public';
 perform set_config('enerlectra.payment_acceptance','creation, idempotency, precision/date validation, authority, activation, issuance, audit linkage, immutability, partial and full receipts, cancellation and service-only access passed',true);
end;
$test$;
select current_setting('enerlectra.payment_acceptance') as verified;
rollback;
