-- 219: Keep unattended in-app report and reminder jobs progressing.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- PostgREST exposes the public entry point, not the private implementation.
create function public.portfolio_report_recipients(p_organization_id uuid)
returns table(recipient_actor_id uuid, permission_key text)
language sql stable security invoker set search_path='' as $$
  select r.recipient_actor_id, r.permission_key
  from private.portfolio_report_recipients(p_organization_id) r;
$$;
revoke all on function public.portfolio_report_recipients(uuid) from public, anon, authenticated;
grant execute on function public.portfolio_report_recipients(uuid) to service_role;

create or replace function public.complete_portfolio_report_schedule(
  p_organization_id uuid,
  p_schedule_id uuid,
  p_expected_next_run_at timestamptz,
  p_ran_at timestamptz,
  p_interval_seconds integer
)
returns boolean language plpgsql security invoker set search_path='' as $$
declare advanced bigint;
begin
  update public.portfolio_report_schedules s
  set next_run_at = p_expected_next_run_at + (p_interval_seconds || ' seconds')::interval,
      occurrence_count = s.occurrence_count + 1,
      last_run_at = p_ran_at,
      updated_at = p_ran_at
  where s.id = p_schedule_id
    and s.organization_id = p_organization_id
    and s.enabled = true
    and s.next_run_at = p_expected_next_run_at
    and s.occurrence_count < s.max_occurrences
    and (s.ends_at is null or s.ends_at > p_ran_at);
  get diagnostics advanced = row_count;
  return advanced > 0;
end;
$$;
revoke all on function public.complete_portfolio_report_schedule(uuid, uuid, timestamptz, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.complete_portfolio_report_schedule(uuid, uuid, timestamptz, timestamptz, integer) to service_role;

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
    where not exists (
      select 1 from public.warranty_expiry_notifications saved
      where saved.organization_id=c.organization_id
        and saved.coverage_id=c.coverage_id
        and saved.recipient_actor_id=c.recipient_actor_id
        and saved.notification_key=c.notification_key
    )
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
    where not exists (
      select 1 from public.collection_overdue_notifications saved
      where saved.organization_id=c.organization_id
        and saved.obligation_id=c.obligation_id
        and saved.recipient_actor_id=c.recipient_actor_id
        and saved.reminder_key=c.reminder_key
    )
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

-- A scheduled occurrence, its deliveries and the schedule advance are one
-- transaction. Late workers cannot send for an occurrence already advanced.
create function public.complete_portfolio_report_occurrence(
 p_organization_id uuid, p_schedule_id uuid, p_expected_next_run_at timestamptz,
 p_ran_at timestamptz, p_deliveries jsonb default '[]'::jsonb
)
returns boolean language plpgsql security invoker set search_path='' as $$
declare
 v_schedule public.portfolio_report_schedules%rowtype;
begin
 if jsonb_typeof(p_deliveries) is distinct from 'array'
    or p_ran_at is null or p_expected_next_run_at is null
    or p_expected_next_run_at>p_ran_at then
  raise exception 'PORTFOLIO_OCCURRENCE_INVALID';
 end if;
 select * into v_schedule
 from public.portfolio_report_schedules
 where organization_id=p_organization_id and id=p_schedule_id
   and next_run_at=p_expected_next_run_at and enabled
 for update;
 if not found then return false; end if;
 if not public.complete_portfolio_report_schedule(p_organization_id,p_schedule_id,p_expected_next_run_at,
  p_ran_at,v_schedule.interval_seconds) then return false; end if;

 insert into public.portfolio_report_deliveries(
  organization_id,schedule_id,report_id,recipient_actor_id,title,body,run_generated_at
 )
 select p_organization_id,p_schedule_id,v_schedule.report_id,d.recipient_actor_id,d.title,d.body,p_expected_next_run_at
 from pg_catalog.jsonb_to_recordset(p_deliveries) as d(recipient_actor_id uuid,title text,body text)
 where exists (
   select 1 from private.portfolio_report_recipients(p_organization_id) r
   where r.recipient_actor_id=d.recipient_actor_id
 )
 on conflict (organization_id,schedule_id,recipient_actor_id,run_generated_at) do nothing;
 return true;
end;
$$;
revoke all on function public.complete_portfolio_report_occurrence(uuid,uuid,timestamptz,timestamptz,jsonb)
 from public,anon,authenticated;
grant execute on function public.complete_portfolio_report_occurrence(uuid,uuid,timestamptz,timestamptz,jsonb)
 to service_role;

notify pgrst, 'reload schema';
commit;
