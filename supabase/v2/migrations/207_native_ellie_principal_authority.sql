-- 207: check the current shared Ellie identity at the approved native effect.
-- Extends 204 after atomic admission 206; no new identity or registry.
-- Use the existing Ellie identity and its existing minimal automation role.
-- A first approved effect may create the tenant membership. Existing revoked
-- memberships or removed canonical roles are never repaired implicitly.
create or replace function private.require_ellie_operational_principal(p_organization_id uuid)
returns uuid language plpgsql security definer set search_path='' as $function$
declare v_actor uuid;v_role uuid;v_membership uuid;
begin
 perform 1 from public.organizations where id=p_organization_id and status='ACTIVE' for share;
 if not found then raise exception 'ELLIE_ORGANIZATION_NOT_ACTIVE' using errcode='42501';end if;
 select p.actor_id into v_actor from private.agent_system_principals p
 join public.actors a on a.id=p.actor_id
 where p.principal_key='enerlectra.ellie' and a.actor_type='SYSTEM' and a.status='ACTIVE'
 for share of p,a;
 if not found then raise exception 'ELLIE_SYSTEM_PRINCIPAL_NOT_ACTIVE' using errcode='42501';end if;
 select id into v_role from public.roles where key='ELLIE_AUTOMATION' for share;
 if not found then raise exception 'ELLIE_SYSTEM_ROLE_NOT_CONFIGURED' using errcode='42501';end if;
 insert into public.memberships(organization_id,actor_id,role_id,status)
 values(p_organization_id,v_actor,v_role,'ACTIVE')
 on conflict(organization_id,actor_id) do nothing;
 select id into v_membership from public.memberships
 where organization_id=p_organization_id and actor_id=v_actor and status='ACTIVE' for share;
 if not found then raise exception 'ELLIE_SYSTEM_MEMBERSHIP_NOT_ACTIVE' using errcode='42501';end if;
 -- memberships_primary_role_sync provisions the initial canonical assignment.
 -- Never add it to an existing membership here: removing it is a revocation.
 perform 1 from public.membership_roles mr
 join public.role_permissions rp on rp.role_id=mr.role_id
 join public.permissions p on p.id=rp.permission_id
 where mr.membership_id=v_membership and mr.role_id=v_role and p.key='work.execute'
 for share of mr,rp,p;
 if not found then raise exception 'ELLIE_SYSTEM_EXECUTE_PERMISSION_REQUIRED' using errcode='42501';end if;
 return v_actor;
end;
$function$;
revoke all on function private.require_ellie_operational_principal(uuid) from public,anon,authenticated,service_role;

create or replace function public.execute_ellie_create_customer(
 p_organization_id uuid,p_action_id uuid,p_agent_run_id uuid,p_agent_step_id uuid,
 p_run_lease_token uuid,p_step_lease_token uuid,p_execution_idempotency_key text
) returns jsonb language plpgsql security definer set search_path='' as $function$
declare
 v_run public.agent_runs%rowtype;
 v_step public.agent_steps%rowtype;
 v_action public.actions%rowtype;
 v_attempt public.action_attempts%rowtype;
 v_approval public.agent_approval_requests%rowtype;
 v_fields jsonb;
 v_customer_id uuid;
 v_system_actor_id uuid;
 v_finished boolean;
 v_saved_actor text:=pg_catalog.current_setting('app.actor_id',true);
