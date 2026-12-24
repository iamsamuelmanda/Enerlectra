-- 211: in-app notifications for newly recorded monitoring alerts.
-- One notification per alert and eligible recipient, deduplicated so each
-- alert is only announced once. The worker only looks back over a short
-- window so enabling the feature does not backfill the whole alert history.
-- This is workspace notification only: it never sends customer or external
-- messages, and actors can opt out per category via notification preferences.

create table public.monitoring_alert_notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  alert_id uuid not null references public.monitoring_alerts(id) on delete cascade,
  recipient_actor_id uuid not null,
  notification_type text not null default 'EQUIPMENT_ALERT' check (notification_type = 'EQUIPMENT_ALERT'),
  severity text not null check (severity in ('INFO','LOW','MEDIUM','HIGH','CRITICAL')),
  alert_code text not null check (length(btrim(alert_code)) between 1 and 120),
  title text not null check (length(btrim(title)) between 1 and 160),
  body text not null check (length(btrim(body)) between 1 and 1000),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (organization_id, id),
  unique (organization_id, alert_id, recipient_actor_id),
  foreign key (organization_id, recipient_actor_id)
    references public.memberships(organization_id, actor_id) on delete cascade
);

create index monitoring_alert_notifications_recipient_idx
  on public.monitoring_alert_notifications (organization_id, recipient_actor_id, created_at desc);
create index monitoring_alert_notifications_alert_idx
  on public.monitoring_alert_notifications (organization_id, alert_id);

alter table public.monitoring_alert_notifications enable row level security;
alter table public.monitoring_alert_notifications force row level security;
revoke all on public.monitoring_alert_notifications from public, anon, authenticated;
grant select, insert, update on public.monitoring_alert_notifications to service_role;
create policy monitoring_alert_notifications_service_role
  on public.monitoring_alert_notifications for all to service_role
  using (true) with check (true);

alter table public.actor_notification_preferences
  drop constraint actor_notification_preferences_notification_type_check,
  add constraint actor_notification_preferences_notification_type_check check(notification_type in (
    'TRUSTED_EVENT_REVIEW_STARTED','SCHEDULED_OPERATIONAL_REVIEW_STARTED',
    'ELLIE_APPROVAL_REQUIRED','ELLIE_REVIEW_COMPLETED','ELLIE_REVIEW_FAILED',
    'ELLIE_REVIEW_RECOVERY_REQUIRED','VERIFIED_OPERATIONAL_OUTCOME','CONTRACT_ACTION_DUE',
    'WARRANTY_EXPIRY','EQUIPMENT_ALERT'));

create schema if not exists private;
grant usage on schema private to service_role;

create or replace function private.monitoring_alert_candidates()
returns table(
  organization_id uuid,
  alert_id uuid,
  recipient_actor_id uuid,
  severity text,
  alert_code text,
  alert_title text,
  observed_at timestamptz
)
language sql stable security invoker set search_path='' as $$
with recent_alerts as (
  select a.id as alert_id, a.organization_id, a.severity, a.alert_code, a.title as alert_title, a.observed_at
  from public.monitoring_alerts a
  join public.organizations o on o.id = a.organization_id and o.status = 'ACTIVE'
  join public.organization_capabilities cap on cap.organization_id = a.organization_id
    and cap.capability_key = 'MONITORING' and cap.status = 'ENABLED'
  where a.created_at >= pg_catalog.now() - interval '24 hours'
),
recipients as (
  select ra.*, m.actor_id as recipient_actor_id
  from recent_alerts ra
  join public.memberships m on m.organization_id = ra.organization_id and m.status = 'ACTIVE'
  join public.actors a on a.id = m.actor_id and a.status = 'ACTIVE'
  join public.membership_roles mr on mr.membership_id = m.id
  join public.role_permissions rp on rp.role_id = mr.role_id
  join public.permissions permission on permission.id = rp.permission_id and permission.key = 'situation.read'
),
deduplicated_recipients as (
  select distinct organization_id, alert_id, recipient_actor_id, severity, alert_code, alert_title, observed_at
  from recipients
)
select r.organization_id, r.alert_id, r.recipient_actor_id, r.severity, r.alert_code, r.alert_title, r.observed_at
from deduplicated_recipients r
where not exists (
  select 1 from public.monitoring_alert_notifications n
  where n.organization_id = r.organization_id
    and n.alert_id = r.alert_id
    and n.recipient_actor_id = r.recipient_actor_id
);
$$;
revoke all on function private.monitoring_alert_candidates() from public, anon, authenticated;
grant execute on function private.monitoring_alert_candidates() to service_role;

create or replace function public.materialize_monitoring_alert_notifications(p_limit integer default 50)
returns integer language plpgsql security invoker set search_path='' as $$
declare inserted_count integer;
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'MONITORING_NOTIFICATION_LIMIT_INVALID';
  end if;

  with created as (
    insert into public.monitoring_alert_notifications(
      organization_id, alert_id, recipient_actor_id, severity, alert_code,
      title, body
    )
    select c.organization_id, c.alert_id, c.recipient_actor_id, c.severity, c.alert_code,
      left(c.severity || ' alert: ' || c.alert_title, 160),
      left(
        'Alert ' || c.alert_code || ' (' || c.severity || ') was recorded at ' ||
        pg_catalog.to_char(c.observed_at, 'YYYY-MM-DD HH24:MI') || ' UTC: ' || c.alert_title ||
        '. Open the monitoring register to review the alert and record an outcome.',
        1000)
    from private.monitoring_alert_candidates() c
    order by c.observed_at, c.organization_id, c.alert_id, c.recipient_actor_id
    limit p_limit
    on conflict (organization_id, alert_id, recipient_actor_id) do nothing
    returning id
  )
  select count(*) into inserted_count from created;
  return inserted_count;
end;
$$;
revoke all on function public.materialize_monitoring_alert_notifications(integer) from public, anon, authenticated;
grant execute on function public.materialize_monitoring_alert_notifications(integer) to service_role;

notify pgrst, 'reload schema';
