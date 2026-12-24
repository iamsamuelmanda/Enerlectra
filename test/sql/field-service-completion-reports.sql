-- Isolated Peekaboo only; roll back all report and visit fixtures.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();performer uuid:=gen_random_uuid();manager uuid:=gen_random_uuid();other uuid:=gen_random_uuid();
 member uuid:=gen_random_uuid();manager_member uuid:=gen_random_uuid();other_member uuid:=gen_random_uuid();owner_role uuid;operator_role uuid;
 site uuid:=gen_random_uuid();visit uuid:=gen_random_uuid();report1 uuid:=gen_random_uuid();report2 uuid:=gen_random_uuid();
 payload jsonb:='{"workSummary":"Inspected and repaired the reported equipment fault.","materialsDisposition":"RECORDED","materials":[{"description":"Replacement seal","quantity":0.25,"unit":"metres"}],"acknowledgement":{"status":"UNAVAILABLE","note":"No customer representative was present during the visit."},"evidence":[{"type":"SERVICE_NOTE","reference":"CI technician report"}]}';
 r public.field_service_completion_reports%rowtype;r2 public.field_service_completion_reports%rowtype;v public.field_service_orders%rowtype;event_count integer;
begin
 select id into strict owner_role from public.roles where key='OWNER';select id into strict operator_role from public.roles where key='OPERATOR';
 insert into public.actors(id) values(performer),(manager),(other);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback visit report',performer);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(member,org,performer,owner_role),(manager_member,org,manager,owner_role),(other_member,org,other,operator_role);
 insert into public.membership_roles(membership_id,role_id) values(member,owner_role),(manager_member,owner_role),(other_member,operator_role) on conflict do nothing;
 insert into public.organization_capabilities(organization_id,capability_key,status) values(org,'FIELD_SERVICE','ENABLED');
 insert into public.sites(id,organization_id,name) values(site,org,'CI service site');
 insert into public.field_service_orders(id,organization_id,site_id,assigned_to,title,status,created_by,last_actor_id)
 values(visit,org,site,performer,'CI equipment service','IN_PROGRESS',performer,performer);
 select * into r from public.record_field_service_report(org,performer,visit,report1,payload);
 select * into r2 from public.record_field_service_report(org,performer,visit,report1,payload);
 assert r.id=r2.id and r.revision=1 and r.recording_basis='PERFORMER','Identical retry must reuse the attributed report';
 assert r.body->'acknowledgement'->>'status'='UNAVAILABLE','Missing customer confirmation must remain unavailable';
 assert (r.body->'materials'->0->>'quantity')::numeric=0.25,'Recorded material quantity must retain its precision';
 begin
  perform public.record_field_service_report(org,other,visit,gen_random_uuid(),payload);raise exception 'Expected assigned performer authority';
 exception when raise_exception then if sqlerrm<>'VISIT_REPORT_PERFORMER_REQUIRED' then raise;end if;end;
 begin
  perform public.record_field_service_report(org,performer,visit,report1,payload||'{"workSummary":"A changed and conflicting report summary."}');raise exception 'Expected changed retry guard';
 exception when raise_exception then if sqlerrm<>'VISIT_REPORT_REQUEST_CONFLICT' then raise;end if;end;
 begin
  perform public.record_field_service_report(org,performer,visit,gen_random_uuid(),payload);raise exception 'Expected correction reason';
 exception when raise_exception then if sqlerrm<>'VISIT_REPORT_CORRECTION_REQUIRED' then raise;end if;end;
 begin
  perform public.record_field_service_report(org,manager,visit,report2,payload||'{"actorId":"forged","correctionReason":"Review"}');raise exception 'Expected unknown identity fields';
 exception when raise_exception then if sqlerrm<>'VISIT_REPORT_INVALID' then raise;end if;end;
 select * into r2 from public.record_field_service_report(org,manager,visit,report2,payload||'{"workSummary":"Reviewed the technician report and corrected the material description.","correctionReason":"Corrected service notes after reviewing the technician evidence."}');
 assert r2.revision=2 and r2.supersedes_report_id=report1 and r2.recording_basis='REPORTED_TO_MANAGER','Corrections retain the prior report and manager reporting basis';
 assert r2.performed_by_actor_id=performer and r2.recorded_by_actor_id=manager,'Manager recording must not impersonate the performer';
 begin
  perform public.complete_field_service_visit(org,performer,visit,report1);raise exception 'Expected stale report guard';
 exception when raise_exception then if sqlerrm<>'VISIT_REPORT_STALE' then raise;end if;end;
 select * into v from public.complete_field_service_visit(org,manager,visit,report2);
 assert v.status='COMPLETED' and v.completion_report_id=report2,'Completion must reference the actual stored latest report';
 assert v.outcome=r2.body->>'workSummary','The existing visit outcome must use the accepted report';
 assert exists(select 1 from jsonb_array_elements(v.evidence) e where e->>'type'='VISIT_REPORT' and e->>'reference'=report2::text),'Existing evidence carries the report reference';
 select count(*) into event_count from public.capability_operation_events where organization_id=org and record_id=visit;
 perform public.complete_field_service_visit(org,manager,visit,report2);
 assert (select count(*)=event_count from public.capability_operation_events where organization_id=org and record_id=visit),'Idempotent completion must not duplicate events';
 select * into r from public.record_field_service_report(org,performer,visit,report1,payload);assert r.id=report1,'An old request retry remains a read of the same historical report';
 begin
  perform public.record_field_service_report(org,performer,visit,gen_random_uuid(),payload||'{"correctionReason":"Too late"}');raise exception 'Expected terminal visit guard';
 exception when raise_exception then if sqlerrm<>'VISIT_REPORT_STATUS_REQUIRED' then raise;end if;end;
 update public.organization_capabilities set status='DISABLED' where organization_id=org and capability_key='FIELD_SERVICE';
 begin
  perform public.complete_field_service_visit(org,manager,visit,report2);raise exception 'Expected activation guard';
 exception when raise_exception then if sqlerrm<>'CAPABILITY_NOT_ENABLED' then raise;end if;end;
 update public.organization_capabilities set status='ENABLED' where organization_id=org and capability_key='FIELD_SERVICE';
 update public.memberships set status='SUSPENDED' where id=member;
 begin
  perform public.record_field_service_report(org,performer,visit,report1,payload);raise exception 'Expected current membership guard';
 exception when raise_exception then if sqlerrm<>'VISIT_REPORT_AUTHORITY_REQUIRED' then raise;end if;end;
 assert not has_table_privilege('authenticated','public.field_service_completion_reports','SELECT'),'Report content stays behind the domain API';
 assert not has_table_privilege('service_role','public.field_service_completion_reports','UPDATE'),'Report history cannot be rewritten by the API role';
 assert not has_function_privilege('authenticated','public.record_field_service_report(uuid,uuid,uuid,uuid,jsonb)','EXECUTE'),'Report mutation remains service-only';
 assert not has_function_privilege('authenticated','public.complete_field_service_visit(uuid,uuid,uuid,uuid)','EXECUTE'),'Completion remains service-only';
 perform set_config('enerlectra.visit_report_acceptance','attribution, uncertainty, exact material quantity, identity rejection, current role/membership, capability gating, retry/conflict, immutable corrections, manager reporting, stale completion, report-backed outcome/evidence, event idempotency and terminal history passed',true);
end;
$test$;
select current_setting('enerlectra.visit_report_acceptance') as verified;
rollback;
