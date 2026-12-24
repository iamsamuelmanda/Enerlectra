-- Native, recipient-scoped reminders in the existing notification feed.
-- No agent run, execution receipt, additional assistant or notification outbox.
-- Rollout: apply schema, deploy the audience-aware reader, then enable
-- CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED. After delivery starts, retain this
-- audience-aware reader on rollback; pre-193 readers are not safe for this type.
alter table public.organization_notifications
 alter column agent_run_id drop not null,
 add column recipient_actor_id uuid,
 add column contract_id uuid,
 add column contract_action_id uuid,
 add column deadline_at timestamptz;
alter table public.organization_notifications
 drop constraint organization_notifications_notification_type_check,
 add constraint organization_notifications_notification_type_check check(notification_type in (
  'TRUSTED_EVENT_REVIEW_STARTED','SCHEDULED_OPERATIONAL_REVIEW_STARTED','ELLIE_APPROVAL_REQUIRED',
  'ELLIE_REVIEW_COMPLETED','ELLIE_REVIEW_FAILED','ELLIE_REVIEW_RECOVERY_REQUIRED','CONTRACT_ACTION_DUE')),
 add constraint organization_notifications_recipient_fk foreign key(organization_id,recipient_actor_id)
  references public.memberships(organization_id,actor_id) on delete cascade,
 add constraint organization_notifications_contract_fk foreign key(organization_id,contract_id)
  references public.contracts(organization_id,id) on delete cascade,
 add constraint organization_notifications_source_shape check(
  (notification_type='CONTRACT_ACTION_DUE' and agent_run_id is null and source_event_id is null
   and recipient_actor_id is not null and contract_id is not null and contract_action_id is not null and deadline_at is not null)
  or (notification_type<>'CONTRACT_ACTION_DUE' and agent_run_id is not null
   and recipient_actor_id is null and contract_id is null and contract_action_id is null and deadline_at is null));
create unique index organization_notifications_contract_deadline_key
 on public.organization_notifications(organization_id,contract_id,contract_action_id,recipient_actor_id,deadline_at)
 where notification_type='CONTRACT_ACTION_DUE';
create index organization_notifications_recipient_created_idx
 on public.organization_notifications(organization_id,recipient_actor_id,created_at desc)
 where notification_type='CONTRACT_ACTION_DUE';
create index contracts_active_notification_scan_idx on public.contracts(organization_id,id) where status='ACTIVE';

alter table public.actor_notification_preferences
 drop constraint actor_notification_preferences_notification_type_check,
 add constraint actor_notification_preferences_notification_type_check check(notification_type in (
  'TRUSTED_EVENT_REVIEW_STARTED','SCHEDULED_OPERATIONAL_REVIEW_STARTED','ELLIE_APPROVAL_REQUIRED',
  'ELLIE_REVIEW_COMPLETED','ELLIE_REVIEW_FAILED','ELLIE_REVIEW_RECOVERY_REQUIRED','VERIFIED_OPERATIONAL_OUTCOME','CONTRACT_ACTION_DUE'));

create schema if not exists private;
grant usage on schema private to service_role;
create or replace function private.contract_reminder_timestamp(p_value text)
returns timestamptz language plpgsql immutable security invoker set search_path='' as $$
begin
 if p_value is null or p_value !~ '^\d{4}-\d{2}-\d{2}(T00:00:00(\.000)?Z)?$' then return null; end if;
 return (left(p_value,10)::date::timestamp at time zone 'UTC');
exception when invalid_datetime_format or datetime_field_overflow then return null;
end;
$$;
revoke all on function private.contract_reminder_timestamp(text) from public,anon,authenticated;
grant execute on function private.contract_reminder_timestamp(text) to service_role;

-- Current authoritative eligibility, shared by materialisation and read access.
-- Malformed or ambiguous legacy JSON actions are skipped rather than poisoning
-- the whole worker, guessing an owner or generating duplicate notifications.
create or replace function private.contract_deadline_candidates()
returns table(organization_id uuid,contract_id uuid,action_id uuid,recipient_actor_id uuid,deadline_at timestamptz,action_title text)
language sql stable security invoker set search_path='' as $$
 with raw as (
  select c.organization_id,c.id as contract_id,a.item,
   count(*) over(partition by c.organization_id,c.id,a.item->>'id') as identity_count
  from public.contracts c
  join public.organizations o on o.id=c.organization_id and o.status='ACTIVE'
  join public.organization_capabilities cap on cap.organization_id=c.organization_id
   and cap.capability_key='CONTRACT_MANAGEMENT' and cap.status='ENABLED'
  cross join lateral pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(c.obligations)='array' then c.obligations else '[]'::jsonb end) a(item)
  where c.status='ACTIVE'
 ), parsed as (
  select r.*,case when item->>'id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then (item->>'id')::uuid end as action_id,
   case when item->>'ownerId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then (item->>'ownerId')::uuid end as owner_id,
   private.contract_reminder_timestamp(item->>'dueAt') as due_at
  from raw r where identity_count=1 and item->>'status' in ('OPEN','IN_PROGRESS')
 )
 select p.organization_id,p.contract_id,p.action_id,p.owner_id,p.due_at,left(pg_catalog.btrim(p.item->>'title'),250)
 from parsed p
 join public.memberships m on m.organization_id=p.organization_id and m.actor_id=p.owner_id and m.status='ACTIVE'
 join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
 where p.action_id is not null and p.due_at is not null and p.due_at<=pg_catalog.now()+interval '24 hours'
  and length(pg_catalog.btrim(p.item->>'title'))>0
  and exists(select 1 from public.membership_roles mr
   join public.role_permissions rp on rp.role_id=mr.role_id
   join public.permissions permission on permission.id=rp.permission_id
   where mr.membership_id=m.id and permission.key='customer.read');
