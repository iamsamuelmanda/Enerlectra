-- 246: Ellie learns from what the business does.
--
-- Until now Ellie only stored a lesson when a person rated one of her
-- recommendations or one of her own actions was verified, so daily operations
-- taught her nothing. This adds a learning pass over the business's own records:
--   - recurring faults on a piece of equipment (alerts, support cases, warranty claims)
--   - equipment models that keep coming back under warranty
--   - alerts that keep repeating at a site
--   - customers with several overdue payments, and customers who usually pay late
--   - sites where field visits keep failing
--   - technicians' usual time to finish a visit
--   - stock below its reorder level
-- Each lesson is stored in intelligence_memories (the canonical database), with its
-- evidence, how often it was seen, a confidence that grows with evidence, and an
-- expiry. A lesson that stops being true is retired (kept, not deleted) and its
-- contradiction is counted. People can confirm or reject a lesson; a rejected lesson
-- is not relearned for 30 days. Strong patterns become proposed work in the existing
-- Ellie initiative register; nothing is executed automatically.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

alter table public.intelligence_memories
  add column if not exists human_verdict text check (human_verdict is null or human_verdict in ('CONFIRMED','REJECTED')),
  add column if not exists human_verdict_at timestamptz,
  add column if not exists human_verdict_by uuid,
  add column if not exists human_verdict_note text check (human_verdict_note is null or length(human_verdict_note) <= 500);

create index if not exists intelligence_memories_operational_idx
  on public.intelligence_memories (organization_id, source, scope_key) where status = 'ACTIVE';

create table if not exists public.ellie_learning_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  trigger text not null default 'SCHEDULED' check (trigger in ('SCHEDULED','ON_DEMAND')),
  patterns_seen integer not null default 0,
  learned integer not null default 0,
  reinforced integer not null default 0,
  retired integer not null default 0,
  proposed integer not null default 0,
  unique (organization_id, id)
);
create index if not exists ellie_learning_runs_org_idx on public.ellie_learning_runs (organization_id, started_at desc);
alter table public.ellie_learning_runs enable row level security;
alter table public.ellie_learning_runs force row level security;
revoke all on public.ellie_learning_runs from public, anon, authenticated, service_role;
grant select on public.ellie_learning_runs to service_role;

