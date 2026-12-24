-- Designated isolated project only. Roll back every fixture.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();tech uuid:=gen_random_uuid();
 owner_member uuid:=gen_random_uuid();tech_member uuid:=gen_random_uuid();owner_role uuid;tech_role uuid;
 customer uuid:=gen_random_uuid();site uuid:=gen_random_uuid();inverter uuid:=gen_random_uuid();battery uuid:=gen_random_uuid();
 run uuid:=gen_random_uuid();tech_run uuid:=gen_random_uuid();result jsonb;again jsonb;accepted_on date;
 ev jsonb:='[{"type":"PHOTO","reference":"CI commissioning photo"}]';
begin
 select id into strict owner_role from public.roles where key='OWNER';
 select id into strict tech_role from public.roles where key='TECHNICIAN';
 insert into public.actors(id) values(owner),(tech);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback small team commissioning',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(owner_member,org,owner,owner_role),(tech_member,org,tech,tech_role);
 insert into public.membership_roles(membership_id,role_id) values(owner_member,owner_role),(tech_member,tech_role) on conflict do nothing;
 insert into public.organization_capabilities(organization_id,capability_key,status)
 values(org,'COMMISSIONING','ENABLED'),(org,'WARRANTY','ENABLED'),(org,'MAINTENANCE','ENABLED');
 insert into public.customers(id,organization_id,name) values(customer,org,'CI customer');
 insert into public.sites(id,organization_id,customer_id,name) values(site,org,customer,'CI site');
 insert into public.assets(id,organization_id,customer_id,site_id,asset_type) values(inverter,org,customer,site,'Hybrid inverter'),(battery,org,customer,site,'Lithium battery');
 insert into public.commissioning_runs(id,organization_id,site_id,title,status,created_by,last_actor_id)
 values(run,org,site,'CI owner-tested run','PASSED',owner,owner),(tech_run,org,site,'CI technician-tested run','PASSED',tech,tech);
 insert into public.commissioning_test_results(organization_id,commissioning_run_id,test_code,test_name,result,is_required,acceptance_criteria,evidence,performed_by)
 values(org,run,'IV','Insulation and voltage','PASS',true,'{}',ev,owner),(org,tech_run,'IV','Insulation and voltage','PASS',true,'{}',ev,tech);

 -- Without the policy the person who ran the tests cannot accept them.
 begin
  perform public.accept_commissioning_run(org,run,owner,'Accepted by owner',ev);raise exception 'Expected independence guard';
 exception when raise_exception then if sqlerrm<>'COMMISSIONING_ACCEPTOR_MUST_BE_INDEPENDENT' then raise;end if;end;
 insert into public.organization_policies(organization_id,policy_key,value,status,effective_from)
 values(org,'small_team_signoff','{"commissioning":true}','ACTIVE',now());
 -- The policy applies only to owners and managers.
 begin
  perform public.accept_commissioning_run(org,tech_run,tech,'Accepted by technician',ev);raise exception 'Expected manager-only self sign-off';
 exception when raise_exception then if sqlerrm<>'COMMISSIONING_ACCEPTOR_MUST_BE_INDEPENDENT' then raise;end if;end;
 result:=public.accept_commissioning_run(org,run,owner,'Accepted by owner after own tests',ev);
 assert (result->'acceptance'->>'self_accepted')::boolean,'A self sign-off is marked as such';
 assert (select status='ACCEPTED' from public.commissioning_runs where id=run),'The run is accepted';
 -- An independent acceptance is not marked self-accepted.
 result:=public.accept_commissioning_run(org,tech_run,owner,'Accepted by owner, tested by technician',ev);
 assert not (result->'acceptance'->>'self_accepted')::boolean,'An independent acceptance is not self-accepted';
 accepted_on:=(select (accepted_at at time zone 'UTC')::date from public.commissioning_acceptances where commissioning_run_id=run);

 -- Recording equipment starts warranty cover and a service plan from the acceptance date.
 result:=public.record_commissioned_asset_with_aftercare(org,run,inverter,owner,
  '{"policyReference":"INV-W-0042","coverageType":"Manufacturer","months":60,"evidenceReference":"Warranty card photo"}',
  '{"maintenanceType":"Preventive service","intervalDays":90}');
 assert not (result->>'duplicate')::boolean,'First recording';
 assert result->'warrantyCoverage'->>'starts_on'=accepted_on::text,'Cover starts on the acceptance date';
 assert result->'warrantyCoverage'->>'ends_on'=((accepted_on+interval '60 months'-interval '1 day')::date)::text,'Cover lasts the stated months';
 assert result->'maintenancePlan'->>'status'='ACTIVE' and (result->'maintenancePlan'->'recurrence'->>'intervalDays')::int=90,'Service plan is active and repeats';
 assert (result->'maintenancePlan'->>'asset_id')=inverter::text and (result->'maintenancePlan'->>'site_id')=site::text,'Plan covers the commissioned equipment at its site';
 -- Repeating the request never creates aftercare twice.
 again:=public.record_commissioned_asset_with_aftercare(org,run,inverter,owner,
  '{"policyReference":"INV-W-0042","coverageType":"Manufacturer","months":60,"evidenceReference":"Warranty card photo"}',
  '{"maintenanceType":"Preventive service","intervalDays":90}');
 assert (again->>'duplicate')::boolean and again->'warrantyCoverage'='null'::jsonb,'A retry is a duplicate without new aftercare';
 assert (select count(*)=1 from public.asset_warranty_coverages where organization_id=org and asset_id=inverter),'One cover';
 assert (select count(*)=1 from public.maintenance_plans where organization_id=org and asset_id=inverter),'One plan';
 -- Aftercare is all or nothing: an invalid plan leaves no equipment link or cover behind.
 begin
  perform public.record_commissioned_asset_with_aftercare(org,run,battery,owner,
   '{"policyReference":"BAT-1","coverageType":"Manufacturer","months":24,"evidenceReference":"Invoice"}','{"maintenanceType":"Check","intervalDays":0}');
  raise exception 'Expected invalid plan';
 exception when raise_exception then if sqlerrm<>'COMMISSIONED_AFTERCARE_INVALID' then raise;end if;end;
 assert not exists(select 1 from public.asset_commissioning_records where organization_id=org and asset_id=battery),'No partial link';
 assert not exists(select 1 from public.asset_warranty_coverages where organization_id=org and asset_id=battery),'No partial cover';
 -- Aftercare needs its work area switched on.
 update public.organization_capabilities set status='DISABLED' where organization_id=org and capability_key='MAINTENANCE';
 begin
  perform public.record_commissioned_asset_with_aftercare(org,run,battery,owner,null,'{"maintenanceType":"Check","intervalDays":30}');
  raise exception 'Expected maintenance capability guard';
 exception when raise_exception then if sqlerrm<>'COMMISSIONED_AFTERCARE_MAINTENANCE_NOT_ENABLED' then raise;end if;end;
 -- Equipment can still be recorded without aftercare.
 result:=public.record_commissioned_asset_with_aftercare(org,run,battery,owner,null,null);
 assert not (result->>'duplicate')::boolean and result->'maintenancePlan'='null'::jsonb,'Plain recording still works';
 assert not has_function_privilege('authenticated','public.record_commissioned_asset_with_aftercare(uuid,uuid,uuid,uuid,jsonb,jsonb)','EXECUTE'),'Service-only';
 assert not has_function_privilege('authenticated','public.organization_allows_self_signoff(uuid,uuid,text)','EXECUTE'),'Service-only';
 perform set_config('enerlectra.commissioning_aftercare','independence default, manager-only self sign-off marking, dated cover and plan, idempotency, atomicity and capability checks passed',true);
end;
$test$;
select current_setting('enerlectra.commissioning_aftercare') as verified;
rollback;
