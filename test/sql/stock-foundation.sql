-- Designated isolated project only. Roll back every fixture.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();tech uuid:=gen_random_uuid();
 owner_member uuid:=gen_random_uuid();tech_member uuid:=gen_random_uuid();owner_role uuid;tech_role uuid;
 panel uuid:=gen_random_uuid();shs uuid:=gen_random_uuid();warehouse uuid:=gen_random_uuid();van uuid:=gen_random_uuid();
 customer uuid:=gen_random_uuid();site uuid:=gen_random_uuid();m public.stock_movements%rowtype;asset_id uuid;
 receive_panels uuid:=gen_random_uuid();
 procedure_expect text;
begin
 select id into strict owner_role from public.roles where key='OWNER';
 select id into strict tech_role from public.roles where key='TECHNICIAN';
 insert into public.actors(id) values(owner),(tech);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback stock',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(owner_member,org,owner,owner_role),(tech_member,org,tech,tech_role);
 insert into public.membership_roles(membership_id,role_id) values(owner_member,owner_role),(tech_member,tech_role) on conflict do nothing;
 insert into public.customers(id,organization_id,name) values(customer,org,'CI customer');
 insert into public.sites(id,organization_id,customer_id,name) values(site,org,customer,'CI farm');
 insert into public.stock_products(id,organization_id,sku,name,category,reorder_level) values(panel,org,'PV-450','450 W panel','Solar panel',10);
 insert into public.stock_products(id,organization_id,sku,name,category,tracks_serials) values(shs,org,'SHS-80','80 W home system','Solar home system',true);
 insert into public.stock_locations(id,organization_id,name,location_type) values(warehouse,org,'Lusaka warehouse','WAREHOUSE'),(van,org,'Van 1','VEHICLE');

 -- Stock must be turned on, and only people with stock.write record movements.
 begin perform public.record_stock_movement(org,owner,receive_panels,jsonb_build_object('productId',panel,'movementType','RECEIVE','quantity',40,'toLocationId',warehouse));raise exception 'Expected capability';
 exception when raise_exception then if sqlerrm<>'STOCK_CAPABILITY_REQUIRED' then raise;end if;end;
 insert into public.organization_capabilities(organization_id,capability_key,status) values(org,'STOCK','ENABLED');
 begin perform public.record_stock_movement(org,tech,receive_panels,jsonb_build_object('productId',panel,'movementType','RECEIVE','quantity',40,'toLocationId',warehouse));raise exception 'Expected authority';
 exception when raise_exception then if sqlerrm<>'STOCK_AUTHORITY_REQUIRED' then raise;end if;end;

 -- Receive, retry safely, transfer to the van and issue to a job.
 m:=public.record_stock_movement(org,owner,receive_panels,jsonb_build_object('productId',panel,'movementType','RECEIVE','quantity',40,'toLocationId',warehouse,'referenceType','SUPPLIER','referenceText','Invoice 2291'));
 assert (public.record_stock_movement(org,owner,receive_panels,jsonb_build_object('productId',panel,'movementType','RECEIVE','quantity',40,'toLocationId',warehouse,'referenceType','SUPPLIER','referenceText','Invoice 2291'))).id=m.id,'Retry returns the same movement';
 assert (select quantity from public.stock_levels where product_id=panel and location_id=warehouse)=40,'Received into the warehouse';
 begin perform public.record_stock_movement(org,owner,receive_panels,jsonb_build_object('productId',panel,'movementType','RECEIVE','quantity',41,'toLocationId',warehouse));raise exception 'Expected conflict';
 exception when raise_exception then if sqlerrm<>'STOCK_REQUEST_CONFLICT' then raise;end if;end;
 perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',panel,'movementType','TRANSFER','quantity',12,'fromLocationId',warehouse,'toLocationId',van));
 assert (select quantity from public.stock_levels where product_id=panel and location_id=van)=12 and (select quantity from public.stock_levels where product_id=panel and location_id=warehouse)=28,'Transfer moves stock';
 begin perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',panel,'movementType','ISSUE','quantity',13,'fromLocationId',van,'referenceType','CUSTOMER','referenceId',customer));raise exception 'Expected not enough';
 exception when raise_exception then if sqlerrm<>'STOCK_NOT_ENOUGH' then raise;end if;end;
 begin perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',panel,'movementType','ISSUE','quantity',2,'fromLocationId',van));raise exception 'Expected reference';
 exception when raise_exception then if sqlerrm<>'STOCK_REFERENCE_REQUIRED' then raise;end if;end;
 begin perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',panel,'movementType','ISSUE','quantity',2,'fromLocationId',van,'referenceType','WORK_ITEM','referenceId',gen_random_uuid()));raise exception 'Expected unknown reference';
 exception when raise_exception then if sqlerrm<>'STOCK_REFERENCE_INVALID' then raise;end if;end;
 m:=public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',panel,'movementType','ISSUE','quantity',12,'fromLocationId',van,'referenceType','CUSTOMER','referenceId',customer));
 assert m.customer_id=customer and (select quantity from public.stock_levels where product_id=panel and location_id=van)=0,'Issued to the customer';
 begin perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',panel,'movementType','ADJUST_OUT','quantity',1,'fromLocationId',warehouse));raise exception 'Expected reason';
 exception when raise_exception then if sqlerrm<>'STOCK_REASON_REQUIRED' then raise;end if;end;
 perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',panel,'movementType','ADJUST_OUT','quantity',1,'fromLocationId',warehouse,'note','Cracked in storage, counted 27'));
 assert (select quantity from public.stock_levels where product_id=panel and location_id=warehouse)=27,'Count correction';

 -- Serial-numbered systems: each unit is traced to the customer's site and back.
 begin perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',shs,'movementType','RECEIVE','quantity',3,'toLocationId',warehouse,'serialNumbers',jsonb_build_array('A1','A2')));raise exception 'Expected serials';
 exception when raise_exception then if sqlerrm<>'STOCK_SERIALS_REQUIRED' then raise;end if;end;
 perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',shs,'movementType','RECEIVE','quantity',3,'toLocationId',warehouse,'serialNumbers',jsonb_build_array('A1','A2','A3')));
 assert (select count(*) from public.stock_units where product_id=shs and status='IN_STOCK' and location_id=warehouse)=3,'Three units in stock';
 begin perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',shs,'movementType','RECEIVE','quantity',1,'toLocationId',van,'serialNumbers',jsonb_build_array('a1')));raise exception 'Expected duplicate serial';
 exception when raise_exception then if sqlerrm<>'STOCK_SERIAL_ALREADY_HELD' then raise;end if;end;
 begin perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',shs,'movementType','ISSUE','quantity',1,'fromLocationId',van,'serialNumbers',jsonb_build_array('A1'),'installAtSiteId',site));raise exception 'Expected wrong location';
 exception when raise_exception then if sqlerrm<>'STOCK_NOT_ENOUGH' and sqlerrm<>'STOCK_SERIAL_NOT_AT_LOCATION' then raise;end if;end;
 m:=public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',shs,'movementType','ISSUE','quantity',1,'fromLocationId',warehouse,'serialNumbers',jsonb_build_array('A1'),'installAtSiteId',site));
 select u.asset_id into asset_id from public.stock_units u where u.product_id=shs and u.serial_number='A1' and u.status='INSTALLED';
 assert asset_id is not null,'Installed unit links to equipment';
 assert (select site_id=site and customer_id=customer and serial_number='A1' and status='ACTIVE' and asset_type='Solar home system' from public.assets where id=asset_id),'Equipment registered at the site for the customer';
 assert m.site_id=site and m.customer_id=customer,'Movement records the site and customer';
 -- A swap: the unit comes back faulty; the equipment is marked faulted and the unit is kept apart from usable stock.
 perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',shs,'movementType','RETURN','quantity',1,'toLocationId',warehouse,'serialNumbers',jsonb_build_array('A1'),'condition','FAULTY','referenceType','CUSTOMER','referenceId',customer));
 assert (select status='FAULTY' and location_id=warehouse from public.stock_units where product_id=shs and serial_number='A1'),'Faulty unit kept apart';
 assert (select status from public.assets where id=asset_id)='FAULTED','Equipment marked faulted';
 assert (select quantity from public.stock_levels where product_id=shs and location_id=warehouse)=2,'Faulty unit is not usable stock';
 begin perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',panel,'movementType','RECEIVE','quantity',1,'toLocationId',warehouse,'serialNumbers',jsonb_build_array('X')));raise exception 'Expected untracked';
 exception when raise_exception then if sqlerrm<>'STOCK_SERIALS_NOT_TRACKED' then raise;end if;end;

 -- Levels and units cannot be changed directly, and the ledger is complete.
 begin update public.stock_levels set quantity=1000 where product_id=panel and location_id=warehouse;raise exception 'Expected direct update refused';
 exception when insufficient_privilege then null;end;
 begin insert into public.stock_movements(id,organization_id,product_id,movement_type,quantity,request_payload,recorded_by_actor_id) values(gen_random_uuid(),org,panel,'RECEIVE',1,'{}',owner);raise exception 'Expected direct insert refused';
 exception when insufficient_privilege then null;end;
 assert (select count(*) from public.stock_movements where organization_id=org)=7,'Every change is a movement';
end $test$;
rollback;
