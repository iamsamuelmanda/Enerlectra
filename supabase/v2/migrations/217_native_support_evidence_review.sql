-- 217: Durable, tenant-opt-in Support evidence admission, review and attachment.
-- Prerequisite: reviewed native action and approval schema (204–216 release).
-- Install only: this does not opt in any organization, seed test data, authorize
-- any action, call a provider, or alter migration bookkeeping. Keep runtime
-- feature flags and per-organization policy disabled until acceptance.
-- The canonical 203 action guard and 208 reviewed approval are fingerprint-checked below.
-- The two accepted 203 fingerprints differ only by four explanatory comment lines.
-- Installed test patches and every other guard definition are rejected.
-- If either changed, this entire migration must roll back for human review.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $baseline$
begin
 if to_regclass('private.native_support_fixture_marker') is not null then
  raise exception 'NATIVE_SUPPORT_TEMPORARY_FIXTURE_PRESENT';
 end if;
 if to_regprocedure('private.require_ellie_operational_principal(uuid)') is null
   or to_regprocedure('public.decide_agent_approval_with_target(uuid,uuid,text,text,jsonb)') is null then
  raise exception 'NATIVE_SUPPORT_REQUIRED_APPROVAL_FOUNDATION_MISSING';
 end if;
end;
$baseline$;


create table private.support_case_evidence_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  case_id uuid not null,
  customer_id_at_attachment uuid not null,
  source_kind text not null check (source_kind ~ '^[a-z][a-z0-9._-]{0,63}$'),
  source_record_id uuid not null,
  attached_by_actor_id uuid not null,
  attached_at timestamptz not null default now(),
  unique (organization_id, case_id, source_kind, source_record_id),
  foreign key (organization_id, case_id)
    references public.customer_support_cases(organization_id, id) on delete cascade
);
alter table private.support_case_evidence_links enable row level security;
revoke all on private.support_case_evidence_links from public, anon, authenticated, service_role;

-- A source kind has an explicit server-owned resolver. No user-supplied table,
-- permission or SQL can enter here. New source kinds extend this resolver,
-- not the Support case operation. Gmail and WhatsApp already share one kind.
create function private.lock_support_evidence_source(
  p_organization uuid, p_kind text, p_source uuid
) returns table (customer_id uuid, required_permission text)
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  if p_kind is distinct from 'communication.message' then
    return;
  end if;
  return query
    select ct.customer_id, 'communication.read'::text
    from public.communication_messages msg
    join public.communication_contacts ct
      on ct.organization_id = msg.organization_id and ct.id = msg.contact_id
     and ct.connection_id = msg.connection_id and ct.channel = msg.channel
    join public.integration_connections cn
      on cn.organization_id = msg.organization_id and cn.id = msg.connection_id
    where msg.organization_id = p_organization and msg.id = p_source
      and ct.verification_status = 'VERIFIED' and ct.customer_id is not null
      and cn.status = 'ACTIVE' and cn.access_scopes -> 'read' = 'true'::jsonb
      and (cn.provider_key not in ('GOOGLE_WORKSPACE','WHATSAPP_BUSINESS')
        or nullif(pg_catalog.btrim(cn.credential_ciphertext), '') is not null)
    for share of msg, ct, cn;
end;
$function$;
revoke all on function private.lock_support_evidence_source(uuid,text,uuid)
  from public, anon, authenticated, service_role;

