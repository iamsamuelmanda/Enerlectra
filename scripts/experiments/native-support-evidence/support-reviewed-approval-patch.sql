-- Isolated candidate patch. Never run against live or a non-matching approval body.
-- Reuse the existing approval transaction instead of creating a second approval API.
begin;
set local lock_timeout='1s';
set local statement_timeout='10s';
do $patch$
declare
  v_oid oid:=to_regprocedure('public.decide_agent_approval_with_target(uuid,uuid,text,text,jsonb)');
  v_definition text;
  v_original text;
  v_mark text:=$anchor$    update public.actions set status='AUTHORIZED',authorized_by_actor_id=v_actor,authorized_at=v_now$anchor$;
  v_snapshot text:=$anchor$output=coalesce(output,'{}'::jsonb)||jsonb_build_object('approval_decision','APPROVED','decision_actor_id',v_actor),$anchor$;
begin
  if (select md5(prosrc) from pg_proc where oid=v_oid) is distinct from '4738b0063693d821a7f19feb89cbbd0c' then
    raise exception 'NATIVE_SUPPORT_APPROVAL_BASELINE_CHANGED';
  end if;
  v_original:=pg_get_functiondef(v_oid);
  if cardinality(string_to_array(v_original,v_mark))<>2
    or cardinality(string_to_array(v_original,v_snapshot))<>2 then
    raise exception 'NATIVE_SUPPORT_APPROVAL_ANCHOR_CHANGED';
  end if;
  v_definition:=replace(v_original,v_mark,$insert$
    if v_action.action_type='ATTACH_SUPPORT_EVIDENCE' or
       v_action.metadata->'capabilityInvocation'->>'capabilityKey'='enerlectra.support' then
      if v_action.action_type is distinct from 'ATTACH_SUPPORT_EVIDENCE'
        or v_action.consequence_class is distinct from 'OPERATIONAL'
        or v_action.scope_type is distinct from 'ORGANIZATION'
        or v_action.work_item_id is not null or v_approval.agent_step_id is null
        or v_action.metadata->'capabilityInvocation' is distinct from
         '{"capabilityKey":"enerlectra.support","operationKey":"attach_evidence","contractVersion":1}'::jsonb
      then raise exception 'AGENT_APPROVAL_ACTION_CONTRACT_INVALID'; end if;
      perform private.assert_native_customer_actor(p_organization_id,v_actor,
        array['action.authorize','customer.read','communication.read']);
      if p_expected_action_target is null or jsonb_typeof(p_expected_action_target) is distinct from 'object'
        then raise exception 'AGENT_APPROVAL_TARGET_REVIEW_REQUIRED'; end if;
      if p_expected_action_target is distinct from v_action.target
        then raise exception 'AGENT_APPROVAL_TARGET_CHANGED'; end if;
      perform 1 from public.organization_capabilities where organization_id=p_organization_id
        and capability_key='CUSTOMER_SUPPORT' and status='ENABLED' for share;
      if not found then raise exception 'AGENT_APPROVAL_CAPABILITY_NOT_ENABLED'; end if;
    end if;
$insert$||v_mark);
  v_definition:=replace(v_definition,v_snapshot,$insert$output=coalesce(output,'{}'::jsonb)
          ||jsonb_build_object('approval_decision','APPROVED','decision_actor_id',v_actor)
          ||case when v_action.action_type='ATTACH_SUPPORT_EVIDENCE'
            then jsonb_build_object('reviewedNativeTarget',v_action.target) else '{}'::jsonb end,$insert$);
  execute v_definition;
end;
$patch$;
commit;
