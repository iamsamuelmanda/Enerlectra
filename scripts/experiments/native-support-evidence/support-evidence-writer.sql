-- Disposable verification only. Not a numbered migration; do not apply to a shared database.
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
