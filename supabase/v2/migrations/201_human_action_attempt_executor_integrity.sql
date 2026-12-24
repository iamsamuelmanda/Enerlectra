-- Preserve the existing attempt lifecycle and trusted-system boundary.
-- The API already binds human completion to its executor; enforce the same
-- rule on direct database requests, including NULL-safe identity comparisons.

CREATE OR REPLACE FUNCTION private.enforce_action_attempt_integrity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_action_status text;
  v_current_actor uuid;
  v_is_system boolean;
begin
  v_current_actor := private.current_actor_id();
  v_is_system := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(auth.jwt() ->> 'role', ''), '') = 'service_role';

  select a.status into v_action_status
  from public.actions a
  where a.organization_id = new.organization_id and a.id = new.action_id;

  if v_action_status is null then raise exception 'ACTION_NOT_FOUND'; end if;

  if tg_op = 'INSERT' then
    if v_action_status not in ('AUTHORIZED','EXECUTING','EXECUTION_UNKNOWN') then raise exception 'ACTION_NOT_EXECUTABLE'; end if;
    if new.status <> 'CREATED' then raise exception 'ATTEMPT_MUST_START_CREATED'; end if;

    if new.executor_type = 'HUMAN' then
      if v_current_actor is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
      if new.executor_actor_id is distinct from v_current_actor then raise exception 'HUMAN_EXECUTOR_MUST_BE_CURRENT_ACTOR'; end if;
      if not private.is_active_member(new.organization_id) then raise exception 'ACTIVE_ORG_MEMBERSHIP_REQUIRED'; end if;
    elsif new.executor_type = 'SYSTEM' then
      if not v_is_system then raise exception 'SYSTEM_ATTEMPTS_REQUIRE_TRUSTED_SERVER_EXECUTION'; end if;
      if nullif(btrim(new.metadata ->> 'system_principal'), '') is null then raise exception 'SYSTEM_PRINCIPAL_REQUIRED'; end if;
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if old.status in ('SUCCEEDED','FAILED','EXECUTION_UNKNOWN','CANCELLED') then raise exception 'ATTEMPT_TERMINAL_IMMUTABLE'; end if;

    if old.organization_id <> new.organization_id
      or old.action_id <> new.action_id
      or old.attempt_number <> new.attempt_number
      or old.executor_type <> new.executor_type
      or old.executor_actor_id is distinct from new.executor_actor_id
      or old.execution_idempotency_key <> new.execution_idempotency_key then
      raise exception 'ATTEMPT_IDENTITY_IMMUTABLE';
    end if;

    if old.status = 'CREATED' and new.status in ('EXECUTING','CANCELLED') then
      if new.executor_type = 'HUMAN' then
        if v_current_actor is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
        if new.executor_actor_id is distinct from v_current_actor then raise exception 'HUMAN_EXECUTOR_MUST_BE_CURRENT_ACTOR'; end if;
      elsif not v_is_system then
        raise exception 'SYSTEM_ATTEMPTS_REQUIRE_TRUSTED_SERVER_EXECUTION';
      end if;

      if new.status = 'EXECUTING' then new.started_at := coalesce(new.started_at, now());
      else new.finished_at := coalesce(new.finished_at, now());
      end if;
      return new;
    end if;

    if old.status = 'EXECUTING' and new.status in ('SUCCEEDED','FAILED','EXECUTION_UNKNOWN') then
      if new.executor_type = 'HUMAN' then
        if v_current_actor is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
        if new.executor_actor_id is distinct from v_current_actor then raise exception 'HUMAN_EXECUTOR_MUST_BE_CURRENT_ACTOR'; end if;
      elsif not v_is_system then
        raise exception 'SYSTEM_ATTEMPTS_REQUIRE_TRUSTED_SERVER_EXECUTION';
      end if;
      new.started_at := coalesce(new.started_at, old.started_at, now());
      new.finished_at := coalesce(new.finished_at, now());
      return new;
    end if;

    raise exception 'INVALID_ATTEMPT_TRANSITION: % -> %', old.status, new.status;
  end if;
  return new;
end;
$function$;

revoke all on function private.enforce_action_attempt_integrity() from public, anon, authenticated;

notify pgrst, 'reload schema';
