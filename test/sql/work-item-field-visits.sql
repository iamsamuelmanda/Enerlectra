-- Designated isolated project only. Roll back every fixture.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();tech uuid:=gen_random_uuid();
 owner_member uuid:=gen_random_uuid();tech_member uuid:=gen_random_uuid();owner_role uuid;tech_role uuid;
 customer uuid:=gen_random_uuid();site uuid:=gen_random_uuid();inverter uuid:=gen_random_uuid();plan uuid:=gen_random_uuid();
 due timestamptz:=date_trunc('second',now())+interval '3 days';r jsonb;work_id uuid;visit uuid:=gen_random_uuid();second_visit uuid:=gen_random_uuid();
 payload jsonb;v public.field_service_orders%rowtype;w public.work_items%rowtype;
begin
 select id into strict owner_role from public.roles where key='OWNER';
 select id into strict tech_role from public.roles where key='TECHNICIAN';
 insert into public.actors(id) values(owner),(tech);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback one job list',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(owner_member,org,owner,owner_role),(tech_member,org,tech,tech_role);
 insert into public.membership_roles(membership_id,role_id) values(owner_member,owner_role),(tech_member,tech_role) on conflict do nothing;
 insert into public.organization_capabilities(organization_id,capability_key,status) values(org,'MAINTENANCE','ENABLED'),(org,'FIELD_SERVICE','ENABLED');
 insert into public.customers(id,organization_id,name) values(customer,org,'CI customer');
 insert into public.sites(id,organization_id,customer_id,name) values(site,org,customer,'CI site');
 insert into public.assets(id,organization_id,customer_id,site_id,asset_type) values(inverter,org,customer,site,'Hybrid inverter');
 insert into public.maintenance_plans(id,organization_id,site_id,asset_id,maintenance_type,recurrence,title,status,owner_id,due_at,created_by,last_actor_id)
 values(plan,org,site,inverter,'PREVENTIVE','{"intervalDays":90}','Quarterly battery check','ACTIVE',owner,due,owner,owner);
 r:=public.schedule_maintenance_occurrence(org,owner,plan,due,'ci-one-job-list');work_id:=(r->'work'->>'id')::uuid;
 payload:=jsonb_build_object('purpose','Quarterly battery check','assignedTo',tech,'scheduledStart',due,'scheduledEnd',due+interval '2 hours');

 -- A technician cannot dispatch work; a missing technician or bad window is refused.
 begin perform public.arrange_work_field_visit(org,tech,work_id,visit,payload);raise exception 'Expected dispatcher authority';
 exception when raise_exception then if sqlerrm<>'WORK_VISIT_AUTHORITY_REQUIRED' then raise;end if;end;
 begin perform public.arrange_work_field_visit(org,owner,work_id,visit,payload-'assignedTo');raise exception 'Expected technician';
 exception when raise_exception then if sqlerrm<>'WORK_VISIT_TECHNICIAN_REQUIRED' then raise;end if;end;
 begin perform public.arrange_work_field_visit(org,owner,work_id,visit,payload||jsonb_build_object('scheduledEnd',due-interval '1 hour'));raise exception 'Expected window';
 exception when raise_exception then if sqlerrm<>'WORK_VISIT_SCHEDULE_INVALID' then raise;end if;end;

 -- The maintenance job becomes a visit at the plan's site and equipment, for the chosen technician.
 v:=public.arrange_work_field_visit(org,owner,work_id,visit,payload);
 assert v.site_id=site and v.asset_id=inverter and v.customer_id=customer and v.assigned_to=tech and v.status='OPEN','Visit carries the job context';
 assert (select assigned_actor_id=tech from public.work_items where id=work_id),'The job follows the technician';
 assert (public.arrange_work_field_visit(org,owner,work_id,visit,payload)).id=visit,'A retry returns the same visit';
 begin perform public.arrange_work_field_visit(org,owner,work_id,visit,payload||'{"purpose":"Different"}');raise exception 'Expected retry conflict';
 exception when raise_exception then if sqlerrm<>'WORK_VISIT_REQUEST_CONFLICT' then raise;end if;end;
 begin perform public.arrange_work_field_visit(org,owner,work_id,second_visit,payload);raise exception 'Expected one open visit';
 exception when raise_exception then if sqlerrm<>'WORK_VISIT_ALREADY_OPEN' then raise;end if;end;

 -- A failed visit leaves the job open for rebooking.
 update public.field_service_orders set status='FAILED',outcome='Customer was away',resolved_at=now(),last_actor_id=tech where id=visit;
 assert (select status not in ('COMPLETED','CANCELLED') from public.work_items where id=work_id),'Failed visit keeps the job open';
 -- Rebook; the technician completes the visit; the job completes with the report summary as evidence.
 v:=public.arrange_work_field_visit(org,owner,work_id,second_visit,payload);
 update public.field_service_orders set status='COMPLETED',outcome='Battery cells balanced, terminals cleaned',resolved_at=now(),last_actor_id=tech where id=second_visit;
 select * into w from public.work_items where id=work_id;
 assert w.status='COMPLETED' and w.completed_at is not null,'Completing the visit completes the job';
 assert exists(select 1 from public.work_item_evidence where work_item_id=work_id and evidence_type='COMPLETION_STATEMENT'
  and recorded_by_actor_id=tech and statement like '%Battery cells balanced%' and source='field_visit'),'Evidence is attributed to the technician';
 assert exists(select 1 from public.work_item_history where work_item_id=work_id and new_status='COMPLETED' and reason like '%Battery cells balanced%'),'History records the outcome';
 begin perform public.arrange_work_field_visit(org,owner,work_id,gen_random_uuid(),payload);raise exception 'Expected closed job';
 exception when raise_exception then if sqlerrm<>'WORK_VISIT_WORK_CLOSED' then raise;end if;end;
 assert not has_function_privilege('authenticated','public.arrange_work_field_visit(uuid,uuid,uuid,uuid,jsonb)','EXECUTE'),'Service-only';
 assert not has_table_privilege('authenticated','public.work_item_field_visits','SELECT'),'Links stay private';
 perform set_config('enerlectra.one_job_list','authority, context, retry, one open visit, rebooking, completion evidence and history passed',true);
end;
$test$;
select current_setting('enerlectra.one_job_list') as verified;
rollback;
