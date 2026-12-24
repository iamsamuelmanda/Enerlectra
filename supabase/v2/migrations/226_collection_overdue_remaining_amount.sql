-- Existing notices are historical. Future notices record the remaining balance at generation.
begin;
set local lock_timeout='5s';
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
        'Outstanding when this reminder was created: ' || pg_catalog.to_char(o.amount_due-o.amount_allocated, 'FM999999999990.00') || ' ' || c.currency ||
        '. Payment was due on ' || pg_catalog.to_char(c.due_at, 'YYYY-MM-DD') || ' and is now ' || c.days_overdue ||
        ' day' || case when c.days_overdue = 1 then '' else 's' end || ' overdue. Open Collections to review the case and record a follow-up.',
        1000)
    from private.collection_overdue_candidates() c
    join public.collection_obligations o on o.organization_id=c.organization_id and o.id=c.obligation_id
    where o.amount_due>o.amount_allocated and not exists (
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

commit;
