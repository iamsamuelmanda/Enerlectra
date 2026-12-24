-- Preserve every remote-service safety-check attempt while allowing safe re-attempts.
--
-- Migration 185 recorded exactly one immutable result per (organisation, session,
-- check key), so a failed check could never be re-recorded and a failed attempt
-- left no audit trail. This migration keeps every prior result as immutable
-- evidence, allocates attempt numbers atomically per check, and serialises
-- activation against safety-check recording so a stale activation read can never
-- race a late attempt.
--
-- The mandatory check keys below are the canonical application checklist from
-- server/src/routes/capabilityOperations.ts (REMOTE_SERVICE_REQUIRED_SAFETY_CHECKS).
-- Activation evaluates the latest attempt for each mandatory key.

alter table public.remote_service_safety_checks
  add column if not exists attempt_number integer not null default 1
  check (attempt_number > 0);

-- The one-result-per-check-key constraint becomes the per-attempt uniqueness.
alter table public.remote_service_safety_checks
  drop constraint if exists remote_service_safety_checks_organization_id_session_id_check_key_key;

create unique index if not exists remote_service_safety_checks_attempt_uidx
  on public.remote_service_safety_checks(organization_id,session_id,check_key,attempt_number);

create or replace function public.record_remote_service_safety_check_attempt(
  p_organization_id uuid,
  p_session_id uuid,
  p_check_key text,
  p_passed boolean,
  p_evidence jsonb,
  p_notes text,
  p_performed_by uuid
) returns public.remote_service_safety_checks
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_attempt integer;
  v_result public.remote_service_safety_checks;
  v_session_status text;
begin
  if p_check_key is null or length(btrim(p_check_key)) not between 1 and 120
     or p_passed is null
     or p_evidence is null
     or jsonb_typeof(p_evidence) <> 'array'
     or jsonb_array_length(p_evidence) = 0 then
    raise exception 'invalid remote service safety check payload' using errcode = '22023';
  end if;

  -- One writer per organisation, session and check key at a time.
  perform pg_advisory_xact_lock(hashtextextended(
    p_organization_id::text || ':' || p_session_id::text || ':' || btrim(p_check_key), 0
  ));

  select status into v_session_status
    from public.remote_service_sessions
   where organization_id = p_organization_id and id = p_session_id
   for update;

  if not found or v_session_status not in ('REQUESTED','APPROVAL_PENDING','APPROVED') then
    raise exception 'remote service session is not eligible for safety-check recording' using errcode = '55000';
  end if;

  select coalesce(max(attempt_number), 0) + 1
    into v_attempt
    from public.remote_service_safety_checks
   where organization_id = p_organization_id
     and session_id = p_session_id
     and check_key = btrim(p_check_key);

  insert into public.remote_service_safety_checks(
    organization_id, session_id, check_key, passed, evidence, notes, performed_by, attempt_number
  ) values (
    p_organization_id, p_session_id, btrim(p_check_key), p_passed, p_evidence, p_notes, p_performed_by, v_attempt
  ) returning * into v_result;

  return v_result;
end;
$$;

revoke all on function public.record_remote_service_safety_check_attempt(uuid,uuid,text,boolean,jsonb,text,uuid) from public, anon, authenticated;
grant execute on function public.record_remote_service_safety_check_attempt(uuid,uuid,text,boolean,jsonb,text,uuid) to service_role;

-- Activation and safety-check attempts are mutually serialised on the session row.
-- This closes the race where a failed retry could be inserted after a stale
-- activation read but before the session status update.
create or replace function public.activate_remote_service_session_with_safety_checks(
  p_organization_id uuid,
  p_session_id uuid,
  p_expected_status text,
  p_outcome text,
  p_evidence jsonb,
  p_actor_id uuid
) returns public.remote_service_sessions
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_session public.remote_service_sessions;
  v_required text[] := array[
    'operator_and_customer_authority',
    'target_identity',
    'customer_consent_and_scope',
    'risk_assessment_and_controls',
    'safe_state_and_control_measures',
    'stop_and_recovery_plan',
    'communications_and_supervision'
  ];
  v_valid_count integer;
begin
  select * into v_session
    from public.remote_service_sessions
   where organization_id = p_organization_id and id = p_session_id
   for update;

  if not found or v_session.status <> p_expected_status or v_session.status <> 'APPROVED' then
    return null;
  end if;

  -- The latest attempt for each mandatory check decides activation.
  select count(*) into v_valid_count
    from (
      select distinct on (check_key) check_key, passed, evidence
        from public.remote_service_safety_checks
       where organization_id = p_organization_id and session_id = p_session_id
       order by check_key, attempt_number desc
    ) latest
   where latest.check_key = any(v_required)
     and latest.passed is true
     and jsonb_typeof(latest.evidence) = 'array'
     and jsonb_array_length(latest.evidence) > 0;

  if v_valid_count <> cardinality(v_required) then
    raise exception 'mandatory remote service safety checks are incomplete or failed' using errcode = 'P0001';
  end if;

  update public.remote_service_sessions
     set status = 'ACTIVE',
         outcome = p_outcome,
         evidence = p_evidence,
         last_actor_id = p_actor_id,
         updated_at = now()
   where organization_id = p_organization_id and id = p_session_id
   returning * into v_session;

  return v_session;
end;
$$;

revoke all on function public.activate_remote_service_session_with_safety_checks(uuid,uuid,text,text,jsonb,uuid) from public, anon, authenticated;
grant execute on function public.activate_remote_service_session_with_safety_checks(uuid,uuid,text,text,jsonb,uuid) to service_role;
