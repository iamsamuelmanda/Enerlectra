-- Harden the remote-service safety boundary itself, not only the HTTP route.
--
-- PostgreSQL CHECK expressions cannot contain subqueries, so the evidence
-- structure check is encapsulated in an immutable validator function that the
-- table constraint calls. The trusted RPC boundary additionally requires an
-- active organisation actor and traceable evidence, so a compromised or
-- misconfigured service-role caller cannot fabricate safety evidence.

create or replace function public.remote_service_safety_evidence_is_valid(p_evidence jsonb)
returns boolean
language plpgsql immutable
set search_path = pg_catalog, public
as $$
declare v_item jsonb;
begin
  if p_evidence is null or jsonb_typeof(p_evidence)<>'array' then return false; end if;
  if jsonb_array_length(p_evidence)=0 then return false; end if;
  for v_item in select value from jsonb_array_elements(p_evidence) loop
    if jsonb_typeof(v_item)<>'object'
      or jsonb_typeof(v_item->'type')<>'string'
      or length(btrim(v_item->>'type'))=0
      or jsonb_typeof(v_item->'reference')<>'string'
      or length(btrim(v_item->>'reference'))=0 then
      return false;
    end if;
  end loop;
  return true;
end;
$$;
revoke all on function public.remote_service_safety_evidence_is_valid(jsonb) from public,anon,authenticated;
grant execute on function public.remote_service_safety_evidence_is_valid(jsonb) to service_role;

alter table public.remote_service_safety_checks
  drop constraint if exists remote_service_safety_checks_evidence_check;
alter table public.remote_service_safety_checks
  add constraint remote_service_safety_checks_evidence_check
  check (public.remote_service_safety_evidence_is_valid(evidence));

-- Harden the trusted RPC boundary as well as the HTTP route.
-- Service-role callers must still provide an active organisation actor and traceable evidence.
create or replace function public.record_remote_service_safety_check_attempt(
 p_organization_id uuid,p_session_id uuid,p_check_key text,p_passed boolean,
 p_evidence jsonb,p_notes text,p_performed_by uuid
) returns public.remote_service_safety_checks
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_attempt integer; v_result public.remote_service_safety_checks; v_session_status text;
begin
 if p_organization_id is null or p_session_id is null or p_performed_by is null
 or p_check_key is null or length(btrim(p_check_key)) not between 1 and 120
 or p_passed is null or p_evidence is null or jsonb_typeof(p_evidence)<>'array'
 or (p_notes is not null and length(p_notes)>2000) then
  raise exception 'invalid remote service safety check payload' using errcode='22023';
 end if;
 if jsonb_array_length(p_evidence)=0 or exists(
   select 1 from jsonb_array_elements(p_evidence) item
   where jsonb_typeof(item)<>'object' or jsonb_typeof(item->'type')<>'string'
   or length(btrim(item->>'type'))=0 or jsonb_typeof(item->'reference')<>'string'
   or length(btrim(item->>'reference'))=0
 ) then
  raise exception 'invalid remote service safety check evidence' using errcode='22023';
 end if;
 if not exists(select 1 from public.memberships m join public.actors a on a.id=m.actor_id
   where m.organization_id=p_organization_id and m.actor_id=p_performed_by
   and m.status='ACTIVE' and a.status='ACTIVE') then
  raise exception 'remote service safety-check actor is not an active organisation member' using errcode='42501';
 end if;
 perform pg_advisory_xact_lock(hashtextextended(p_organization_id::text||':'||p_session_id::text||':'||btrim(p_check_key),0));
 select status into v_session_status from public.remote_service_sessions
  where organization_id=p_organization_id and id=p_session_id for update;
 if not found or v_session_status not in ('REQUESTED','APPROVAL_PENDING','APPROVED') then
  raise exception 'remote service session is not eligible for safety-check recording' using errcode='55000';
 end if;
 select coalesce(max(attempt_number),0)+1 into v_attempt from public.remote_service_safety_checks
  where organization_id=p_organization_id and session_id=p_session_id and check_key=btrim(p_check_key);
 insert into public.remote_service_safety_checks(organization_id,session_id,check_key,passed,evidence,notes,performed_by,attempt_number)
 values(p_organization_id,p_session_id,btrim(p_check_key),p_passed,p_evidence,p_notes,p_performed_by,v_attempt)
 returning * into v_result;
 return v_result;
