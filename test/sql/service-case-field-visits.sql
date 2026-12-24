-- Designated isolated project only. Roll back every fixture.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();actor uuid:=gen_random_uuid();outsider uuid:=gen_random_uuid();member uuid:=gen_random_uuid();role_id uuid;
 party uuid:=gen_random_uuid();customer uuid:=gen_random_uuid();site uuid:=gen_random_uuid();equipment uuid:=gen_random_uuid();
 support uuid:=gen_random_uuid();claim uuid:=gen_random_uuid();visit_id uuid:=gen_random_uuid();second_visit uuid:=gen_random_uuid();
 v public.field_service_orders%rowtype;r public.field_service_orders%rowtype;payload jsonb;
begin
 select id into strict role_id from public.roles where key='OWNER';
 insert into public.actors(id) values(actor),(outsider);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback service case visits',actor);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(member,org,actor,role_id);
 insert into public.membership_roles(membership_id,role_id) values(member,role_id) on conflict do nothing;
 insert into public.organization_capabilities(organization_id,capability_key,status)
 values(org,'CUSTOMER_SUPPORT','ENABLED'),(org,'WARRANTY','ENABLED'),(org,'FIELD_SERVICE','ENABLED');
 insert into public.parties(id,organization_id,party_kind,display_name) values(party,org,'ORGANIZATION','CI service customer');
 insert into public.customers(id,organization_id,name,party_id) values(customer,org,'CI service customer',party);
 insert into public.sites(id,organization_id,customer_id,name) values(site,org,customer,'CI customer location');
 insert into public.assets(id,organization_id,customer_id,site_id,asset_type) values(equipment,org,customer,site,'Test equipment');
 insert into public.customer_support_cases(id,organization_id,customer_id,asset_id,title,category,created_by,last_actor_id)
 values(support,org,customer,equipment,'Investigate the customer report','SERVICE',actor,actor);
 insert into public.warranty_claims(id,organization_id,customer_id,site_id,asset_id,title,defect_description,created_by,last_actor_id)
 values(claim,org,customer,site,equipment,'Inspect the reported defect','Recorded customer report',actor,actor);
 payload:=jsonb_build_object('purpose','Assess the reported problem','assignedTo',actor,'scheduledStart',now()+interval '1 day','scheduledEnd',now()+interval '1 day 1 hour');
 select * into v from public.arrange_service_case_field_visit(org,actor,'CUSTOMER_SUPPORT',support,visit_id,payload);
 select * into r from public.arrange_service_case_field_visit(org,actor,'CUSTOMER_SUPPORT',support,visit_id,payload);
 assert v.id=r.id and v.customer_id=customer and v.asset_id=equipment and v.site_id=site,'Saved context and retry identity must survive';
 assert v.status='OPEN' and v.assigned_to=actor,'A requested visit is not dispatched or executed';
 assert (select status='OPEN' from public.customer_support_cases where id=support),'Handoff must not close the case';
 assert (select count(*)=1 from public.service_case_field_visits where organization_id=org),'Exactly one source link';
 assert (select count(*)>=2 from public.capability_operation_events where organization_id=org and record_id=support),'Source handoff must use existing event history';
 begin
  perform public.arrange_service_case_field_visit(org,actor,'CUSTOMER_SUPPORT',support,visit_id,payload||'{"purpose":"Different work"}');raise exception 'Expected changed retry guard';
 exception when raise_exception then if sqlerrm<>'SERVICE_VISIT_REQUEST_CONFLICT' then raise;end if;end;
 begin
  perform public.arrange_service_case_field_visit(org,actor,'CUSTOMER_SUPPORT',support,second_visit,payload);raise exception 'Expected duplicate open visit guard';
 exception when raise_exception then if sqlerrm<>'SERVICE_VISIT_ALREADY_OPEN' then raise;end if;end;
 begin
  perform public.arrange_service_case_field_visit(org,outsider,'CUSTOMER_SUPPORT',support,second_visit,payload);raise exception 'Expected actor guard';
 exception when raise_exception then if sqlerrm<>'SERVICE_VISIT_AUTHORITY_REQUIRED' then raise;end if;end;
 update public.organization_capabilities set status='DISABLED' where organization_id=org and capability_key='FIELD_SERVICE';
 begin
  perform public.arrange_service_case_field_visit(org,actor,'CUSTOMER_SUPPORT',support,visit_id,payload);raise exception 'Expected disabled guard';
 exception when raise_exception then if sqlerrm<>'SERVICE_VISIT_CAPABILITIES_REQUIRED' then raise;end if;end;
 update public.organization_capabilities set status='ENABLED' where organization_id=org and capability_key='FIELD_SERVICE';
 begin
  perform public.arrange_service_case_field_visit(org,actor,'WARRANTY',claim,second_visit,payload||jsonb_build_object('siteId',gen_random_uuid()));raise exception 'Expected source location guard';
 exception when raise_exception then if sqlerrm<>'SERVICE_VISIT_LOCATION_CONFLICT' then raise;end if;end;
 begin
  perform public.arrange_service_case_field_visit(org,actor,'WARRANTY',claim,second_visit,payload||jsonb_build_object('scheduledEnd',now()-interval '1 day'));raise exception 'Expected appointment guard';
 exception when raise_exception then if sqlerrm<>'SERVICE_VISIT_SCHEDULE_INVALID' then raise;end if;end;
 select * into r from public.arrange_service_case_field_visit(org,actor,'WARRANTY',claim,second_visit,payload);
 assert r.site_id=site and r.asset_id=equipment,'Warranty uses the same site visit execution domain';
 assert (select status='OPEN' from public.warranty_claims where id=claim),'An assessment visit is not warranty approval';
 update public.field_service_orders set status='CANCELLED',outcome='Visit superseded by a new appointment',evidence='[{"type":"SERVICE_NOTE","reference":"CI cancellation"}]',last_actor_id=actor where id=visit_id;
 select * into r from public.arrange_service_case_field_visit(org,actor,'CUSTOMER_SUPPORT',support,gen_random_uuid(),payload||'{"purpose":"Replacement appointment"}');
 assert r.id<>visit_id,'A terminal visit may be followed by another request with retained history';
 begin
  update public.customer_support_cases set status='CLOSED',last_actor_id=actor where id=support;raise exception 'Expected open visit closing guard';
 exception when raise_exception then if sqlerrm<>'SERVICE_VISIT_STILL_OPEN' then raise;end if;end;
 update public.field_service_orders set status='CANCELLED',outcome='Customer no longer needs the visit',evidence='[{"type":"SERVICE_NOTE","reference":"CI cancellation"}]',last_actor_id=actor where id=r.id;
 update public.customer_support_cases set status='CLOSED',last_actor_id=actor where id=support;
 select * into r from public.arrange_service_case_field_visit(org,actor,'CUSTOMER_SUPPORT',support,visit_id,payload);
 assert r.status='CANCELLED','A retry after closure returns the recorded visit';
 begin
  perform public.arrange_service_case_field_visit(org,actor,'CUSTOMER_SUPPORT',support,gen_random_uuid(),payload);raise exception 'Expected closed source guard';
 exception when raise_exception then if sqlerrm<>'SERVICE_VISIT_SOURCE_CLOSED' then raise;end if;end;
 assert not has_table_privilege('authenticated','public.service_case_field_visits','SELECT'),'Private source links use the API';
 assert not has_function_privilege('authenticated','public.arrange_service_case_field_visit(uuid,uuid,text,uuid,uuid,jsonb)','EXECUTE'),'Mutation stays service-only';
 perform set_config('enerlectra.service_visit_acceptance','source identity, location/equipment/customer coherence, active owner, retry and duplicate prevention, authority/capability checks, event history, appointment validation, shared warranty execution, terminal visit history, separate case resolution and private access passed',true);
end;
$test$;
select current_setting('enerlectra.service_visit_acceptance') as verified;
rollback;
