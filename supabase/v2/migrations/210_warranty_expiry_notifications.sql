-- 210: proactive, in-app warranty expiry notifications for equipment coverage.
-- Coverage is reported at 30, 14 and 7 days before expiry and on its expiry
-- date. Each threshold is deduplicated per coverage and recipient. This is
-- workspace notification only: it never sends customer or external messages.

create table public.warranty_expiry_notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  coverage_id uuid not null references public.asset_warranty_coverages(id) on delete cascade,
  recipient_actor_id uuid not null,
  notification_type text not null default 'WARRANTY_EXPIRY' check (notification_type = 'WARRANTY_EXPIRY'),
  notification_key text not null check (notification_key in ('30day','14day','7day','expired')),
  title text not null check (length(btrim(title)) between 1 and 160),
  body text not null check (length(btrim(body)) between 1 and 1000),
  days_until_expiry integer not null,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (organization_id, id),
  unique (organization_id, coverage_id, recipient_actor_id, notification_key),
  foreign key (organization_id, recipient_actor_id)
    references public.memberships(organization_id, actor_id) on delete cascade
);

create index warranty_expiry_notifications_recipient_idx
  on public.warranty_expiry_notifications (organization_id, recipient_actor_id, created_at desc);
create index warranty_expiry_notifications_coverage_idx
  on public.warranty_expiry_notifications (organization_id, coverage_id);

alter table public.warranty_expiry_notifications enable row level security;
alter table public.warranty_expiry_notifications force row level security;
revoke all on public.warranty_expiry_notifications from public, anon, authenticated;
grant select, insert, update on public.warranty_expiry_notifications to service_role;
create policy warranty_expiry_notifications_service_role
  on public.warranty_expiry_notifications for all to service_role
  using (true) with check (true);

alter table public.actor_notification_preferences
  drop constraint actor_notification_preferences_notification_type_check,
  add constraint actor_notification_preferences_notification_type_check check(notification_type in (
    'TRUSTED_EVENT_REVIEW_STARTED','SCHEDULED_OPERATIONAL_REVIEW_STARTED',
    'ELLIE_APPROVAL_REQUIRED','ELLIE_REVIEW_COMPLETED','ELLIE_REVIEW_FAILED',
    'ELLIE_REVIEW_RECOVERY_REQUIRED','VERIFIED_OPERATIONAL_OUTCOME','CONTRACT_ACTION_DUE',
    'WARRANTY_EXPIRY'));

create schema if not exists private;
grant usage on schema private to service_role;

create or replace function private.warranty_expiry_candidates()
returns table(
  organization_id uuid,
  coverage_id uuid,
  asset_id uuid,
  recipient_actor_id uuid,
  policy_reference text,
  coverage_type text,
  ends_on date,
  days_until_expiry integer,
  notification_key text
)
language sql stable security invoker set search_path='' as $$
with active_coverages as (
  select c.id as coverage_id, c.organization_id, c.asset_id, c.policy_reference,
         c.coverage_type, c.ends_on
  from public.asset_warranty_coverages c
  join public.organizations o on o.id = c.organization_id and o.status = 'ACTIVE'
  join public.organization_capabilities cap on cap.organization_id = c.organization_id
    and cap.capability_key = 'WARRANTY' and cap.status = 'ENABLED'
  where c.status = 'ACTIVE'
    and c.ends_on <= (pg_catalog.now() + interval '30 days')::date
    and c.ends_on >= pg_catalog.now()::date
),
recipients as (
  select ac.*, m.actor_id as recipient_actor_id
  from active_coverages ac
  join public.memberships m on m.organization_id = ac.organization_id and m.status = 'ACTIVE'
  join public.actors a on a.id = m.actor_id and a.status = 'ACTIVE'
  join public.membership_roles mr on mr.membership_id = m.id
  join public.role_permissions rp on rp.role_id = mr.role_id
  join public.permissions permission on permission.id = rp.permission_id and permission.key = 'asset.read'
),
deduplicated_recipients as (
  select distinct organization_id, coverage_id, asset_id, recipient_actor_id,
         policy_reference, coverage_type, ends_on
  from recipients
)
select r.organization_id, r.coverage_id, r.asset_id, r.recipient_actor_id,
       r.policy_reference, r.coverage_type, r.ends_on,
       (r.ends_on - pg_catalog.now()::date) as days_until_expiry,
       case
         when r.ends_on = pg_catalog.now()::date then 'expired'
         when r.ends_on <= (pg_catalog.now() + interval '7 days')::date then '7day'
         when r.ends_on <= (pg_catalog.now() + interval '14 days')::date then '14day'
         else '30day'
       end as notification_key
from deduplicated_recipients r;
$$;
revoke all on function private.warranty_expiry_candidates() from public, anon, authenticated;
grant execute on function private.warranty_expiry_candidates() to service_role;

create or replace function public.materialize_warranty_expiry_notifications(p_limit integer default 50)
returns integer language plpgsql security invoker set search_path='' as $$
declare inserted_count integer;
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'WARRANTY_NOTIFICATION_LIMIT_INVALID';
  end if;

  with created as (
    insert into public.warranty_expiry_notifications(
      organization_id, coverage_id, recipient_actor_id, notification_key,
      title, body, days_until_expiry
    )
    select c.organization_id, c.coverage_id, c.recipient_actor_id, c.notification_key,
      case c.notification_key
        when 'expired' then 'Warranty coverage expires today'
        else 'Warranty coverage expires in ' || c.days_until_expiry || ' days'
      end,
      left(
        c.coverage_type || ' coverage (policy ' || c.policy_reference ||
        ') ends on ' || pg_catalog.to_char(c.ends_on, 'YYYY-MM-DD') ||
        '. Open equipment coverage to review the saved policy.',
        1000),
      c.days_until_expiry
    from private.warranty_expiry_candidates() c
    order by c.days_until_expiry, c.organization_id, c.coverage_id, c.recipient_actor_id
    limit p_limit
    on conflict (organization_id, coverage_id, recipient_actor_id, notification_key) do nothing
    returning id
  )
  select count(*) into inserted_count from created;
  return inserted_count;
end;
$$;
revoke all on function public.materialize_warranty_expiry_notifications(integer) from public, anon, authenticated;
grant execute on function public.materialize_warranty_expiry_notifications(integer) to service_role;

notify pgrst, 'reload schema';
