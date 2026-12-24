-- Enerlectra — Migration 062: atomic, idempotent Ellie feedback and learning.
-- A feedback event, recommendation transition, memory reinforcement/counter-evidence,
-- and audit record commit or roll back together.

alter table public.intelligence_learning_events
  add column if not exists idempotency_key text;

create unique index if not exists intelligence_learning_events_idempotency_idx
  on public.intelligence_learning_events (organization_id, idempotency_key)
  where idempotency_key is not null;

create or replace function public.record_ellie_feedback(
  p_organization_id uuid,
  p_actor_id uuid,
  p_recommendation_id uuid,
  p_verification_id uuid,
  p_outcome text,
  p_details jsonb default '{}'::jsonb,
  p_correlation_id text default null
)
returns table (
  event_id uuid,
  duplicate boolean,
  memory_id uuid
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_recommendation record;
  v_verification record;
  v_event_id uuid;
  v_memory_id uuid;
  v_next_status text;
  v_idempotency_key text;
  v_snapshot jsonb;
  v_signal text;
  v_resource_refs jsonb := '[]'::jsonb;
  v_evidence_refs jsonb := '[]'::jsonb;
  v_resource_scope text := '';
  v_scope_key text;
  v_resource_id uuid;
  v_confidence numeric;
begin
  if p_outcome not in ('ACCEPTED', 'REJECTED', 'VERIFIED', 'FAILED', 'SUPERSEDED') then
    raise exception 'ELLIE_LEARNING_OUTCOME_INVALID';
  end if;

  if not exists (
    select 1
    from public.memberships m
    join public.actors a on a.id = m.actor_id
    join public.membership_roles mr on mr.membership_id = m.id
    join public.role_permissions rp on rp.role_id = mr.role_id
    join public.permissions p on p.id = rp.permission_id
    where m.organization_id = p_organization_id
      and m.actor_id = p_actor_id
      and m.status = 'ACTIVE'
      and a.status = 'ACTIVE'
      and p.key = 'recommendation.read'
  ) or not exists (
    select 1
    from public.memberships m
    join public.actors a on a.id = m.actor_id
    join public.membership_roles mr on mr.membership_id = m.id
    join public.role_permissions rp on rp.role_id = mr.role_id
    join public.permissions p on p.id = rp.permission_id
    where m.organization_id = p_organization_id
      and m.actor_id = p_actor_id
      and m.status = 'ACTIVE'
      and a.status = 'ACTIVE'
      and p.key = 'verification.write'
  ) then
    raise exception 'ELLIE_FEEDBACK_PERMISSION_REQUIRED';
  end if;

  select r.id, r.organization_id, r.situation_id, r.status,
         r.confidence, r.context_snapshot
  into v_recommendation
  from public.recommendations r
  where r.id = p_recommendation_id
    and r.organization_id = p_organization_id
  for update;

  if not found then raise exception 'ELLIE_RECOMMENDATION_NOT_FOUND'; end if;

  if p_verification_id is not null then
    select v.id, v.organization_id, v.situation_id, v.status,
           v.observation_id, v.event_id
    into v_verification
    from public.verifications v
    where v.id = p_verification_id
      and v.organization_id = p_organization_id;

    if not found or v_verification.situation_id is distinct from v_recommendation.situation_id then
      raise exception 'ELLIE_VERIFICATION_SCOPE_MISMATCH';
    end if;
  end if;

  if p_outcome in ('VERIFIED', 'FAILED') then
    if p_verification_id is null then raise exception 'ELLIE_VERIFICATION_REQUIRED'; end if;

    if (p_outcome = 'VERIFIED' and v_verification.status <> 'VERIFIED')
       or (p_outcome = 'FAILED' and v_verification.status <> 'FAILED') then
      raise exception 'ELLIE_VERIFICATION_STATUS_MISMATCH';
    end if;

    if v_verification.observation_id is null and v_verification.event_id is null then
      raise exception 'ELLIE_VERIFICATION_OUTCOME_EVIDENCE_REQUIRED';
    end if;

    if v_verification.observation_id is not null and not exists (
      select 1 from public.observations o
      where o.id = v_verification.observation_id
        and o.organization_id = p_organization_id
    ) then
      raise exception 'ELLIE_VERIFICATION_OUTCOME_EVIDENCE_REQUIRED';
    end if;

    if v_verification.event_id is not null and not exists (
      select 1 from public.events e
      where e.id = v_verification.event_id
        and e.organization_id = p_organization_id
    ) then
      raise exception 'ELLIE_VERIFICATION_OUTCOME_EVIDENCE_REQUIRED';
    end if;
  end if;

  v_idempotency_key := p_recommendation_id::text || ':' ||
    coalesce(p_verification_id::text, 'none') || ':' || p_outcome;

  insert into public.intelligence_learning_events (
    organization_id, actor_id, recommendation_id, verification_id,
    outcome, details, idempotency_key
  ) values (
    p_organization_id, p_actor_id, p_recommendation_id, p_verification_id,
    p_outcome, coalesce(p_details, '{}'::jsonb), v_idempotency_key
  )
  on conflict (organization_id, idempotency_key)
    where idempotency_key is not null
  do nothing
  returning id into v_event_id;

  if v_event_id is null then
    return query select null::uuid, true, null::uuid;
    return;
  end if;

  if v_recommendation.status <> 'PROPOSED' then
    raise exception 'ELLIE_RECOMMENDATION_ALREADY_FINALIZED';
  end if;

  v_next_status := case
    when p_outcome in ('VERIFIED', 'ACCEPTED') then 'ACCEPTED'
    when p_outcome in ('FAILED', 'REJECTED') then 'REJECTED'
    else 'EXPIRED'
  end;

  update public.recommendations
  set status = v_next_status
  where id = p_recommendation_id
    and organization_id = p_organization_id;

  v_snapshot := coalesce(v_recommendation.context_snapshot, '{}'::jsonb);
  v_signal := nullif(pg_catalog.btrim(v_snapshot ->> 'learningSignal'), '');

  if v_signal is not null and p_outcome in ('VERIFIED', 'FAILED') then
    if pg_catalog.jsonb_typeof(v_snapshot -> 'targetResourceIds') = 'array' then
      v_resource_refs := v_snapshot -> 'targetResourceIds';
    end if;
    if pg_catalog.jsonb_typeof(v_snapshot -> 'evidenceUsed') = 'array' then
      v_evidence_refs := v_snapshot -> 'evidenceUsed';
    end if;

    if p_verification_id is not null then
      v_evidence_refs := v_evidence_refs || pg_catalog.jsonb_build_array(p_verification_id::text);
    end if;
    if v_verification.observation_id is not null then
      v_evidence_refs := v_evidence_refs || pg_catalog.jsonb_build_array(v_verification.observation_id::text);
    end if;
    if v_verification.event_id is not null then
      v_evidence_refs := v_evidence_refs || pg_catalog.jsonb_build_array(v_verification.event_id::text);
    end if;

    select coalesce(pg_catalog.jsonb_agg(distinct refs.value), '[]'::jsonb)
    into v_evidence_refs
    from pg_catalog.jsonb_array_elements(v_evidence_refs) as refs(value);

    for v_resource_id in
      select value::uuid
      from pg_catalog.jsonb_array_elements_text(v_resource_refs)
    loop
      if not exists (select 1 from public.customers c where c.id = v_resource_id and c.organization_id = p_organization_id)
         and not exists (select 1 from public.sites s where s.id = v_resource_id and s.organization_id = p_organization_id)
         and not exists (select 1 from public.assets a where a.id = v_resource_id and a.organization_id = p_organization_id) then
        raise exception 'ELLIE_LEARNING_RESOURCE_SCOPE_INVALID';
      end if;
    end loop;

    select coalesce(pg_catalog.string_agg(value, ':' order by value), '')
    into v_resource_scope
    from pg_catalog.jsonb_array_elements_text(v_resource_refs) as refs(value);

    v_scope_key := 'recommendation-outcome:' ||
      coalesce(v_recommendation.situation_id::text, 'organization') ||
      case when v_resource_scope = '' then '' else ':' || v_resource_scope end;

    if p_outcome = 'VERIFIED' then
      v_confidence := least(greatest(coalesce(v_recommendation.confidence, 0.5), 0), 1);

      insert into public.intelligence_memories as current_memory (
        organization_id, memory_type, knowledge_type, scope_key, statement,
        evidence_refs, resource_refs, confidence, evidence_strength,
        occurrence_count, contradiction_count, status, valid_from, valid_until
      ) values (
        p_organization_id, 'OUTCOME_PATTERN', 'OUTCOME', v_scope_key, v_signal,
        v_evidence_refs, v_resource_refs, v_confidence, 0.9,
        1, 0, 'ACTIVE', pg_catalog.now(), pg_catalog.now() + interval '180 days'
      )
      on conflict (organization_id, scope_key, statement)
      do update set
        confidence = least(greatest(
          (current_memory.confidence * current_memory.occurrence_count + excluded.confidence)
          / (current_memory.occurrence_count + 1), 0), 1),
        evidence_strength = least(greatest(
          (current_memory.evidence_strength * current_memory.occurrence_count + excluded.evidence_strength)
          / (current_memory.occurrence_count + 1), 0), 1),
        occurrence_count = current_memory.occurrence_count + 1,
        evidence_refs = (
          select coalesce(pg_catalog.jsonb_agg(distinct refs.value), '[]'::jsonb)
          from pg_catalog.jsonb_array_elements(current_memory.evidence_refs || excluded.evidence_refs) as refs(value)
        ),
        resource_refs = (
          select coalesce(pg_catalog.jsonb_agg(distinct refs.value), '[]'::jsonb)
          from pg_catalog.jsonb_array_elements(current_memory.resource_refs || excluded.resource_refs) as refs(value)
        ),
        last_confirmed_at = pg_catalog.now(),
        valid_until = pg_catalog.now() + interval '180 days'
      where current_memory.status = 'ACTIVE'
      returning id into v_memory_id;
    else
      update public.intelligence_memories m
      set contradiction_count = m.contradiction_count + 1,
          confidence = greatest(
            0,
            m.confidence * case
              when m.contradiction_count + 1 >= greatest(1, m.occurrence_count) then 0.65
              else 0.85
            end
          ),
          last_counter_evidence_at = pg_catalog.now(),
          evidence_refs = (
            select coalesce(pg_catalog.jsonb_agg(distinct refs.value), '[]'::jsonb)
            from pg_catalog.jsonb_array_elements(m.evidence_refs || v_evidence_refs) as refs(value)
          ),
          status = case
            when m.confidence * case
              when m.contradiction_count + 1 >= greatest(1, m.occurrence_count) then 0.65
              else 0.85
            end < 0.2 then 'RETIRED'
            else m.status
          end
      where m.organization_id = p_organization_id
        and m.scope_key = v_scope_key
        and m.statement = v_signal
      returning m.id into v_memory_id;
    end if;
  end if;

  insert into public.audit_records (
    organization_id, actor_id, action, resource_type, resource_id,
    outcome, reason, correlation_id, metadata
  ) values (
    p_organization_id,
    p_actor_id,
    'ELLIE_FEEDBACK_RECORDED',
    'RECOMMENDATION',
    p_recommendation_id,
    p_outcome,
    'Feedback validated against canonical recommendation and verification records.',
    p_correlation_id,
    pg_catalog.jsonb_build_object(
      'learningEventId', v_event_id,
      'verificationId', p_verification_id,
      'memoryId', v_memory_id
    )
  );

  return query select v_event_id, false, v_memory_id;
end;
$function$;

revoke execute on function public.record_ellie_feedback(uuid, uuid, uuid, uuid, text, jsonb, text)
from public, anon, authenticated;
grant execute on function public.record_ellie_feedback(uuid, uuid, uuid, uuid, text, jsonb, text)
to service_role;
