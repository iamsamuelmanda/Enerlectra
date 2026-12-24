-- 139: make Ellie proactively aware of every newly projected operational event.
-- The default rule is tenant-scoped, evidence-only and uses the organisation's
-- operating context. Exact event rules override it to avoid duplicate runs.

with duplicate_defaults as (
  select id, row_number() over (
    partition by organization_id, agent_key
    order by enabled desc, created_at, id
  ) as ordinal
    from public.agent_event_trigger_rules
   where event_type='*' and connector_key is null
)
delete from public.agent_event_trigger_rules r
 using duplicate_defaults d
 where r.id=d.id and d.ordinal>1;

create unique index if not exists agent_event_trigger_default_awareness_unique_idx
  on public.agent_event_trigger_rules(organization_id, event_type, agent_key)
  where event_type='*' and connector_key is null;

create or replace function public.provision_ellie_event_awareness()
returns trigger
language plpgsql
security definer
set search_path=pg_catalog,public
as $$
declare
  manager public.memberships%rowtype;
  context_snapshot jsonb;
  default_plan jsonb;
begin
  -- The trigger runs after membership_roles is written. Only an active actor
  -- with organization.manage may own the autonomous rule and its agent runs.
  select m.* into manager
    from public.memberships m
    join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
   where m.id=new.membership_id and m.status='ACTIVE'
     and exists (
       select 1
         from public.role_permissions rp
         join public.permissions permission on permission.id=rp.permission_id
        where rp.role_id=new.role_id and permission.key='organization.manage'
     );
  if not found then return new; end if;

  select jsonb_build_object(
    'profileId',p.id,
    'profileName',p.name,
    'profileConfiguration',p.configuration,
    'capabilities',coalesce((
      select jsonb_agg(c.capability_key order by c.capability_key)
        from public.organization_capabilities c
       where c.organization_id=manager.organization_id and c.status='ENABLED'
    ),'[]'::jsonb),
    'capabilityConfiguration',coalesce((
      select jsonb_object_agg(c.capability_key,c.configuration)
        from public.organization_capabilities c
       where c.organization_id=manager.organization_id and c.status='ENABLED'
    ),'{}'::jsonb),
    'policies',coalesce((
      select jsonb_object_agg(policy.policy_key,policy.value)
        from public.organization_policies policy
       where policy.organization_id=manager.organization_id
         and policy.status='ACTIVE' and policy.effective_to is null
    ),'{}'::jsonb),
    'autoProvisioned',true
  )
    into context_snapshot
    from public.operating_model_profiles p
   where p.organization_id=manager.organization_id and p.status='ACTIVE';

  if context_snapshot is null then
    context_snapshot:=jsonb_build_object(
      'profileId',null,'profileName',null,'profileConfiguration','{}'::jsonb,
      'capabilities','[]'::jsonb,'capabilityConfiguration','{}'::jsonb,
      'policies','{}'::jsonb,'autoProvisioned',true
    );
  end if;

  default_plan:=jsonb_build_array(
    jsonb_build_object('step_key','observe-operational-state','sequence_number',0,
      'step_type','OBSERVE_OPERATIONAL_STATE','input',jsonb_build_object('limit',50),'max_attempts',3),
    jsonb_build_object('step_key','analyze-operational-state','sequence_number',1,
      'step_type','ANALYZE_OPERATIONAL_STATE','input','{}'::jsonb,'max_attempts',3),
    jsonb_build_object('step_key','plan-operational-response','sequence_number',2,
      'step_type','PLAN_OPERATIONAL_RESPONSE','input','{}'::jsonb,'max_attempts',3),
    jsonb_build_object('step_key','request-approval-if-needed','sequence_number',3,
      'step_type','REQUEST_APPROVAL','input',jsonb_build_object(
        'consequenceClass','OBSERVATIONAL',
        'reason','Ellie identified a proposed action that requires the organisation’s existing approval controls.'
      ),'max_attempts',3)
  );

  insert into public.agent_event_trigger_rules as existing_rule(
    organization_id,created_by_actor_id,operating_context,connector_key,event_type,
    agent_key,objective,plan,enabled
  ) values (
    manager.organization_id,manager.actor_id,context_snapshot,null,'*','ellie',
    'Continuously interpret new operational events in this organisation’s configured operating model. Identify material changes, risks, dependencies and evidence gaps; recommend appropriate next steps without bypassing permissions or approvals.',
    default_plan,true
  )
  on conflict (organization_id,event_type,agent_key)
    where event_type='*' and connector_key is null
  do update set
    created_by_actor_id=excluded.created_by_actor_id,
    operating_context=excluded.operating_context,
    updated_at=now()
  where not exists (
    select 1
      from public.memberships current_membership
      join public.actors current_actor on current_actor.id=current_membership.actor_id and current_actor.status='ACTIVE'
      join public.membership_roles current_membership_role on current_membership_role.membership_id=current_membership.id
      join public.role_permissions current_permission on current_permission.role_id=current_membership_role.role_id
      join public.permissions permission on permission.id=current_permission.permission_id
     where current_membership.organization_id=existing_rule.organization_id
       and current_membership.actor_id=existing_rule.created_by_actor_id
       and current_membership.status='ACTIVE'
       and permission.key='organization.manage'
  );

  return new;
