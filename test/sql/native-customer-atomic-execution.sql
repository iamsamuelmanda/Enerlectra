-- Includes exact reviewed values and current approver customer-read authority.
-- Isolated Peekaboo-only acceptance. Entire fixture and every effect roll back.
-- This exercises the real approval decision, claim and effect/finalization RPCs.
begin;
do $acceptance$
declare
 v_org uuid:=gen_random_uuid(); v_other uuid:=gen_random_uuid();
 v_user uuid:=gen_random_uuid(); v_approver_user uuid:=gen_random_uuid(); v_verifier_user uuid:=gen_random_uuid();
 v_actor uuid; v_approver uuid; v_verifier uuid; v_role uuid:=gen_random_uuid();
 v_membership uuid; v_approval_id uuid; v_approval_step uuid;
 v_run uuid; v_step uuid; v_action uuid;
 v_run_token uuid; v_step_token uuid;
 v_result jsonb; v_key text; v_case text; v_error text;
 v_expected text; v_count integer; v_customer uuid;
 v_check text; v_check_actor uuid; v_observation uuid; v_receipt uuid; v_verification record; v_guard_action uuid;
 v_standalone public.work_items%rowtype;
 v_system_actor uuid;v_system_role uuid;v_system_membership uuid;
begin
 if not exists(select 1 from supabase_migrations.schema_migrations where name='204_native_customer_atomic_execution') then
  raise exception 'Apply migration 204 on isolated Peekaboo before acceptance';
 end if;
 if not exists(select 1 from supabase_migrations.schema_migrations where name='205_organization_action_outcome_verification') then
  raise exception 'Apply migration 205 before combined execution and verification acceptance';
 end if;
 if not exists(select 1 from supabase_migrations.schema_migrations where name='207_native_ellie_principal_authority') then raise exception 'Apply migration 207 before principal acceptance';end if;
 select actor_id into v_system_actor from private.agent_system_principals where principal_key='enerlectra.ellie';
 select id into v_system_role from public.roles where key='ELLIE_AUTOMATION';
 if has_function_privilege('service_role','private.require_ellie_operational_principal(uuid)','EXECUTE') then raise exception 'Principal helper must remain private';end if;
 if has_function_privilege('anon','public.execute_ellie_create_customer(uuid,uuid,uuid,uuid,uuid,uuid,text)','EXECUTE')
  or has_function_privilege('authenticated','public.execute_ellie_create_customer(uuid,uuid,uuid,uuid,uuid,uuid,text)','EXECUTE')
  or has_function_privilege('service_role','private.assert_native_customer_actor(uuid,uuid,text[])','EXECUTE') then
  raise exception 'Native effect/helper must not expose public execution';
 end if;
 insert into auth.users(id,email) values(v_user,v_user::text||'@example.invalid'),(v_approver_user,v_approver_user::text||'@example.invalid'),(v_verifier_user,v_verifier_user::text||'@example.invalid');
 select id into v_actor from public.actors where auth_user_id=v_user;
 if v_actor is null then insert into public.actors(auth_user_id) values(v_user) returning id into v_actor; end if;
 select id into v_approver from public.actors where auth_user_id=v_approver_user;
 if v_approver is null then insert into public.actors(auth_user_id) values(v_approver_user) returning id into v_approver; end if;
 select id into v_verifier from public.actors where auth_user_id=v_verifier_user;
 if v_verifier is null then insert into public.actors(auth_user_id) values(v_verifier_user) returning id into v_verifier; end if;
 insert into public.organizations(id,name) values(v_org,'Native customer rollback acceptance'),(v_other,'Other isolated tenant');
 insert into public.roles(id,key,name) values(v_role,'CI_NATIVE_CUSTOMER_'||v_role::text,'Native customer test only');
 insert into public.role_permissions(role_id,permission_id)
 select v_role,id from public.permissions where key in ('action.create','action.authorize','customer.read','customer.write','work.execute','work.assign','verification.write');
 insert into public.memberships(organization_id,actor_id,role_id)
 values(v_org,v_actor,v_role),(v_org,v_approver,v_role),(v_org,v_verifier,v_role),(v_other,v_verifier,v_role);
 insert into public.membership_roles(membership_id,role_id)
 select id,v_role from public.memberships where organization_id=v_org
 on conflict(membership_id,role_id) do nothing;
 select id into v_membership from public.memberships where organization_id=v_org and actor_id=v_actor;
 insert into public.organization_capabilities(organization_id,capability_key,status)
 values(v_org,'CUSTOMER_MANAGEMENT','ENABLED');
 foreach v_case in array array['success','wrong_tenant','wrong_key','wrong_fence','disabled',
  'requester_revoked','approver_revoked','approver_read_revoked','write_revoked','policy_blocked','approval_expired',
  'run_cancelled','invalid_fields','unapproved_extra_field','self_approval','system_existing_active',
  'system_disabled','system_membership_revoked','system_membership_suspended','system_role_revoked',
  'system_permission_revoked','system_wrong_tenant','system_proposal_role_only'] loop
  begin
   perform set_config('request.jwt.claims',jsonb_build_object('role','service_role','sub',v_user)::text,true);
   perform set_config('request.jwt.claim.role','service_role',true);
   perform set_config('request.jwt.claim.sub',v_user::text,true);
   perform set_config('app.actor_id',v_actor::text,true);
   insert into public.actions(organization_id,scope_type,scope_key,action_type,consequence_class,
    requested_by_actor_id,target,metadata)
   values(v_org,'ORGANIZATION','CUSTOMER_MANAGEMENT','CREATE_CUSTOMER','OPERATIONAL',v_actor,
    case when v_case='invalid_fields' then '{"name":"Customer","email":"invalid"}'::jsonb
     when v_case='unapproved_extra_field' then '{"name":"Customer","organizationId":"forged"}'::jsonb
     else '{"name":"  Approved customer  ","email":"CUSTOMER@EXAMPLE.INVALID","phone":"+260 970 111 222"}'::jsonb end,
    '{"capabilityInvocation":{"capabilityKey":"enerlectra.customers","operationKey":"create_customer","contractVersion":1}}') returning id into v_action;
   insert into public.agent_runs(organization_id,requested_by_actor_id,agent_key,objective,status)
   values(v_org,v_actor,'ellie','Native customer acceptance','WAITING_APPROVAL') returning id into v_run;
   insert into public.agent_steps(organization_id,agent_run_id,step_key,sequence_number,step_type,status,input)
   values(v_org,v_run,'approval',0,'REQUEST_APPROVAL','WAITING_APPROVAL',jsonb_build_object('actionId',v_action)) returning id into v_approval_step;
   insert into public.agent_approval_requests(organization_id,agent_run_id,agent_step_id,action_id,
    requested_by_actor_id,consequence_class,reason,expires_at)
   values(v_org,v_run,v_approval_step,v_action,v_actor,'OPERATIONAL','Approve this native customer only',clock_timestamp()+interval '10 minutes') returning id into v_approval_id;
   perform set_config('request.jwt.claim.sub',v_approver_user::text,true);
   perform set_config('app.actor_id',v_approver::text,true);
   if v_case='self_approval' then
    perform set_config('request.jwt.claim.sub',v_user::text,true);
    perform set_config('app.actor_id',v_actor::text,true);
    v_error:=null;
    begin perform public.decide_agent_approval(v_approval_id,v_org,'APPROVED',null);
    exception when others then v_error:=sqlerrm; end;
    if v_error is null or v_error not like '%SEPARATION_OF_DUTIES%' then raise exception 'Self approval was not denied: %',v_error; end if;
    raise exception using errcode='ZX001',message='scenario complete, roll back';
   end if;
   -- The older RPC cannot approve a customer whose details were not reviewed.
   v_error:=null;
   begin perform public.decide_agent_approval(v_approval_id,v_org,'APPROVED',null);
   exception when others then v_error:=sqlerrm;end;
   if v_error is null or v_error not like '%TARGET_REVIEW_REQUIRED%' then raise exception 'Unreviewed approval bypass: %',v_error;end if;
   v_error:=null;
   begin perform public.decide_agent_approval_with_target(v_approval_id,v_org,'APPROVED',null,'{"name":"Not the reviewed customer"}');
   exception when others then v_error:=sqlerrm;end;
   if v_error is null or v_error not like '%TARGET_CHANGED%' then raise exception 'Changed details approved: %',v_error;end if;
   -- Read permission is required at decision time as well as at the effect.
   delete from public.role_permissions where role_id=v_role and permission_id=(select id from public.permissions where key='customer.read');
   v_error:=null;
   begin perform public.decide_agent_approval_with_target(v_approval_id,v_org,'APPROVED',null,(select target from public.actions where id=v_action));
   exception when others then v_error:=sqlerrm;end;
   if v_error is null or v_error not like '%PERMISSION_REQUIRED%' then raise exception 'Unreadable customer approved: %',v_error;end if;
   insert into public.role_permissions(role_id,permission_id) select v_role,id from public.permissions where key='customer.read';
   v_result:=public.decide_agent_approval_with_target(v_approval_id,v_org,'APPROVED',null,(select target from public.actions where id=v_action));
   if v_result->>'status' is distinct from 'APPROVED' then raise exception 'Real approval did not succeed: %',v_result; end if;
   v_run_token:=gen_random_uuid(); v_step_token:=gen_random_uuid();
   update public.agent_runs set status='RUNNING',lease_token=v_run_token,lease_expires_at=clock_timestamp()+interval '10 minutes' where id=v_run;
   -- Approval resumes its step as PENDING; the worker completes that step
   -- before the later explicit execution step can be claimed.
   update public.agent_steps set status='RUNNING',lease_token=v_step_token,lease_expires_at=clock_timestamp()+interval '10 minutes' where id=v_approval_step;
   if public.finish_agent_step(v_run,v_run_token,v_approval_step,v_step_token,'SUCCEEDED',jsonb_build_object('actionId',v_action,'approved',true)) is distinct from 'SUCCEEDED' then
    raise exception 'Approved step did not complete';
   end if;
   v_step_token:=gen_random_uuid();
   insert into public.agent_steps(organization_id,agent_run_id,step_key,sequence_number,step_type,status,input,lease_token,lease_expires_at)
   values(v_org,v_run,'execute',1,'EXECUTE_ACTION','RUNNING',jsonb_build_object('actionId',v_action),v_step_token,clock_timestamp()+interval '10 minutes') returning id into v_step;
   v_key:='agent:'||v_run::text||':'||v_step::text;
   v_result:=public.start_agent_action_attempt(v_org,v_action,v_run,v_step,v_run_token,v_step_token,v_key);
   if v_result->>'status' is distinct from 'STARTED' then raise exception 'Attempt claim failed: %',v_result; end if;
   if v_case in ('system_existing_active','system_membership_revoked','system_membership_suspended','system_role_revoked','system_wrong_tenant','system_proposal_role_only') then
    insert into public.memberships(organization_id,actor_id,role_id,status)
    values(v_org,v_system_actor,case when v_case='system_proposal_role_only' then (select id from public.roles where key='ELLIE_PROPOSAL') else v_system_role end,
     case when v_case in ('system_membership_revoked','system_wrong_tenant') then 'REVOKED' when v_case='system_membership_suspended' then 'SUSPENDED' else 'ACTIVE' end)
    returning id into v_system_membership;
   end if;
   if v_case='system_wrong_tenant' then insert into public.memberships(organization_id,actor_id,role_id,status) values(v_other,v_system_actor,v_system_role,'ACTIVE');end if;
   if v_case='system_disabled' then update public.actors set status='DISABLED' where id=v_system_actor;end if;
   if v_case='system_role_revoked' then delete from public.membership_roles where membership_id=v_system_membership and role_id=v_system_role;end if;
   if v_case='system_permission_revoked' then delete from public.role_permissions where role_id=v_system_role and permission_id=(select id from public.permissions where key='work.execute');end if;
   if v_case='disabled' then update public.organization_capabilities set status='DISABLED',disabled_at=now() where organization_id=v_org; end if;
   if v_case='requester_revoked' then update public.memberships set status='REVOKED' where id=v_membership; end if;
   if v_case='approver_revoked' then update public.memberships set status='REVOKED' where organization_id=v_org and actor_id=v_approver; end if;
   if v_case='approver_read_revoked' then
    insert into public.roles(key,name) values('CI_REVIEW_NO_READ_'||v_action::text,'Review without customer read') returning id into v_guard_action;
    insert into public.role_permissions(role_id,permission_id) select v_guard_action,id from public.permissions where key='action.authorize';
    delete from public.membership_roles where membership_id=(select id from public.memberships where organization_id=v_org and actor_id=v_approver);
    insert into public.membership_roles(membership_id,role_id) select id,v_guard_action from public.memberships where organization_id=v_org and actor_id=v_approver;
   end if;
   if v_case='write_revoked' then delete from public.role_permissions where role_id=v_role and permission_id=(select id from public.permissions where key='customer.write'); end if;
   if v_case='policy_blocked' then insert into public.organization_policies(organization_id,policy_key,value) values(v_org,'ellie_governance','{"blockedConsequenceClasses":["OPERATIONAL"]}'); end if;
   if v_case='approval_expired' then update public.agent_approval_requests set expires_at=clock_timestamp()-interval '1 second' where id=v_approval_id; end if;
   if v_case='run_cancelled' then update public.agent_runs set cancellation_requested_at=now(),
    cancellation_requested_by_actor_id=v_actor,cancellation_reason='Stop the isolated acceptance run' where id=v_run; end if;
   v_expected:=case v_case when 'wrong_tenant' then 'RUN_LEASE_INVALID' when 'wrong_key' then 'EXECUTION_CONTEXT_INVALID'
    when 'wrong_fence' then 'STEP_LEASE_INVALID' when 'disabled' then 'CAPABILITY_NOT_ENABLED'
    when 'requester_revoked' then 'ACTOR_NOT_ACTIVE_MEMBER' when 'approver_revoked' then 'ACTOR_NOT_ACTIVE_MEMBER'
    when 'approver_read_revoked' then 'PERMISSION_REQUIRED' when 'write_revoked' then 'PERMISSION_REQUIRED' when 'policy_blocked' then 'BLOCKED_BY_ORGANIZATION_POLICY'
    when 'approval_expired' then 'CURRENT_INDEPENDENT_APPROVAL_REQUIRED' when 'run_cancelled' then 'RUN_LEASE_INVALID'
    when 'system_disabled' then 'ELLIE_SYSTEM_PRINCIPAL_NOT_ACTIVE'
    when 'system_membership_revoked' then 'ELLIE_SYSTEM_MEMBERSHIP_NOT_ACTIVE' when 'system_membership_suspended' then 'ELLIE_SYSTEM_MEMBERSHIP_NOT_ACTIVE'
    when 'system_wrong_tenant' then 'ELLIE_SYSTEM_MEMBERSHIP_NOT_ACTIVE'
    when 'system_role_revoked' then 'ELLIE_SYSTEM_EXECUTE_PERMISSION_REQUIRED' when 'system_permission_revoked' then 'ELLIE_SYSTEM_EXECUTE_PERMISSION_REQUIRED'
    when 'system_proposal_role_only' then 'ELLIE_SYSTEM_EXECUTE_PERMISSION_REQUIRED'
    when 'invalid_fields' then 'EMAIL_INVALID' when 'unapproved_extra_field' then 'TARGET_INVALID' end;
   v_error:=null;
   begin
    v_result:=public.execute_ellie_create_customer(case when v_case='wrong_tenant' then v_other else v_org end,
     v_action,v_run,v_step,v_run_token,case when v_case='wrong_fence' then gen_random_uuid() else v_step_token end,
     case when v_case='wrong_key' then 'forged' else v_key end);
   exception when others then v_error:=sqlerrm; end;
   if v_case not in ('success','system_existing_active') then
    if v_error is null or position(v_expected in v_error)=0 then raise exception 'Scenario % expected %, got %',v_case,v_expected,v_error; end if;
    if exists(select 1 from public.customers where organization_id=v_org)
     or exists(select 1 from public.agent_execution_receipts where organization_id=v_org) then raise exception 'Denied scenario % committed an effect',v_case; end if;
    if v_case in ('system_membership_revoked','system_wrong_tenant') and not exists(select 1 from public.memberships where id=v_system_membership and status='REVOKED') then raise exception 'Revoked principal was reactivated';end if;
    if v_case='system_role_revoked' and exists(select 1 from public.membership_roles where membership_id=v_system_membership and role_id=v_system_role) then raise exception 'Removed canonical role was restored';end if;
   else
    if not exists(select 1 from public.memberships where organization_id=v_org and actor_id=v_system_actor and status='ACTIVE') then raise exception 'Approved effect did not retain the existing system identity';end if;
    if (select count(*) from public.membership_roles mr join public.memberships m on m.id=mr.membership_id where m.organization_id=v_org and m.actor_id=v_system_actor)<>1 then raise exception 'First use added unexpected roles';end if;
    if v_error is not null then raise exception 'Successful operation failed: %',v_error; end if;
    v_customer:=(v_result->>'customer_id')::uuid;
    if v_result->>'status' is distinct from 'CREATED' then raise exception 'No created result'; end if;
    if not exists(select 1 from public.customers where id=v_customer and organization_id=v_org and name='Approved customer'
     and email='customer@example.invalid' and party_id is not null and metadata->>'actionId'=v_action::text) then raise exception 'Canonical customer not saved'; end if;
    if not exists(select 1 from public.actions where id=v_action and status='SUCCEEDED') then raise exception 'Action not finalized atomically'; end if;
    select count(*) into v_count from public.agent_execution_receipts where action_id=v_action
     and receipt_type='SYSTEM_ACTION_SUCCEEDED' and external_reference=v_customer::text and evidence->>'verificationRequired'='true';
    if v_count<>1 then raise exception 'Expected exactly one canonical receipt, got %',v_count; end if;
    if not exists(select 1 from public.agent_execution_receipts where action_id=v_action and evidence->>'systemActorId'=v_system_actor::text) then raise exception 'Receipt omits the executing system identity';end if;
    v_error:=null;
    begin perform public.execute_ellie_create_customer(v_org,v_action,v_run,v_step,v_run_token,v_step_token,v_key);
    exception when others then v_error:=sqlerrm; end;
    if v_error is null then raise exception 'Write RPC repeated completed effect'; end if;
    select count(*) into v_count from public.customers where organization_id=v_org;
    if v_count<>1 then raise exception 'Retry duplicated customer'; end if;
    if exists(select 1 from public.work_items where organization_id=v_org)
     or exists(select 1 from public.agent_execution_receipt_verifications where organization_id=v_org) then raise exception 'Routine operation manufactured Work or verification'; end if;
    select id into v_receipt from public.agent_execution_receipts where action_id=v_action and organization_id=v_org;
    foreach v_check in array array['requester','approver','old_evidence','wrong_action','foreign_evidence',
     'wrong_observer','revoked_verifier','missing_permission','suspended_org','valid','human_ledger_bypass'] loop
     begin
      if v_check='human_ledger_bypass' then
       perform set_config('app.actor_id',v_actor::text,true);
       insert into public.actions(organization_id,scope_type,scope_key,action_type,consequence_class,requested_by_actor_id,target,metadata)
       values(v_org,'ORGANIZATION','CUSTOMER_MANAGEMENT','CREATE_CUSTOMER','OPERATIONAL',v_actor,'{"name":"Must use native operation"}',
        '{"capabilityInvocation":{"capabilityKey":"enerlectra.customers","operationKey":"create_customer","contractVersion":1}}') returning id into v_guard_action;
       perform set_config('app.actor_id',v_approver::text,true);
       update public.actions set status='AUTHORIZED',authorized_by_actor_id=v_approver,authorized_at=now() where id=v_guard_action;
       perform set_config('request.jwt.claim.role','authenticated',true);
       perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',v_user)::text,true);
       perform set_config('request.jwt.claim.sub',v_user::text,true);
       perform set_config('app.actor_id',v_actor::text,true);
       v_error:=null;
       begin update public.actions set status='EXECUTING' where id=v_guard_action;
       exception when others then v_error:=sqlerrm; end;
       if v_error is null or position('NATIVE_CUSTOMER_SYSTEM_EXECUTION_REQUIRED' in v_error)=0 then raise exception 'Human native ledger transition bypass: %',v_error; end if;
       v_error:=null;
       begin insert into public.action_attempts(organization_id,action_id,attempt_number,status,executor_type,executor_actor_id,execution_idempotency_key)
        values(v_org,v_guard_action,1,'CREATED','HUMAN',v_actor,'human-native-bypass');
       exception when others then v_error:=sqlerrm; end;
       if v_error is null or position('NATIVE_CUSTOMER_SYSTEM_EXECUTION_REQUIRED' in v_error)=0 then raise exception 'Human native attempt bypass: %',v_error; end if;
       raise exception using errcode='ZX002',message='verification scenario complete, roll back';
      end if;
      v_check_actor:=case v_check when 'requester' then v_actor when 'approver' then v_approver else v_verifier end;
      insert into public.observations(organization_id,actor_id,source,observation_type,observed_at,received_at,customer_id,value,provenance)
      values(case when v_check='foreign_evidence' then v_other else v_org end,
       case when v_check='wrong_observer' then v_actor else v_check_actor end,'PEEKABOO_TEST','SYSTEM_STATE',
       case when v_check='old_evidence' then now()-interval '1 day' else clock_timestamp() end,clock_timestamp(),
       case when v_check='foreign_evidence' then null else v_customer end,
       jsonb_build_object('actionId',case when v_check='wrong_action' then v_other else v_action end,'customerId',v_customer),
       '{"method":"independent record inspection"}') returning id into v_observation;
      if v_check='revoked_verifier' then update public.memberships set status='REVOKED' where organization_id=v_org and actor_id=v_verifier; end if;
      if v_check='missing_permission' then delete from public.role_permissions where role_id=v_role and permission_id=(select id from public.permissions where key='verification.write'); end if;
      if v_check='suspended_org' then update public.organizations set status='SUSPENDED' where id=v_org; end if;
      v_expected:=case when v_check in ('requester','approver') then 'VERIFICATION_VERIFIER_NOT_INDEPENDENT'
       when v_check in ('old_evidence','wrong_action','wrong_observer') then 'VERIFICATION_OUTCOME_EVIDENCE_REQUIRED'
       when v_check='foreign_evidence' then 'VERIFICATION_EVIDENCE_NOT_FOUND'
       when v_check in ('revoked_verifier','suspended_org') then 'ACTOR_NOT_ACTIVE_MEMBER'
       when v_check='missing_permission' then 'VERIFICATION_WRITE_PERMISSION_REQUIRED' end;
      v_error:=null;
      begin select * into v_verification from public.record_operational_verification(v_org,v_check_actor,null,null,v_action,
       'SYSTEM_STATE','VERIFIED',jsonb_build_object('summary','Saved customer checked against the approved record'),v_observation,null);
      exception when others then v_error:=sqlerrm; end;
      if v_check='valid' then
       if v_error is not null then raise exception 'Work-free independent verification failed: %',v_error; end if;
       if v_verification.situation_id is not null or v_verification.work_item_id is not null
        or v_verification.action_id is distinct from v_action or v_verification.verification_status<>'VERIFIED' then raise exception 'Verification invented Work or lost its target'; end if;
       if public.link_agent_execution_receipt_verification(v_org,v_receipt,v_verification.verification_id,v_verifier)<>'LINKED' then raise exception 'Receipt did not link'; end if;
       if public.link_agent_execution_receipt_verification(v_org,v_receipt,v_verification.verification_id,v_verifier)<>'ALREADY_LINKED' then raise exception 'Receipt verification replay duplicated evidence'; end if;
      elsif v_error is null or position(v_expected in v_error)=0 then raise exception 'Verification % expected %, got %',v_check,v_expected,v_error;
      end if;
      raise exception using errcode='ZX002',message='verification scenario complete, roll back';
     exception when sqlstate 'ZX002' then null;
     end;
    end loop;
   end if;
   raise exception using errcode='ZX001',message='scenario complete, roll back';
  exception when sqlstate 'ZX001' then null;
  end;
 end loop;
 if exists(select 1 from public.customers where organization_id=v_org) then raise exception 'Scenario rollback did not restore empty fixture'; end if;
 -- This is real independent Work explicitly requested as a task, not Work
 -- invented to make a routine customer Action verifiable.
 perform set_config('request.jwt.claim.role','service_role',true);
 perform set_config('request.jwt.claims',jsonb_build_object('role','service_role','sub',v_user)::text,true);
 perform set_config('request.jwt.claim.sub',v_user::text,true);
 perform set_config('app.actor_id',v_actor::text,true);
 select * into v_standalone from public.create_independent_work_item(v_org,v_actor,'Check the office register','INVESTIGATE');
 -- Existing Work approvals still use the same four-argument entry and resume
 -- the original approval step. Customer target consent adds no Work dependency.
 insert into public.actions(organization_id,scope_type,work_item_id,action_type,consequence_class,requested_by_actor_id,target,metadata)
 values(v_org,'WORK_ITEM',v_standalone.id,'CREATE_FOLLOW_UP_WORK_ITEM','OPERATIONAL',v_actor,
  '{"title":"Check the register discrepancy","workType":"INVESTIGATE"}',
  '{"capabilityInvocation":{"capabilityKey":"enerlectra.work","operationKey":"create_follow_up","contractVersion":1}}') returning id into v_action;
 insert into public.agent_runs(organization_id,requested_by_actor_id,agent_key,objective,status)
 values(v_org,v_actor,'ellie','Review an existing follow-up task','WAITING_APPROVAL') returning id into v_run;
 insert into public.agent_steps(organization_id,agent_run_id,step_key,sequence_number,step_type,status,input)
 values(v_org,v_run,'approval',0,'REQUEST_APPROVAL','WAITING_APPROVAL',jsonb_build_object('actionId',v_action)) returning id into v_approval_step;
 insert into public.agent_approval_requests(organization_id,agent_run_id,agent_step_id,action_id,requested_by_actor_id,consequence_class,reason,expires_at)
 values(v_org,v_run,v_approval_step,v_action,v_actor,'OPERATIONAL','Review the follow-up task',clock_timestamp()+interval '10 minutes') returning id into v_approval_id;
 perform set_config('request.jwt.claim.sub',v_approver_user::text,true);
 perform set_config('app.actor_id',v_approver::text,true);
 v_result:=public.decide_agent_approval(v_approval_id,v_org,'APPROVED','The existing task has been reviewed.');
 if v_result->>'status' is distinct from 'APPROVED'
  or not exists(select 1 from public.actions where id=v_action and status='AUTHORIZED' and authorized_by_actor_id=v_approver)
  or not exists(select 1 from public.agent_steps where id=v_approval_step and status='PENDING') then
  raise exception 'Legacy Work approval did not retain its governed resume path';end if;
 perform set_config('request.jwt.claim.sub',v_user::text,true);
 perform set_config('app.actor_id',v_actor::text,true);
 insert into public.observations(organization_id,actor_id,source,observation_type,observed_at,received_at,value)
 values(v_org,v_verifier,'PEEKABOO_TEST','POST_ACTION_CHECK',clock_timestamp(),clock_timestamp(),jsonb_build_object('workItemId',v_standalone.id)) returning id into v_observation;
 v_error:=null;
 begin perform public.record_operational_verification(v_org,v_verifier,null,v_standalone.id,null,'SYSTEM_STATE','VERIFIED','{}',v_observation,null);
 exception when others then v_error:=sqlerrm; end;
 if v_error is null or position('VERIFICATION_WORK_NOT_COMPLETED' in v_error)=0 then raise exception 'Incomplete independent Work was verifiable: %',v_error; end if;
 perform public.transition_independent_work_item(v_org,v_actor,v_standalone.id,'IN_PROGRESS');
 perform public.transition_independent_work_item(v_org,v_actor,v_standalone.id,'COMPLETED','The register has been checked and the result recorded.');
 insert into public.observations(organization_id,actor_id,source,observation_type,observed_at,received_at,value)
 values(v_org,v_verifier,'PEEKABOO_TEST','POST_ACTION_CHECK',clock_timestamp(),clock_timestamp(),jsonb_build_object('workItemId',v_standalone.id,'result','completed work independently checked')) returning id into v_observation;
 select * into v_verification from public.record_operational_verification(v_org,v_verifier,null,v_standalone.id,null,'SYSTEM_STATE','VERIFIED','{}',v_observation,null);
 if v_verification.situation_id is not null or v_verification.action_id is not null
  or v_verification.work_item_id is distinct from v_standalone.id or v_verification.verification_status<>'VERIFIED' then
  raise exception 'Independent Work verification fabricated a situation or Action';
 end if;
end;
$acceptance$;
rollback;
