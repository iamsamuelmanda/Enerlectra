-- 290: the finance role can do the job it describes.
-- "Finance & collections" is offered to the owner as managing payment checks and open balances, but both work
-- areas asked for organization.manage, which only the owner has. payments.manage opens the money customers owe
-- and pay, and nothing else: billing with Enerlectra, team, settings and contracts are unchanged.
begin;

insert into public.permissions (key, description) values
  ('payments.manage', 'See what customers owe, record their payments and check them against statements.')
on conflict (key) do nothing;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id from public.roles r join public.permissions p on p.key = 'payments.manage'
where r.key in ('OWNER', 'FINANCE')
on conflict do nothing;

-- Overdue payment alerts go to whoever collects the money.
CREATE OR REPLACE FUNCTION private.collection_overdue_candidates()
 RETURNS TABLE(organization_id uuid, obligation_id uuid, recipient_actor_id uuid, reminder_key text, days_overdue integer, amount_due numeric, currency text, due_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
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
  join public.permissions permission on permission.id = rp.permission_id and permission.key in ('organization.manage','payments.manage')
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
$function$

;

commit;
