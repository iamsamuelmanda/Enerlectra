-- 148: bind every executable follow-up Action to the shared capability invocation contract.
-- The existing Action integrity/history triggers are suspended only for this
-- metadata-only backfill. No business-state transition or history event is emitted.
alter table public.actions disable trigger actions_enforce_integrity;
alter table public.actions disable trigger actions_record_history;

update public.actions
set metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object(
  'capabilityInvocation',jsonb_build_object(
    'capabilityKey','enerlectra.work',
    'operationKey','create_follow_up',
    'contractVersion',1
  )
)
where action_type='CREATE_FOLLOW_UP_WORK_ITEM'
  and (
    metadata->'capabilityInvocation'->>'capabilityKey' is distinct from 'enerlectra.work'
    or metadata->'capabilityInvocation'->>'operationKey' is distinct from 'create_follow_up'
    or metadata->'capabilityInvocation'->>'contractVersion' is distinct from '1'
  );

alter table public.actions enable trigger actions_record_history;
alter table public.actions enable trigger actions_enforce_integrity;

alter table public.actions
  drop constraint if exists actions_registered_capability_binding_ck;
alter table public.actions
  add constraint actions_registered_capability_binding_ck
  check (
    action_type<>'CREATE_FOLLOW_UP_WORK_ITEM'
    or (
      metadata->'capabilityInvocation'->>'capabilityKey'='enerlectra.work'
      and metadata->'capabilityInvocation'->>'operationKey'='create_follow_up'
      and metadata->'capabilityInvocation'->>'contractVersion'='1'
    )
  );

do $migration$
declare
  definition text;
  marker text := '''proposalSource'',''ELLIE_EVIDENCE_BACKED_OPERATIONAL_PLAN'',';
  replacement text := '''capabilityInvocation'',pg_catalog.jsonb_build_object(''capabilityKey'',''enerlectra.work'',''operationKey'',''create_follow_up'',''contractVersion'',1),''proposalSource'',''ELLIE_EVIDENCE_BACKED_OPERATIONAL_PLAN'',';
begin
  select pg_get_functiondef(
    'public.create_ellie_operational_action_proposal(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,jsonb)'::regprocedure
  ) into definition;
  if position(marker in definition)=0 then
    if position('capabilityInvocation' in definition)>0 then return; end if;
    raise exception 'ELLIE_PROPOSAL_CAPABILITY_BINDING_PATCH_POINT_MISSING';
  end if;
  definition:=replace(definition,marker,replacement);
  execute definition;
end;
$migration$;