end;
$$;

drop trigger if exists organizations_provision_ellie_event_awareness on public.organizations;
drop trigger if exists membership_roles_provision_ellie_event_awareness on public.membership_roles;
create trigger membership_roles_provision_ellie_event_awareness
after insert or update on public.membership_roles
for each row execute function public.provision_ellie_event_awareness();

-- Backfill existing organisations using an active membership with organization.manage.
with eligible as (
  select distinct on (o.id)
         o.id as organization_id,
         m.actor_id as created_by_actor_id,
         jsonb_build_object(
           'profileId', p.id,
           'profileName', p.name,
           'profileConfiguration', coalesce(p.configuration,'{}'::jsonb),
           'capabilities', coalesce((
             select jsonb_agg(c.capability_key order by c.capability_key)
               from public.organization_capabilities c
              where c.organization_id=o.id and c.status='ENABLED'
           ), '[]'::jsonb),
           'capabilityConfiguration', coalesce((
             select jsonb_object_agg(c.capability_key,c.configuration)
               from public.organization_capabilities c
              where c.organization_id=o.id and c.status='ENABLED'
           ), '{}'::jsonb),
           'policies', coalesce((
             select jsonb_object_agg(policy.policy_key,policy.value)
               from public.organization_policies policy
              where policy.organization_id=o.id and policy.status='ACTIVE' and policy.effective_to is null
           ), '{}'::jsonb),
           'autoProvisioned', true
         ) as operating_context
    from public.organizations o
    join public.memberships m
      on m.organization_id=o.id and m.status='ACTIVE'
    join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
    join public.membership_roles mr on mr.membership_id=m.id
    join public.role_permissions rp on rp.role_id=mr.role_id
    join public.permissions permission
      on permission.id=rp.permission_id and permission.key='organization.manage'
    left join public.operating_model_profiles p
      on p.organization_id=o.id and p.status='ACTIVE'
   order by o.id,m.actor_id
)
insert into public.agent_event_trigger_rules(
  organization_id,created_by_actor_id,operating_context,connector_key,event_type,
  agent_key,objective,plan,enabled
)
select e.organization_id,e.created_by_actor_id,e.operating_context,null,'*','ellie',
  'Continuously interpret new operational events in this organisation’s configured operating model. Identify material changes, risks, dependencies and evidence gaps; recommend appropriate next steps without bypassing permissions or approvals.',
  jsonb_build_array(
    jsonb_build_object('step_key','observe-operational-state','sequence_number',0,'step_type','OBSERVE_OPERATIONAL_STATE','input',jsonb_build_object('limit',50),'max_attempts',3),
    jsonb_build_object('step_key','analyze-operational-state','sequence_number',1,'step_type','ANALYZE_OPERATIONAL_STATE','input','{}'::jsonb,'max_attempts',3),
    jsonb_build_object('step_key','plan-operational-response','sequence_number',2,'step_type','PLAN_OPERATIONAL_RESPONSE','input','{}'::jsonb,'max_attempts',3),
    jsonb_build_object('step_key','request-approval-if-needed','sequence_number',3,'step_type','REQUEST_APPROVAL','input',jsonb_build_object('consequenceClass','OBSERVATIONAL','reason','Ellie identified a proposed action that requires the organisation’s existing approval controls.'),'max_attempts',3)
  ),true