-- Candidate lessons for one business, computed from its own records only.
create or replace function private.ellie_operational_candidates(p_org uuid)
returns table (
  scope_key text, knowledge_type text, statement text, evidence_refs jsonb, occurrences integer,
  valid_days integer, propose boolean, proposal_title text, proposal_action text, capability_key text, severity text
) language sql stable security definer set search_path = '' as $$
  -- Equipment with repeated problems in 90 days.
  with asset_events as (
    select a.asset_id, 'monitoring_alert'::text kind, a.id from public.monitoring_alerts a
      where a.organization_id = p_org and a.asset_id is not null and a.created_at > now() - interval '90 days'
    union all
    select c.asset_id, 'support_case', c.id from public.customer_support_cases c
      where c.organization_id = p_org and c.asset_id is not null and c.created_at > now() - interval '90 days'
    union all
    select w.asset_id, 'warranty_claim', w.id from public.warranty_claims w
      where w.organization_id = p_org and w.asset_id is not null and w.created_at > now() - interval '90 days'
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
$$;
revoke all on function private.ellie_operational_candidates(uuid) from public, anon, authenticated, service_role;

-- One learning pass for one business. Returns what changed.
create or replace function private.ellie_learn_for_organization(p_org uuid, p_trigger text default 'SCHEDULED')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_run uuid;
  v_seen int := 0; v_learned int := 0; v_reinforced int := 0; v_retired int := 0; v_proposed int := 0;
  r record;
  v_memory uuid;
  v_existing record;
  v_confidence numeric;
  v_keys text[] := '{}';
  v_inserted boolean;
begin
  insert into public.ellie_learning_runs (organization_id, trigger) values (p_org, p_trigger) returning id into v_run;

  for r in select * from private.ellie_operational_candidates(p_org) loop
    -- A person rejected this lesson recently: don't relearn it yet.
    if exists (select 1 from public.intelligence_memories m
      where m.organization_id = p_org and m.source = 'OPERATIONAL_LEARNING' and m.scope_key = r.scope_key
        and m.human_verdict = 'REJECTED' and m.human_verdict_at > now() - interval '30 days') then
      continue;
    end if;
    v_seen := v_seen + 1;
    v_keys := v_keys || r.scope_key;
    v_confidence := least(0.95, 0.45 + 0.1 * greatest(r.occurrences, 1));

    select m.id, m.statement, m.human_verdict into v_existing from public.intelligence_memories m
      where m.organization_id = p_org and m.source = 'OPERATIONAL_LEARNING' and m.scope_key = r.scope_key and m.status = 'ACTIVE'
      order by m.last_confirmed_at desc limit 1;

    if v_existing.id is null then
      -- Reactivate an identical retired lesson rather than duplicating it.
      insert into public.intelligence_memories as m (
        organization_id, memory_type, knowledge_type, scope_key, statement, evidence_refs, resource_refs,
        confidence, evidence_strength, occurrence_count, status, source, first_observed_at, last_confirmed_at,
        valid_from, valid_until)
      values (p_org, 'OPERATIONAL_PATTERN', r.knowledge_type, r.scope_key, r.statement, coalesce(r.evidence_refs, '[]'::jsonb), '[]'::jsonb,
        v_confidence, v_confidence, greatest(r.occurrences, 1), 'ACTIVE', 'OPERATIONAL_LEARNING', now(), now(),
        now(), now() + make_interval(days => r.valid_days))
      on conflict (organization_id, scope_key, statement) do update set
        status = 'ACTIVE', superseded_by = null, evidence_refs = excluded.evidence_refs,
        confidence = excluded.confidence, evidence_strength = excluded.evidence_strength,
        occurrence_count = excluded.occurrence_count, last_confirmed_at = now(), valid_from = now(),
        valid_until = excluded.valid_until, updated_at = now()
      returning m.id, (xmax = 0) into v_memory, v_inserted;
      v_learned := v_learned + 1;
    else
      if v_existing.statement <> r.statement then
        -- The wording changed (new counts). Drop a retired twin with the same text first.
        delete from public.intelligence_memories d
          where d.organization_id = p_org and d.scope_key = r.scope_key and d.statement = r.statement and d.status <> 'ACTIVE';
      end if;
      update public.intelligence_memories m set
        statement = r.statement, knowledge_type = r.knowledge_type, evidence_refs = coalesce(r.evidence_refs, '[]'::jsonb),
        occurrence_count = greatest(r.occurrences, 1),
        confidence = case when m.human_verdict = 'CONFIRMED' then greatest(v_confidence, 0.9) else v_confidence end,
        evidence_strength = v_confidence, last_confirmed_at = now(),
        valid_until = now() + make_interval(days => r.valid_days), updated_at = now()
      where m.id = v_existing.id returning m.id into v_memory;
      v_reinforced := v_reinforced + 1;
    end if;

    if r.propose then
      insert into public.ellie_initiatives as i (
        organization_id, dedupe_key, initiative_type, source_kind, source_ref, title, summary, next_action,
        priority_score, severity, evidence_refs, context, capability_key)
      values (p_org, left('learned:' || r.scope_key, 200), 'OPERATIONAL_IMPROVEMENT', 'OBSERVATION', v_memory,
        r.proposal_title, r.statement, r.proposal_action,
        case r.severity when 'HIGH' then 70 when 'MEDIUM' then 50 else 30 end, r.severity,
        (select coalesce(jsonb_agg(e), '[]'::jsonb) from (select e from jsonb_array_elements(coalesce(r.evidence_refs, '[]'::jsonb)) e limit 50) t),
        jsonb_build_object('memoryId', v_memory, 'learnedFrom', 'operations', 'scopeKey', r.scope_key),
        r.capability_key)
      on conflict (organization_id, dedupe_key) do update set
        summary = excluded.summary, source_ref = excluded.source_ref, evidence_refs = excluded.evidence_refs,
        severity = excluded.severity, priority_score = excluded.priority_score,
        last_detected_at = now(), updated_at = now()
      where i.status in ('OPEN','IN_PROGRESS','WAITING_APPROVAL','BLOCKED')
      returning (xmax = 0) into v_inserted;
      if coalesce(v_inserted, false) then v_proposed := v_proposed + 1; end if;
    end if;
  end loop;

  -- Lessons that no longer hold are retired, not deleted, and the counter-evidence is counted.
  with gone as (
    update public.intelligence_memories m set
      status = 'RETIRED', contradiction_count = m.contradiction_count + 1,
      last_counter_evidence_at = now(), valid_until = greatest(coalesce(m.valid_from, now()), now()), updated_at = now()
    where m.organization_id = p_org and m.source = 'OPERATIONAL_LEARNING' and m.status = 'ACTIVE'
      and not (m.scope_key = any (v_keys))
    returning m.id, m.scope_key)
  select count(*) into v_retired from gone;

  -- Proposals whose lesson is gone become stale.
  update public.ellie_initiatives i set status = 'STALE', resolved_at = now(), updated_at = now()
  where i.organization_id = p_org and i.dedupe_key like 'learned:%' and i.status in ('OPEN','BLOCKED')
    and not (substr(i.dedupe_key, 9) = any (v_keys));

  update public.ellie_learning_runs set finished_at = now(), patterns_seen = v_seen, learned = v_learned,
    reinforced = v_reinforced, retired = v_retired, proposed = v_proposed
  where id = v_run;
  return jsonb_build_object('runId', v_run, 'patternsSeen', v_seen, 'learned', v_learned,
    'reinforced', v_reinforced, 'retired', v_retired, 'proposed', v_proposed);
end;
$$;
revoke all on function private.ellie_learn_for_organization(uuid, text) from public, anon, authenticated, service_role;

-- Scheduled: businesses not looked at in the last hour, oldest first.
create or replace function public.ellie_learn_from_operations(p_limit integer default 10)
returns jsonb language plpgsql security definer set search_path = '' set row_security = off as $$
declare r record; v_out jsonb := '[]'::jsonb;
begin
  for r in
    select o.id from public.organizations o
    where o.status = 'ACTIVE'
      and not exists (select 1 from public.ellie_learning_runs lr where lr.organization_id = o.id and lr.started_at > now() - interval '1 hour')
    order by (select max(lr.started_at) from public.ellie_learning_runs lr where lr.organization_id = o.id) nulls first
    limit least(greatest(coalesce(p_limit, 10), 1), 50)
  loop
    v_out := v_out || jsonb_build_object('organizationId', r.id) || private.ellie_learn_for_organization(r.id, 'SCHEDULED');
  end loop;
  return v_out;
end;
$$;
revoke all on function public.ellie_learn_from_operations(integer) from public, anon, authenticated;
grant execute on function public.ellie_learn_from_operations(integer) to service_role;

-- Server-only: one business now (used by the worker after a business event and by tests).
create or replace function public.ellie_learn_organization(p_organization_id uuid)
returns jsonb language plpgsql security definer set search_path = '' set row_security = off as $$
begin
  if not exists (select 1 from public.organizations o where o.id = p_organization_id and o.status = 'ACTIVE') then
    raise exception 'ELLIE_ORGANIZATION_NOT_FOUND';
  end if;
  return private.ellie_learn_for_organization(p_organization_id, 'SCHEDULED');
end;
$$;
revoke all on function public.ellie_learn_organization(uuid) from public, anon, authenticated;
grant execute on function public.ellie_learn_organization(uuid) to service_role;

-- On demand, by a person allowed to manage the business.
create or replace function public.ellie_learn_now(p_organization_id uuid, p_actor_id uuid)
returns jsonb language plpgsql security definer set search_path = '' set row_security = off as $$
begin
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'organization.manage') then
    raise exception 'ELLIE_LEARNING_PERMISSION_REQUIRED';
  end if;
  if exists (select 1 from public.ellie_learning_runs lr where lr.organization_id = p_organization_id and lr.started_at > now() - interval '1 minute') then
    raise exception 'ELLIE_LEARNING_TOO_SOON';
  end if;
  return private.ellie_learn_for_organization(p_organization_id, 'ON_DEMAND');