$$;
revoke all on function private.contract_deadline_candidates() from public,anon,authenticated;
grant execute on function private.contract_deadline_candidates() to service_role;

create or replace function public.materialize_contract_deadline_notifications(p_limit integer default 50)
returns integer language plpgsql security invoker set search_path='' as $$
declare inserted_count integer;
begin
 if p_limit is null or p_limit<1 or p_limit>100 then raise exception 'CONTRACT_NOTIFICATION_LIMIT_INVALID'; end if;
 with created as (
  insert into public.organization_notifications(organization_id,notification_type,title,body,recipient_actor_id,contract_id,contract_action_id,deadline_at)
  select c.organization_id,'CONTRACT_ACTION_DUE','Contract action due',
   left(c.action_title||' is due on '||pg_catalog.to_char(c.deadline_at at time zone 'UTC','YYYY-MM-DD')||'. Open the action to review or update it.',1000),
   c.recipient_actor_id,c.contract_id,c.action_id,c.deadline_at
  from private.contract_deadline_candidates() c
  where not exists(select 1 from public.organization_notifications n where n.notification_type='CONTRACT_ACTION_DUE'
   and n.organization_id=c.organization_id and n.contract_id=c.contract_id and n.contract_action_id=c.action_id
   and n.recipient_actor_id=c.recipient_actor_id and n.deadline_at=c.deadline_at)
  order by c.deadline_at,c.organization_id,c.contract_id,c.action_id limit p_limit
  on conflict(organization_id,contract_id,contract_action_id,recipient_actor_id,deadline_at) where notification_type='CONTRACT_ACTION_DUE' do nothing
  returning id
 ) select count(*) into inserted_count from created;
 return inserted_count;
end;
$$;
revoke all on function public.materialize_contract_deadline_notifications(integer) from public,anon,authenticated;
grant execute on function public.materialize_contract_deadline_notifications(integer) to service_role;

-- This RPC is service-only, with independent actor/organisation permission checks.
-- An old reminder remains history for its original recipient, but is no longer
-- actionable/unread attention if its assignment, date or lifecycle changed.
create or replace function public.read_contract_deadline_notifications(p_organization_id uuid,p_actor_id uuid,p_notification_id uuid default null,p_limit integer default 50)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
 if p_limit is null or p_limit<1 or p_limit>100 then raise exception 'CONTRACT_NOTIFICATION_LIMIT_INVALID'; end if;
 if not exists(select 1 from public.memberships m join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
  join public.organizations o on o.id=m.organization_id and o.status='ACTIVE'
  join public.organization_capabilities cap on cap.organization_id=m.organization_id and cap.capability_key='CONTRACT_MANAGEMENT' and cap.status='ENABLED'
  join public.membership_roles mr on mr.membership_id=m.id join public.role_permissions rp on rp.role_id=mr.role_id
  join public.permissions permission on permission.id=rp.permission_id and permission.key='customer.read'
  where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE') then return '[]'::jsonb; end if;
 select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(row)), '[]'::jsonb) into result from (
  select n.id,n.organization_id,n.notification_type,n.title,n.body,n.source_event_id,n.agent_run_id,n.created_at,
   n.contract_id,n.contract_action_id,n.deadline_at,
   exists(select 1 from private.contract_deadline_candidates() c where c.organization_id=n.organization_id and c.contract_id=n.contract_id
    and c.action_id=n.contract_action_id and c.recipient_actor_id=n.recipient_actor_id and c.deadline_at=n.deadline_at) as active
  from public.organization_notifications n where n.organization_id=p_organization_id and n.recipient_actor_id=p_actor_id
   and n.notification_type='CONTRACT_ACTION_DUE' and (p_notification_id is null or n.id=p_notification_id)
  order by n.created_at desc,n.id limit p_limit
 ) row;
 return result;
end;
$$;
revoke all on function public.read_contract_deadline_notifications(uuid,uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.read_contract_deadline_notifications(uuid,uuid,uuid,integer) to service_role;
notify pgrst,'reload schema';