from eligible e
on conflict (organization_id,event_type,agent_key)
  where event_type='*' and connector_key is null
do nothing;


-- Keep the default rule's trusted planning snapshot aligned with the live
-- operating model as profiles, enabled capabilities or policies change.
create or replace function public.refresh_ellie_default_event_awareness_context()
returns trigger
language plpgsql
security definer
set search_path=pg_catalog,public
as $$
declare
  target_organization_id uuid;
  context_snapshot jsonb;
begin
  if tg_op='DELETE' then
    target_organization_id := old.organization_id;
  else
    target_organization_id := new.organization_id;
  end if;

  select jsonb_build_object(
    'profileId',p.id,
    'profileName',p.name,
    'profileConfiguration',p.configuration,
    'capabilities',coalesce((
      select jsonb_agg(c.capability_key order by c.capability_key)
        from public.organization_capabilities c
       where c.organization_id=target_organization_id and c.status='ENABLED'
    ),'[]'::jsonb),
    'capabilityConfiguration',coalesce((
      select jsonb_object_agg(c.capability_key,c.configuration)
        from public.organization_capabilities c
       where c.organization_id=target_organization_id and c.status='ENABLED'
    ),'{}'::jsonb),
    'policies',coalesce((
      select jsonb_object_agg(policy.policy_key,policy.value)
        from public.organization_policies policy
       where policy.organization_id=target_organization_id
         and policy.status='ACTIVE' and policy.effective_to is null
    ),'{}'::jsonb),
    'autoProvisioned',true
  )
    into context_snapshot
    from public.operating_model_profiles p
   where p.organization_id=target_organization_id and p.status='ACTIVE';

  if context_snapshot is null then
    context_snapshot:=jsonb_build_object(
      'profileId',null,'profileName',null,'profileConfiguration','{}'::jsonb,
      'capabilities','[]'::jsonb,'capabilityConfiguration','{}'::jsonb,
      'policies','{}'::jsonb,'autoProvisioned',true
    );
  end if;

  update public.agent_event_trigger_rules
     set operating_context=context_snapshot,updated_at=now()
   where organization_id=target_organization_id
     and event_type='*' and connector_key is null and agent_key='ellie';

  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;

drop trigger if exists operating_model_profiles_refresh_ellie_awareness on public.operating_model_profiles;
create trigger operating_model_profiles_refresh_ellie_awareness
after insert or update or delete on public.operating_model_profiles
for each row execute function public.refresh_ellie_default_event_awareness_context();

drop trigger if exists organization_capabilities_refresh_ellie_awareness on public.organization_capabilities;
create trigger organization_capabilities_refresh_ellie_awareness
after insert or update or delete on public.organization_capabilities
for each row execute function public.refresh_ellie_default_event_awareness_context();

drop trigger if exists organization_policies_refresh_ellie_awareness on public.organization_policies;
create trigger organization_policies_refresh_ellie_awareness
after insert or update or delete on public.organization_policies
for each row execute function public.refresh_ellie_default_event_awareness_context();

create or replace function public.project_integration_event(p_event_id uuid, p_lease_token uuid)
returns table(observation_id uuid, event_id uuid)
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  inbox public.integration_event_inbox%rowtype;
  trigger_rule public.agent_event_trigger_rules%rowtype;
  plan_step jsonb;
  step_index integer;
  new_observation_id uuid;
  new_event_id uuid;
  new_run_id uuid;
  run_input jsonb;
  dedupe_key text;
