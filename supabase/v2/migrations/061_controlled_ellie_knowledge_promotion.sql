-- Enerlectra — Migration 061: controlled Ellie knowledge promotion.
-- Pattern promotion is a knowledge-management operation, not general organization setup.

insert into public.permissions (key, description)
values ('knowledge.manage', 'Review and promote evidence-backed organizational knowledge.')
on conflict (key) do nothing;

-- Only OWNER receives this authority by default. Additional roles require an
-- explicit, reviewed grant through the canonical membership-role permission model.
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on p.key = 'knowledge.manage'
where r.key = 'OWNER'
on conflict do nothing;

create or replace function public.promote_ellie_memory_to_pattern(
  p_organization_id uuid,
  p_actor_id uuid,
  p_memory_id uuid,
  p_correlation_id text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_memory record;
  v_verified_verification_count integer;
begin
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
      and p.key = 'knowledge.manage'
  ) then
    raise exception 'ELLIE_KNOWLEDGE_MANAGE_PERMISSION_REQUIRED';
  end if;

  select
    id, knowledge_type, memory_type, status, occurrence_count,
    contradiction_count, evidence_strength, evidence_refs
  into v_memory
  from public.intelligence_memories
  where id = p_memory_id
    and organization_id = p_organization_id
  for update;

  if not found then raise exception 'ELLIE_MEMORY_NOT_FOUND'; end if;
  if v_memory.status <> 'ACTIVE' then raise exception 'ELLIE_MEMORY_NOT_ACTIVE'; end if;
  if v_memory.knowledge_type <> 'OUTCOME' then raise exception 'ELLIE_MEMORY_ALREADY_CLASSIFIED'; end if;
  if v_memory.occurrence_count < 3 then raise exception 'ELLIE_PATTERN_EVIDENCE_INSUFFICIENT'; end if;
  if v_memory.contradiction_count > 0 then raise exception 'ELLIE_PATTERN_CONTRADICTED'; end if;
  if v_memory.evidence_strength < 0.8 then raise exception 'ELLIE_PATTERN_EVIDENCE_WEAK'; end if;
  if pg_catalog.jsonb_typeof(v_memory.evidence_refs) <> 'array' then
    raise exception 'ELLIE_PATTERN_PROVENANCE_INSUFFICIENT';
  end if;
  if pg_catalog.jsonb_array_length(v_memory.evidence_refs) < 3 then
    raise exception 'ELLIE_PATTERN_PROVENANCE_INSUFFICIENT';
  end if;

  -- Promotion requires three distinct verified operational records, not merely
  -- three references (for example, one verification plus its observation/event).
  select pg_catalog.count(distinct v.id)::integer
  into v_verified_verification_count
  from public.verifications v
  where v.organization_id = p_organization_id
    and v.status = 'VERIFIED'
    and exists (
      select 1
      from pg_catalog.jsonb_array_elements_text(v_memory.evidence_refs) as refs(value)
      where refs.value = v.id::text
    );

  if v_verified_verification_count < 3 then
    raise exception 'ELLIE_PATTERN_VERIFIED_OUTCOMES_INSUFFICIENT';
  end if;

  update public.intelligence_memories
  set knowledge_type = 'PATTERN',
      memory_type = 'OPERATIONAL_PATTERN',
      source = 'CONTROLLED_PROMOTION',
      last_confirmed_at = pg_catalog.now()
  where id = p_memory_id
    and organization_id = p_organization_id;

  insert into public.audit_records (
    organization_id, actor_id, action, resource_type, resource_id,
    outcome, reason, correlation_id, metadata
  ) values (
    p_organization_id,
    p_actor_id,
    'ELLIE_MEMORY_PROMOTED_TO_PATTERN',
    'ELLIE_MEMORY',
    p_memory_id,
    'SUCCESS',
    'Evidence threshold satisfied and promotion authority verified.',
    p_correlation_id,
    pg_catalog.jsonb_build_object(
      'previousKnowledgeType', v_memory.knowledge_type,
      'newKnowledgeType', 'PATTERN',
      'occurrenceCount', v_memory.occurrence_count,
      'contradictionCount', v_memory.contradiction_count,
      'evidenceStrength', v_memory.evidence_strength,
      'evidenceReferenceCount', pg_catalog.jsonb_array_length(v_memory.evidence_refs),
      'verifiedVerificationCount', v_verified_verification_count
    )
  );
end;
$function$;

revoke execute on function public.promote_ellie_memory_to_pattern(uuid, uuid, uuid, text)
from public, anon, authenticated;
grant execute on function public.promote_ellie_memory_to_pattern(uuid, uuid, uuid, text)
to service_role;
