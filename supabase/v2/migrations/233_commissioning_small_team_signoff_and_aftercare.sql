-- 233: Commissioning that works for small teams and starts after-sales care.
--
-- 1. Small-team sign-off. Commissioning acceptance normally needs someone who did
--    not run the tests. An organisation may allow its owners and managers
--    (organization.manage) to accept tests they ran themselves, through the policy
--    small_team_signoff = {"commissioning": true}. Such acceptances are marked
--    self_accepted, so the record always shows that no second person checked.
-- 2. Aftercare. Recording commissioned equipment can, in the same transaction,
--    start its warranty cover and first maintenance plan, dated from acceptance.

alter table public.commissioning_acceptances
 add column if not exists self_accepted boolean not null default false;

create or replace function public.organization_allows_self_signoff(
 p_organization_id uuid, p_actor_id uuid, p_area text
) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(
  select 1 from public.organization_policies p
  where p.organization_id=p_organization_id and p.policy_key='small_team_signoff'
   and p.status='ACTIVE' and p.effective_to is null
   and (p.value->>p_area)='true')
 and exists(
  select 1 from public.memberships m
  join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
  join public.membership_roles mr on mr.membership_id=m.id
  join public.role_permissions rp on rp.role_id=mr.role_id
  join public.permissions perm on perm.id=rp.permission_id
  where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE'
   and perm.key='organization.manage');
