-- Designated isolated project only. Roll back every fixture.
-- Ellie can tell whether the business is doing better or worse, and acts on it.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();owner_member uuid:=gen_random_uuid();owner_role uuid;customer uuid:=gen_random_uuid();
 p jsonb;e jsonb;n int;ob uuid;
begin
 select id into strict owner_role from public.roles where key='OWNER';
 insert into public.actors(id,display_name) values(owner,'Owner');
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback pulse',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(owner_member,org,owner,owner_role);
 insert into public.customers(id,organization_id,name,created_at) values(customer,org,'Kabwe Farms',now()-interval '50 days');

 -- A quiet business has nothing to say.
 p:=public.ellie_business_pulse(org);
 assert jsonb_array_length(p->'measures')=1 and p->'measures'->0->>'key'='new_customers','Only real activity is reported: '||p::text;

 -- Collections fall: 9,000 collected the month before, 2,000 this month.
 insert into public.collection_obligations(id,organization_id,customer_id,description,amount_due,amount_allocated,currency,due_at,status,created_by)
  values(gen_random_uuid(),org,customer,'Old',9000,9000,'ZMW',now()-interval '45 days','PAID',owner) returning id into ob;
 insert into public.collection_allocations(organization_id,obligation_id,payment_reference,amount,currency,provider,confirmed_at)
  values(org,ob,'P-1',9000,'ZMW','MANUAL',now()-interval '40 days');
 insert into public.collection_obligations(id,organization_id,customer_id,description,amount_due,amount_allocated,currency,due_at,status,created_by)
  values(gen_random_uuid(),org,customer,'New',2000,2000,'ZMW',now()-interval '10 days','PAID',owner) returning id into ob;
 insert into public.collection_allocations(organization_id,obligation_id,payment_reference,amount,currency,provider,confirmed_at)
  values(org,ob,'P-2',2000,'ZMW','MANUAL',now()-interval '5 days');
 -- Support cases rise from 1 to 5.
 insert into public.customer_support_cases(organization_id,customer_id,category,title,status,created_by,created_at)
  select org,customer,'TECHNICAL','Case '||g,'OPEN',owner,now()-make_interval(days=>g) from generate_series(1,5) g;
 insert into public.customer_support_cases(organization_id,customer_id,category,title,status,created_by,created_at)
  values(org,customer,'TECHNICAL','Older case','OPEN',owner,now()-interval '40 days');
 -- Money overdue now, against a snapshot from two weeks ago that had less overdue.
 insert into public.collection_obligations(organization_id,customer_id,description,amount_due,amount_allocated,currency,due_at,status,created_by)
  values(org,customer,'Overdue',6000,0,'ZMW',now()-interval '3 days','OPEN',owner);
 reset role;
 insert into public.ellie_business_pulse_snapshots(organization_id,taken_at,pulse)
  values(org,now()-interval '14 days',jsonb_build_object('measures',jsonb_build_array(jsonb_build_object('key','overdue_amount','current',1000))));
 set local role service_role;

 p:=public.ellie_business_pulse(org);
 select x into e from jsonb_array_elements(p->'measures') x where x->>'key'='collected';
 assert (e->>'current')::numeric=2000 and (e->>'previous')::numeric=9000 and e->>'status'='WORSE' and (e->>'change')::int=-78,'Collections fell: '||e::text;
 select x into e from jsonb_array_elements(p->'measures') x where x->>'key'='cases_opened';
 assert (e->>'current')::numeric=5 and (e->>'previous')::numeric=1 and e->>'status'='WORSE','Support cases rose: '||e::text;
 select x into e from jsonb_array_elements(p->'measures') x where x->>'key'='overdue_amount';
 assert (e->>'current')::numeric=6000 and (e->>'previous')::numeric=1000 and e->>'status'='WORSE','Overdue grew against the baseline: '||e::text;
 select x into e from jsonb_array_elements(p->'measures') x where x->>'key'='open_cases';
 assert e->>'status'='NO_HISTORY','No baseline for open cases yet';
 assert p->'worse' ? 'Money collected' and p->'worse' ? 'Money overdue','Summary of what is getting worse';

 -- The watch turns deterioration into proposed work, once.
 p:=public.ellie_learn_organization(org);
 assert (p->>'pulseProposals')::int=3,'Three proposals: '||p::text;
 assert exists(select 1 from public.ellie_initiatives where organization_id=org and dedupe_key='pulse:collected' and title='Money collected is getting worse'
  and summary like 'Money collected: 2000.00 now, against 9000.00 in the 30 days before.' and capability_key='COLLECTIONS' and status='OPEN'),'Collections proposal';
 assert exists(select 1 from public.ellie_initiatives where organization_id=org and dedupe_key='pulse:overdue_amount' and summary like '%a week or more ago.'),'Overdue proposal';
 p:=public.ellie_learn_organization(org);
 assert (p->>'pulseProposals')::int=0,'No duplicates';
 assert (select count(*) from public.ellie_business_pulse_snapshots where organization_id=org and taken_at>now()-interval '1 day')=1,'One snapshot a day';

 -- Collections recover: the proposal goes stale.
 insert into public.collection_obligations(id,organization_id,customer_id,description,amount_due,amount_allocated,currency,due_at,status,created_by)
  values(gen_random_uuid(),org,customer,'Recovered',9500,9500,'ZMW',now()-interval '2 days','PAID',owner) returning id into ob;
 insert into public.collection_allocations(organization_id,obligation_id,payment_reference,amount,currency,provider,confirmed_at)
  values(org,ob,'P-3',9500,'ZMW','MANUAL',now()-interval '1 day');
 p:=public.ellie_learn_organization(org);
 assert (select status from public.ellie_initiatives where organization_id=org and dedupe_key='pulse:collected')='STALE','Recovered area goes stale';

 -- Browsers can't read snapshots; the server can't write them directly.
 begin insert into public.ellie_business_pulse_snapshots(organization_id,pulse) values(org,'{}');raise exception 'Expected read-only';
 exception when insufficient_privilege then null;end;
end
$test$;
rollback;
