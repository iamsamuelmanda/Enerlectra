-- Designated isolated project only. Roll back every fixture.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();actor uuid:=gen_random_uuid();member uuid:=gen_random_uuid();role_id uuid;
 party uuid:=gen_random_uuid();customer uuid:=gen_random_uuid();site uuid:=gen_random_uuid();equipment uuid:=gen_random_uuid();
 support uuid:=gen_random_uuid();claim uuid:=gen_random_uuid();visit_id uuid:=gen_random_uuid();claim_visit uuid:=gen_random_uuid();
 payload jsonb;latest jsonb;before_events integer;
begin
 select id into strict role_id from public.roles where key='OWNER';
 insert into public.actors(id) values(actor);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback visit continuity',actor);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(member,org,actor,role_id);
 insert into public.membership_roles(membership_id,role_id) values(member,role_id) on conflict do nothing;
 insert into public.organization_capabilities(organization_id,capability_key,status)
 values(org,'CUSTOMER_SUPPORT','ENABLED'),(org,'WARRANTY','ENABLED'),(org,'FIELD_SERVICE','ENABLED');
 insert into public.parties(id,organization_id,party_kind,display_name) values(party,org,'ORGANIZATION','CI continuity customer');
 insert into public.customers(id,organization_id,name,party_id) values(customer,org,'CI continuity customer',party);
 insert into public.sites(id,organization_id,customer_id,name) values(site,org,customer,'CI continuity site');
 insert into public.assets(id,organization_id,customer_id,site_id,asset_type) values(equipment,org,customer,site,'Inverter');
 insert into public.customer_support_cases(id,organization_id,customer_id,site_id,asset_id,title,category,status,owner_id,created_by,last_actor_id)
 values(support,org,customer,site,equipment,'No power at night','SERVICE','IN_PROGRESS',actor,actor,actor);
 insert into public.warranty_claims(id,organization_id,customer_id,site_id,asset_id,title,defect_description,created_by,last_actor_id)
 values(claim,org,customer,site,equipment,'Battery not holding charge','Customer report',actor,actor);
 payload:=jsonb_build_object('purpose','Inspect the inverter','assignedTo',actor,'scheduledStart',now()+interval '1 day','scheduledEnd',now()+interval '1 day 1 hour');
 perform public.arrange_service_case_field_visit(org,actor,'CUSTOMER_SUPPORT',support,visit_id,payload);
 assert public.service_case_open_visit_count(org,'CUSTOMER_SUPPORT',support)=1,'An arranged visit is open';
 -- A case cannot be resolved or closed while its visit is open.
 begin
  update public.customer_support_cases set status='RESOLVED',last_actor_id=actor where id=support;raise exception 'Expected resolve guard';
 exception when raise_exception then if sqlerrm<>'SERVICE_VISIT_STILL_OPEN' then raise;end if;end;
 begin
  update public.customer_support_cases set status='CLOSED',last_actor_id=actor where id=support;raise exception 'Expected close guard';
 exception when raise_exception then if sqlerrm<>'SERVICE_VISIT_STILL_OPEN' then raise;end if;end;
 -- Other changes to an open case still work.
 update public.customer_support_cases set status='WAITING_CUSTOMER',last_actor_id=actor where id=support;
 update public.customer_support_cases set status='IN_PROGRESS',last_actor_id=actor where id=support;
 -- Finishing the visit records the outcome on the case and writes its history.
 select count(*) into before_events from public.capability_operation_events where organization_id=org and record_id=support;
 update public.field_service_orders set status='COMPLETED',outcome='Replaced the cooling fan; inverter quiet',resolved_at=now(),last_actor_id=actor where id=visit_id;
 select details->'latestServiceVisit' into latest from public.customer_support_cases where id=support;
 assert latest->>'visitId'=visit_id::text and latest->>'status'='COMPLETED','The case records which visit finished';
 assert latest->>'outcome'='Replaced the cooling fan; inverter quiet' and (latest->>'openVisits')::int=0,'The case records the result and that no visit is open';
 assert (select status='IN_PROGRESS' from public.customer_support_cases where id=support),'Finishing a visit does not resolve the case on its own';
 assert (select count(*) from public.capability_operation_events where organization_id=org and record_id=support)=before_events+1,'The visit result appears in the case history';
 update public.customer_support_cases set status='RESOLVED',last_actor_id=actor where id=support;
 update public.customer_support_cases set status='CLOSED',last_actor_id=actor where id=support;
 -- A finished visit does not change a closed case.
 update public.field_service_orders set outcome='Late note',last_actor_id=actor where id=visit_id;
 assert (select status='CLOSED' from public.customer_support_cases where id=support),'A closed case stays closed';
 -- Warranty claims follow the same rule, including rejection.
 perform public.arrange_service_case_field_visit(org,actor,'WARRANTY',claim,claim_visit,payload||'{"purpose":"Assess the battery"}');
 update public.warranty_claims set status='UNDER_REVIEW',last_actor_id=actor where id=claim;
 begin
  update public.warranty_claims set status='REJECTED',last_actor_id=actor where id=claim;raise exception 'Expected reject guard';
 exception when raise_exception then if sqlerrm<>'SERVICE_VISIT_STILL_OPEN' then raise;end if;end;
 update public.field_service_orders set status='FAILED',outcome='Customer was not home',resolved_at=now(),last_actor_id=actor where id=claim_visit;
 assert (select details->'latestServiceVisit'->>'status'='FAILED' from public.warranty_claims where id=claim),'A failed visit is recorded on the claim';
 update public.warranty_claims set status='REJECTED',last_actor_id=actor where id=claim;
 assert not has_function_privilege('authenticated','public.service_case_open_visit_count(uuid,text,uuid)','EXECUTE'),'The open-visit check stays server-only';
 perform set_config('enerlectra.visit_continuity','closing guard, visit result on source, history, closed-source stability and warranty parity passed',true);
end;
$test$;
select current_setting('enerlectra.visit_continuity') as verified;
rollback;