end;
$$;
revoke all on function public.ellie_learn_now(uuid, uuid) from public, anon, authenticated;
grant execute on function public.ellie_learn_now(uuid, uuid) to service_role;

-- A person confirms or rejects a lesson. Confirming raises confidence; rejecting retires it.
create or replace function public.ellie_record_memory_verdict(
  p_organization_id uuid, p_actor_id uuid, p_memory_id uuid, p_verdict text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' set row_security = off as $$
declare v_row public.intelligence_memories%rowtype;
begin
  if p_verdict not in ('CONFIRMED','REJECTED') then raise exception 'ELLIE_VERDICT_INVALID'; end if;
  if not private.stock_actor_can(p_organization_id, p_actor_id, 'recommendation.read') then
    raise exception 'ELLIE_LEARNING_PERMISSION_REQUIRED';
  end if;
  if p_note is not null and length(p_note) > 500 then raise exception 'ELLIE_VERDICT_INVALID'; end if;
  update public.intelligence_memories m set
    human_verdict = p_verdict, human_verdict_at = now(), human_verdict_by = p_actor_id, human_verdict_note = nullif(btrim(p_note), ''),
    confidence = case when p_verdict = 'CONFIRMED' then greatest(m.confidence, 0.9) else m.confidence end,
    status = case when p_verdict = 'REJECTED' then 'RETIRED' else m.status end,
    contradiction_count = m.contradiction_count + case when p_verdict = 'REJECTED' then 1 else 0 end,
    last_counter_evidence_at = case when p_verdict = 'REJECTED' then now() else m.last_counter_evidence_at end,
    valid_until = case when p_verdict = 'REJECTED' then greatest(coalesce(m.valid_from, now()), now()) else m.valid_until end,
    last_confirmed_at = case when p_verdict = 'CONFIRMED' then now() else m.last_confirmed_at end,
    updated_at = now()
  where m.organization_id = p_organization_id and m.id = p_memory_id
  returning * into v_row;
  if v_row.id is null then raise exception 'ELLIE_MEMORY_NOT_FOUND'; end if;
  if p_verdict = 'REJECTED' then
    update public.ellie_initiatives i set status = 'DISMISSED', resolved_at = now(), updated_at = now()
    where i.organization_id = p_organization_id and i.source_ref = p_memory_id and i.dedupe_key like 'learned:%'
      and i.status in ('OPEN','BLOCKED');
  end if;
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'humanVerdict', v_row.human_verdict, 'confidence', v_row.confidence);
end;
$$;
revoke all on function public.ellie_record_memory_verdict(uuid, uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.ellie_record_memory_verdict(uuid, uuid, uuid, text, text) to service_role;

commit;
