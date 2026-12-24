-- 183: actor-scoped in-app notification preferences.
create table public.actor_notification_preferences (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  actor_id uuid not null,
  notification_type text not null check (notification_type in (
    'TRUSTED_EVENT_REVIEW_STARTED','SCHEDULED_OPERATIONAL_REVIEW_STARTED',
    'ELLIE_APPROVAL_REQUIRED','ELLIE_REVIEW_COMPLETED','ELLIE_REVIEW_FAILED',
    'ELLIE_REVIEW_RECOVERY_REQUIRED','VERIFIED_OPERATIONAL_OUTCOME'
  )),
  enabled boolean not null default true,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  primary key (organization_id,actor_id,notification_type),
  constraint actor_notification_preferences_membership_fkey
    foreign key (organization_id,actor_id)
    references public.memberships(organization_id,actor_id) on delete cascade
);
alter table public.actor_notification_preferences enable row level security;
alter table public.actor_notification_preferences force row level security;
revoke all on public.actor_notification_preferences from public,anon,authenticated;
grant select,insert,update,delete on public.actor_notification_preferences to service_role;
create policy actor_notification_preferences_service_role_access
  on public.actor_notification_preferences for all to service_role
  using (true) with check (true);
comment on table public.actor_notification_preferences is
  'Per-actor in-app notification visibility preferences. Mandatory approval, failure and recovery notices remain enabled.';
