-- 301: Ellie learns how the work ended.
--
-- The hourly learning pass (246) knew what keeps going wrong but never looked at whether the work that followed succeeded.
-- It now also learns, from the business's own records:
--   - which repairs did not last, whoever arranged the visit
--   - how long each supplier really takes to deliver
--   - how the visits and orders Ellie carried out after approval ended, good or bad
-- A lesson still expires, is retired when it stops being true, and is not relearned after a person rejects it. Approvals and
-- the independent verification of Ellie's actions (118, 205) are unchanged: these lessons never mark an action as verified.
-- One fault recorded as an alert, a case and a claim now counts once, not three times.
-- Only private.ellie_operational_candidates changes. To roll back, run its definition from migration 246 again.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

create or replace function private.ellie_operational_candidates(p_org uuid)
returns table (
  scope_key text, knowledge_type text, statement text, evidence_refs jsonb, occurrences integer,
  valid_days integer, propose boolean, proposal_title text, proposal_action text, capability_key text, severity text
) language sql stable security definer set search_path = '' as $$
  -- One fault is one problem: the alert, the case opened from it and the claim made from that case are not counted again.
  with problems as (
    select a.asset_id, 'monitoring_alert'::text kind, a.id, a.title, a.observed_at at, a.created_at
      from public.monitoring_alerts a
      where a.organization_id = p_org and a.asset_id is not null and a.status <> 'IGNORED'
    union all
    select c.asset_id, 'support_case', c.id, c.title, c.created_at, c.created_at from public.customer_support_cases c
      where c.organization_id = p_org and c.asset_id is not null
        and not exists (select 1 from public.monitoring_alerts a where a.organization_id = p_org
          and a.id::text = c.details ->> 'monitoringAlertId' and a.asset_id = c.asset_id)
    union all
    select w.asset_id, 'warranty_claim', w.id, w.title, w.created_at, w.created_at from public.warranty_claims w
      where w.organization_id = p_org and w.asset_id is not null
        and not exists (select 1 from public.monitoring_alerts a where a.organization_id = p_org
          and a.id::text = w.details ->> 'monitoringAlertId' and a.asset_id = w.asset_id)
        and not exists (select 1 from public.customer_support_cases c where c.organization_id = p_org
          and c.id::text = w.details ->> 'caseId' and c.asset_id = w.asset_id)
  ), repairs as (
    -- Finished visits that were made for a case or a claim, with the unit that was repaired.
    select v.id, v.resolved_at finished, l.source_record_id job_id, coalesce(v.asset_id, c.asset_id, w.asset_id) asset_id
      from public.field_service_orders v
      join public.service_case_field_visits l on l.organization_id = p_org and l.field_service_order_id = v.id
      left join public.customer_support_cases c on c.organization_id = p_org and c.id = l.support_case_id
      left join public.warranty_claims w on w.organization_id = p_org and w.id = l.warranty_claim_id
      where v.organization_id = p_org and v.status = 'COMPLETED' and v.resolved_at is not null
  ), came_back as (
    -- The first new problem on the same unit, or on the one that replaced it, within 30 days of the finished visit.
    select distinct on (r.id) r.id visit_id, r.asset_id, r.job_id, r.finished, p.kind, p.id problem_id, p.title, p.at
      from repairs r
      join public.assets u on u.organization_id = p_org and u.id = r.asset_id
      join problems p on (p.asset_id = u.id or p.asset_id::text = u.metadata ->> 'replacedByAssetId')
        and p.id <> r.job_id and p.at > r.finished and p.at <= r.finished + interval '30 days'
      order by r.id, p.at
  ), ellie_done as (
    -- What Ellie carried out after approval. A receipt says it was saved; the records below say how it ended.
    select a.id action_id, a.action_type, a.target, a.requested_by_actor_id asked_by, x.id receipt_id, x.external_reference saved_id
      from public.actions a
      join public.agent_execution_receipts x on x.organization_id = p_org and x.action_id = a.id
        and x.receipt_type = 'SYSTEM_ACTION_SUCCEEDED' and x.external_reference is not null
      where a.organization_id = p_org and a.status = 'SUCCEEDED'
        and a.action_type in ('BOOK_SITE_VISIT', 'CREATE_PURCHASE_ORDER_DRAFT')
  ), asset_events as (
    select p.asset_id, p.kind, p.id from problems p where p.created_at > now() - interval '90 days'
  ), asset_faults as (
    select e.asset_id, count(*)::int n,
      count(*) filter (where kind = 'monitoring_alert')::int alerts,
      count(*) filter (where kind = 'support_case')::int cases,
      count(*) filter (where kind = 'warranty_claim')::int claims,
      jsonb_agg(jsonb_build_object('type', kind, 'id', e.id)) refs
    from asset_events e group by e.asset_id having count(*) >= 2
  )
  select 'asset-faults:' || f.asset_id, 'PATTERN',
    left(format('Equipment %s%s at %s has had %s problems in the last 90 days (%s alerts, %s support cases, %s warranty claims).',
      concat_ws(' ', s_a.asset_type, nullif(s_a.manufacturer, ''), nullif(s_a.model, '')),
      coalesce(' (serial ' || nullif(s_a.serial_number, '') || ')', ''),
      coalesce(si.name, 'an unknown site'), f.n, f.alerts, f.cases, f.claims), 2000),
    f.refs || jsonb_build_array(jsonb_build_object('type', 'asset', 'id', f.asset_id)), f.n, 30,
    f.n >= 3,
    left(format('Recurring faults on %s', coalesce(nullif(s_a.serial_number, ''), s_a.asset_type)), 240),
    'Schedule a preventive maintenance visit and find the root cause before the next failure.',
    'MAINTENANCE', case when f.n >= 5 then 'HIGH' else 'MEDIUM' end
  from asset_faults f
  join public.assets s_a on s_a.organization_id = p_org and s_a.id = f.asset_id
  left join public.sites si on si.organization_id = p_org and si.id = s_a.site_id

  union all
  -- Equipment models that keep coming back under warranty (180 days).
  select 'model-claims:' || lower(coalesce(a.manufacturer, '') || '|' || coalesce(a.model, '')), 'PATTERN',
    left(format('%s %s: %s warranty claims on %s different units in the last 180 days.',
      coalesce(nullif(a.manufacturer, ''), 'Unknown maker'), coalesce(nullif(a.model, ''), a.asset_type),
      count(*), count(distinct a.id)), 2000),
    jsonb_agg(jsonb_build_object('type', 'warranty_claim', 'id', w.id)), count(*)::int, 60,
    count(distinct a.id) >= 3,
    left(format('Warranty returns on %s %s', coalesce(a.manufacturer, ''), coalesce(a.model, a.asset_type)), 240),
    'Raise the failure rate with the supplier and check stock of this model before selling more.',
    'WARRANTY', 'MEDIUM'
  from public.warranty_claims w
  join public.assets a on a.organization_id = p_org and a.id = w.asset_id
  where w.organization_id = p_org and w.created_at > now() - interval '180 days'
    and (nullif(a.manufacturer, '') is not null or nullif(a.model, '') is not null)
  group by a.manufacturer, a.model, a.asset_type
  having count(distinct a.id) >= 2

  union all
  -- The same alert repeating at a site (30 days).
  select 'site-alert:' || m.site_id || ':' || coalesce(m.alert_code, m.title), 'PATTERN',
    left(format('%s raised "%s" %s times in the last 30 days.', coalesce(s.name, 'A site'), coalesce(m.alert_code, m.title), count(*)), 2000),
    jsonb_agg(jsonb_build_object('type', 'monitoring_alert', 'id', m.id) order by m.created_at desc) filter (where true),
    count(*)::int, 14,
    count(*) >= 5,
    left(format('Repeated alert at %s', coalesce(s.name, 'a site')), 240),
    'Inspect the site instead of closing each alert; the same alert keeps coming back.',
    'MONITORING', 'MEDIUM'
  from public.monitoring_alerts m
  left join public.sites s on s.organization_id = p_org and s.id = m.site_id
  where m.organization_id = p_org and m.site_id is not null and m.created_at > now() - interval '30 days'
  group by m.site_id, coalesce(m.alert_code, m.title), s.name
  having count(*) >= 3

  union all
  -- Customers with several overdue payments right now.
  select 'overdue:' || o.customer_id, 'FACT',
    left(format('%s has %s overdue payments totalling %s %s; the oldest was due on %s.',
      c.name, count(*), to_char(sum(o.amount_due - o.amount_allocated), 'FM999,999,990.00'), min(o.currency),
      to_char(min(o.due_at), 'DD Mon YYYY')), 2000),
    jsonb_agg(jsonb_build_object('type', 'collection_obligation', 'id', o.id)), count(*)::int, 7,
    true,
    left(format('Overdue payments: %s', c.name), 240),
    left(format('Call %s and agree a payment plan for the overdue amounts.', c.name), 1000),
    'COLLECTIONS', case when count(*) >= 3 then 'HIGH' else 'MEDIUM' end
  from public.collection_obligations o
  join public.customers c on c.organization_id = p_org and c.id = o.customer_id
  where o.organization_id = p_org and o.status in ('OPEN','PARTIALLY_PAID') and o.due_at < now()
  group by o.customer_id, c.name
  having count(*) >= 2

  union all
  -- Customers who usually pay late (180 days).
  select 'pays-late:' || x.customer_id, 'PATTERN',
    left(format('%s usually pays late: %s of the last %s paid amounts arrived after the due date, on average %s days late.',
      x.name, x.late, x.paid, x.avg_days), 2000),
    x.refs, x.late, 60, false, null, null, 'COLLECTIONS', 'LOW'
  from (
    select o.customer_id, c.name,
      count(*)::int paid,
      count(*) filter (where p.paid_at > o.due_at + interval '3 days')::int late,
      round(avg(extract(epoch from (p.paid_at - o.due_at)) / 86400) filter (where p.paid_at > o.due_at + interval '3 days'))::int avg_days,
      jsonb_agg(jsonb_build_object('type', 'collection_obligation', 'id', o.id)) refs
    from public.collection_obligations o
    join public.customers c on c.organization_id = p_org and c.id = o.customer_id
    join lateral (select max(coalesce(al.confirmed_at, al.created_at)) paid_at from public.collection_allocations al
      where al.organization_id = p_org and al.obligation_id = o.id) p on p.paid_at is not null
    where o.organization_id = p_org and o.due_at is not null and o.status = 'PAID' and o.due_at > now() - interval '180 days'
    group by o.customer_id, c.name
  ) x
  where x.paid >= 2 and x.late >= 2 and x.late * 2 >= x.paid

  union all
  -- Sites where field visits keep failing (90 days).
  select 'failed-visits:' || v.site_id, 'PATTERN',
    left(format('Field visits to %s failed %s times in the last 90 days.', coalesce(s.name, 'a site'), count(*)), 2000),
    jsonb_agg(jsonb_build_object('type', 'field_service_order', 'id', v.id)), count(*)::int, 30,
    count(*) >= 3,
    left(format('Visits keep failing at %s', coalesce(s.name, 'a site')), 240),
    'Call the customer before the next visit and confirm access, parts and the right technician.',
    'FIELD_SERVICE', 'MEDIUM'
  from public.field_service_orders v
  left join public.sites s on s.organization_id = p_org and s.id = v.site_id
  where v.organization_id = p_org and v.site_id is not null and v.status = 'FAILED' and v.updated_at > now() - interval '90 days'
  group by v.site_id, s.name
  having count(*) >= 2

  union all
  -- How long each technician usually takes to finish a visit (90 days).
  select 'visit-pace:' || v.assigned_to, 'PATTERN',
    left(format('%s usually finishes a field visit in about %s hours (%s visits in the last 90 days).',
      coalesce(nullif(a.display_name, ''), 'A technician'),
      round(avg(extract(epoch from (v.resolved_at - v.scheduled_start)) / 3600)::numeric, 1), count(*)), 2000),
    jsonb_agg(jsonb_build_object('type', 'field_service_order', 'id', v.id)), count(*)::int, 30,
    false, null, null, 'FIELD_SERVICE', 'LOW'
  from public.field_service_orders v
  left join public.actors a on a.id = v.assigned_to
  where v.organization_id = p_org and v.assigned_to is not null and v.status = 'COMPLETED'
    and v.resolved_at is not null and v.scheduled_start is not null and v.resolved_at > v.scheduled_start
    and v.resolved_at > now() - interval '90 days'
  group by v.assigned_to, a.display_name
  having count(*) >= 3

  union all
  -- Stock below its reorder level right now.
  select 'low-stock:' || p.id, 'FACT',
    left(format('Stock of %s (%s) is down to %s %s; the reorder level is %s.', p.name, p.sku,
      trim(to_char(coalesce(sum(l.quantity), 0), 'FM999999990.###')), p.unit, trim(to_char(p.reorder_level, 'FM999999990.###'))), 2000),
    jsonb_build_array(jsonb_build_object('type', 'stock_product', 'id', p.id)), 1, 7,
    true,
    left(format('Reorder %s', p.name), 240),
    left(format('Raise a purchase order for %s before it runs out.', p.name), 1000),
    'STOCK', case when coalesce(sum(l.quantity), 0) <= 0 then 'HIGH' else 'MEDIUM' end
  from public.stock_products p
  left join public.stock_levels l on l.organization_id = p_org and l.product_id = p.id
  where p.organization_id = p_org and p.status = 'ACTIVE' and p.reorder_level > 0
  group by p.id, p.name, p.sku, p.unit, p.reorder_level
  having coalesce(sum(l.quantity), 0) <= p.reorder_level

  union all
  -- A repair that did not last (180 days): the next visit should look for the cause.
  select 'repair-returned:' || b.asset_id, 'PATTERN',
    left(format('%s%s had a new problem %s a finished repair visit%s.',
      coalesce(nullif(concat_ws(' ', nullif(u.manufacturer, ''), nullif(u.model, '')), ''), u.asset_type),
      coalesce(' (' || nullif(u.serial_number, '') || ')', ''),
      (array_agg(case when b.at - b.finished < interval '1 day' then 'within a day of'
        when b.at - b.finished < interval '2 days' then '1 day after' else extract(day from b.at - b.finished)::int || ' days after' end order by b.finished desc))[1],
      case when count(*) > 1 then ', and this has happened ' || count(*) || ' times' else '' end), 2000),
    jsonb_agg(jsonb_build_object('type', 'field_service_order', 'id', b.visit_id))
      || jsonb_agg(jsonb_build_object('type', b.kind, 'id', b.problem_id)) || jsonb_build_array(jsonb_build_object('type', 'asset', 'id', b.asset_id)),
    count(*)::int, 30, false, null, null, 'FIELD_SERVICE', 'MEDIUM'
  from came_back b
  join public.assets u on u.organization_id = p_org and u.id = b.asset_id
  where b.finished > now() - interval '180 days'
  group by b.asset_id, u.manufacturer, u.model, u.asset_type, u.serial_number

  union all
  -- How long a supplier really takes, from the order being placed to the last delivery (a year).
  select 'supplier-delivery:' || d.supplier_party_id, 'PATTERN',
    left(format('%s usually delivers %s (%s orders in the last year).', s.display_name,
      case when d.days < 1 then 'within a day' when d.days = 1 then 'about 1 day after ordering' else 'about ' || d.days || ' days after ordering' end, d.orders), 2000),
    d.refs, d.orders, 60, false, null, null, 'STOCK', 'LOW'
  from (
    select o.supplier_party_id, count(*)::int orders,
      round((percentile_cont(0.5) within group (order by extract(epoch from (t.arrived - o.ordered_at)) / 86400))::numeric)::int days,
      jsonb_agg(jsonb_build_object('type', 'purchase_order', 'id', o.id)) refs
    from public.purchase_orders o
    join lateral (select max(g.created_at) arrived from public.purchase_receipts g
      where g.organization_id = p_org and g.purchase_order_id = o.id) t on t.arrived >= o.ordered_at
    where o.organization_id = p_org and o.status = 'RECEIVED' and o.ordered_at > now() - interval '365 days'
    group by o.supplier_party_id having count(*) >= 2
  ) d
  join public.parties s on s.organization_id = p_org and s.id = d.supplier_party_id

  union all
  -- How a visit Ellie booked ended. A failed visit or a fault that came back counts at once. A success counts only when the
  -- job and its alerts are closed, a week has passed without a new problem, and the work was recorded by someone other than
  -- the person who asked for it. This is what the records show; it never replaces the independent check a colleague records.
  select 'action-result:' || e.action_id, 'OUTCOME',
    left(case when v.status = 'FAILED' then format('The last visit for “%s” did not finish%s.', e.target ->> 'sourceTitle',
        coalesce(': “' || nullif(left(regexp_replace(btrim(v.outcome), '[.[:space:]]+$', ''), 200), '') || '”', ''))
      when b.visit_id is not null then format('The visit for “%s” was finished, but a new problem was reported on the same equipment: “%s”.', e.target ->> 'sourceTitle', b.title)
      else format('The visit for “%s” was finished, the job is closed and no new problem was reported in the week after it.', e.target ->> 'sourceTitle') end, 2000),
    jsonb_build_array(jsonb_build_object('type', 'action', 'id', e.action_id), jsonb_build_object('type', 'receipt', 'id', e.receipt_id),
      jsonb_build_object('type', 'field_service_order', 'id', v.id),
      jsonb_build_object('type', 'job', 'id', e.target ->> 'sourceId', 'result', case when v.status = 'FAILED' then 'NOT_FINISHED' when b.visit_id is not null then 'CAME_BACK' else 'HELD' end)),
    1, 365, false, null, null, 'FIELD_SERVICE', 'LOW'
  from ellie_done e
  join public.field_service_orders v on v.organization_id = p_org and v.id::text = e.saved_id
  left join came_back b on b.visit_id = v.id
  left join public.customer_support_cases c on c.organization_id = p_org and e.target ->> 'source' = 'CUSTOMER_SUPPORT' and c.id::text = e.target ->> 'sourceId'
  left join public.warranty_claims w on w.organization_id = p_org and e.target ->> 'source' = 'WARRANTY' and w.id::text = e.target ->> 'sourceId'
  left join public.work_items k on k.organization_id = p_org and e.target ->> 'source' = 'WORK' and k.id::text = e.target ->> 'sourceId'
  where e.action_type = 'BOOK_SITE_VISIT' and (v.status = 'FAILED' or b.visit_id is not null
    or (v.status = 'COMPLETED' and v.resolved_at < now() - interval '7 days' and v.last_actor_id is distinct from e.asked_by
      and coalesce(c.status, w.status, k.status) in ('RESOLVED', 'CLOSED', 'COMPLETED')
      and not exists (select 1 from public.monitoring_alerts m where m.organization_id = p_org and m.status not in ('RESOLVED', 'IGNORED')
        and ((c.id is not null and m.details ->> 'caseId' = c.id::text) or (w.id is not null and m.details ->> 'warrantyClaimId' = w.id::text)
          or (k.id is not null and exists (select 1 from public.monitoring_alert_work_links l
            where l.organization_id = p_org and l.work_item_id = k.id and l.monitoring_alert_id = m.id))))))

  union all
  -- How an order Ellie prepared ended: it arrived, and someone other than the person who asked for it recorded the delivery.
  select 'action-result:' || e.action_id, 'OUTCOME',
    left(format('The order for %s × %s from %s arrived in full.', e.target ->> 'quantity', e.target ->> 'productName', e.target ->> 'supplierName'), 2000),
    jsonb_build_array(jsonb_build_object('type', 'action', 'id', e.action_id), jsonb_build_object('type', 'receipt', 'id', e.receipt_id), jsonb_build_object('type', 'purchase_order', 'id', o.id)),
    1, 365, false, null, null, 'STOCK', 'LOW'
  from ellie_done e
  join public.purchase_orders o on o.organization_id = p_org and o.id::text = e.saved_id and o.status = 'RECEIVED'
  where e.action_type = 'CREATE_PURCHASE_ORDER_DRAFT' and exists (select 1 from public.purchase_receipts g
    where g.organization_id = p_org and g.purchase_order_id = o.id and g.received_by_actor_id is distinct from e.asked_by)
$$;
revoke all on function private.ellie_operational_candidates(uuid) from public, anon, authenticated, service_role;

commit;
