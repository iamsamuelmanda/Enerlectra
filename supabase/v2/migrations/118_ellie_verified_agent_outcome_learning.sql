-- 118: feed independently verified agent execution outcomes into Ellie learning.
-- A provider success receipt alone is never learning evidence. The receipt must be
-- linked to a separate, same-tenant VERIFIED record carrying canonical observation
-- or event evidence. Only the verifier's recorded outcome summary becomes a claim.

create or replace function public.learn_from_verified_agent_execution_receipt()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_receipt public.agent_execution_receipts%rowtype;
  v_verification public.verifications%rowtype;
  v_action public.actions%rowtype;
  v_summary text;
  v_statement text;
  v_scope_key text;
  v_evidence_refs jsonb;
  v_learning_event_id uuid;
  v_memory_id uuid;
  v_now timestamptz := pg_catalog.now();
begin
  select * into v_receipt
  from public.agent_execution_receipts
  where id = new.receipt_id
    and organization_id = new.organization_id;

  if not found or v_receipt.receipt_type <> 'SYSTEM_ACTION_SUCCEEDED' then
    return new;
  end if;

  select * into v_verification
  from public.verifications
  where id = new.verification_id
    and organization_id = new.organization_id;

  if not found
     or v_verification.status <> 'VERIFIED'
     or v_verification.action_id is distinct from v_receipt.action_id
     or v_verification.verified_by_actor_id is null
     or (v_verification.observation_id is null and v_verification.event_id is null) then
    return new;
  end if;

  select * into v_action
  from public.actions
  where id = v_receipt.action_id
    and organization_id = new.organization_id;

  if not found or v_action.status <> 'SUCCEEDED' then
    return new;
  end if;

  -- Use only the independent verifier's recorded summary. Do not turn an
  -- adapter/provider success message or an LLM-generated rationale into fact.
  v_summary := nullif(pg_catalog.btrim(v_verification.result ->> 'summary'), '');
  if v_summary is null then
    return new;
  end if;

  if v_verification.observation_id is not null and not exists (
    select 1 from public.observations o
    where o.id = v_verification.observation_id
      and o.organization_id = new.organization_id
  ) then
    return new;
  end if;
  if v_verification.event_id is not null and not exists (
    select 1 from public.events e
    where e.id = v_verification.event_id
      and e.organization_id = new.organization_id
  ) then
    return new;
  end if;

  v_statement := pg_catalog.left(
    'Verified outcome for ' || coalesce(v_action.action_type, 'operational action') || ': ' || v_summary,
    2000
  );
  v_scope_key := 'verified-agent-action:' || v_action.id::text;
  v_evidence_refs := pg_catalog.jsonb_build_array(
    v_receipt.id::text,
    v_receipt.action_attempt_id::text,
    v_verification.id::text
  );
  if v_verification.observation_id is not null then
    v_evidence_refs := v_evidence_refs || pg_catalog.jsonb_build_array(v_verification.observation_id::text);
  end if;
  if v_verification.event_id is not null then
    v_evidence_refs := v_evidence_refs || pg_catalog.jsonb_build_array(v_verification.event_id::text);
  end if;

  -- The learning event is idempotent per immutable receipt/verification pair.
  insert into public.intelligence_learning_events (
    organization_id, actor_id, recommendation_id, verification_id,
    outcome, details, idempotency_key
  ) values (
    new.organization_id,
    v_verification.verified_by_actor_id,
    null,
    v_verification.id,
    'VERIFIED',
    pg_catalog.jsonb_build_object(
      'source', 'INDEPENDENT_AGENT_RECEIPT_VERIFICATION',
      'receiptId', v_receipt.id,
      'actionId', v_action.id,
      'actionAttemptId', v_receipt.action_attempt_id,
      'evidenceRefs', v_evidence_refs
    ),
    'agent-receipt:' || v_receipt.id::text || ':' || v_verification.id::text
  )
  on conflict (organization_id, idempotency_key)
    where idempotency_key is not null
  do nothing
  returning id into v_learning_event_id;

  if v_learning_event_id is null then
    return new;
  end if;

  insert into public.intelligence_memories as current_memory (
    organization_id, memory_type, knowledge_type, scope_key, statement,
    evidence_refs, resource_refs, confidence, evidence_strength,
    occurrence_count, contradiction_count, status, source,
    first_observed_at, last_confirmed_at, valid_from, valid_until
  ) values (
    new.organization_id,
    'OUTCOME_PATTERN',
    'OUTCOME',
    v_scope_key,
    v_statement,
    v_evidence_refs,
    '[]'::jsonb,
    0.85,
    0.9,
    1,
    0,
    'ACTIVE',
    'INDEPENDENT_AGENT_RECEIPT_VERIFICATION',
    v_now,
    v_now,
    v_now,
    v_now + interval '180 days'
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
    last_confirmed_at = v_now,
    valid_until = v_now + interval '180 days'
  where current_memory.status = 'ACTIVE'
  returning id into v_memory_id;

  if v_memory_id is not null then
    insert into public.audit_records (
      organization_id, actor_id, action, resource_type, resource_id,
      outcome, reason, metadata
    ) values (
      new.organization_id,
      v_verification.verified_by_actor_id,
      'ELLIE_VERIFIED_AGENT_OUTCOME_LEARNED',
      'ELLIE_MEMORY',
      v_memory_id,
      'SUCCESS',
      'An independently verified agent execution outcome was recorded as instance-level organisational knowledge.',
      pg_catalog.jsonb_build_object(
        'learningEventId', v_learning_event_id,
        'receiptId', v_receipt.id,
        'verificationId', v_verification.id,
        'actionId', v_action.id,
        'knowledgeType', 'OUTCOME'
      )
    );
  end if;

  return new;
end;
$function$;

drop trigger if exists agent_receipt_verification_ellie_learning
  on public.agent_execution_receipt_verifications;
create trigger agent_receipt_verification_ellie_learning
after insert on public.agent_execution_receipt_verifications
for each row execute function public.learn_from_verified_agent_execution_receipt();

revoke all on function public.learn_from_verified_agent_execution_receipt()
  from public, anon, authenticated;
grant execute on function public.learn_from_verified_agent_execution_receipt()
  to service_role;

comment on function public.learn_from_verified_agent_execution_receipt() is
  'Creates an idempotent, evidence-linked OUTCOME memory only after a successful agent receipt is independently verified with canonical tenant evidence. It never promotes an outcome to a pattern.';
