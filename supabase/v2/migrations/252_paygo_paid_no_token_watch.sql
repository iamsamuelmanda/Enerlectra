-- "Paid but no token" watch for PAYGo operators.
-- A customer pays, and the company must issue and deliver a token. When a recorded
-- PAYGo payment has no sent or confirmed token after the deadline, a HIGH-priority
-- support case opens for the person who recorded the payment, so nobody waits days
-- for a code. When a token is recorded for that payment, the case resolves itself
-- with the token as evidence. Only recent payments are watched, so imported history
-- never floods anyone's Home.

create index if not exists customer_support_cases_paygo_payment_idx
 on public.customer_support_cases (organization_id, (details->>'paygo_payment_id'))
 where details ? 'paygo_payment_id';

create or replace function private.paygo_open_unserved_payment_cases(p_minutes integer default 15, p_now timestamptz default now())
returns integer language plpgsql security definer set search_path = '' as $$
declare opened integer;
begin
 if p_minutes is null or p_minutes < 1 or p_minutes > 1440 then raise exception 'PAYGO_WATCH_MINUTES_INVALID'; end if;
 with unserved as (
  select p.id, p.organization_id, p.amount, p.currency, p.received_at, p.recorded_by_actor_id,
         a.id as account_id, a.account_number, a.customer_id, a.site_id, a.asset_id, coalesce(c.name, 'customer') as customer_name
  from public.paygo_payments p
  join public.paygo_accounts a on a.organization_id = p.organization_id and a.id = p.account_id
  left join public.customers c on c.organization_id = a.organization_id and c.id = a.customer_id
  where p.received_at <= p_now - make_interval(mins => p_minutes)
    and p.received_at > p_now - interval '3 days'
    and p.created_at > p_now - interval '3 days'
    and a.customer_id is not null
    and not exists (select 1 from public.paygo_tokens t
                    where t.organization_id = p.organization_id and t.payment_id = p.id and t.delivery_status in ('SENT','CONFIRMED'))
    and not exists (select 1 from public.customer_support_cases s
                    where s.organization_id = p.organization_id and s.details->>'paygo_payment_id' = p.id::text)
 ), created as (
  insert into public.customer_support_cases
   (organization_id, customer_id, site_id, asset_id, category, priority, title, details, status, created_by, owner_id, due_at, last_actor_id)
  select u.organization_id, u.customer_id, u.site_id, u.asset_id, 'Token not received', 'HIGH',
         left(format('Paid %s %s, no token yet: %s (%s)', u.currency, to_char(u.amount, 'FM999,999,990.00'), u.customer_name, u.account_number), 250),
         jsonb_build_object('source', 'PAYGO_TOKEN_WATCH', 'paygo_payment_id', u.id, 'paygo_account_id', u.account_id,
           'amount', u.amount, 'currency', u.currency, 'received_at', u.received_at, 'deadline_minutes', p_minutes,
           'description', format('The customer paid %s %s at %s and no token has been recorded as sent. Issue the token, send it, and tell the customer their payment arrived.',
             u.currency, to_char(u.amount, 'FM999,999,990.00'), to_char(u.received_at at time zone 'Africa/Lusaka', 'DD Mon HH24:MI'))),
         'OPEN', u.recorded_by_actor_id, u.recorded_by_actor_id, p_now + interval '30 minutes', u.recorded_by_actor_id
  from unserved u
  on conflict do nothing
  returning 1
 )
 select count(*)::integer into opened from created;
 return opened;
end;
$$;

-- Service-only entry point for the server's watch cycle.
create or replace function public.paygo_watch_unserved_payments(p_minutes integer default 15)
returns integer language sql security definer set search_path = '' as $$
 select private.paygo_open_unserved_payment_cases(p_minutes, now())
$$;
revoke all on function private.paygo_open_unserved_payment_cases(integer, timestamptz) from public, anon, authenticated;
revoke all on function public.paygo_watch_unserved_payments(integer) from public, anon, authenticated;
grant execute on function public.paygo_watch_unserved_payments(integer) to service_role;

-- A token recorded for the payment closes the loop.
create or replace function private.paygo_resolve_token_case() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 if new.payment_id is null or new.delivery_status not in ('SENT','CONFIRMED') then return new; end if;
 update public.customer_support_cases
  set status = 'RESOLVED', resolved_at = now(), updated_at = now(), last_actor_id = new.issued_by_actor_id,
      outcome = format('Token %s sent to the customer by %s.', '…' || new.token_hint, lower(new.delivered_via)),
      evidence = evidence || jsonb_build_array(jsonb_build_object('type', 'paygo_token', 'reference', new.id::text))
  where organization_id = new.organization_id and details->>'paygo_payment_id' = new.payment_id::text
    and status in ('OPEN','ASSIGNED','IN_PROGRESS','WAITING_CUSTOMER');
 return new;
end;
$$;
revoke all on function private.paygo_resolve_token_case() from public, anon, authenticated;
create trigger paygo_resolve_token_case
 after insert or update of delivery_status on public.paygo_tokens
 for each row execute function private.paygo_resolve_token_case();
