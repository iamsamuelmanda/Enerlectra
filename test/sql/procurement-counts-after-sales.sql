-- Designated isolated project only. Roll back every fixture.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();clerk uuid:=gen_random_uuid();tech uuid:=gen_random_uuid();
 owner_member uuid:=gen_random_uuid();clerk_member uuid:=gen_random_uuid();tech_member uuid:=gen_random_uuid();owner_role uuid;op_role uuid;tech_role uuid;
 supplier uuid:=gen_random_uuid();customer uuid:=gen_random_uuid();site uuid:=gen_random_uuid();store uuid:=gen_random_uuid();
 panel uuid:=gen_random_uuid();shs uuid:=gen_random_uuid();po uuid:=gen_random_uuid();sc uuid:=gen_random_uuid();inv uuid:=gen_random_uuid();
 o public.purchase_orders%rowtype;c public.stock_counts%rowtype;i public.invoices%rowtype;cn public.credit_notes%rowtype;r jsonb;asset uuid;
begin
 select id into strict owner_role from public.roles where key='OWNER';
 select id into strict op_role from public.roles where key='OPERATOR';
 select id into strict tech_role from public.roles where key='TECHNICIAN';
 insert into public.actors(id) values(owner),(clerk),(tech);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback buying and after-sales',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(owner_member,org,owner,owner_role),(clerk_member,org,clerk,op_role),(tech_member,org,tech,tech_role);
 insert into public.membership_roles(membership_id,role_id) values(owner_member,owner_role),(clerk_member,op_role),(tech_member,tech_role) on conflict do nothing;
 insert into public.organization_capabilities(organization_id,capability_key,status) values(org,'STOCK','ENABLED'),(org,'SALES','ENABLED');
 insert into public.parties(id,organization_id,party_kind,display_name) values(supplier,org,'ORGANIZATION','Lusaka Solar Supplies');
 insert into public.customers(id,organization_id,name) values(customer,org,'Kabwe Farms');
 insert into public.sites(id,organization_id,customer_id,name) values(site,org,customer,'Kabwe pump house');
 insert into public.stock_locations(id,organization_id,name) values(store,org,'Main store');
 insert into public.stock_products(id,organization_id,sku,name) values(panel,org,'PV-450','450 W panel');
 insert into public.stock_products(id,organization_id,sku,name,category,tracks_serials) values(shs,org,'SHS-80','Home system','Solar home system',true);

 -- PROCUREMENT: buying needs purchasing rights; receiving is the storekeeper's job.
 begin perform public.save_purchase_order(org,tech,po,jsonb_build_object('supplierId',supplier,'lines',jsonb_build_array(jsonb_build_object('productId',panel,'quantity',20,'unitCost',1800))));raise exception 'Expected purchasing rights';
 exception when raise_exception then if sqlerrm<>'PURCHASING_AUTHORITY_REQUIRED' then raise;end if;end;
 o:=public.save_purchase_order(org,owner,po,jsonb_build_object('supplierId',supplier,'lines',jsonb_build_array(jsonb_build_object('productId',panel,'quantity',20,'unitCost',1800),jsonb_build_object('productId',shs,'quantity',3,'unitCost',3000))));
 assert o.po_number='PO-0001' and o.total=45000 and o.status='DRAFT','Draft order';
 begin perform public.receive_purchase_order(org,clerk,gen_random_uuid(),jsonb_build_object('purchaseOrderId',po,'locationId',store,'lines',jsonb_build_array(jsonb_build_object('lineNumber',1,'quantity',5))));raise exception 'Expected ordered first';
 exception when raise_exception then if sqlerrm<>'PURCHASE_ORDER_NOT_ORDERED' then raise;end if;end;
 o:=public.set_purchase_order_status(org,owner,po,'ORDERED');
 o:=public.receive_purchase_order(org,clerk,gen_random_uuid(),jsonb_build_object('purchaseOrderId',po,'locationId',store,'supplierReference','DN-77','lines',jsonb_build_array(jsonb_build_object('lineNumber',1,'quantity',12),jsonb_build_object('lineNumber',2,'quantity',3,'serialNumbers',jsonb_build_array('S1','S2','S3')))));
 assert o.status='PARTLY_RECEIVED','Partly received';
 assert (select quantity from public.stock_levels where product_id=panel and location_id=store)=12,'Stock in';
 assert (select reference_type='PURCHASE_ORDER' and reference_id=po from public.stock_movements where product_id=panel),'Movement belongs to the order';
 assert (select unit_cost from public.stock_products where id=panel)=1800,'Latest cost recorded';
 begin perform public.receive_purchase_order(org,clerk,gen_random_uuid(),jsonb_build_object('purchaseOrderId',po,'locationId',store,'lines',jsonb_build_array(jsonb_build_object('lineNumber',1,'quantity',9))));raise exception 'Expected over-receipt';
 exception when raise_exception then if sqlerrm<>'PURCHASE_OVER_RECEIPT' then raise;end if;end;
 begin perform public.set_purchase_order_status(org,owner,po,'CANCELLED','Supplier out of stock');raise exception 'Expected cannot cancel received';
 exception when raise_exception then if sqlerrm<>'PURCHASE_ORDER_STATUS_INVALID' then raise;end if;end;
 o:=public.set_purchase_order_status(org,owner,po,'CLOSED','Supplier short-shipped 8 panels');
 assert o.status='CLOSED','Closed short';

 -- SALE: invoice, then deliver the goods out of stock (one system installed at the site).
 i:=public.create_invoice(org,owner,inv,jsonb_build_object('customerId',customer,'lines',jsonb_build_array(
   jsonb_build_object('productId',panel,'quantity',4,'unitPrice',2500,'taxRate',16),jsonb_build_object('productId',shs,'quantity',1,'unitPrice',4200),jsonb_build_object('description','Labour','quantity',1,'unitPrice',1000))));
 begin perform public.deliver_invoice(org,clerk,gen_random_uuid(),jsonb_build_object('invoiceId',inv,'locationId',store,'lines',jsonb_build_array(jsonb_build_object('lineNumber',3,'quantity',1))));raise exception 'Expected not stock';
 exception when raise_exception then if sqlerrm<>'SALES_LINE_NOT_STOCK' then raise;end if;end;
 perform public.deliver_invoice(org,clerk,gen_random_uuid(),jsonb_build_object('invoiceId',inv,'locationId',store,'installAtSiteId',site,'lines',jsonb_build_array(jsonb_build_object('lineNumber',1,'quantity',4),jsonb_build_object('lineNumber',2,'quantity',1,'serialNumbers',jsonb_build_array('S1')))));
 assert (select quantity from public.stock_levels where product_id=panel and location_id=store)=8,'Panels left stock';
 assert (select status='INSTALLED' and asset_id is not null from public.stock_units where serial_number='S1'),'System installed at the site';
 begin perform public.deliver_invoice(org,clerk,gen_random_uuid(),jsonb_build_object('invoiceId',inv,'locationId',store,'lines',jsonb_build_array(jsonb_build_object('lineNumber',1,'quantity',1))));raise exception 'Expected over-delivery';
 exception when raise_exception then if sqlerrm<>'SALES_OVER_DELIVERY' then raise;end if;end;

 -- WARRANTY SWAP: S1 fails; S2 goes in at the same site, S1 comes back faulty.
 r:=public.swap_stock_unit(org,clerk,gen_random_uuid(),jsonb_build_object('productId',shs,'faultySerial','S1','replacementSerial','S2','fromLocationId',store,'returnLocationId',store));
 select asset_id into asset from public.stock_units where serial_number='S2';
 assert (r->>'replacementAssetId')::uuid=asset and (select site_id=site from public.assets where id=asset),'Replacement installed at the same site';
 assert (select status='FAULTY' from public.stock_units where serial_number='S1'),'Faulty unit back in store, kept apart';
 assert (select faulty_quantity=1 and quantity=1 from public.stock_levels where product_id=shs and location_id=store),'One faulty, one usable (S3)';

 -- FAULTY OUTCOMES: S1 goes back to the supplier.
 perform public.record_faulty_stock_outcome(org,clerk,gen_random_uuid(),jsonb_build_object('productId',shs,'locationId',store,'serialNumbers',jsonb_build_array('S1'),'outcome','RETURNED_TO_SUPPLIER','supplierId',supplier,'note','RMA 5521'));
 assert (select status='RETURNED_TO_SUPPLIER' and location_id is null from public.stock_units where serial_number='S1'),'With the supplier';
 assert (select faulty_quantity from public.stock_levels where product_id=shs and location_id=store)=0,'No faulty left';

 -- CUSTOMER RETURN: 2 panels come back, one faulty; nothing paid yet, so the balance drops.
 cn:=public.create_credit_note(org,owner,gen_random_uuid(),jsonb_build_object('invoiceId',inv,'reason','Two panels not needed','restockLocationId',store,'condition','FAULTY','lines',jsonb_build_array(jsonb_build_object('lineNumber',1,'quantity',2))));
 assert cn.credit_number='CN-0001' and cn.total=5800 and cn.reduced_balance=5800 and cn.refund_status='NONE','Credit reduces what is owed';
 assert (select amount_due from public.collection_obligations where id=i.collection_obligation_id)=i.total-5800,'Collections follows';
 assert (select faulty_quantity=2 and quantity=8 from public.stock_levels where product_id=panel and location_id=store),'Returned panels kept apart as faulty';
 perform public.record_faulty_stock_outcome(org,clerk,gen_random_uuid(),jsonb_build_object('productId',panel,'locationId',store,'quantity',1,'outcome','REPAIRED'));
 begin perform public.record_faulty_stock_outcome(org,clerk,gen_random_uuid(),jsonb_build_object('productId',panel,'locationId',store,'quantity',1,'outcome','SCRAPPED'));raise exception 'Expected reason';
 exception when raise_exception then if sqlerrm<>'STOCK_REASON_REQUIRED' then raise;end if;end;
 perform public.record_faulty_stock_outcome(org,clerk,gen_random_uuid(),jsonb_build_object('productId',panel,'locationId',store,'quantity',1,'outcome','SCRAPPED','note','Glass cracked'));
 assert (select faulty_quantity=0 and quantity=9 from public.stock_levels where product_id=panel and location_id=store),'One repaired back to stock, one scrapped';
 -- Paid in full, then a further credit: the extra becomes a refund due.
 update public.collection_obligations set amount_allocated=amount_due,status='PAID' where id=i.collection_obligation_id;
 cn:=public.create_credit_note(org,owner,gen_random_uuid(),jsonb_build_object('invoiceId',inv,'reason','Labour discount agreed','lines',jsonb_build_array(jsonb_build_object('lineNumber',3,'quantity',1))));
 assert cn.refund_due=1000 and cn.refund_status='DUE','Refund due';
 begin perform public.create_credit_note(org,owner,gen_random_uuid(),jsonb_build_object('invoiceId',inv,'reason','Again','lines',jsonb_build_array(jsonb_build_object('lineNumber',3,'quantity',1))));raise exception 'Expected over-credit';
 exception when raise_exception then if sqlerrm<>'SALES_OVER_CREDIT' then raise;end if;end;
 cn:=public.record_credit_refund(org,owner,cn.id,'Airtel refund 88123');
 assert cn.refund_status='PAID','Refund paid';

 -- STOCK COUNT: blind count, second person approves; differences become corrections.
 c:=public.start_stock_count(org,clerk,sc,jsonb_build_object('locationId',store));
 assert c.count_number='SC-0001' and (select count(*) from public.stock_count_lines where stock_count_id=sc)=2,'Count lists what is held';
 begin perform public.start_stock_count(org,clerk,gen_random_uuid(),jsonb_build_object('locationId',store));raise exception 'Expected one open count';
 exception when raise_exception then if sqlerrm<>'STOCK_COUNT_ALREADY_OPEN' then raise;end if;end;
 perform public.record_stock_count_line(org,clerk,sc,jsonb_build_object('productId',panel,'countedQuantity',7));
 begin perform public.submit_stock_count(org,clerk,sc);raise exception 'Expected incomplete';
 exception when raise_exception then if sqlerrm<>'STOCK_COUNT_INCOMPLETE' then raise;end if;end;
 perform public.record_stock_count_line(org,clerk,sc,jsonb_build_object('productId',shs,'serialNumbers',jsonb_build_array('S3','S9')));
 c:=public.submit_stock_count(org,clerk,sc);
 begin perform public.approve_stock_count(org,clerk,sc);raise exception 'Expected second person';
 exception when raise_exception then if sqlerrm<>'STOCK_COUNT_SECOND_PERSON_REQUIRED' then raise;end if;end;
 c:=public.approve_stock_count(org,owner,sc);
 assert c.status='APPROVED','Approved';
 assert (select quantity from public.stock_levels where product_id=panel and location_id=store)=7,'Panels corrected to the count';
 assert (select count(*) from public.stock_units where product_id=shs and location_id=store and status='IN_STOCK' and serial_number in ('S3','S9'))=2,'Found unit S9 added';
 assert (select count(*) from public.stock_movements where reference_type='STOCK_COUNT' and reference_id=sc)=2,'Corrections belong to the count';
 begin update public.purchase_orders set status='RECEIVED' where id=po;raise exception 'Expected direct update refused';
 exception when insufficient_privilege then null;end;
end $test$;
rollback;