$$;
revoke all on function public.organization_allows_self_signoff(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.organization_allows_self_signoff(uuid,uuid,text) to service_role;

create or replace function public.accept_commissioning_run(p_organization_id uuid, p_run_id uuid, p_actor_id uuid, p_acceptance_statement text, p_evidence jsonb)
 returns jsonb language plpgsql security definer set search_path to 'pg_catalog' as $function$
declare v_run public.commissioning_runs%rowtype; v_required_count integer; v_test_performed_by_actor boolean;
 v_self boolean:=false; v_acceptance public.commissioning_acceptances%rowtype;
begin
 if p_organization_id is null or p_run_id is null or p_actor_id is null
  or length(btrim(coalesce(p_acceptance_statement,''))) not between 1 and 2000
  or jsonb_typeof(coalesce(p_evidence,'null'::jsonb))<>'array'
  or jsonb_array_length(coalesce(p_evidence,'[]'::jsonb))=0
  or exists(select 1 from jsonb_array_elements(coalesce(p_evidence,'[]'::jsonb)) as evidence_item(value)
    where jsonb_typeof(evidence_item.value)<>'object' or nullif(btrim(evidence_item.value->>'type'),'') is null or nullif(btrim(evidence_item.value->>'reference'),'') is null)
 then raise exception 'COMMISSIONING_ACCEPTANCE_INVALID'; end if;

 select * into v_run from public.commissioning_runs
  where organization_id=p_organization_id and id=p_run_id for update;
 if not found then raise exception 'COMMISSIONING_RUN_NOT_FOUND'; end if;
 if v_run.status<>'PASSED' then raise exception 'COMMISSIONING_RUN_NOT_READY_FOR_ACCEPTANCE'; end if;

 select count(*) into v_required_count from public.commissioning_test_results
  where organization_id=p_organization_id and commissioning_run_id=p_run_id and is_required;
 if v_required_count=0 then raise exception 'COMMISSIONING_REQUIRED_TESTS_MISSING'; end if;
 if public.commissioning_has_unresolved_failure(p_organization_id,p_run_id) then raise exception 'COMMISSIONING_REQUIRED_TESTS_NOT_PASSED'; end if;
 select exists(select 1 from public.commissioning_test_results
  where organization_id=p_organization_id and commissioning_run_id=p_run_id and performed_by=p_actor_id)
  into v_test_performed_by_actor;
 if v_test_performed_by_actor then
  if not public.organization_allows_self_signoff(p_organization_id,p_actor_id,'commissioning') then
   raise exception 'COMMISSIONING_ACCEPTOR_MUST_BE_INDEPENDENT';
  end if;
  v_self:=true;
 end if;

 insert into public.commissioning_acceptances(organization_id,commissioning_run_id,accepted_by,acceptance_statement,evidence,self_accepted)
 values(p_organization_id,p_run_id,p_actor_id,btrim(p_acceptance_statement),p_evidence,v_self)
 returning * into v_acceptance;
 update public.commissioning_runs set status='ACCEPTED',
  outcome=btrim(p_acceptance_statement),evidence=p_evidence,last_actor_id=p_actor_id,
  resolved_at=now(),updated_at=now()
 where organization_id=p_organization_id and id=p_run_id returning * into v_run;
 return jsonb_build_object('acceptance',to_jsonb(v_acceptance),'run',to_jsonb(v_run));
end $function$;

create or replace function public.record_commissioned_asset_with_aftercare(
 p_organization_id uuid, p_run_id uuid, p_asset_id uuid, p_actor_id uuid, p_warranty jsonb, p_maintenance jsonb
) returns jsonb language plpgsql security definer set search_path to 'pg_catalog' as $function$
declare v_result jsonb; v_acceptance public.commissioning_acceptances%rowtype; v_asset public.assets%rowtype;
 v_starts date; v_months integer; v_interval integer; v_coverage public.asset_warranty_coverages%rowtype;
 v_plan public.maintenance_plans%rowtype;
begin
 if p_warranty is not null and jsonb_typeof(p_warranty)<>'object' or p_maintenance is not null and jsonb_typeof(p_maintenance)<>'object'
 then raise exception 'COMMISSIONED_AFTERCARE_INVALID'; end if;
 v_result:=public.record_commissioned_asset(p_organization_id,p_run_id,p_asset_id,p_actor_id);
 -- A repeated request returns the existing link and never creates aftercare twice.
 if (v_result->>'duplicate')::boolean or (p_warranty is null and p_maintenance is null) then
  return v_result||jsonb_build_object('warrantyCoverage',null,'maintenancePlan',null);
 end if;
 select * into strict v_acceptance from public.commissioning_acceptances
  where organization_id=p_organization_id and commissioning_run_id=p_run_id;
 select * into strict v_asset from public.assets where organization_id=p_organization_id and id=p_asset_id;
 v_starts:=(v_acceptance.accepted_at at time zone 'UTC')::date;

 if p_warranty is not null then
  if not exists(select 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='WARRANTY' and status='ENABLED')
  then raise exception 'COMMISSIONED_AFTERCARE_WARRANTY_NOT_ENABLED'; end if;
  if jsonb_typeof(p_warranty->'months')<>'number' or (p_warranty->>'months')!~'^[0-9]+$' then raise exception 'COMMISSIONED_AFTERCARE_INVALID'; end if;
  v_months:=(p_warranty->>'months')::integer;
  if v_months not between 1 and 300
   or length(btrim(coalesce(p_warranty->>'policyReference',''))) not between 1 and 160
   or length(btrim(coalesce(p_warranty->>'coverageType',''))) not between 1 and 100
   or length(btrim(coalesce(p_warranty->>'evidenceReference',''))) not between 1 and 300
  then raise exception 'COMMISSIONED_AFTERCARE_INVALID'; end if;
  insert into public.asset_warranty_coverages(organization_id,asset_id,policy_reference,coverage_type,starts_on,ends_on,evidence_reference,status,created_by_actor_id,last_actor_id)
  values(p_organization_id,p_asset_id,btrim(p_warranty->>'policyReference'),btrim(p_warranty->>'coverageType'),
   v_starts,(v_starts+make_interval(months=>v_months)-interval '1 day')::date,btrim(p_warranty->>'evidenceReference'),'ACTIVE',p_actor_id,p_actor_id)
  returning * into v_coverage;
 end if;

 if p_maintenance is not null then
  if not exists(select 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='MAINTENANCE' and status='ENABLED')
  then raise exception 'COMMISSIONED_AFTERCARE_MAINTENANCE_NOT_ENABLED'; end if;
  if jsonb_typeof(p_maintenance->'intervalDays')<>'number' or (p_maintenance->>'intervalDays')!~'^[0-9]+$' then raise exception 'COMMISSIONED_AFTERCARE_INVALID'; end if;
  v_interval:=(p_maintenance->>'intervalDays')::integer;
  if v_interval not between 1 and 365 or length(btrim(coalesce(p_maintenance->>'maintenanceType',''))) not between 1 and 100
  then raise exception 'COMMISSIONED_AFTERCARE_INVALID'; end if;
  insert into public.maintenance_plans(organization_id,site_id,asset_id,maintenance_type,recurrence,title,details,status,created_by,owner_id,due_at,last_actor_id)
  values(p_organization_id,v_asset.site_id,p_asset_id,btrim(p_maintenance->>'maintenanceType'),jsonb_build_object('intervalDays',v_interval),
   left('Service '||coalesce(nullif(btrim(v_asset.asset_type),''),'equipment')||' every '||v_interval||' days',250),
   jsonb_build_object('source',jsonb_build_object('commissioningRunId',p_run_id,'acceptanceId',v_acceptance.id)),
   'ACTIVE',p_actor_id,p_actor_id,v_acceptance.accepted_at+make_interval(days=>v_interval),p_actor_id)
  returning * into v_plan;
 end if;

 return v_result||jsonb_build_object(
  'warrantyCoverage',case when v_coverage.id is null then null else to_jsonb(v_coverage) end,
  'maintenancePlan',case when v_plan.id is null then null else to_jsonb(v_plan) end);
end $function$;
revoke all on function public.record_commissioned_asset_with_aftercare(uuid,uuid,uuid,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.record_commissioned_asset_with_aftercare(uuid,uuid,uuid,uuid,jsonb,jsonb) to service_role;