begin
  select * into inbox from public.integration_event_inbox
   where id=p_event_id and status='PROCESSING' and lease_token=p_lease_token and lease_expires_at>now()
   for update;
  if not found then return; end if;

  insert into public.observations(organization_id,source,observation_type,observed_at,value,provenance,correlation_id)
  values(inbox.organization_id,inbox.connector_key,inbox.event_type,inbox.occurred_at,inbox.payload,
    inbox.provenance||jsonb_build_object('connector_key',inbox.connector_key,'source_event_id',inbox.source_event_id,'inbox_event_id',inbox.id),
    inbox.correlation_id) returning id into new_observation_id;

  insert into public.events(organization_id,event_type,occurred_at,source,source_observation_id,payload,provenance,correlation_id)
  values(inbox.organization_id,inbox.event_type,inbox.occurred_at,inbox.connector_key,new_observation_id,inbox.payload,
    inbox.provenance||jsonb_build_object('connector_key',inbox.connector_key,'source_event_id',inbox.source_event_id,'inbox_event_id',inbox.id),
    inbox.correlation_id) returning id into new_event_id;

  run_input:=jsonb_build_object('source','integration_event','inboxEventId',inbox.id,'eventId',new_event_id,
    'observationId',new_observation_id,'eventType',inbox.event_type,'connectorKey',inbox.connector_key,
    'sourceEventId',inbox.source_event_id,'payload',inbox.payload,'provenance',inbox.provenance);

  for trigger_rule in
    select rule.* from public.agent_event_trigger_rules rule
     where rule.organization_id=inbox.organization_id and rule.enabled
       and (rule.event_type=inbox.event_type or rule.event_type='*')
       and (rule.connector_key is null or rule.connector_key=inbox.connector_key)
       and (rule.event_type <> '*' or not exists (
         select 1 from public.agent_event_trigger_rules exact_rule
          where exact_rule.organization_id=inbox.organization_id
            and exact_rule.enabled
            and exact_rule.event_type=inbox.event_type
            and (exact_rule.connector_key is null or exact_rule.connector_key=inbox.connector_key)
       ))
     order by rule.id
  loop
    insert into public.agent_runs(organization_id,agent_key,objective,status,idempotency_key,correlation_id,causation_id,input)
    values(inbox.organization_id,trigger_rule.agent_key,trigger_rule.objective,'QUEUED',
      'integration-event:'||inbox.id::text||':'||trigger_rule.id::text,inbox.correlation_id,new_event_id,run_input)
    returning id into new_run_id;

    step_index:=0;
    for plan_step in select value from jsonb_array_elements(trigger_rule.plan)
    loop
      if jsonb_typeof(plan_step)<>'object'
        or coalesce(plan_step->>'step_key','') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'
        or coalesce(plan_step->>'step_type','') not in ('OBSERVE_OPERATIONAL_STATE','ANALYZE_OPERATIONAL_STATE','PLAN_OPERATIONAL_RESPONSE','REQUEST_APPROVAL')
        or jsonb_typeof(coalesce(plan_step->'input','{}'::jsonb))<>'object'
        or coalesce((plan_step->>'sequence_number')::integer,-1)<>step_index
        or coalesce((plan_step->>'max_attempts')::integer,5) not between 1 and 20
      then raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID'; end if;

      insert into public.agent_steps(organization_id,agent_run_id,step_key,sequence_number,step_type,input,max_attempts)
      values(inbox.organization_id,new_run_id,plan_step->>'step_key',step_index,plan_step->>'step_type',
        coalesce(plan_step->'input','{}'::jsonb),coalesce((plan_step->>'max_attempts')::integer,5));
      step_index:=step_index+1;
    end loop;
    if step_index <> 4 then raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID'; end if;

    dedupe_key:='event-trigger:'||inbox.id::text||':'||trigger_rule.id::text;
    insert into public.agent_wakeups(organization_id,agent_run_id,wakeup_type,deduplication_key,payload)
    values(inbox.organization_id,new_run_id,'RUN_READY',dedupe_key,
      jsonb_build_object('inboxEventId',inbox.id,'eventId',new_event_id,'observationId',new_observation_id,'triggerRuleId',trigger_rule.id));
  end loop;

  update public.integration_event_inbox set status='PROCESSED',processed_at=now(),lease_token=null,
    lease_expires_at=null,next_attempt_at=null,last_error_code=null,updated_at=now()
   where id=inbox.id;
  return query select new_observation_id,new_event_id;
end;
$$;


revoke all on function public.provision_ellie_event_awareness() from public,anon,authenticated;
grant execute on function public.provision_ellie_event_awareness() to service_role;
revoke all on function public.refresh_ellie_default_event_awareness_context() from public,anon,authenticated;
grant execute on function public.refresh_ellie_default_event_awareness_context() to service_role;
