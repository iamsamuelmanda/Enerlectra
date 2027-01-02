-- Designated isolated project only. Roll back every fixture.
-- Ellie learns from the business's own records, keeps lessons in the canonical
-- database, retires lessons that stop being true and respects people's verdicts.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();other uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();tech uuid:=gen_random_uuid();outsider uuid:=gen_random_uuid();
 owner_member uuid:=gen_random_uuid();tech_member uuid:=gen_random_uuid();outsider_member uuid:=gen_random_uuid();owner_role uuid;tech_role uuid;
 customer uuid:=gen_random_uuid();late_payer uuid:=gen_random_uuid();site uuid:=gen_random_uuid();inverter uuid:=gen_random_uuid();
 b1 uuid:=gen_random_uuid();b2 uuid:=gen_random_uuid();b3 uuid:=gen_random_uuid();panel uuid:=gen_random_uuid();store uuid:=gen_random_uuid();
 seller uuid:=gen_random_uuid();battery_case uuid;po uuid;
 r jsonb;m public.intelligence_memories%rowtype;n int;i int;mem_id uuid;
begin
 select id into strict owner_role from public.roles where key='OWNER';
 select id into strict tech_role from public.roles where key='TECHNICIAN';
 insert into public.actors(id,display_name) values(owner,'Owner'),(tech,'Mwila Banda'),(outsider,'Other owner');
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback Ellie learning',owner),(other,'CI rollback other business',outsider);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(owner_member,org,owner,owner_role),(tech_member,org,tech,tech_role),(outsider_member,other,outsider,owner_role);
 insert into public.membership_roles(membership_id,role_id) values(owner_member,owner_role),(tech_member,tech_role),(outsider_member,owner_role) on conflict do nothing;
 insert into public.customers(id,organization_id,name) values(customer,org,'Kabwe Farms'),(late_payer,org,'Chanda Stores');
 insert into public.sites(id,organization_id,customer_id,name) values(site,org,customer,'Kabwe pump house');
 insert into public.assets(id,organization_id,site_id,customer_id,asset_type,manufacturer,model,serial_number)
  values(inverter,org,site,customer,'Inverter','Growatt','SPF 5000','INV-001'),
        (b1,org,site,customer,'Battery','Pylontech','US3000C','BAT-1'),(b2,org,site,customer,'Battery','Pylontech','US3000C','BAT-2'),(b3,org,site,customer,'Battery','Pylontech','US3000C','BAT-3');

 -- Nothing to learn yet.
 r:=public.ellie_learn_from_operations(5);
 assert (select count(*) from public.intelligence_memories where organization_id=org)=0,'No records, no lessons';

 -- The inverter fails again and again; three batteries of one model come back under warranty.
 insert into public.monitoring_alerts(organization_id,site_id,asset_id,source_key,severity,alert_code,observed_at,title,status,created_by)
  select org,site,inverter,'ci','HIGH','GRID_LOSS',now()-make_interval(days=>g),'Grid loss','OPEN',owner from generate_series(1,5) g;
 insert into public.customer_support_cases(organization_id,customer_id,site_id,asset_id,category,title,status,created_by)
  values(org,customer,site,inverter,'TECHNICAL','Inverter keeps tripping','OPEN',owner);
 insert into public.warranty_claims(organization_id,customer_id,site_id,asset_id,defect_description,title,status,created_by)
  values(org,customer,site,b1,'Will not hold charge','Battery claim 1','SUBMITTED',owner),(org,customer,site,b2,'Will not hold charge','Battery claim 2','SUBMITTED',owner),
        (org,customer,site,b3,'Swollen cell','Battery claim 3','SUBMITTED',owner);
 -- Two overdue payments, and a customer who usually pays late.
 insert into public.collection_obligations(organization_id,customer_id,description,amount_due,amount_allocated,currency,due_at,status,created_by)
  values(org,customer,'Instalment 1',1500,0,'ZMW',now()-interval '20 days','OPEN',owner),(org,customer,'Instalment 2',1500,500,'ZMW',now()-interval '5 days','PARTIALLY_PAID',owner);
 for i in 1..3 loop
  with ob as (insert into public.collection_obligations(organization_id,customer_id,description,amount_due,amount_allocated,currency,due_at,status,created_by)
    values(org,late_payer,'Invoice '||i,800,800,'ZMW',now()-make_interval(days=>30*i),'PAID',owner) returning id)
  insert into public.collection_allocations(organization_id,obligation_id,payment_reference,amount,currency,provider,confirmed_at)
   select org,ob.id,'MM-'||i,800,'ZMW','MANUAL',now()-make_interval(days=>30*i)+interval '12 days' from ob;
 end loop;
 -- Stock below its reorder level.
 insert into public.stock_locations(id,organization_id,name) values(store,org,'Main store');
 insert into public.stock_products(id,organization_id,sku,name,reorder_level) values(panel,org,'PV-450','450 W panel',10);
 insert into public.organization_capabilities(organization_id,capability_key,status) values(org,'STOCK','ENABLED');
 perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',panel,'movementType','RECEIVE','quantity',3,'toLocationId',store));
 -- The technician's finished visits.
 insert into public.field_service_orders(organization_id,customer_id,site_id,assigned_to,scheduled_start,title,status,resolved_at,created_by)
  select org,customer,site,tech,now()-make_interval(days=>g)-interval '4 hours','Visit '||g,'COMPLETED',now()-make_interval(days=>g),owner from generate_series(1,3) g;

 -- One supplier, two finished orders: 7 and 11 days from ordering to the last delivery.
 reset role;
 insert into public.parties(id,organization_id,party_kind,display_name) values(seller,org,'ORGANIZATION','Battery Imports');
 for i in 1..2 loop
  po:=gen_random_uuid();
  insert into public.purchase_orders(id,organization_id,po_number,supplier_party_id,status,currency,ordered_at,created_by_actor_id) values(po,org,'PO-CI-'||i,seller,'RECEIVED','ZMW',now()-make_interval(days=>20+4*i),owner);
  insert into public.purchase_receipts(id,organization_id,purchase_order_id,location_id,request_payload,received_by_actor_id,created_at)
   values(gen_random_uuid(),org,po,store,'{}',owner,now()-make_interval(days=>20+4*i)+interval '2 days'),(gen_random_uuid(),org,po,store,'{}',owner,now()-make_interval(days=>20+4*i)+make_interval(days=>3+4*i));
 end loop;
 set local role service_role;
 -- One battery fault recorded three times: the alert, the case opened from it and the claim made from that case.
 insert into public.monitoring_alerts(organization_id,site_id,asset_id,source_key,severity,alert_code,observed_at,title,status,created_by)
  values(org,site,b1,'ci','HIGH','CELL',now(),'Cell fault','OPEN',owner) returning id into po;
 insert into public.customer_support_cases(organization_id,customer_id,site_id,asset_id,category,title,status,created_by,details)
  values(org,customer,site,b1,'TECHNICAL','Cell fault','OPEN',owner,jsonb_build_object('monitoringAlertId',po)) returning id into battery_case;
 update public.warranty_claims set details=jsonb_build_object('caseId',battery_case) where organization_id=org and asset_id=b1;

 -- Other businesses' data must never leak in.
 insert into public.customers(organization_id,name) values(other,'Other customer');

 r:=public.ellie_learn_organization(org);
 assert (r->>'learned')::int>=7,'Learned from operations: '||r::text;
 assert (r->>'proposed')::int>=4,'Strong patterns proposed as work: '||r::text;

 select * into strict m from public.intelligence_memories where organization_id=org and scope_key='asset-faults:'||inverter;
 assert m.statement like '%INV-001%Kabwe pump house%6 problems%5 alerts, 1 support cases, 0 warranty claims%','Fault lesson: '||m.statement;
 assert m.source='OPERATIONAL_LEARNING' and m.status='ACTIVE' and m.occurrence_count=6 and m.confidence=0.95 and m.valid_until>now(),'Stored with evidence and expiry';
 assert jsonb_array_length(m.evidence_refs)=7,'Every alert, case and the asset are cited';
 assert exists(select 1 from public.intelligence_memories where organization_id=org and scope_key like 'model-claims:pylontech|us3000c' and statement like 'Pylontech US3000C: 3 warranty claims on 3 different units%'),'Model quality lesson';
 assert exists(select 1 from public.intelligence_memories where organization_id=org and scope_key='overdue:'||customer and statement like 'Kabwe Farms has 2 overdue payments totalling 2,500.00 ZMW%'),'Overdue lesson';
 assert exists(select 1 from public.intelligence_memories where organization_id=org and scope_key='pays-late:'||late_payer and statement like 'Chanda Stores usually pays late: 3 of the last 3%12 days late.'),'Pays-late lesson';
 assert exists(select 1 from public.intelligence_memories where organization_id=org and scope_key='low-stock:'||panel and statement like 'Stock of 450 W panel (PV-450) is down to 3 %reorder level is 10.'),'Low stock fact';
 assert exists(select 1 from public.intelligence_memories where organization_id=org and scope_key='visit-pace:'||tech and statement like 'Mwila Banda usually finishes a field visit in about 4.0 hours (3 visits%'),'Technician pace';
 assert exists(select 1 from public.intelligence_memories where organization_id=org and scope_key like 'site-alert:%' and statement like 'Kabwe pump house raised "GRID_LOSS" 5 times%'),'Repeated site alert';
 assert exists(select 1 from public.intelligence_memories where organization_id=org and scope_key='supplier-delivery:'||seller and statement='Battery Imports usually delivers about 9 days after ordering (2 orders in the last year).'),'Supplier delivery time';
 assert not exists(select 1 from public.intelligence_memories where organization_id=org and scope_key='asset-faults:'||b1),'One fault is not a pattern';
 assert (select count(*) from public.intelligence_memories where organization_id=other)=0,'Nothing learned into another business';
 select count(*) into n from public.ellie_initiatives where organization_id=org and dedupe_key like 'learned:%' and initiative_type='OPERATIONAL_IMPROVEMENT' and status='OPEN';
 assert n>=4,'Proposals in the initiative register';
 assert exists(select 1 from public.ellie_initiatives where organization_id=org and dedupe_key='learned:asset-faults:'||inverter and capability_key='MAINTENANCE' and severity='HIGH'),'Maintenance proposal for the failing inverter';
 assert (select patterns_seen=(r->>'patternsSeen')::int and finished_at is not null from public.ellie_learning_runs where organization_id=org and id=(r->>'runId')::uuid),'Run recorded';

 -- Learning again reinforces rather than duplicates.
 r:=public.ellie_learn_organization(org);
 assert (r->>'learned')::int=0 and (r->>'reinforced')::int>=7 and (r->>'proposed')::int=0,'Second pass reinforces: '||r::text;
 assert (select count(*) from public.intelligence_memories where organization_id=org and scope_key='asset-faults:'||inverter)=1,'One lesson per pattern';

 -- A new fault changes the lesson's wording; it stays one lesson.
 insert into public.warranty_claims(organization_id,customer_id,site_id,asset_id,defect_description,title,status,created_by) values(org,customer,site,inverter,'Board failure','Inverter claim','SUBMITTED',owner);
 r:=public.ellie_learn_organization(org);
 assert (select statement like '%7 problems%1 warranty claims%' from public.intelligence_memories where organization_id=org and scope_key='asset-faults:'||inverter and status='ACTIVE'),'Updated lesson';
 assert (select count(*) from public.intelligence_memories where organization_id=org and scope_key='asset-faults:'||inverter)=1,'Still one lesson';

 -- Stock is replenished: the lesson no longer holds, so it is retired (kept) and its proposal goes stale.
 perform public.record_stock_movement(org,owner,gen_random_uuid(),jsonb_build_object('productId',panel,'movementType','RECEIVE','quantity',37,'toLocationId',store));
 r:=public.ellie_learn_organization(org);
 assert (r->>'retired')::int=1,'Retired: '||r::text;
 select * into strict m from public.intelligence_memories where organization_id=org and scope_key='low-stock:'||panel;
 assert m.status='RETIRED' and m.contradiction_count=1 and m.last_counter_evidence_at is not null,'Retired with counter-evidence';
 assert (select status from public.ellie_initiatives where organization_id=org and dedupe_key='learned:low-stock:'||panel)='STALE','Proposal stale';

 -- People: only members can judge; a rejection retires the lesson, dismisses its proposal, and blocks relearning.
 select id into strict mem_id from public.intelligence_memories where organization_id=org and scope_key='overdue:'||customer;
 begin perform public.ellie_record_memory_verdict(org,outsider,mem_id,'REJECTED',null);raise exception 'Expected outsider refused';
 exception when raise_exception then if sqlerrm<>'ELLIE_LEARNING_PERMISSION_REQUIRED' then raise;end if;end;
 begin perform public.ellie_record_memory_verdict(org,owner,mem_id,'MAYBE',null);raise exception 'Expected invalid verdict';
 exception when raise_exception then if sqlerrm<>'ELLIE_VERDICT_INVALID' then raise;end if;end;
 r:=public.ellie_record_memory_verdict(org,owner,mem_id,'REJECTED','They paid in cash last week');
 assert r->>'status'='RETIRED','Rejected lesson retired';
 assert (select status from public.ellie_initiatives where organization_id=org and dedupe_key='learned:overdue:'||customer)='DISMISSED','Its proposal dismissed';
 r:=public.ellie_learn_organization(org);
 assert (select count(*) from public.intelligence_memories where organization_id=org and scope_key='overdue:'||customer and status='ACTIVE')=0,'Not relearned after rejection';

 -- Confirmation keeps confidence high even as wording changes.
 select id into strict mem_id from public.intelligence_memories where organization_id=org and scope_key='visit-pace:'||tech and status='ACTIVE';
 r:=public.ellie_record_memory_verdict(org,owner,mem_id,'CONFIRMED',null);
 r:=public.ellie_learn_organization(org);
 assert (select confidence>=0.9 and human_verdict='CONFIRMED' from public.intelligence_memories where id=mem_id),'Confirmed stays confident';

 -- On-demand learning needs management rights and is rate limited.
 begin perform public.ellie_learn_now(org,tech);raise exception 'Expected technician refused';
 exception when raise_exception then if sqlerrm<>'ELLIE_LEARNING_PERMISSION_REQUIRED' then raise;end if;end;
 begin perform public.ellie_learn_now(org,owner);raise exception 'Expected too soon';
 exception when raise_exception then if sqlerrm<>'ELLIE_LEARNING_TOO_SOON' then raise;end if;end;

 begin perform private.ellie_learn_for_organization(org,'ON_DEMAND');raise exception 'Expected private';
 exception when insufficient_privilege then null;end;
 -- The ledger is read-only to the server role.
 begin insert into public.ellie_learning_runs(organization_id) values(org);raise exception 'Expected read-only';
 exception when insufficient_privilege then null;end;
end
$test$;
rollback;
