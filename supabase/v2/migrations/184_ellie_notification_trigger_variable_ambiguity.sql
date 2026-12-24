-- 184: avoid PL/pgSQL variable/column ambiguity in Ellie run-state notifications.
-- release_agent_run updates agent_runs; this trigger must not fail while emitting
-- the corresponding tenant-scoped notification.

create or replace function public.create_ellie_run_state_notification()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  event_row public.events%rowtype;
  schedule_id uuid;
  schedule_row public.agent_schedule_trigger_rules%rowtype;
  source_event uuid := null;
  v_notification_type text;
  v_notification_title text;
  v_notification_body text;
begin
  if old.status is not distinct from new.status
     or new.status not in ('WAITING_APPROVAL', 'SUCCEEDED', 'FAILED', 'RECOVERY_REQUIRED') then
    return new;
  end if;

  if new.idempotency_key like 'integration-event:%:%' then
    if new.causation_id is null then return new; end if;
    select * into event_row
      from public.events
     where organization_id = new.organization_id
       and id = new.causation_id;
    if not found then return new; end if;
    source_event := event_row.id;
  elsif new.idempotency_key like 'schedule:%:%' then
    if split_part(new.idempotency_key, ':', 2) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      return new;
    end if;
    schedule_id := split_part(new.idempotency_key, ':', 2)::uuid;
    select * into schedule_row
      from public.agent_schedule_trigger_rules
     where organization_id = new.organization_id
       and id = schedule_id;
    if not found then return new; end if;
  else
    return new;
  end if;

  if new.status = 'WAITING_APPROVAL' then
    v_notification_type := 'ELLIE_APPROVAL_REQUIRED';
    v_notification_title := 'Ellie needs an approval decision';
    v_notification_body := 'Ellie completed its review and is waiting for an authorized decision: ' || new.objective;
  elsif new.status = 'SUCCEEDED' then
    v_notification_type := 'ELLIE_REVIEW_COMPLETED';
    v_notification_title := 'Ellie completed an operational review';
    v_notification_body := 'The configured review finished. Check the run record and supporting evidence: ' || new.objective;
  elsif new.status = 'RECOVERY_REQUIRED' then
    v_notification_type := 'ELLIE_REVIEW_RECOVERY_REQUIRED';
    v_notification_title := 'Ellie execution needs reconciliation';
    v_notification_body := 'The run has an uncertain or incomplete execution outcome. Reconcile its action and receipt before retrying: ' || new.objective;
  else
    v_notification_type := 'ELLIE_REVIEW_FAILED';
    v_notification_title := 'Ellie could not complete an operational review';
    v_notification_body := 'The configured review stopped with a recorded failure (' ||
      coalesce(new.error_code, 'UNKNOWN') || '): ' || new.objective;
  end if;

  insert into public.organization_notifications (
    organization_id, notification_type, title, body, source_event_id, agent_run_id
  ) values (
    new.organization_id,
    v_notification_type,
    v_notification_title,
    left(v_notification_body, 1000),
    source_event,
    new.id
  )
  on conflict (organization_id, agent_run_id, notification_type) do nothing;
  return new;
end;
$$;

revoke all on function public.create_ellie_run_state_notification() from public, anon, authenticated;
grant execute on function public.create_ellie_run_state_notification() to service_role;
