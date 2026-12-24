-- 247: Ellie's business pulse.
--
-- Ellie could see records but not whether the business was doing better or worse.
-- The pulse measures each work area for the last 30 days against the 30 days before
-- (sales, payments collected, PAYGo payments, visits, support, warranty, alerts, work)
-- and reads current positions (overdue money, accounts out of credit, stock below
-- reorder level, open cases, overdue visits and maintenance). Current positions are
-- compared with a snapshot at least a week old, kept here so Ellie can see change
-- over time. Ellie reads the pulse in conversation and in her background runs, and a
-- clear deterioration becomes proposed work in her initiative register.
-- Backend only: snapshots are service-readable; nothing is exposed to browsers.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

create table if not exists public.ellie_business_pulse_snapshots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  taken_at timestamptz not null default now(),
  pulse jsonb not null check (jsonb_typeof(pulse) = 'object'),
  unique (organization_id, id)
);
create index if not exists ellie_business_pulse_snapshots_org_idx on public.ellie_business_pulse_snapshots (organization_id, taken_at desc);
alter table public.ellie_business_pulse_snapshots enable row level security;
alter table public.ellie_business_pulse_snapshots force row level security;
revoke all on public.ellie_business_pulse_snapshots from public, anon, authenticated, service_role;
grant select on public.ellie_business_pulse_snapshots to service_role;

-- One measure: compare and judge. p_good_when_up says which direction is good.
create or replace function private.ellie_pulse_measure(
  p_area text, p_key text, p_label text, p_current numeric, p_previous numeric, p_good_when_up boolean, p_kind text, p_min_change numeric)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'area', p_area, 'key', p_key, 'label', p_label, 'kind', p_kind,
    'current', round(coalesce(p_current, 0), 2), 'previous', case when p_previous is null then null else round(p_previous, 2) end,
    'change', case when p_previous is null or p_previous = 0 then null else round((coalesce(p_current, 0) - p_previous) / abs(p_previous) * 100) end,
    'status', case
      when p_previous is null then 'NO_HISTORY'
      when abs(coalesce(p_current, 0) - p_previous) < p_min_change then 'STEADY'
      when p_previous = 0 then case when (coalesce(p_current, 0) > 0) = p_good_when_up then 'BETTER' else 'WORSE' end
      when abs(coalesce(p_current, 0) - p_previous) / abs(p_previous) < 0.2 then 'STEADY'
      when (coalesce(p_current, 0) > p_previous) = p_good_when_up then 'BETTER'
      else 'WORSE' end);
$$;
revoke all on function private.ellie_pulse_measure(text, text, text, numeric, numeric, boolean, text, numeric) from public, anon, authenticated, service_role;

