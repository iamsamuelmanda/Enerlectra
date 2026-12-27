-- Designated isolated project only. Roll back every fixture.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();tech uuid:=gen_random_uuid();
 owner_member uuid:=gen_random_uuid();tech_member uuid:=gen_random_uuid();owner_role uuid;tech_role uuid;
 customer uuid:=gen_random_uuid();site uuid:=gen_random_uuid();panel uuid:=gen_random_uuid();
 q uuid:=gen_random_uuid();inv uuid:=gen_random_uuid();sale uuid:=gen_random_uuid();quote public.quotes%rowtype;i public.invoices%rowtype;
 lines jsonb; prospect uuid:=gen_random_uuid(); declined_q uuid:=gen_random_uuid(); prospect_q uuid:=gen_random_uuid(); prospect_inv uuid:=gen_random_uuid(); prospect_role uuid;
begin
 select id into strict owner_role from public.roles where key='OWNER';
 select id into strict tech_role from public.roles where key='TECHNICIAN';
 insert into public.actors(id) values(owner),(tech);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback sales',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(owner_member,org,owner,owner_role),(tech_member,org,tech,tech_role);
 insert into public.membership_roles(membership_id,role_id) values(owner_member,owner_role),(tech_member,tech_role) on conflict do nothing;
 insert into public.customers(id,organization_id,name) values(customer,org,'Kabwe Farms');
 insert into public.sites(id,organization_id,customer_id,name) values(site,org,customer,'Kabwe pump house');
 insert into public.stock_products(id,organization_id,sku,name) values(panel,org,'PV-450','450 W panel');
 lines:=jsonb_build_array(jsonb_build_object('productId',panel,'quantity',8,'unitPrice',2500,'taxRate',16),jsonb_build_object('description','Installation labour','quantity',1,'unitPrice',4000));

 begin perform public.save_quote(org,owner,q,jsonb_build_object('customerId',customer,'lines',lines));raise exception 'Expected capability';
 exception when raise_exception then if sqlerrm<>'SALES_CAPABILITY_REQUIRED' then raise;end if;end;
 insert into public.organization_capabilities(organization_id,capability_key,status) values(org,'SALES','ENABLED');
 begin perform public.save_quote(org,tech,q,jsonb_build_object('customerId',customer,'lines',lines));raise exception 'Expected authority';
 exception when raise_exception then if sqlerrm<>'SALES_AUTHORITY_REQUIRED' then raise;end if;end;

 -- Totals come from the lines: 8 x 2,500 = 20,000 + 16% VAT 3,200; labour 4,000 with no VAT.
 quote:=public.save_quote(org,owner,q,jsonb_build_object('customerId',customer,'siteId',site,'validUntil',current_date+30,'lines',lines));
 assert quote.quote_number='Q-0001' and quote.subtotal=24000 and quote.tax_total=3200 and quote.total=27200,'Quote totals';
 assert (select description from public.sales_document_lines where document_id=q and line_number=1)='450 W panel','Line takes the product name';
 quote:=public.save_quote(org,owner,q,jsonb_build_object('customerId',customer,'siteId',site,'lines',jsonb_build_array(lines->0)));
 assert quote.total=23200 and quote.quote_number='Q-0001' and (select count(*) from public.sales_document_lines where document_id=q)=1,'Draft edited in place';
 begin perform public.save_quote(org,owner,gen_random_uuid(),jsonb_build_object('customerId',customer,'lines',jsonb_build_array(jsonb_build_object('description','x','quantity',-1,'unitPrice',1))));raise exception 'Expected bad line';
 exception when raise_exception then if sqlerrm<>'SALES_LINE_INVALID' then raise;end if;end;
 quote:=public.set_quote_status(org,owner,q,'SENT');
 assert quote.status='SENT' and quote.sent_at is not null,'Sent';
 begin perform public.save_quote(org,owner,q,jsonb_build_object('customerId',customer,'lines',lines));raise exception 'Expected locked';
 exception when raise_exception then if sqlerrm<>'SALES_QUOTE_NOT_DRAFT' then raise;end if;end;

 -- Acceptance raises the invoice and its collection obligation.
 begin perform public.accept_quote(org,owner,q,inv,jsonb_build_object('acceptedByName',''));raise exception 'Expected name';
 exception when raise_exception then if sqlerrm<>'SALES_ACCEPTED_BY_REQUIRED' then raise;end if;end;
 i:=public.accept_quote(org,owner,q,inv,jsonb_build_object('acceptedByName','Mr Banda (farm manager)','acceptanceReference','Signed copy','dueDate',current_date+7));
 assert i.invoice_number='INV-0001' and i.total=23200 and i.quote_id=q and i.site_id=site,'Invoice from the quote';
 assert (select status='ACCEPTED' and accepted_by_name='Mr Banda (farm manager)' from public.quotes where id=q),'Quote accepted';
 assert (select amount_due=23200 and status='OPEN' and customer_id=customer and external_reference='INV-0001' from public.collection_obligations where id=i.collection_obligation_id),'Collection obligation raised';
 assert (public.accept_quote(org,owner,q,inv,jsonb_build_object('acceptedByName','Mr Banda (farm manager)'))).id=inv,'Retry returns the invoice';
 begin perform public.accept_quote(org,owner,q,gen_random_uuid(),jsonb_build_object('acceptedByName','Someone'));raise exception 'Expected already accepted';
 exception when raise_exception then if sqlerrm<>'SALES_QUOTE_STATUS_INVALID' then raise;end if;end;

 -- A paid invoice cannot be voided; an unpaid one can, with a reason, and its quote reopens.
 update public.collection_obligations set amount_allocated=100,status='PARTIALLY_PAID' where id=i.collection_obligation_id;
 begin perform public.void_invoice(org,owner,inv,'Customer changed the order');raise exception 'Expected payments block';
 exception when raise_exception then if sqlerrm<>'SALES_INVOICE_HAS_PAYMENTS' then raise;end if;end;
 update public.collection_obligations set amount_allocated=0,status='OPEN' where id=i.collection_obligation_id;
 i:=public.void_invoice(org,owner,inv,'Customer changed the order');
 assert i.status='VOID' and (select status from public.collection_obligations where id=i.collection_obligation_id)='CANCELLED','Voided with its obligation';
 assert (select status from public.quotes where id=q)='SENT','Quote can be accepted again';

 -- A counter sale without a quote; numbering continues.
 i:=public.create_invoice(org,owner,sale,jsonb_build_object('customerId',customer,'lines',jsonb_build_array(jsonb_build_object('description','12 V battery','quantity',2,'unitPrice',1800,'taxRate',16))));
 assert i.invoice_number='INV-0002' and i.total=4176 and i.due_date=current_date+14,'Counter sale';
 begin perform public.create_invoice(org,owner,gen_random_uuid(),jsonb_build_object('customerId',customer,'dueDate',current_date-1,'lines',jsonb_build_array(jsonb_build_object('description','x','quantity',1,'unitPrice',1))));raise exception 'Expected due date';
 exception when raise_exception then if sqlerrm<>'SALES_DUE_DATE_INVALID' then raise;end if;end;
 -- The existing prospect becomes a customer only on the acceptance transaction.
 select id into strict prospect_role from public.party_relationship_types where organization_id=org and key='PROSPECT';
 insert into public.parties(id,organization_id,party_kind,display_name) values(prospect,org,'PERSON','Prospect before sale');
 insert into public.party_relationships(organization_id,party_id,relationship_type_id) values(org,prospect,prospect_role);
 quote:=public.save_quote(org,owner,declined_q,jsonb_build_object('prospectPartyId',prospect,'lines',lines));
 assert quote.customer_id is null and quote.prospect_party_id=prospect,'Unconverted prospect quote';
 perform public.set_quote_status(org,owner,declined_q,'SENT');
 perform public.set_quote_status(org,owner,declined_q,'DECLINED','Not going ahead');
 assert not exists(select 1 from public.customers where organization_id=org and party_id=prospect),'Decline did not create customer';
 quote:=public.save_quote(org,owner,prospect_q,jsonb_build_object('prospectPartyId',prospect,'lines',lines));
 perform public.set_quote_status(org,owner,prospect_q,'SENT');
 assert not exists(select 1 from public.customers where organization_id=org and party_id=prospect),'Sending did not create customer';
 i:=public.accept_quote(org,owner,prospect_q,prospect_inv,jsonb_build_object('acceptedByName','Prospect before sale'));
 assert i.quote_id=prospect_q and i.customer_id is not null,'Accepted to invoice';
 assert (select party_id=prospect from public.customers where id=i.customer_id),'One canonical party identity';
 assert (select customer_id=i.customer_id and status='ACCEPTED' and prospect_party_id=prospect from public.quotes where id=prospect_q),'Quote retains prospect origin';
 assert (public.accept_quote(org,owner,prospect_q,prospect_inv,jsonb_build_object('acceptedByName','Prospect before sale'))).id=prospect_inv,'Acceptance replay is same invoice';
 assert (select count(*)=1 from public.customers where organization_id=org and party_id=prospect),'One customer only';
 assert (select count(*)=0 from public.party_relationships where organization_id=org and party_id=prospect and relationship_type_id=prospect_role and status='ACTIVE'),'Existing conversion ended prospect role';
 begin update public.invoices set total=1 where id=sale;raise exception 'Expected direct update refused';
 exception when insufficient_privilege then null;end;
end $test$;
rollback;
