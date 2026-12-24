-- 232: Keep a support case or warranty claim in step with its technician visits.
--
-- 1. A case or claim cannot be resolved, closed or rejected while one of its
--    linked visits is still open (not COMPLETED, FAILED or CANCELLED). This holds
--    for every path that writes the record: the workspace, decision workflows,
--    Ellie and any service routine.
-- 2. When a linked visit finishes, the case or claim records the outcome in
--    details.latestServiceVisit. The update is captured in the record's history
--    and returns it to its owner's attention list with the visit result.

create or replace function public.service_case_open_visit_count(
 p_organization_id uuid, p_source_capability text, p_source_record_id uuid
) returns integer
language sql stable security definer set search_path='' as $$
 select count(*)::integer
 from public.service_case_field_visits l
 join public.field_service_orders v
  on v.organization_id=l.organization_id and v.id=l.field_service_order_id
 where l.organization_id=p_organization_id
  and l.source_capability=p_source_capability
  and l.source_record_id=p_source_record_id
  and v.status not in ('COMPLETED','FAILED','CANCELLED');
$$;
revoke all on function public.service_case_open_visit_count(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.service_case_open_visit_count(uuid,text,uuid) to service_role;

create or replace function public.reject_closing_service_case_with_open_visit()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 capability text := tg_argv[0];
 closing text[] := case tg_argv[0] when 'WARRANTY' then array['REJECTED','RESOLVED','CLOSED'] else array['RESOLVED','CLOSED'] end;
begin
 if new.status is distinct from old.status and new.status = any(closing)
  and public.service_case_open_visit_count(new.organization_id, capability, new.id) > 0 then
  raise exception 'SERVICE_VISIT_STILL_OPEN' using errcode='P0001',
   hint='Complete, fail or cancel the open site visit before closing this record.';
 end if;
 return new;
end;
$$;
revoke all on function public.reject_closing_service_case_with_open_visit() from public,anon,authenticated;

drop trigger if exists reject_closing_support_case_with_open_visit on public.customer_support_cases;
create trigger reject_closing_support_case_with_open_visit
 before update of status on public.customer_support_cases
 for each row execute function public.reject_closing_service_case_with_open_visit('CUSTOMER_SUPPORT');

drop trigger if exists reject_closing_warranty_claim_with_open_visit on public.warranty_claims;
create trigger reject_closing_warranty_claim_with_open_visit
 before update of status on public.warranty_claims
 for each row execute function public.reject_closing_service_case_with_open_visit('WARRANTY');

create or replace function public.record_finished_service_visit_on_source()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 link public.service_case_field_visits%rowtype;
 summary jsonb;
begin
 if new.status is not distinct from old.status or new.status not in ('COMPLETED','FAILED','CANCELLED') then
  return new;
 end if;
 select * into link from public.service_case_field_visits
  where organization_id=new.organization_id and field_service_order_id=new.id;
 if not found then return new; end if;
 summary := jsonb_build_object(
  'visitId', new.id,
  'status', new.status,
  'outcome', left(coalesce(new.outcome,''), 500),
  'finishedAt', coalesce(new.resolved_at, now()),
  'openVisits', public.service_case_open_visit_count(new.organization_id, link.source_capability, link.source_record_id));
 if link.source_capability='CUSTOMER_SUPPORT' then
  update public.customer_support_cases
   set details=coalesce(details,'{}'::jsonb)||jsonb_build_object('latestServiceVisit',summary),
       last_actor_id=coalesce(new.last_actor_id,last_actor_id), updated_at=now()
   where organization_id=new.organization_id and id=link.support_case_id
    and status not in ('RESOLVED','CLOSED');
 else
  update public.warranty_claims
   set details=coalesce(details,'{}'::jsonb)||jsonb_build_object('latestServiceVisit',summary),
       last_actor_id=coalesce(new.last_actor_id,last_actor_id), updated_at=now()
   where organization_id=new.organization_id and id=link.warranty_claim_id
    and status not in ('REJECTED','RESOLVED','CLOSED');
 end if;
 return new;
end;
$$;
revoke all on function public.record_finished_service_visit_on_source() from public,anon,authenticated;

drop trigger if exists record_finished_service_visit_on_source on public.field_service_orders;
create trigger record_finished_service_visit_on_source
 after update of status on public.field_service_orders
 for each row execute function public.record_finished_service_visit_on_source();