begin
 if coalesce(nullif(pg_catalog.current_setting('request.jwt.claim.role',true),''),auth.jwt()->>'role','')<>'service_role' then
  raise exception 'NATIVE_CUSTOMER_SERVICE_ROLE_REQUIRED' using errcode='42501';
 end if;
 if p_organization_id is null or p_action_id is null or p_agent_run_id is null
  or p_agent_step_id is null or p_run_lease_token is null or p_step_lease_token is null
  or p_execution_idempotency_key is distinct from ('agent:'||p_agent_run_id::text||':'||p_agent_step_id::text) then
  raise exception 'NATIVE_CUSTOMER_EXECUTION_CONTEXT_INVALID';
 end if;
 -- Same lock order as the shared claim/finalization RPCs. Terminal replay is
 -- handled by the existing worker's canonical receipt recovery, never this write.
 select * into v_run from public.agent_runs
 where organization_id=p_organization_id and id=p_agent_run_id for update;
 if not found or v_run.status<>'RUNNING' or v_run.lease_token is distinct from p_run_lease_token
  or v_run.lease_expires_at<=pg_catalog.clock_timestamp() or v_run.cancellation_requested_at is not null then
  raise exception 'NATIVE_CUSTOMER_RUN_LEASE_INVALID';
 end if;
 select * into v_step from public.agent_steps
 where organization_id=p_organization_id and id=p_agent_step_id and agent_run_id=p_agent_run_id for update;
 if not found or v_step.status<>'RUNNING' or v_step.step_type<>'EXECUTE_ACTION'
  or v_step.lease_token is distinct from p_step_lease_token
  or v_step.lease_expires_at<=pg_catalog.clock_timestamp()
  or v_step.input->>'actionId' is distinct from p_action_id::text then
  raise exception 'NATIVE_CUSTOMER_STEP_LEASE_INVALID';
 end if;
 select * into v_action from public.actions
 where organization_id=p_organization_id and id=p_action_id for update;
 if not found or v_action.status<>'EXECUTING' or v_action.action_type<>'CREATE_CUSTOMER'
  or v_action.consequence_class<>'OPERATIONAL' or v_action.scope_type<>'ORGANIZATION'
  or v_action.scope_key is distinct from 'CUSTOMER_MANAGEMENT' or v_action.work_item_id is not null
  or v_action.requested_by_actor_id is distinct from v_run.requested_by_actor_id
  or v_action.authorized_by_actor_id is null or v_action.authorized_at is null
  or v_action.authorized_by_actor_id=v_action.requested_by_actor_id
  or v_action.metadata->'capabilityInvocation' is distinct from
   '{"capabilityKey":"enerlectra.customers","operationKey":"create_customer","contractVersion":1}'::jsonb then
  raise exception 'NATIVE_CUSTOMER_ACTION_CONTRACT_INVALID';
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
  raise exception 'NATIVE_CUSTOMER_ATTEMPT_FENCE_INVALID';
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
 order by approval.created_at desc limit 1 for share of approval,approval_step;
 if not found or (v_approval.expires_at is not null and v_approval.expires_at<=pg_catalog.clock_timestamp()) then
  raise exception 'NATIVE_CUSTOMER_CURRENT_INDEPENDENT_APPROVAL_REQUIRED' using errcode='42501';
 end if;
 perform private.assert_native_customer_actor(p_organization_id,v_run.requested_by_actor_id,
  array['action.create','customer.read','customer.write']);
 perform private.assert_native_customer_actor(p_organization_id,v_action.authorized_by_actor_id,array['action.authorize']);
 perform 1 from public.organization_capabilities
 where organization_id=p_organization_id and capability_key='CUSTOMER_MANAGEMENT' and status='ENABLED' for share;
 if not found then raise exception 'NATIVE_CUSTOMER_CAPABILITY_NOT_ENABLED' using errcode='42501'; end if;
 -- Lock existing policies before reading; the check is repeated after any wait.
 perform 1 from public.organization_policies where organization_id=p_organization_id
  and policy_key='ellie_governance' for share;
 if exists(select 1 from public.organization_policies where organization_id=p_organization_id
  and policy_key='ellie_governance' and status='ACTIVE' and effective_to is null
  and value @> '{"blockedConsequenceClasses":["OPERATIONAL"]}'::jsonb) then
  raise exception 'ELLIE_ACTION_BLOCKED_BY_ORGANIZATION_POLICY' using errcode='42501';
 end if;
 if v_action.target is null or pg_catalog.jsonb_typeof(v_action.target)<>'object'
  or exists(select 1 from pg_catalog.jsonb_object_keys(v_action.target) k where k not in ('name','email','phone','externalRef'))
  or exists(select 1 from pg_catalog.jsonb_each(v_action.target) f where pg_catalog.jsonb_typeof(f.value) not in ('string','null')) then
  raise exception 'NATIVE_CUSTOMER_TARGET_INVALID';
 end if;
 v_fields:=private.normalize_customer_import_fields(v_action.target->>'name',v_action.target->>'email',
  v_action.target->>'phone',v_action.target->>'externalRef','create');
 v_system_actor_id:=private.require_ellie_operational_principal(p_organization_id);
 -- Locks above can wait: expire leases/approval using wall time at the effect.
 if v_run.lease_expires_at<=pg_catalog.clock_timestamp() or v_step.lease_expires_at<=pg_catalog.clock_timestamp()
  or (v_approval.expires_at is not null and v_approval.expires_at<=pg_catalog.clock_timestamp()) then
  raise exception 'NATIVE_CUSTOMER_AUTHORITY_EXPIRED_BEFORE_EFFECT';
 end if;
 perform pg_catalog.set_config('app.actor_id',v_run.requested_by_actor_id::text,true);
 insert into public.customers(organization_id,name,email,phone,external_ref,status,metadata)
 values(p_organization_id,v_fields->>'name',v_fields->>'email',v_fields->>'phone',v_fields->>'externalRef','ACTIVE',
  pg_catalog.jsonb_build_object('source','ellie_native_action','actionId',p_action_id,
   'requestedByActorId',v_run.requested_by_actor_id,'authorizedByActorId',v_action.authorized_by_actor_id,'systemActorId',v_system_actor_id))
 returning id into v_customer_id;
 v_finished:=public.finish_agent_action_attempt(p_organization_id,p_agent_run_id,p_agent_step_id,
  p_action_id,v_attempt.id,p_run_lease_token,p_step_lease_token,'SUCCEEDED',
  'CUSTOMER_CREATED','Customer saved through the approved native operation.',
  'enerlectra',v_customer_id::text,null,null,
  pg_catalog.jsonb_build_object('customerId',v_customer_id,'actionId',p_action_id,
   'requestedByActorId',v_run.requested_by_actor_id,'authorizedByActorId',v_action.authorized_by_actor_id,
   'verificationRequired',true,'systemActorId',v_system_actor_id));
 if v_finished is distinct from true then raise exception 'NATIVE_CUSTOMER_RECEIPT_NOT_RECORDED'; end if;
 perform pg_catalog.set_config('app.actor_id',coalesce(v_saved_actor,''),true);
 return pg_catalog.jsonb_build_object('status','CREATED','customer_id',v_customer_id,'action_id',p_action_id,
  'attempt_id',v_attempt.id,'verification_required',true);
end;
$function$;
revoke all on function public.execute_ellie_create_customer(uuid,uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.execute_ellie_create_customer(uuid,uuid,uuid,uuid,uuid,uuid,text) to service_role;
