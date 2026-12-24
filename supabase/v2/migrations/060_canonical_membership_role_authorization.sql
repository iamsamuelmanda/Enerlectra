-- Enerlectra V2 — Migration 060: complete canonical membership-role authorization.
-- Replaces the last active V2 authorization paths that still read memberships.role_id.
-- Historical migrations remain immutable; this migration updates their live objects.

drop policy if exists intelligence_learning_events_select_member
  on public.intelligence_learning_events;
create policy intelligence_learning_events_select_member
on public.intelligence_learning_events for select to authenticated
using (
  private.is_active_member(organization_id)
  and private.has_org_permission(organization_id, 'recommendation.read')
);

drop policy if exists intelligence_memories_select_member
  on public.intelligence_memories;
create policy intelligence_memories_select_member
on public.intelligence_memories for select to authenticated
using (
  private.is_active_member(organization_id)
  and private.has_org_permission(organization_id, 'recommendation.read')
);

create or replace function public.record_operational_verification(
  p_organization_id uuid,
  p_actor_id uuid,
  p_situation_id uuid default null,
  p_work_item_id uuid default null,
  p_action_id uuid default null,
  p_verification_type text default 'OPERATOR_CONFIRMATION',
  p_status text default 'VERIFIED',
  p_result jsonb default '{}'::jsonb,
  p_observation_id uuid default null,
  p_event_id uuid default null
)
returns table (
  verification_id uuid,
  situation_id uuid,
  work_item_id uuid,
  action_id uuid,
  verification_status text,
  situation_status text
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_now timestamptz := pg_catalog.now();
  v_situation_id uuid := p_situation_id;
  v_work_item_id uuid := p_work_item_id;
  v_action_id uuid := p_action_id;
  v_verification_id uuid;
  v_situation_status text;
  v_situation_opened_at timestamptz;
  v_observation_type text;
  v_observation_observed_at timestamptz;
begin
  if p_organization_id is null or p_actor_id is null then raise exception 'ORGANIZATION_AND_ACTOR_REQUIRED'; end if;
  if p_situation_id is null and p_work_item_id is null and p_action_id is null then raise exception 'VERIFICATION_TARGET_REQUIRED'; end if;
  if p_verification_type not in ('OPERATOR_CONFIRMATION','TECHNICIAN_CONFIRMATION','CUSTOMER_CONFIRMATION','TELEMETRY','METER_READING','PAYMENT_CONFIRMATION','SYSTEM_STATE') then raise exception 'INVALID_VERIFICATION_TYPE'; end if;
  if p_status not in ('VERIFIED','PARTIAL','FAILED','REOPENED') then raise exception 'INVALID_VERIFICATION_STATUS'; end if;

  if not exists (
    select 1 from public.memberships m
    join public.actors a on a.id=m.actor_id
    where m.organization_id=p_organization_id and m.actor_id=p_actor_id
      and m.status='ACTIVE' and a.status='ACTIVE'
  ) then raise exception 'ACTOR_NOT_ACTIVE_MEMBER'; end if;

  -- Match private.has_org_permission(): permissions are the union of every
  -- active role assigned through membership_roles, never the compatibility pointer.
  if not exists (
    select 1
    from public.memberships m
    join public.membership_roles mr on mr.membership_id=m.id
    join public.role_permissions rp on rp.role_id=mr.role_id
    join public.permissions p on p.id=rp.permission_id
    where m.organization_id=p_organization_id and m.actor_id=p_actor_id
      and m.status='ACTIVE' and p.key='verification.write'
  ) then raise exception 'VERIFICATION_WRITE_PERMISSION_REQUIRED'; end if;

  if v_situation_id is not null and not exists (
    select 1 from public.situations s where s.id=v_situation_id and s.organization_id=p_organization_id
  ) then raise exception 'SITUATION_NOT_FOUND'; end if;

  if v_work_item_id is not null then
    declare work_situation_id uuid;
    begin
      select w.situation_id into work_situation_id from public.work_items w
      where w.id=v_work_item_id and w.organization_id=p_organization_id;
      if work_situation_id is null then raise exception 'WORK_ITEM_NOT_FOUND'; end if;
      if v_situation_id is not null and v_situation_id <> work_situation_id then raise exception 'WORK_SITUATION_TARGET_MISMATCH'; end if;
      v_situation_id := work_situation_id;
    end;
  end if;

  if v_action_id is not null then
    declare action_work_item_id uuid; action_situation_id uuid;
    begin
      select a.work_item_id,w.situation_id into action_work_item_id,action_situation_id
      from public.actions a
      join public.work_items w on w.id=a.work_item_id and w.organization_id=p_organization_id
      where a.id=v_action_id and a.organization_id=p_organization_id;
      if action_work_item_id is null then raise exception 'ACTION_NOT_FOUND'; end if;
      if v_work_item_id is not null and v_work_item_id <> action_work_item_id then raise exception 'ACTION_WORK_TARGET_MISMATCH'; end if;
      v_work_item_id := action_work_item_id;
      if v_situation_id is not null and action_situation_id <> v_situation_id then raise exception 'ACTION_SITUATION_TARGET_MISMATCH'; end if;
      v_situation_id := action_situation_id;
    end;
  end if;

  if p_observation_id is not null then
    select o.observation_type,o.observed_at into v_observation_type,v_observation_observed_at
    from public.observations o
    where o.id=p_observation_id and o.organization_id=p_organization_id;
    if v_observation_type is null then raise exception 'VERIFICATION_EVIDENCE_NOT_FOUND'; end if;
  end if;

  if p_status='VERIFIED' then
    if p_observation_id is null then raise exception 'VERIFICATION_OUTCOME_EVIDENCE_REQUIRED'; end if;
    select s.opened_at into v_situation_opened_at
    from public.situations s where s.id=v_situation_id and s.organization_id=p_organization_id;
    if v_situation_id is null or v_situation_opened_at is null then raise exception 'VERIFICATION_SITUATION_REQUIRED'; end if;
    if v_observation_type not in ('OUTCOME_CONFIRMATION','POST_ACTION_CHECK','METER_READING','PAYMENT_CONFIRMATION','TELEMETRY','SYSTEM_STATE')
       or v_observation_observed_at < v_situation_opened_at then
      raise exception 'VERIFICATION_OUTCOME_EVIDENCE_REQUIRED';
    end if;
  end if;

  if p_event_id is not null and not exists (
    select 1 from public.events e where e.id=p_event_id and e.organization_id=p_organization_id
  ) then raise exception 'VERIFICATION_EVENT_NOT_FOUND'; end if;

  insert into public.verifications (
    organization_id,situation_id,work_item_id,action_id,verification_type,status,
    verified_by_actor_id,verified_at,result,observation_id,event_id
  ) values (
    p_organization_id,v_situation_id,v_work_item_id,v_action_id,p_verification_type,
    p_status,p_actor_id,v_now,coalesce(p_result,'{}'::jsonb),p_observation_id,p_event_id
  ) returning id into v_verification_id;

  if v_situation_id is not null then
    if p_status='VERIFIED' then
      update public.situations set status='RESOLVED',resolved_at=v_now,
        resolution_summary=coalesce(p_result->>'summary','Operational outcome verified.')
      where id=v_situation_id and organization_id=p_organization_id;
    elsif p_status='REOPENED' then
      update public.situations set status='OPEN',resolved_at=null,resolution_summary=null
      where id=v_situation_id and organization_id=p_organization_id;
    else
      update public.situations set status='INVESTIGATING',resolved_at=null
      where id=v_situation_id and organization_id=p_organization_id;
    end if;
    select s.status into v_situation_status from public.situations s where s.id=v_situation_id;
  end if;

  return query select v_verification_id,v_situation_id,v_work_item_id,v_action_id,p_status,v_situation_status;
end;
$function$;

revoke execute on function public.record_operational_verification(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,uuid,uuid)
from public,anon,authenticated;
grant execute on function public.record_operational_verification(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,uuid,uuid)
to service_role;
revoke insert on public.verifications from authenticated;