end; $$;
revoke all on function public.record_remote_service_safety_check_attempt(uuid,uuid,text,boolean,jsonb,text,uuid) from public,anon,authenticated;
grant execute on function public.record_remote_service_safety_check_attempt(uuid,uuid,text,boolean,jsonb,text,uuid) to service_role;

create or replace function public.activate_remote_service_session_with_safety_checks(
 p_organization_id uuid,p_session_id uuid,p_expected_status text,p_outcome text,p_evidence jsonb,p_actor_id uuid
) returns public.remote_service_sessions
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
 v_session public.remote_service_sessions;
 v_required text[]:=array['operator_and_customer_authority','target_identity','customer_consent_and_scope',
 'risk_assessment_and_controls','safe_state_and_control_measures','stop_and_recovery_plan','communications_and_supervision'];
 v_valid_count integer;
begin
 if p_organization_id is null or p_session_id is null or p_actor_id is null
 or p_expected_status<>'APPROVED' or p_outcome is null or length(btrim(p_outcome))=0 or length(p_outcome)>4000
 or p_evidence is null or jsonb_typeof(p_evidence)<>'array' then
  raise exception 'invalid remote service activation payload' using errcode='22023';
 end if;
 if jsonb_array_length(p_evidence)=0 or exists(
  select 1 from jsonb_array_elements(p_evidence) item
  where jsonb_typeof(item)<>'object' or jsonb_typeof(item->'type')<>'string'
  or length(btrim(item->>'type'))=0 or jsonb_typeof(item->'reference')<>'string'
  or length(btrim(item->>'reference'))=0
 ) then
  raise exception 'invalid remote service activation evidence' using errcode='22023';
 end if;
 if not exists(select 1 from public.memberships m join public.actors a on a.id=m.actor_id
  where m.organization_id=p_organization_id and m.actor_id=p_actor_id
  and m.status='ACTIVE' and a.status='ACTIVE') then
  raise exception 'remote service activation actor is not an active organisation member' using errcode='42501';
 end if;
 select * into v_session from public.remote_service_sessions
  where organization_id=p_organization_id and id=p_session_id for update;
 if not found or v_session.status<>p_expected_status or v_session.status<>'APPROVED' then return null; end if;
 select count(*) into v_valid_count from (
  select distinct on(check_key) check_key,passed,evidence from public.remote_service_safety_checks
  where organization_id=p_organization_id and session_id=p_session_id
  order by check_key,attempt_number desc
 ) latest
 where latest.check_key=any(v_required) and latest.passed is true
 and jsonb_typeof(latest.evidence)='array'
 and jsonb_array_length(case when jsonb_typeof(latest.evidence)='array' then latest.evidence else '[]'::jsonb end)>0
 and not exists(select 1 from jsonb_array_elements(
  case when jsonb_typeof(latest.evidence)='array' then latest.evidence else '[]'::jsonb end
 ) item
  where jsonb_typeof(item)<>'object' or jsonb_typeof(item->'type')<>'string'
  or length(btrim(item->>'type'))=0 or jsonb_typeof(item->'reference')<>'string'
  or length(btrim(item->>'reference'))=0);
 if v_valid_count<>cardinality(v_required) then
  raise exception 'mandatory remote service safety checks are incomplete or failed' using errcode='P0001';
 end if;
 update public.remote_service_sessions set status='ACTIVE',outcome=p_outcome,evidence=p_evidence,
  last_actor_id=p_actor_id,updated_at=now()
  where organization_id=p_organization_id and id=p_session_id returning * into v_session;
 return v_session;
end; $$;
revoke all on function public.activate_remote_service_session_with_safety_checks(uuid,uuid,text,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.activate_remote_service_session_with_safety_checks(uuid,uuid,text,text,jsonb,uuid) to service_role;
