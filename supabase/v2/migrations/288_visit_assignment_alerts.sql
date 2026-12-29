-- 288: tell a technician when a visit is given to them, moved, cancelled or given to someone else.
-- The visit itself raises the alert, so every way of booking or changing one does (work area, customer
-- case, work item, calendar). In-app only plus an optional phone alert that carries no visit details.
-- It never messages a customer.

create table public.visit_notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  visit_id uuid not null,
  recipient_actor_id uuid not null,
  notification_type text not null default 'VISIT_ASSIGNED' check (notification_type = 'VISIT_ASSIGNED'),
  change text not null check (change in ('ASSIGNED','MOVED','CANCELLED','UNASSIGNED')),
  visit_title text not null check (length(btrim(visit_title)) between 1 and 250),
  scheduled_start timestamptz,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  phone_alerted_at timestamptz,
  foreign key (organization_id, visit_id)
    references public.field_service_orders(organization_id, id) on delete cascade,
  foreign key (organization_id, recipient_actor_id)
    references public.memberships(organization_id, actor_id) on delete cascade
);
-- One unread alert per person and visit: it always says where the visit stands now.
create unique index visit_notifications_unread_idx
  on public.visit_notifications (organization_id, visit_id, recipient_actor_id) where read_at is null;
create index visit_notifications_recipient_idx
  on public.visit_notifications (organization_id, recipient_actor_id, created_at desc);
create index visit_notifications_phone_idx
  on public.visit_notifications (organization_id, created_at) where phone_alerted_at is null;

-- A phone or browser where someone asked to be alerted.
create table public.actor_push_devices (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null references public.actors(id) on delete cascade,
  endpoint text not null unique check (endpoint like 'https://%' and length(endpoint) <= 2000),
  created_at timestamptz not null default now()
);
create index actor_push_devices_actor_idx on public.actor_push_devices (actor_id);

do $$ declare t text; begin
  foreach t in array array['visit_notifications','actor_push_devices'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)', t || '_service_role', t);
  end loop;
end $$;

create or replace function public.tell_technician_about_visit(p_visit public.field_service_orders, p_recipient uuid, p_change text)
returns void language sql security definer set search_path='' as $$
  insert into public.visit_notifications as n (organization_id, visit_id, recipient_actor_id, change, visit_title, scheduled_start)
  select p_visit.organization_id, p_visit.id, m.actor_id, p_change, p_visit.title, p_visit.scheduled_start
  from public.memberships m
  where m.organization_id = p_visit.organization_id and m.actor_id = p_recipient and m.status = 'ACTIVE'
  on conflict (organization_id, visit_id, recipient_actor_id) where read_at is null do update
    -- Moved before they saw it: still a new visit to them, now with the right time.
    set change = case when n.change = 'ASSIGNED' and excluded.change = 'MOVED' then 'ASSIGNED' else excluded.change end,
        visit_title = excluded.visit_title, scheduled_start = excluded.scheduled_start,
        created_at = now(), phone_alerted_at = null;
$$;

create or replace function public.visit_changed_for_technician()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  changed_by uuid := coalesce(new.last_actor_id, new.created_by);
  closed constant text[] := array['COMPLETED','FAILED','CANCELLED'];
begin
  if tg_op = 'INSERT' then
    if new.assigned_to is not null and new.assigned_to is distinct from changed_by and not (new.status = any(closed)) then
      perform public.tell_technician_about_visit(new, new.assigned_to, 'ASSIGNED');
    end if;
    return null;
  end if;
  -- Nobody is told about their own change, or about a visit that was already finished.
  if old.status = any(closed) then return null; end if;
  if new.assigned_to is distinct from old.assigned_to then
    if old.assigned_to is not null and old.assigned_to is distinct from changed_by then
      perform public.tell_technician_about_visit(new, old.assigned_to, 'UNASSIGNED');
    end if;
    if new.assigned_to is not null and new.assigned_to is distinct from changed_by and not (new.status = any(closed)) then
      perform public.tell_technician_about_visit(new, new.assigned_to, 'ASSIGNED');
    end if;
  elsif new.assigned_to is not null and new.assigned_to is distinct from changed_by then
    if new.status = 'CANCELLED' then
      perform public.tell_technician_about_visit(new, new.assigned_to, 'CANCELLED');
    elsif not (new.status = any(closed)) and new.scheduled_start is distinct from old.scheduled_start then
      perform public.tell_technician_about_visit(new, new.assigned_to, 'MOVED');
    end if;
  end if;
  return null;
end;
$$;
revoke all on function public.tell_technician_about_visit(public.field_service_orders, uuid, text) from public, anon, authenticated;
revoke all on function public.visit_changed_for_technician() from public, anon, authenticated;

create trigger tell_technician_about_visit
  after insert or update of assigned_to, status, scheduled_start on public.field_service_orders
  for each row execute function public.visit_changed_for_technician();

alter table public.actor_notification_preferences
  drop constraint actor_notification_preferences_notification_type_check,
  add constraint actor_notification_preferences_notification_type_check check(notification_type in (
    'TRUSTED_EVENT_REVIEW_STARTED','SCHEDULED_OPERATIONAL_REVIEW_STARTED',
    'ELLIE_APPROVAL_REQUIRED','ELLIE_REVIEW_COMPLETED','ELLIE_REVIEW_FAILED',
    'ELLIE_REVIEW_RECOVERY_REQUIRED','VERIFIED_OPERATIONAL_OUTCOME','CONTRACT_ACTION_DUE',
    'WARRANTY_EXPIRY','EQUIPMENT_ALERT','PORTFOLIO_REPORT_DELIVERED','COLLECTIONS_OVERDUE','VISIT_ASSIGNED'));