-- One private domain write for staff and authorised Ellie. Callers supply actors
-- only after validating their own authority boundary.
create function private.commit_support_case_evidence(
  p_organization uuid, p_case uuid, p_expected_customer uuid, p_kind text, p_source uuid,
  p_authority_actor uuid, p_effect_actor uuid, p_not_after timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_membership uuid;
  v_case public.customer_support_cases%rowtype;
  v_customer uuid;
  v_source_permission text;
  v_grant text;
  v_grants text[] := array[]::text[];
  v_link uuid;
  v_duplicate boolean := false;
begin
  if p_authority_actor is null or p_effect_actor is null then
    raise exception using message='SUPPORT_EVIDENCE_FORBIDDEN', errcode='42501';
  end if;
  select m.id into v_membership
  from public.memberships m
  join public.actors a on a.id=m.actor_id
  join public.organizations o on o.id=m.organization_id
  where m.organization_id=p_organization and a.id=p_authority_actor
    and a.status='ACTIVE' and m.status='ACTIVE' and o.status='ACTIVE'
  for share of m,a,o;
  if v_membership is null then
    raise exception using message='SUPPORT_EVIDENCE_FORBIDDEN', errcode='42501';
  end if;

  -- Take locks on the grants actually used so a concurrent grant removal and
  -- attachment have a consistent order. A permission outage is not consent.
  for v_grant in
    select p.key from public.membership_roles mr
    join public.role_permissions rp on rp.role_id=mr.role_id
    join public.permissions p on p.id=rp.permission_id
    where mr.membership_id=v_membership
    order by mr.role_id,rp.permission_id
    for share of mr,rp,p
  loop
    v_grants := array_append(v_grants,v_grant);
  end loop;
  if not (v_grants @> array['customer.read','customer.write']::text[]) then
    raise exception using message='SUPPORT_EVIDENCE_FORBIDDEN', errcode='42501';
  end if;
  perform 1 from public.organization_capabilities
    where organization_id=p_organization and capability_key='CUSTOMER_SUPPORT' and status='ENABLED' for share;
  if not found then raise exception 'SUPPORT_EVIDENCE_FORBIDDEN' using errcode='42501'; end if;

  select * into v_case from public.customer_support_cases
    where organization_id=p_organization and id=p_case for share;
  if not found or p_expected_customer is null or v_case.customer_id is distinct from p_expected_customer then
    raise exception 'SUPPORT_CASE_UNAVAILABLE';
  end if;
  -- Unknown source and unavailable permissions reveal no record data.
  select x.customer_id,x.required_permission into v_customer,v_source_permission
    from private.lock_support_evidence_source(p_organization,p_kind,p_source) x;
  if v_customer is null or v_source_permission is null or not (v_source_permission=any(v_grants)) then
    raise exception 'EVIDENCE_SOURCE_UNAVAILABLE';
  end if;
  if v_customer is distinct from v_case.customer_id then raise exception 'SUPPORT_CASE_CUSTOMER_MISMATCH'; end if;

  if p_not_after is not null and p_not_after<=pg_catalog.clock_timestamp() then
    raise exception 'SUPPORT_EVIDENCE_AUTHORITY_EXPIRED' using errcode='42501';
  end if;
  select id into v_link from private.support_case_evidence_links
    where organization_id=p_organization and case_id=p_case
      and source_kind=p_kind and source_record_id=p_source
      and customer_id_at_attachment=v_customer;
  if v_link is not null then v_duplicate := true;
  elsif v_case.status in ('RESOLVED','CLOSED') then raise exception 'SUPPORT_CASE_NOT_OPEN';
  else
    insert into private.support_case_evidence_links
      (organization_id,case_id,customer_id_at_attachment,source_kind,source_record_id,attached_by_actor_id)
      values (p_organization,p_case,v_customer,p_kind,p_source,p_effect_actor)
      on conflict (organization_id,case_id,source_kind,source_record_id) do nothing
      returning id into v_link;
    if v_link is null then
      select id into v_link from private.support_case_evidence_links
      where organization_id=p_organization and case_id=p_case and source_kind=p_kind
        and source_record_id=p_source and customer_id_at_attachment=v_customer;
      if not found then raise exception 'SUPPORT_EVIDENCE_BINDING_CHANGED'; end if;
      v_duplicate := true;
    end if;
  end if;
  return jsonb_build_object('caseId',p_case,'evidenceLinkId',v_link,'duplicate',v_duplicate);
end;
$function$;
revoke all on function private.commit_support_case_evidence(uuid,uuid,uuid,text,uuid,uuid,uuid,timestamptz)
  from public, anon, authenticated, service_role;

-- Original narrow staff helper; do not grant to app roles. Its caller supplies
-- no actor, and native access is rechecked by the common commit transaction.
create function private.attach_support_case_evidence(
  p_organization uuid, p_case uuid, p_expected_customer uuid, p_kind text, p_source uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_staff uuid;
begin
  if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated' then
    raise exception 'SUPPORT_EVIDENCE_FORBIDDEN' using errcode='42501';
  end if;
  select id into v_staff from public.actors where auth_user_id=auth.uid() and status='ACTIVE';
  return private.commit_support_case_evidence(p_organization,p_case,p_expected_customer,p_kind,p_source,v_staff,v_staff,null);
end;
$function$;
revoke all on function private.attach_support_case_evidence(uuid,uuid,uuid,text,uuid)
  from public, anon, authenticated, service_role;

-- App roles still have no access to the private writer or link table.
create function public.attach_native_support_evidence(
  p_organization uuid, p_case uuid, p_expected_customer uuid, p_kind text, p_source uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated' then
    raise exception 'SUPPORT_EVIDENCE_FORBIDDEN' using errcode='42501';
  end if;
  -- The API flag alone is not authority. Require an explicit tenant opt-in so
  -- this RPC fails closed even if someone calls it without the API.
  perform 1 from public.organization_policies
    where organization_id=p_organization and policy_key='support_evidence_attachment_enabled'
      and status='ACTIVE' and effective_from<=now() and (effective_to is null or effective_to>now())
      and value='true'::jsonb for share;
  if not found then raise exception 'SUPPORT_EVIDENCE_FORBIDDEN' using errcode='42501'; end if;
  return private.attach_support_case_evidence(p_organization,p_case,p_expected_customer,p_kind,p_source);
end;
$$;
revoke all on function public.attach_native_support_evidence(uuid,uuid,uuid,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.attach_native_support_evidence(uuid,uuid,uuid,text,uuid) to authenticated;

-- A single-use private row attests that the native admission transaction already
-- validated the leased run, canonical source, native target and current grants.
create table private.native_support_proposal_fences (
 action_id uuid primary key,
 organization_id uuid not null,
 principal_actor_id uuid not null,
 scope_key text not null,
 request_key text not null,
 target jsonb not null,
 metadata jsonb not null
);
alter table private.native_support_proposal_fences enable row level security;
revoke all on private.native_support_proposal_fences from public,anon,authenticated,service_role;

do $patch$
declare
 v_oid oid:=to_regprocedure('private.enforce_action_integrity()');
 v_original text;
 v_anchor text:=$match$    v_has_create := private.has_org_permission(new.organization_id, 'action.create');
    if not v_has_create then raise exception 'ACTION_CREATE_PERMISSION_REQUIRED'; end if;
    if not private.is_active_member(new.organization_id) then raise exception 'ACTIVE_ORG_MEMBERSHIP_REQUIRED'; end if;$match$;
begin
 -- Checked independently: the second fingerprint is the same executable SQL
 -- on Peekaboo, with four comments omitted. Accept only these exact bytes.
 if coalesce((select md5(prosrc) from pg_proc where oid=v_oid),'') not in
  ('7ae9aa0d185cabb0d553a1ea9dbf8fba','3f48ee93a512982c89eb1a0f25b14f99')
 then raise exception 'NATIVE_SUPPORT_ACTION_GUARD_BASELINE_CHANGED'; end if;
 v_original:=pg_get_functiondef(v_oid);
 -- The first occurrence is the INSERT membership check. Every other
 -- occurrence, including the existing approval decision, stays unchanged.
 if strpos(v_original,v_anchor)=0 or strpos(v_original,v_anchor)>strpos(v_original,'if tg_op = ''UPDATE''') then
  raise exception 'NATIVE_SUPPORT_ACTION_GUARD_ANCHOR_CHANGED';
 end if;
 execute overlay(v_original placing $insert$
    if new.action_type='ATTACH_SUPPORT_EVIDENCE' then
      if not v_is_system or new.work_item_id is not null or new.scope_type is distinct from 'ORGANIZATION'
        or new.consequence_class is distinct from 'OPERATIONAL'
        or v_actor_id is distinct from private.require_ellie_operational_principal(new.organization_id)
      then raise exception 'NATIVE_SUPPORT_PROPOSAL_NOT_ADMITTED' using errcode='42501'; end if;
      delete from private.native_support_proposal_fences f
       where f.action_id=new.id and f.organization_id=new.organization_id and f.principal_actor_id=v_actor_id
        and f.scope_key=new.scope_key and f.request_key=new.idempotency_key
        and f.target=new.target and f.metadata=new.metadata;
      if not found then raise exception 'NATIVE_SUPPORT_PROPOSAL_NOT_ADMITTED' using errcode='42501'; end if;
    else
      v_has_create := private.has_org_permission(new.organization_id, 'action.create');
      if not v_has_create then raise exception 'ACTION_CREATE_PERMISSION_REQUIRED'; end if;
      if not private.is_active_member(new.organization_id) then raise exception 'ACTIVE_ORG_MEMBERSHIP_REQUIRED'; end if;
    end if;$insert$ from strpos(v_original,v_anchor) for length(v_anchor));
end;
$patch$;

-- Reuse the existing approval transaction instead of creating a second approval API.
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

create function public.admit_ellie_native_support_evidence(
 p_org uuid,p_run uuid,p_plan_step uuid,p_run_lease uuid,p_step_lease uuid,
 p_event uuid,p_target jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 r public.agent_runs%rowtype;
 p public.agent_steps%rowtype;
 x public.agent_steps%rowtype;
 a public.actions%rowtype;
 v_system uuid; v_case uuid; v_customer uuid; v_source uuid; v_event_id uuid;
 v_kind text; v_expected jsonb; v_case_customer uuid;
 v_canonical_customer uuid; v_source_permission text; v_key text; v_action_id uuid; v_metadata jsonb;
 v_saved_actor text:=pg_catalog.current_setting('app.actor_id',true);
begin
 if auth.jwt()->>'role' is distinct from 'service_role' then
  raise exception 'NATIVE_ADMISSION_WORKER_REQUIRED' using errcode='42501';
 end if;
 select * into r from public.agent_runs where organization_id=p_org and id=p_run for update;
 if not found or r.status<>'RUNNING' or p_run_lease is null or r.lease_token is distinct from p_run_lease
  or r.lease_expires_at is null or r.lease_expires_at<=pg_catalog.clock_timestamp()
  or r.cancellation_requested_at is not null or r.requested_by_actor_id is null then
  raise exception 'NATIVE_ADMISSION_RUN_INVALID';
 end if;
 select * into p from public.agent_steps where organization_id=p_org and agent_run_id=p_run and id=p_plan_step for update;
 if not found or p.step_type<>'PLAN_NATIVE_OPERATION' or p.status<>'RUNNING' or p_step_lease is null
  or p.lease_token is distinct from p_step_lease or p.lease_expires_at is null or p.lease_expires_at<=pg_catalog.clock_timestamp() then
  raise exception 'NATIVE_ADMISSION_STEP_INVALID';
 end if;
 if pg_catalog.jsonb_typeof(p_target) is distinct from 'object' then raise exception 'NATIVE_ADMISSION_TARGET_INVALID'; end if;
 v_case:=(p_target->>'caseId')::uuid;
 v_customer:=(p_target->>'expectedCustomerId')::uuid;
 v_source:=(p_target->'evidence'->>'id')::uuid;
 v_kind:=p_target->'evidence'->>'kind';
 v_expected:=pg_catalog.jsonb_build_object('schemaVersion',1,'capabilityKey','CUSTOMER_SUPPORT',
  'operationKey','attach_evidence','caseId',v_case,'expectedCustomerId',v_customer,
  'evidence',pg_catalog.jsonb_build_object('kind',v_kind,'id',v_source));
 if v_case is null or v_customer is null or v_source is null or v_kind is distinct from 'communication.message'
  or p_target is distinct from v_expected or p.input->'nativeOperation' is distinct from
   pg_catalog.jsonb_build_object('schemaVersion',1,'capabilityKey','CUSTOMER_SUPPORT','operationKey','attach_evidence','targetId',v_case)
  or r.input->>'source' is distinct from 'connected_provider_activity'
  or r.input->>'nativeOperationKey' is distinct from 'CUSTOMER_SUPPORT/attach_evidence'
  or r.input->>'eventId' is distinct from p_event::text then
  raise exception 'NATIVE_ADMISSION_TARGET_INVALID';
 end if;
 select e.id into v_event_id
 from public.events e
 join public.observations o on o.organization_id=e.organization_id and o.id=e.source_observation_id
 join public.connected_activity_occurrences c on c.organization_id=e.organization_id
   and c.id::text=e.provenance->>'source_record_id'
 join public.communication_messages m on m.organization_id=c.organization_id and m.id=c.source_record_id
   and m.connection_id=c.connection_id
 where e.organization_id=p_org and e.id=p_event
   and o.id::text=r.input->>'observationId' and c.id::text=r.input->>'sourceRecordId'
   and c.connection_id::text=r.input->>'connectionId' and c.connector_key=r.input->>'connectorKey'
   and c.provider_key=r.input->>'providerKey'
   and e.provenance->>'kind'='connected_provider_activity' and o.provenance->>'source_record_id'=c.id::text
   and c.source_table='communication_messages' and m.id=v_source and m.direction='INBOUND'
 for share of e,o,c,m;
 if v_event_id is null then raise exception 'NATIVE_ADMISSION_EVENT_PROVENANCE_INVALID'; end if;
 perform private.assert_native_customer_actor(p_org,r.requested_by_actor_id,
  array['action.create','customer.read','customer.write','communication.read']);
 perform 1 from public.organization_capabilities
  where organization_id=p_org and capability_key='CUSTOMER_SUPPORT' and status='ENABLED' for share;
 if not found then raise exception 'SUPPORT_EVIDENCE_FORBIDDEN' using errcode='42501'; end if;
 perform 1 from public.organization_policies where organization_id=p_org
  and policy_key='support_evidence_attachment_enabled' and status='ACTIVE'
  and effective_from<=pg_catalog.clock_timestamp()
  and (effective_to is null or effective_to>pg_catalog.clock_timestamp())
  and value='true'::jsonb for share;
 if not found then raise exception 'SUPPORT_EVIDENCE_FORBIDDEN' using errcode='42501'; end if;
 perform 1 from public.organization_policies where organization_id=p_org and policy_key='ellie_governance' for share;
 if exists(select 1 from public.organization_policies where organization_id=p_org and policy_key='ellie_governance'
   and status='ACTIVE' and effective_to is null and value @> '{"blockedConsequenceClasses":["OPERATIONAL"]}'::jsonb)
 then raise exception 'ELLIE_ACTION_BLOCKED_BY_ORGANIZATION_POLICY' using errcode='42501'; end if;
 select customer_id into v_case_customer from public.customer_support_cases
  where organization_id=p_org and id=v_case and status not in ('RESOLVED','CLOSED') for share;
 select customer_id,required_permission into v_canonical_customer,v_source_permission
  from private.lock_support_evidence_source(p_org,v_kind,v_source);
 if v_case_customer is distinct from v_customer or v_canonical_customer is distinct from v_customer
  or v_source_permission is distinct from 'communication.read' then
  raise exception 'NATIVE_ADMISSION_EVIDENCE_IDENTITY_MISMATCH';
 end if;
 -- The existing approval step must sit immediately before this run's explicit effect.
 perform 1 from public.agent_steps where organization_id=p_org and agent_run_id=p_run
  and sequence_number=p.sequence_number+1 and status='PENDING' and step_type='REQUEST_APPROVAL' for share;
 if not found then raise exception 'NATIVE_ADMISSION_APPROVAL_STEP_REQUIRED'; end if;
 select * into x from public.agent_steps where organization_id=p_org and agent_run_id=p_run
  and sequence_number=p.sequence_number+2 and status='PENDING' and step_type='EXECUTE_ACTION' for update;
 if not found then raise exception 'NATIVE_ADMISSION_EXECUTION_STEP_REQUIRED'; end if;
 v_system:=private.require_ellie_operational_principal(p_org);
 v_key:='native-support:'||p_run::text||':'||p_plan_step::text;
 if r.lease_expires_at<=pg_catalog.clock_timestamp() or p.lease_expires_at<=pg_catalog.clock_timestamp() then
  raise exception 'NATIVE_ADMISSION_AUTHORITY_EXPIRED';
 end if;
 select * into a from public.actions where organization_id=p_org and idempotency_key=v_key for update;
 if found then
  if a.target is distinct from p_target or a.action_type is distinct from 'ATTACH_SUPPORT_EVIDENCE'
   or a.requested_by_actor_id is distinct from v_system or a.metadata->>'sourceEventId' is distinct from p_event::text
   or a.metadata->>'requesterActorId' is distinct from r.requested_by_actor_id::text
   or a.scope_key is distinct from ('customer-support:'||v_case::text)
  then raise exception 'NATIVE_ADMISSION_IDEMPOTENCY_CONFLICT'; end if;
  v_action_id:=a.id;
 else
  perform pg_catalog.set_config('app.actor_id',v_system::text,true);
  v_action_id:=gen_random_uuid();
  v_metadata:=pg_catalog.jsonb_build_object('sourceEventId',p_event,'requesterActorId',r.requested_by_actor_id,
    'capabilityInvocation','{"capabilityKey":"enerlectra.support","operationKey":"attach_evidence","contractVersion":1}'::jsonb);
  insert into private.native_support_proposal_fences(action_id,organization_id,principal_actor_id,scope_key,request_key,target,metadata)
    values(v_action_id,p_org,v_system,'customer-support:'||v_case::text,v_key,p_target,v_metadata);
  insert into public.actions(id,organization_id,work_item_id,scope_type,scope_key,action_type,consequence_class,status,
   requested_by_actor_id,idempotency_key,target,metadata)
  values(v_action_id,p_org,null,'ORGANIZATION','customer-support:'||v_case::text,'ATTACH_SUPPORT_EVIDENCE','OPERATIONAL',
   'PROPOSED',v_system,v_key,p_target,v_metadata);
  if exists(select 1 from private.native_support_proposal_fences where action_id=v_action_id)
   then raise exception 'NATIVE_SUPPORT_ACTION_GUARD_NOT_INSTALLED'; end if;
  perform pg_catalog.set_config('app.actor_id',coalesce(v_saved_actor,''),true);
 end if;
 if x.input->>'actionId' is not null and x.input->>'actionId' is distinct from v_action_id::text then
  raise exception 'NATIVE_ADMISSION_EXECUTION_TARGET_CONFLICT';
 end if;
 update public.agent_steps set input=coalesce(input,'{}'::jsonb)||pg_catalog.jsonb_build_object('actionId',v_action_id)
  where id=x.id and organization_id=p_org and agent_run_id=p_run and status='PENDING';
 if not found then raise exception 'NATIVE_ADMISSION_EXECUTION_STEP_CHANGED'; end if;
 return pg_catalog.jsonb_build_object('action_id',v_action_id,'status','PROPOSED');
end;
$fn$;
revoke all on function public.admit_ellie_native_support_evidence(uuid,uuid,uuid,uuid,uuid,uuid,jsonb)
 from public,anon,authenticated;
grant execute on function public.admit_ellie_native_support_evidence(uuid,uuid,uuid,uuid,uuid,uuid,jsonb) to service_role;

-- Queue an existing ledger run and its three trusted steps atomically. No action,
-- Work item, approval, provider call or native mutation is created here.
create function public.queue_ellie_support_evidence_review(
 p_organization uuid,p_case uuid,p_event uuid
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 v_actor uuid; v_case_customer uuid; v_evidence_customer uuid; v_permission text;
 v_event record; v_run_id uuid; v_existing public.agent_runs%rowtype;
 v_key text; v_input jsonb; v_duplicate boolean:=false;
begin
 if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated' then
  raise exception 'NATIVE_QUEUE_CALLER_REQUIRED' using errcode='42501';
 end if;
 select id into v_actor from public.actors where auth_user_id=auth.uid()
  and actor_type='HUMAN' and status='ACTIVE' for share;
 if v_actor is null then raise exception 'NATIVE_QUEUE_CALLER_REQUIRED' using errcode='42501'; end if;
 perform private.assert_native_customer_actor(p_organization,v_actor,
  array['action.create','customer.read','customer.write','communication.read','event.read']);
 perform 1 from public.organization_capabilities where organization_id=p_organization
  and capability_key='CUSTOMER_SUPPORT' and status='ENABLED' for share;
 if not found then raise exception 'NATIVE_QUEUE_NOT_ENABLED' using errcode='42501'; end if;
 perform 1 from public.organization_policies where organization_id=p_organization
  and policy_key='support_evidence_attachment_enabled' and status='ACTIVE'
  and effective_from<=pg_catalog.clock_timestamp()
  and (effective_to is null or effective_to>pg_catalog.clock_timestamp())
  and value='true'::jsonb for share;
 if not found then raise exception 'NATIVE_QUEUE_NOT_ENABLED' using errcode='42501'; end if;

 select e.id as event_id,e.correlation_id,e.source_observation_id,c.id as occurrence_id,c.connection_id,
  c.connector_key,c.provider_key,c.source_record_id as message_id into v_event
 from public.events e
 join public.observations o on o.organization_id=e.organization_id and o.id=e.source_observation_id
 join public.connected_activity_occurrences c on c.organization_id=e.organization_id
  and c.id::text=e.provenance->>'source_record_id'
 join public.communication_messages m on m.organization_id=c.organization_id
  and m.id=c.source_record_id and m.connection_id=c.connection_id
 where e.organization_id=p_organization and e.id=p_event
  and e.provenance->>'kind'='connected_provider_activity' and o.provenance->>'source_record_id'=c.id::text
  and c.source_table='communication_messages' and m.direction='INBOUND'
 for share of e,o,c,m;
 if not found then raise exception 'NATIVE_QUEUE_EVENT_UNAVAILABLE'; end if;
 select customer_id into v_case_customer from public.customer_support_cases
  where organization_id=p_organization and id=p_case and status not in ('RESOLVED','CLOSED') for share;
 select customer_id,required_permission into v_evidence_customer,v_permission
  from private.lock_support_evidence_source(p_organization,'communication.message',v_event.message_id);
 if v_case_customer is null or v_case_customer is distinct from v_evidence_customer
  or v_permission is distinct from 'communication.read' then raise exception 'NATIVE_QUEUE_IDENTITY_MISMATCH'; end if;
 v_key:='support-evidence:'||p_case::text||':'||v_event.message_id::text;
 v_input:=pg_catalog.jsonb_build_object('source','connected_provider_activity','eventId',v_event.event_id,
  'observationId',v_event.source_observation_id,'sourceRecordType','connected_activity_occurrences',
  'sourceRecordId',v_event.occurrence_id,'connectionId',v_event.connection_id,'connectorKey',v_event.connector_key,
  'providerKey',v_event.provider_key,'nativeOperationKey','CUSTOMER_SUPPORT/attach_evidence');
 insert into public.agent_runs(organization_id,requested_by_actor_id,agent_key,objective,idempotency_key,correlation_id,input)
 values(p_organization,v_actor,'ellie','Review evidence to attach to the selected Support case',v_key,v_event.correlation_id,v_input)
 on conflict (organization_id,agent_key,idempotency_key) where idempotency_key is not null do nothing
 returning id into v_run_id;
 if v_run_id is null then
  select * into v_existing from public.agent_runs
   where organization_id=p_organization and agent_key='ellie' and idempotency_key=v_key;
  if not found or v_existing.requested_by_actor_id is distinct from v_actor then
   raise exception 'NATIVE_QUEUE_ALREADY_REQUESTED';
  end if;
  v_run_id:=v_existing.id;
  v_duplicate:=true;
 else
  insert into public.agent_steps(organization_id,agent_run_id,step_key,sequence_number,step_type,input) values
   (p_organization,v_run_id,'plan-native-support-evidence',0,'PLAN_NATIVE_OPERATION',
     pg_catalog.jsonb_build_object('nativeOperation',pg_catalog.jsonb_build_object(
       'schemaVersion',1,'capabilityKey','CUSTOMER_SUPPORT','operationKey','attach_evidence','targetId',p_case))),
   (p_organization,v_run_id,'approve-native-support-evidence',1,'REQUEST_APPROVAL','{}'),
   (p_organization,v_run_id,'execute-native-support-evidence',2,'EXECUTE_ACTION','{}');
  insert into public.agent_wakeups(organization_id,agent_run_id,wakeup_type,deduplication_key,payload)
   values(p_organization,v_run_id,'RUN_READY','native-support:'||v_run_id::text,
    pg_catalog.jsonb_build_object('origin','SUPPORT_CASE_EVIDENCE_REVIEW'));
 end if;
 return pg_catalog.jsonb_build_object('runId',v_run_id,'duplicate',v_duplicate);
end;
$fn$;
revoke all on function public.queue_ellie_support_evidence_review(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.queue_ellie_support_evidence_review(uuid,uuid,uuid) to authenticated;

create or replace function public.execute_ellie_attach_support_evidence(
 p_organization_id uuid,p_action_id uuid,p_agent_run_id uuid,p_agent_step_id uuid,
 p_run_lease_token uuid,p_step_lease_token uuid,p_execution_idempotency_key text
) returns jsonb language plpgsql security definer set search_path='' as $function$
declare
 v_run public.agent_runs%rowtype;
 v_step public.agent_steps%rowtype;
 v_action public.actions%rowtype;
 v_attempt public.action_attempts%rowtype;
 v_approval public.agent_approval_requests%rowtype;
 v_case_id uuid;
 v_customer_id uuid;
 v_source_id uuid;
 v_kind text;
 v_result jsonb;
 v_target jsonb;
 v_not_after timestamptz;
 v_system_actor_id uuid;
 v_finished boolean;
 v_saved_actor text:=pg_catalog.current_setting('app.actor_id',true);
begin
 if coalesce(nullif(pg_catalog.current_setting('request.jwt.claim.role',true),''),auth.jwt()->>'role','')<>'service_role' then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_SERVICE_ROLE_REQUIRED' using errcode='42501';
 end if;
 if p_organization_id is null or p_action_id is null or p_agent_run_id is null
  or p_agent_step_id is null or p_run_lease_token is null or p_step_lease_token is null
  or p_execution_idempotency_key is distinct from ('agent:'||p_agent_run_id::text||':'||p_agent_step_id::text) then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_EXECUTION_CONTEXT_INVALID';
 end if;
 -- Same lock order as the shared claim/finalization RPCs. Terminal replay is
 -- handled by the existing worker's canonical receipt recovery, never this write.
 select * into v_run from public.agent_runs
 where organization_id=p_organization_id and id=p_agent_run_id for update;
 if not found or v_run.status<>'RUNNING' or v_run.lease_token is distinct from p_run_lease_token
  or v_run.lease_expires_at is null or v_run.lease_expires_at<=pg_catalog.clock_timestamp() or v_run.cancellation_requested_at is not null then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_RUN_LEASE_INVALID';
 end if;
 select * into v_step from public.agent_steps
 where organization_id=p_organization_id and id=p_agent_step_id and agent_run_id=p_agent_run_id for update;
 if not found or v_step.status<>'RUNNING' or v_step.step_type<>'EXECUTE_ACTION'
  or v_step.lease_token is distinct from p_step_lease_token
  or v_step.lease_expires_at is null or v_step.lease_expires_at<=pg_catalog.clock_timestamp()
  or v_step.input->>'actionId' is distinct from p_action_id::text then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_STEP_LEASE_INVALID';
 end if;
 v_system_actor_id:=private.require_ellie_operational_principal(p_organization_id);
 select * into v_action from public.actions
 where organization_id=p_organization_id and id=p_action_id for update;
 if not found or v_action.status<>'EXECUTING' or v_action.action_type<>'ATTACH_SUPPORT_EVIDENCE'
  or v_action.consequence_class<>'OPERATIONAL' or v_action.scope_type<>'ORGANIZATION'
  or v_action.work_item_id is not null
  or v_action.requested_by_actor_id is distinct from v_system_actor_id
  or v_action.metadata->>'requesterActorId' is distinct from v_run.requested_by_actor_id::text
  or v_action.authorized_by_actor_id=v_run.requested_by_actor_id
  or v_action.authorized_by_actor_id is null or v_action.authorized_at is null
  or v_action.authorized_by_actor_id=v_action.requested_by_actor_id
  or v_action.metadata->'capabilityInvocation' is distinct from
   '{"capabilityKey":"enerlectra.support","operationKey":"attach_evidence","contractVersion":1}'::jsonb then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_ACTION_CONTRACT_INVALID';
 end if;
 select * into v_attempt from public.action_attempts
 where organization_id=p_organization_id and action_id=p_action_id
  and execution_idempotency_key=p_execution_idempotency_key for update;
 if not found or v_attempt.status<>'EXECUTING' or v_attempt.executor_type<>'SYSTEM'
  or v_attempt.metadata->>'system_principal' is distinct from 'enerlectra.ellie'
  or v_attempt.metadata->>'agent_run_id' is distinct from p_agent_run_id::text
  or v_attempt.metadata->>'agent_step_id' is distinct from p_agent_step_id::text
  or v_attempt.metadata->>'run_lease_token' is distinct from p_run_lease_token::text
  or v_attempt.metadata->>'step_lease_token' is distinct from p_step_lease_token::text then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_ATTEMPT_FENCE_INVALID';
 end if;
 select approval.* into v_approval from public.agent_approval_requests approval
 join public.agent_steps approval_step on approval_step.id=approval.agent_step_id
  and approval_step.organization_id=p_organization_id and approval_step.agent_run_id=p_agent_run_id
 where approval.organization_id=p_organization_id and approval.agent_run_id=p_agent_run_id
  and approval.action_id=p_action_id and approval.status='APPROVED'
  and approval.consequence_class='OPERATIONAL'
  and approval.requested_by_actor_id=v_run.requested_by_actor_id
  and approval.decision_actor_id=v_action.authorized_by_actor_id
  and approval.decided_at=v_action.authorized_at
  and approval_step.step_type='REQUEST_APPROVAL' and approval_step.status='SUCCEEDED'
  and approval_step.sequence_number<v_step.sequence_number
  and approval_step.output->'reviewedNativeTarget' = v_action.target
 order by approval.created_at desc limit 1 for share of approval,approval_step;
 if not found or (v_approval.expires_at is not null and v_approval.expires_at<=pg_catalog.clock_timestamp()) then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_CURRENT_INDEPENDENT_APPROVAL_REQUIRED' using errcode='42501';
 end if;
 -- Require positive policy opt-in, even on the internal worker path.
 perform 1 from public.organization_policies where organization_id=p_organization_id
  and policy_key='support_evidence_attachment_enabled' and status='ACTIVE'
  and effective_from<=pg_catalog.clock_timestamp()
  and (effective_to is null or effective_to>pg_catalog.clock_timestamp())
  and value='true'::jsonb for share;
 if not found then raise exception 'SUPPORT_EVIDENCE_FORBIDDEN' using errcode='42501'; end if;
 perform 1 from public.organization_policies where organization_id=p_organization_id
  and policy_key='ellie_governance' for share;
 if exists(select 1 from public.organization_policies where organization_id=p_organization_id
  and policy_key='ellie_governance' and status='ACTIVE' and effective_to is null
  and value @> '{"blockedConsequenceClasses":["OPERATIONAL"]}'::jsonb) then
  raise exception 'ELLIE_ACTION_BLOCKED_BY_ORGANIZATION_POLICY' using errcode='42501';
 end if;
 v_target:=v_action.target;
 if pg_catalog.jsonb_typeof(v_target) is distinct from 'object'
  or pg_catalog.jsonb_typeof(v_target->'evidence') is distinct from 'object'
  or v_target->>'caseId' is null or v_target->>'expectedCustomerId' is null
  or v_target->'evidence'->>'id' is null or v_target->'evidence'->>'kind' is null then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_TARGET_INVALID';
 end if;
 v_case_id:=(v_target->>'caseId')::uuid;
 v_customer_id:=(v_target->>'expectedCustomerId')::uuid;
 v_source_id:=(v_target->'evidence'->>'id')::uuid;
 v_kind:=v_target->'evidence'->>'kind';
 if v_action.scope_key is distinct from ('customer-support:'||v_case_id::text)
  or v_target is distinct from pg_catalog.jsonb_build_object(
   'schemaVersion',1,'capabilityKey','CUSTOMER_SUPPORT','operationKey','attach_evidence',
   'caseId',v_case_id,'expectedCustomerId',v_customer_id,
   'evidence',pg_catalog.jsonb_build_object('kind',v_kind,'id',v_source_id)) then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_TARGET_INVALID';
 end if;
 perform private.assert_native_customer_actor(p_organization_id,v_run.requested_by_actor_id,
  array['action.create','customer.read','customer.write']);
 perform private.assert_native_customer_actor(p_organization_id,v_action.authorized_by_actor_id,array['action.authorize','customer.read']);
 v_not_after:=least(v_run.lease_expires_at,v_step.lease_expires_at,v_approval.expires_at);
 perform pg_catalog.set_config('app.actor_id',v_system_actor_id::text,true);
 v_result:=private.commit_support_case_evidence(
  p_organization_id,v_case_id,v_customer_id,v_kind,v_source_id,
  v_run.requested_by_actor_id,v_system_actor_id,v_not_after);
 if v_not_after<=pg_catalog.clock_timestamp() then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_AUTHORITY_EXPIRED_BEFORE_RECEIPT';
 end if;
 v_finished:=public.finish_agent_action_attempt(p_organization_id,p_agent_run_id,p_agent_step_id,
  p_action_id,v_attempt.id,p_run_lease_token,p_step_lease_token,'SUCCEEDED',
  case when v_result->>'duplicate'='true' then 'SUPPORT_EVIDENCE_ALREADY_LINKED' else 'SUPPORT_EVIDENCE_ATTACHED' end,
  'The evidence link exists on the native Support case. No case outcome was changed.',
  'enerlectra',v_result->>'evidenceLinkId',null,null,
  pg_catalog.jsonb_build_object('supportCaseId',v_case_id,'evidenceLinkId',v_result->'evidenceLinkId',
   'evidence',v_target->'evidence','duplicate',v_result->'duplicate','verificationRequired',true,
   'requestedByActorId',v_run.requested_by_actor_id,'authorizedByActorId',v_action.authorized_by_actor_id,
   'systemActorId',v_system_actor_id));
 if v_finished is distinct from true then raise exception 'NATIVE_SUPPORT_EVIDENCE_RECEIPT_NOT_RECORDED'; end if;
 perform pg_catalog.set_config('app.actor_id',coalesce(v_saved_actor,''),true);
 return v_result || pg_catalog.jsonb_build_object('actionId',p_action_id,'attemptId',v_attempt.id,'verificationRequired',true);
end;
$function$;
revoke all on function public.execute_ellie_attach_support_evidence(uuid,uuid,uuid,uuid,uuid,uuid,text)
 from public,anon,authenticated;
grant execute on function public.execute_ellie_attach_support_evidence(uuid,uuid,uuid,uuid,uuid,uuid,text) to service_role;

create function public.list_support_evidence_candidates(p_organization uuid, p_case uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 v_actor uuid;
begin
 if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated' then
  raise exception 'NATIVE_QUEUE_CALLER_REQUIRED' using errcode='42501';
 end if;
 select id into v_actor from public.actors where auth_user_id=auth.uid()
  and actor_type='HUMAN' and status='ACTIVE';
 if v_actor is null then raise exception 'NATIVE_QUEUE_CALLER_REQUIRED' using errcode='42501'; end if;
 perform private.assert_native_customer_actor(p_organization,v_actor,
  array['action.create','customer.read','customer.write','communication.read','event.read']);
 if not exists (select 1 from public.organization_capabilities where organization_id=p_organization
  and capability_key='CUSTOMER_SUPPORT' and status='ENABLED') or not exists (
   select 1 from public.organization_policies where organization_id=p_organization
    and policy_key='support_evidence_attachment_enabled' and status='ACTIVE' and value='true'::jsonb
    and effective_from<=pg_catalog.clock_timestamp()
    and (effective_to is null or effective_to>pg_catalog.clock_timestamp())
 ) then raise exception 'NATIVE_QUEUE_NOT_ENABLED' using errcode='42501'; end if;
 return (
  select coalesce(jsonb_agg(jsonb_build_object(
    'eventId',x.event_id,'channel',x.channel,'occurredAt',x.occurred_at,'excerpt',x.excerpt,'attachedAt',x.attached_at
   ) order by x.occurred_at desc,x.event_id),'[]'::jsonb)
  from (
   select e.id as event_id,m.channel,m.occurred_at,left(m.text_body,160) as excerpt,l.attached_at
   from public.customer_support_cases sc
   join public.communication_contacts ct on ct.organization_id=sc.organization_id
    and ct.customer_id=sc.customer_id and ct.verification_status='VERIFIED'
   join public.communication_messages m on m.organization_id=ct.organization_id and m.contact_id=ct.id
    and m.connection_id=ct.connection_id and m.channel=ct.channel and m.direction='INBOUND'
   join public.integration_connections cn on cn.organization_id=m.organization_id and cn.id=m.connection_id
    and cn.status='ACTIVE' and cn.access_scopes->'read'='true'::jsonb
    and (cn.provider_key not in ('GOOGLE_WORKSPACE','WHATSAPP_BUSINESS')
      or nullif(pg_catalog.btrim(cn.credential_ciphertext), '') is not null)
   join public.connected_activity_occurrences c on c.organization_id=m.organization_id
    and c.source_record_id=m.id and c.connection_id=m.connection_id and c.source_table='communication_messages'
   join public.events e on e.organization_id=c.organization_id
    and e.provenance->>'kind'='connected_provider_activity' and e.provenance->>'source_record_id'=c.id::text
   join public.observations o on o.organization_id=e.organization_id and o.id=e.source_observation_id
    and o.provenance->>'source_record_id'=c.id::text
   left join private.support_case_evidence_links l on l.organization_id=sc.organization_id and l.case_id=sc.id
    and l.source_kind='communication.message' and l.source_record_id=m.id and l.customer_id_at_attachment=sc.customer_id
   where sc.organization_id=p_organization and sc.id=p_case and sc.status not in ('RESOLVED','CLOSED')
   order by m.occurred_at desc,e.id limit 20
  ) x
 );
end;
$fn$;
revoke all on function public.list_support_evidence_candidates(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.list_support_evidence_candidates(uuid,uuid) to authenticated;

commit;