create or replace function private.ellie_business_pulse(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  c timestamptz := now() - interval '30 days';
  p timestamptz := now() - interval '60 days';
  base jsonb;
  m jsonb := '[]'::jsonb;
  v_cur numeric; v_prev numeric;
  function_state numeric;
begin
  -- The latest snapshot at least a week old: the baseline for current positions.
  select s.pulse into base from public.ellie_business_pulse_snapshots s
    where s.organization_id = p_org and s.taken_at < now() - interval '7 days' order by s.taken_at desc limit 1;

  -- Flows: last 30 days against the 30 days before.
  select count(*) filter (where q.sent_at >= c), count(*) filter (where q.sent_at >= p and q.sent_at < c) into v_cur, v_prev
    from public.quotes q where q.organization_id = p_org and q.sent_at >= p;
  m := m || private.ellie_pulse_measure('SALES', 'quotes_sent', 'Quotes sent', v_cur, v_prev, true, 'FLOW', 2);
  select count(*) filter (where q.accepted_at >= c), count(*) filter (where q.accepted_at >= p and q.accepted_at < c) into v_cur, v_prev
    from public.quotes q where q.organization_id = p_org and q.accepted_at >= p;
  m := m || private.ellie_pulse_measure('SALES', 'quotes_won', 'Quotes accepted', v_cur, v_prev, true, 'FLOW', 2);
  select coalesce(sum(i.total) filter (where i.issue_date >= c::date), 0), coalesce(sum(i.total) filter (where i.issue_date >= p::date and i.issue_date < c::date), 0) into v_cur, v_prev
    from public.invoices i where i.organization_id = p_org and i.status <> 'VOID' and i.issue_date >= p::date;
  m := m || private.ellie_pulse_measure('SALES', 'invoiced', 'Value invoiced', v_cur, v_prev, true, 'MONEY', 1);

  select coalesce(sum(a.amount) filter (where coalesce(a.confirmed_at, a.created_at) >= c), 0),
         coalesce(sum(a.amount) filter (where coalesce(a.confirmed_at, a.created_at) >= p and coalesce(a.confirmed_at, a.created_at) < c), 0) into v_cur, v_prev
    from public.collection_allocations a where a.organization_id = p_org and coalesce(a.confirmed_at, a.created_at) >= p;
  m := m || private.ellie_pulse_measure('COLLECTIONS', 'collected', 'Money collected', v_cur, v_prev, true, 'MONEY', 1);

  select coalesce(sum(x.amount) filter (where x.received_at >= c), 0), coalesce(sum(x.amount) filter (where x.received_at >= p and x.received_at < c), 0) into v_cur, v_prev
    from public.paygo_payments x where x.organization_id = p_org and x.received_at >= p;
  m := m || private.ellie_pulse_measure('PAYGO', 'paygo_paid', 'PAYGo payments received', v_cur, v_prev, true, 'MONEY', 1);

  select count(*) filter (where v.resolved_at >= c and v.status = 'COMPLETED'), count(*) filter (where v.resolved_at >= p and v.resolved_at < c and v.status = 'COMPLETED') into v_cur, v_prev
    from public.field_service_orders v where v.organization_id = p_org and v.resolved_at >= p;
  m := m || private.ellie_pulse_measure('FIELD_SERVICE', 'visits_done', 'Field visits completed', v_cur, v_prev, true, 'FLOW', 2);
  select count(*) filter (where v.updated_at >= c), count(*) filter (where v.updated_at >= p and v.updated_at < c) into v_cur, v_prev
    from public.field_service_orders v where v.organization_id = p_org and v.status = 'FAILED' and v.updated_at >= p;
  m := m || private.ellie_pulse_measure('FIELD_SERVICE', 'visits_failed', 'Field visits that failed', v_cur, v_prev, false, 'FLOW', 2);

  select count(*) filter (where s.created_at >= c), count(*) filter (where s.created_at >= p and s.created_at < c) into v_cur, v_prev
    from public.customer_support_cases s where s.organization_id = p_org and s.created_at >= p;
  m := m || private.ellie_pulse_measure('CUSTOMER_SUPPORT', 'cases_opened', 'Support cases opened', v_cur, v_prev, false, 'FLOW', 3);
  select avg(extract(epoch from (s.resolved_at - s.created_at)) / 86400) filter (where s.resolved_at >= c),
         avg(extract(epoch from (s.resolved_at - s.created_at)) / 86400) filter (where s.resolved_at >= p and s.resolved_at < c) into v_cur, v_prev
    from public.customer_support_cases s where s.organization_id = p_org and s.resolved_at >= p;
  if v_cur is not null or v_prev is not null then
    m := m || private.ellie_pulse_measure('CUSTOMER_SUPPORT', 'days_to_resolve', 'Days to resolve a support case', v_cur, coalesce(v_prev, null), false, 'DAYS', 1);
  end if;

  select count(*) filter (where w.created_at >= c), count(*) filter (where w.created_at >= p and w.created_at < c) into v_cur, v_prev
    from public.warranty_claims w where w.organization_id = p_org and w.created_at >= p;
  m := m || private.ellie_pulse_measure('WARRANTY', 'claims', 'Warranty claims', v_cur, v_prev, false, 'FLOW', 2);

  select count(*) filter (where a.created_at >= c), count(*) filter (where a.created_at >= p and a.created_at < c) into v_cur, v_prev
    from public.monitoring_alerts a where a.organization_id = p_org and a.created_at >= p;
  m := m || private.ellie_pulse_measure('MONITORING', 'alerts', 'Equipment alerts', v_cur, v_prev, false, 'FLOW', 3);

  select count(*) filter (where c2.created_at >= c), count(*) filter (where c2.created_at >= p and c2.created_at < c) into v_cur, v_prev
    from public.customers c2 where c2.organization_id = p_org and c2.created_at >= p;
  m := m || private.ellie_pulse_measure('CUSTOMER_MANAGEMENT', 'new_customers', 'New customers', v_cur, v_prev, true, 'FLOW', 2);

  select count(*) filter (where w.completed_at >= c), count(*) filter (where w.completed_at >= p and w.completed_at < c) into v_cur, v_prev
    from public.work_items w where w.organization_id = p_org and w.completed_at >= p;
  m := m || private.ellie_pulse_measure('WORK', 'work_done', 'Jobs completed', v_cur, v_prev, true, 'FLOW', 2);

  -- Positions now, against the week-old baseline.
  select coalesce(sum(o.amount_due - o.amount_allocated), 0) into function_state from public.collection_obligations o
    where o.organization_id = p_org and o.status in ('OPEN','PARTIALLY_PAID') and o.due_at < now();
  m := m || private.ellie_pulse_measure('COLLECTIONS', 'overdue_amount', 'Money overdue', function_state,
    (select (e->>'current')::numeric from jsonb_array_elements(base->'measures') e where e->>'key' = 'overdue_amount'), false, 'MONEY', 1);
  select count(*) into function_state from public.paygo_accounts a
    where a.organization_id = p_org and a.status not in ('PAID_OFF','CLOSED') and a.paid_until is not null and a.paid_until < now();
  m := m || private.ellie_pulse_measure('PAYGO', 'out_of_credit', 'PAYGo accounts out of credit', function_state,
    (select (e->>'current')::numeric from jsonb_array_elements(base->'measures') e where e->>'key' = 'out_of_credit'), false, 'STATE', 2);
  select count(*) into function_state from (select pr.id from public.stock_products pr
      left join public.stock_levels l on l.organization_id = p_org and l.product_id = pr.id
      where pr.organization_id = p_org and pr.status = 'ACTIVE' and pr.reorder_level > 0
      group by pr.id, pr.reorder_level having coalesce(sum(l.quantity), 0) <= pr.reorder_level) t;
  m := m || private.ellie_pulse_measure('STOCK', 'below_reorder', 'Products below reorder level', function_state,
    (select (e->>'current')::numeric from jsonb_array_elements(base->'measures') e where e->>'key' = 'below_reorder'), false, 'STATE', 2);
  select count(*) into function_state from public.customer_support_cases s
    where s.organization_id = p_org and s.resolved_at is null and s.status not in ('RESOLVED','CLOSED','CANCELLED');
  m := m || private.ellie_pulse_measure('CUSTOMER_SUPPORT', 'open_cases', 'Open support cases', function_state,
    (select (e->>'current')::numeric from jsonb_array_elements(base->'measures') e where e->>'key' = 'open_cases'), false, 'STATE', 3);
  select count(*) into function_state from public.field_service_orders v
    where v.organization_id = p_org and v.status not in ('COMPLETED','FAILED','CANCELLED')
      and coalesce(v.scheduled_end, v.due_at, v.scheduled_start) < now() - interval '1 day';
  m := m || private.ellie_pulse_measure('FIELD_SERVICE', 'overdue_visits', 'Visits past their date', function_state,
    (select (e->>'current')::numeric from jsonb_array_elements(base->'measures') e where e->>'key' = 'overdue_visits'), false, 'STATE', 2);
  select count(*) into function_state from public.maintenance_plans mp
    where mp.organization_id = p_org and mp.status not in ('COMPLETED','CANCELLED','CLOSED') and mp.due_at < now();
  m := m || private.ellie_pulse_measure('MAINTENANCE', 'overdue_maintenance', 'Maintenance overdue', function_state,
    (select (e->>'current')::numeric from jsonb_array_elements(base->'measures') e where e->>'key' = 'overdue_maintenance'), false, 'STATE', 2);
  select count(*) into function_state from public.monitoring_alerts a
    where a.organization_id = p_org and a.resolved_at is null and a.status not in ('RESOLVED','CLOSED') and a.severity in ('HIGH','CRITICAL');
  m := m || private.ellie_pulse_measure('MONITORING', 'open_serious_alerts', 'Serious alerts still open', function_state,
    (select (e->>'current')::numeric from jsonb_array_elements(base->'measures') e where e->>'key' = 'open_serious_alerts'), false, 'STATE', 2);

  -- Keep only measures with something to say.
  select coalesce(jsonb_agg(e), '[]'::jsonb) into m from jsonb_array_elements(m) e
    where (e->>'current')::numeric <> 0 or coalesce((e->>'previous')::numeric, 0) <> 0;
  return jsonb_build_object(
    'measuredAt', now(), 'window', 'last 30 days against the 30 days before',
    'baselineAt', (select s.taken_at from public.ellie_business_pulse_snapshots s where s.organization_id = p_org and s.taken_at < now() - interval '7 days' order by s.taken_at desc limit 1),
    'measures', m,
    'worse', (select coalesce(jsonb_agg(e->>'label'), '[]'::jsonb) from jsonb_array_elements(m) e where e->>'status' = 'WORSE'),
    'better', (select coalesce(jsonb_agg(e->>'label'), '[]'::jsonb) from jsonb_array_elements(m) e where e->>'status' = 'BETTER'));
end;
$$;
revoke all on function private.ellie_business_pulse(uuid) from public, anon, authenticated, service_role;

-- Server-only read for Ellie's conversation and background runs.
create or replace function public.ellie_business_pulse(p_organization_id uuid)
returns jsonb language sql stable security definer set search_path = '' set row_security = off as $$
  select private.ellie_business_pulse(p_organization_id);
$$;
revoke all on function public.ellie_business_pulse(uuid) from public, anon, authenticated;
grant execute on function public.ellie_business_pulse(uuid) to service_role;

-- Take a daily snapshot and turn clear deteriorations into proposed work.
create or replace function private.ellie_pulse_watch(p_org uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_pulse jsonb; e jsonb; v_keys text[] := '{}'; v_new integer := 0; v_inserted boolean;
begin
  v_pulse := private.ellie_business_pulse(p_org);
  if not exists (select 1 from public.ellie_business_pulse_snapshots s where s.organization_id = p_org and s.taken_at > now() - interval '20 hours') then
    insert into public.ellie_business_pulse_snapshots (organization_id, pulse) values (p_org, v_pulse);
    delete from public.ellie_business_pulse_snapshots s where s.organization_id = p_org and s.taken_at < now() - interval '400 days';
  end if;
  for e in select x from jsonb_array_elements(v_pulse->'measures') x where x->>'status' = 'WORSE' loop
    v_keys := v_keys || (e->>'key');
    insert into public.ellie_initiatives as i (organization_id, dedupe_key, initiative_type, source_kind, title, summary, next_action,
      priority_score, severity, evidence_refs, context, capability_key)
    values (p_org, 'pulse:' || (e->>'key'), 'OPERATIONAL_IMPROVEMENT', 'ORGANIZATION',
      left((e->>'label') || ' is getting worse', 240),
      left(format('%s: %s now, against %s %s.', e->>'label', e->>'current', e->>'previous',
        case when e->>'kind' in ('STATE','MONEY') and (e->>'key') in ('overdue_amount','out_of_credit','below_reorder','open_cases','overdue_visits','overdue_maintenance','open_serious_alerts') then 'a week or more ago' else 'in the 30 days before' end), 2000),
      case e->>'key'
        when 'collected' then 'Check which customers have stopped paying and follow up the largest balances first.'
        when 'overdue_amount' then 'Go through the overdue list and agree payment dates with the largest debtors.'
        when 'paygo_paid' then 'Check accounts that stopped paying and whether customers can top up.'
        when 'out_of_credit' then 'Contact customers who are out of credit before devices stay locked.'
        when 'visits_failed' then 'Find out why visits are failing: access, parts or scheduling.'
        when 'overdue_visits' then 'Reschedule or reassign the visits that are past their date.'
        when 'cases_opened' then 'Look for a common cause behind the rise in support cases.'
        when 'open_cases' then 'Clear the oldest open support cases first.'
        when 'days_to_resolve' then 'Find where support cases are getting stuck.'
        when 'claims' then 'Check whether the rise in warranty claims comes from one product or supplier.'
        when 'alerts' then 'Check which sites are raising more alerts and whether a visit is needed.'
        when 'open_serious_alerts' then 'Assign the serious alerts that are still open.'
        when 'below_reorder' then 'Order the products that are below their reorder level.'
        when 'overdue_maintenance' then 'Schedule the overdue maintenance.'
        when 'quotes_sent' then 'Follow up leads and send quotes; fewer are going out.'
        when 'quotes_won' then 'Follow up open quotes; fewer are being accepted.'
        when 'invoiced' then 'Check whether accepted quotes are being invoiced and delivered.'
        when 'new_customers' then 'Fewer new customers: review where they usually come from.'
        when 'visits_done' then 'Fewer visits are being completed: check technician capacity.'
        when 'work_done' then 'Fewer jobs are being completed: check what is blocking the team.'
        else 'Review this area with the team.' end,
      55, 'MEDIUM', '[]'::jsonb, jsonb_build_object('learnedFrom', 'pulse', 'measure', e), e->>'area')
    on conflict (organization_id, dedupe_key) do update set summary = excluded.summary, context = excluded.context,
      last_detected_at = now(), updated_at = now()
    where i.status in ('OPEN','IN_PROGRESS','WAITING_APPROVAL','BLOCKED')
    returning (xmax = 0) into v_inserted;
    if coalesce(v_inserted, false) then v_new := v_new + 1; end if;
  end loop;
  -- Areas that recovered: their proposal goes stale.
  update public.ellie_initiatives i set status = 'STALE', resolved_at = now(), updated_at = now()
  where i.organization_id = p_org and i.dedupe_key like 'pulse:%' and i.status in ('OPEN','BLOCKED')
    and not (substr(i.dedupe_key, 7) = any (v_keys));
  return v_new;
end;
$$;
revoke all on function private.ellie_pulse_watch(uuid) from public, anon, authenticated, service_role;

-- The hourly learning pass also watches the pulse.
create or replace function public.ellie_learn_from_operations(p_limit integer default 10)
returns jsonb language plpgsql security definer set search_path = '' set row_security = off as $$
declare r record; v_out jsonb := '[]'::jsonb; v_result jsonb;
begin
  for r in
    select o.id from public.organizations o
    where o.status = 'ACTIVE'
      and not exists (select 1 from public.ellie_learning_runs lr where lr.organization_id = o.id and lr.started_at > now() - interval '1 hour')
    order by (select max(lr.started_at) from public.ellie_learning_runs lr where lr.organization_id = o.id) nulls first
    limit least(greatest(coalesce(p_limit, 10), 1), 50)
  loop
    v_result := private.ellie_learn_for_organization(r.id, 'SCHEDULED');
    v_result := v_result || jsonb_build_object('pulseProposals', private.ellie_pulse_watch(r.id));
    v_out := v_out || (jsonb_build_object('organizationId', r.id) || v_result);
  end loop;
  return v_out;
end;
$$;
revoke all on function public.ellie_learn_from_operations(integer) from public, anon, authenticated;
grant execute on function public.ellie_learn_from_operations(integer) to service_role;

create or replace function public.ellie_learn_organization(p_organization_id uuid)
returns jsonb language plpgsql security definer set search_path = '' set row_security = off as $$
begin
  if not exists (select 1 from public.organizations o where o.id = p_organization_id and o.status = 'ACTIVE') then
    raise exception 'ELLIE_ORGANIZATION_NOT_FOUND';
  end if;
  return private.ellie_learn_for_organization(p_organization_id, 'SCHEDULED')
    || jsonb_build_object('pulseProposals', private.ellie_pulse_watch(p_organization_id));
end;
$$;
revoke all on function public.ellie_learn_organization(uuid) from public, anon, authenticated;
grant execute on function public.ellie_learn_organization(uuid) to service_role;

commit;
