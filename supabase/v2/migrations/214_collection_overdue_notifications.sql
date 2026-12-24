-- 214: in-app overdue reminders for collection obligations.
-- Unpaid obligations that pass their due date are announced in-app to
-- eligible recipients (members with organization.manage) when they become
-- overdue and again after 7 and 30 days overdue. Each threshold is
-- deduplicated per obligation and recipient. Workspace notification only:
-- no customer messages are ever sent from here.

create table public.collection_overdue_notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  obligation_id uuid not null references public.collection_obligations(id) on delete cascade,
  recipient_actor_id uuid not null,
  notification_type text not null default 'COLLECTIONS_OVERDUE' check (notification_type = 'COLLECTIONS_OVERDUE'),
  reminder_key text not null check (reminder_key in ('overdue','overdue_7d','overdue_30d')),
  days_overdue integer not null check (days_overdue >= 1),
  title text not null check (length(btrim(title)) between 1 and 160),
  body text not null check (length(btrim(body)) between 1 and 1000),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (organization_id, id),
  unique (organization_id, obligation_id, recipient_actor_id, reminder_key),
  foreign key (organization_id, recipient_actor_id)
    references public.memberships(organization_id, actor_id) on delete cascade
);

create index collection_overdue_notifications_recipient_idx
  on public.collection_overdue_notifications (organization_id, recipient_actor_id, created_at desc);
create index collection_overdue_notifications_obligation_idx
  on public.collection_overdue_notifications (organization_id, obligation_id);

alter table public.collection_overdue_notifications enable row level security;
alter table public.collection_overdue_notifications force row level security;
revoke all on public.collection_overdue_notifications from public, anon, authenticated;
grant select, insert, update on public.collection_overdue_notifications to service_role;
create policy collection_overdue_notifications_service_role
  on public.collection_overdue_notifications for all to service_role
  using (true) with check (true);

alter table public.actor_notification_preferences
  drop constraint actor_notification_preferences_notification_type_check,
  add constraint actor_notification_preferences_notification_type_check check(notification_type in (
    'TRUSTED_EVENT_REVIEW_STARTED','SCHEDULED_OPERATIONAL_REVIEW_STARTED',
    'ELLIE_APPROVAL_REQUIRED','ELLIE_REVIEW_COMPLETED','ELLIE_REVIEW_FAILED',
    'ELLIE_REVIEW_RECOVERY_REQUIRED','VERIFIED_OPERATIONAL_OUTCOME','CONTRACT_ACTION_DUE',
    'WARRANTY_EXPIRY','EQUIPMENT_ALERT','PORTFOLIO_REPORT_DELIVERED','COLLECTIONS_OVERDUE'));

create schema if not exists private;
grant usage on schema private to service_role;

create or replace function private.collection_overdue_candidates()
returns table(
  organization_id uuid,
  obligation_id uuid,
  recipient_actor_id uuid,
  reminder_key text,
  days_overdue integer,
  amount_due numeric,
  currency text,
  due_at timestamptz
)
language sql stable security invoker set search_path='' as $$
with overdue_obligations as (
  select o.id as obligation_id, o.organization_id, o.amount_due, o.currency, o.due_at
  from public.collection_obligations o
  join public.organizations org on org.id = o.organization_id and org.status = 'ACTIVE'
  join public.organization_capabilities cap on cap.organization_id = o.organization_id
    and cap.capability_key = 'COLLECTIONS' and cap.status = 'ENABLED'
  where o.status in ('OPEN','PARTIALLY_PAID')
    and o.due_at is not null
    and o.due_at < pg_catalog.now()
),
recipients as (
  select oo.*, m.actor_id as recipient_actor_id
  from overdue_obligations oo
  join public.memberships m on m.organization_id = oo.organization_id and m.status = 'ACTIVE'
  join public.actors a on a.id = m.actor_id and a.status = 'ACTIVE'
  join public.membership_roles mr on mr.membership_id = m.id
  join public.role_permissions rp on rp.role_id = mr.role_id
  join public.permissions permission on permission.id = rp.permission_id and permission.key = 'organization.manage'
),
deduplicated_recipients as (
  select distinct organization_id, obligation_id, recipient_actor_id, amount_due, currency, due_at
  from recipients
)
select r.organization_id, r.obligation_id, r.recipient_actor_id,
       case
         when pg_catalog.now()::date - r.due_at::date >= 30 then 'overdue_30d'
         when pg_catalog.now()::date - r.due_at::date >= 7 then 'overdue_7d'
         else 'overdue'
       end as reminder_key,
       greatest(pg_catalog.now()::date - r.due_at::date, 1) as days_overdue,
       r.amount_due, r.currency, r.due_at
from deduplicated_recipients r;
$$;
revoke all on function private.collection_overdue_candidates() from public, anon, authenticated;
grant execute on function private.collection_overdue_candidates() to service_role;

create or replace function public.materialize_collection_overdue_notifications(p_limit integer default 50)
returns integer language plpgsql security invoker set search_path='' as $$
declare inserted_count integer;
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'COLLECTIONS_NOTIFICATION_LIMIT_INVALID';
  end if;

  with created as (
    insert into public.collection_overdue_notifications(
      organization_id, obligation_id, recipient_actor_id, reminder_key,
      days_overdue, title, body
    )
    select c.organization_id, c.obligation_id, c.recipient_actor_id, c.reminder_key,
      c.days_overdue,
      left('Payment obligation is ' || c.days_overdue || ' day' || case when c.days_overdue = 1 then '' else 's' end || ' overdue', 160),
      left(
        'An unpaid obligation of ' || pg_catalog.to_char(c.amount_due, 'FM999999999990.00') || ' ' || c.currency ||
        ' was due on ' || pg_catalog.to_char(c.due_at, 'YYYY-MM-DD') || ' and is now ' || c.days_overdue ||
        ' day' || case when c.days_overdue = 1 then '' else 's' end || ' overdue. Open Collections to review the case and record a follow-up.',
        1000)
    from private.collection_overdue_candidates() c
    order by c.days_overdue desc, c.organization_id, c.obligation_id, c.recipient_actor_id
    limit p_limit
    on conflict (organization_id, obligation_id, recipient_actor_id, reminder_key) do nothing
    returning id
  )
  select count(*) into inserted_count from created;
  return inserted_count;
end;
$$;
revoke all on function public.materialize_collection_overdue_notifications(integer) from public, anon, authenticated;
grant execute on function public.materialize_collection_overdue_notifications(integer) to service_role;

notify pgrst, 'reload schema';
