-- Settings membership lifecycle: privileged operations are server-only and actor-bound.
-- Prevent concurrent managers from issuing multiple live invitations to one address.
create unique index if not exists organization_invitations_one_pending_member_invite_uq
 on public.organization_invitations(organization_id,lower(email))
 where purpose='MEMBER_INVITE' and status='PENDING';
create or replace function private.actor_has_org_permission(p_actor_id uuid,p_organization_id uuid,p_permission_key text)
returns boolean language sql stable security definer set search_path=''
as $$
 select exists (
  select 1 from public.memberships m
  join public.membership_roles mr on mr.membership_id=m.id
  join public.role_permissions rp on rp.role_id=mr.role_id
  join public.permissions p on p.id=rp.permission_id
  join public.actors a on a.id=m.actor_id
  where m.organization_id=p_organization_id and m.actor_id=p_actor_id
   and m.status='ACTIVE' and a.status='ACTIVE' and p.key=p_permission_key
 )
$$;
revoke all on function private.actor_has_org_permission(uuid,uuid,text) from public,anon,authenticated;

create or replace function public.server_create_member_invitation(p_auth_user_id uuid,p_organization_id uuid,p_email text,p_role_key text)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor_id uuid; v_role_id uuid; v_token text; v_inv public.organization_invitations;
begin
 if p_auth_user_id is null or p_organization_id is null or p_email is null
  or length(btrim(p_email))<3 or length(btrim(p_email))>320 or position('@' in btrim(p_email))<2
 then raise exception 'INVALID_MEMBER_INVITATION'; end if;
 select a.id into v_actor_id from public.actors a where a.auth_user_id=p_auth_user_id and a.status='ACTIVE';
 if v_actor_id is null then raise exception 'ACTOR_INACTIVE'; end if;
 if not private.actor_has_org_permission(v_actor_id,p_organization_id,'organization.manage')
  and not private.actor_has_org_permission(v_actor_id,p_organization_id,'organization.members.manage')
 then raise exception 'MEMBERSHIP_MANAGE_PERMISSION_REQUIRED'; end if;
 if not exists(select 1 from public.organizations where id=p_organization_id and status='ACTIVE' and onboarding_state='ACTIVE')
 then raise exception 'ORGANIZATION_NOT_ACTIVE'; end if;
 if p_role_key not in ('OPERATOR','TECHNICIAN','FINANCE','VIEWER') then raise exception 'INVITATION_ROLE_NOT_ALLOWED'; end if;
 select id into v_role_id from public.roles where key=p_role_key;
 if v_role_id is null then raise exception 'INVITATION_ROLE_NOT_FOUND'; end if;
 if exists(select 1 from public.memberships m join public.actors a on a.id=m.actor_id
  where m.organization_id=p_organization_id and lower(a.email)=lower(btrim(p_email))) then
  raise exception 'MEMBER_ALREADY_PRESENT'; end if;
 update public.organization_invitations set status='EXPIRED'
  where organization_id=p_organization_id and lower(email)=lower(btrim(p_email))
   and purpose='MEMBER_INVITE' and status='PENDING' and expires_at<=now();
 if exists(select 1 from public.organization_invitations i where i.organization_id=p_organization_id
  and lower(i.email)=lower(btrim(p_email)) and i.purpose='MEMBER_INVITE' and i.status='PENDING') then
  raise exception 'INVITATION_ALREADY_PENDING'; end if;
 v_token:=encode(extensions.gen_random_bytes(32),'hex');
 begin
  insert into public.organization_invitations(organization_id,purpose,email,role_id,token_hash,invited_by_actor_id,expires_at)
  values(p_organization_id,'MEMBER_INVITE',lower(btrim(p_email)),v_role_id,
   encode(extensions.digest(v_token,'sha256'),'hex'),v_actor_id,now()+interval '7 days') returning * into v_inv;
 exception when unique_violation then
  raise exception 'INVITATION_ALREADY_PENDING';
 end;
 return jsonb_build_object('invitation_id',v_inv.id,'token',v_token,'email',v_inv.email,'role_key',p_role_key,'expires_at',v_inv.expires_at);
end $$;

create or replace function public.server_update_organization_membership(
 p_auth_user_id uuid,p_organization_id uuid,p_membership_id uuid,p_operation text,p_role_key text default null
) returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_actor_id uuid; v_target public.memberships; v_role_id uuid; v_owner_role_id uuid; v_owner_count integer;
begin
 if p_auth_user_id is null or p_organization_id is null or p_membership_id is null then raise exception 'MEMBERSHIP_INPUT_REQUIRED'; end if;
 select id into v_actor_id from public.actors where auth_user_id=p_auth_user_id and status='ACTIVE';
 if v_actor_id is null then raise exception 'ACTOR_INACTIVE'; end if;
 perform 1 from public.organizations where id=p_organization_id for update;
 if not found then raise exception 'ORGANIZATION_NOT_FOUND'; end if;
 if not exists(select 1 from public.organizations where id=p_organization_id and status='ACTIVE' and onboarding_state='ACTIVE')
 then raise exception 'ORGANIZATION_NOT_ACTIVE'; end if;
 if not private.actor_has_org_permission(v_actor_id,p_organization_id,'organization.manage')
  and not private.actor_has_org_permission(v_actor_id,p_organization_id,'organization.members.manage')
 then raise exception 'MEMBERSHIP_MANAGE_PERMISSION_REQUIRED'; end if;
 select * into v_target from public.memberships where id=p_membership_id and organization_id=p_organization_id for update;
 if v_target.id is null then raise exception 'MEMBERSHIP_NOT_FOUND'; end if;
 select id into v_owner_role_id from public.roles where key='OWNER';
 if v_owner_role_id is null then raise exception 'OWNER_ROLE_MISSING'; end if;
 if exists(select 1 from public.membership_roles where membership_id=v_target.id and role_id=v_owner_role_id)
  and p_operation='ROLE' then raise exception 'OWNER_ROLE_REQUIRES_TRANSFER'; end if;
 if exists(select 1 from public.membership_roles where membership_id=v_target.id and role_id=v_owner_role_id)
  and p_operation in ('SUSPEND','REVOKE') then
  select count(distinct m.id) into v_owner_count from public.memberships m
   join public.membership_roles mr on mr.membership_id=m.id
   where m.organization_id=p_organization_id and m.status='ACTIVE' and mr.role_id=v_owner_role_id;
  if v_owner_count<=1 then raise exception 'FINAL_OWNER_CANNOT_BE_REMOVED'; end if;
 end if;
 if p_operation='SUSPEND' then
  update public.memberships set status='SUSPENDED',updated_at=now() where id=v_target.id;
 elsif p_operation='REVOKE' then
  update public.memberships set status='REVOKED',updated_at=now() where id=v_target.id;
 elsif p_operation='REACTIVATE' then
  update public.memberships set status='ACTIVE',updated_at=now() where id=v_target.id;
 elsif p_operation='ROLE' then
  if p_role_key not in ('OPERATOR','TECHNICIAN','FINANCE','VIEWER') then raise exception 'MEMBERSHIP_ROLE_NOT_ALLOWED'; end if;
  select id into v_role_id from public.roles where key=p_role_key;
  if v_role_id is null then raise exception 'MEMBERSHIP_ROLE_NOT_FOUND'; end if;
  -- Let the existing primary-role synchronization trigger demote the previous
  -- primary before inserting/upserting the new primary assignment. Inserting a
  -- second is_primary=true row first violates membership_roles_one_primary_idx.
  delete from public.membership_roles
   where membership_id=v_target.id and role_id<>v_owner_role_id and role_id<>v_role_id;
  update public.membership_roles set is_primary=false
   where membership_id=v_target.id and role_id<>v_role_id and is_primary=true;
  update public.memberships set role_id=v_role_id,updated_at=now() where id=v_target.id;
 else raise exception 'INVALID_MEMBERSHIP_OPERATION'; end if;
 return jsonb_build_object('membership_id',v_target.id,'operation',p_operation,
  'status',(select status from public.memberships where id=v_target.id));
end $$;


create or replace function public.server_accept_member_invitation(
 p_auth_user_id uuid,p_verified_email text,p_token text
) returns jsonb language plpgsql security definer set search_path=''
as $member_invitation$
declare
 v_actor public.actors; v_inv public.organization_invitations; v_membership public.memberships;
begin
 if p_auth_user_id is null or p_verified_email is null or p_token is null or length(p_token)<32 then
  raise exception 'VERIFIED_AUTH_IDENTITY_AND_TOKEN_REQUIRED'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_auth_user_id::text,0));
 select * into v_actor from public.actors where auth_user_id=p_auth_user_id for update;
 if v_actor.id is null then
  insert into public.actors(auth_user_id,actor_type,email,status)
  values(p_auth_user_id,'HUMAN',lower(btrim(p_verified_email)),'ACTIVE') returning * into v_actor;
 elsif v_actor.status<>'ACTIVE' then raise exception 'ACTOR_INACTIVE';
 else
  update public.actors set email=lower(btrim(p_verified_email)) where id=v_actor.id returning * into v_actor;
 end if;
 select * into v_inv from public.organization_invitations
 where token_hash=encode(extensions.digest(p_token,'sha256'),'hex')
  and status='PENDING' and expires_at>now() for update;
 if v_inv.id is null or v_inv.purpose<>'MEMBER_INVITE' then raise exception 'INVITATION_INVALID_OR_EXPIRED'; end if;
 if not exists(select 1 from public.roles where id=v_inv.role_id and key in ('OPERATOR','TECHNICIAN','FINANCE','VIEWER')) then raise exception 'INVITATION_ROLE_NOT_ALLOWED'; end if;
 if lower(btrim(p_verified_email))<>lower(v_inv.email) then raise exception 'INVITATION_EMAIL_MISMATCH'; end if;
 if not exists(select 1 from public.organizations where id=v_inv.organization_id and status='ACTIVE' and onboarding_state='ACTIVE') then raise exception 'ORGANIZATION_NOT_ACTIVE'; end if;
 select * into v_membership from public.memberships
 where organization_id=v_inv.organization_id and actor_id=v_actor.id for update;
 if v_membership.id is not null then raise exception 'MEMBER_ALREADY_PRESENT'; end if;
 insert into public.memberships(organization_id,actor_id,role_id,status)
 values(v_inv.organization_id,v_actor.id,v_inv.role_id,'ACTIVE') returning * into v_membership;
 -- The existing memberships_primary_role_sync trigger creates the canonical
 -- membership_roles assignment and marks it primary.
 update public.organization_invitations set status='ACCEPTED',
  accepted_by_actor_id=v_actor.id,accepted_at=now() where id=v_inv.id;
 return jsonb_build_object('membership_id',v_membership.id,
  'organization_id',v_membership.organization_id,'status',v_membership.status);
end $member_invitation$;
revoke all on function public.server_accept_member_invitation(uuid,text,text) from public,anon,authenticated;
grant execute on function public.server_accept_member_invitation(uuid,text,text) to service_role;


create or replace function public.server_revoke_member_invitation(
 p_auth_user_id uuid,p_organization_id uuid,p_invitation_id uuid
) returns jsonb language plpgsql security definer set search_path=''
as $revoke_member_invitation$
declare v_actor_id uuid; v_inv public.organization_invitations;
begin
 if p_auth_user_id is null or p_organization_id is null or p_invitation_id is null then raise exception 'INVITATION_INPUT_REQUIRED'; end if;
 select id into v_actor_id from public.actors where auth_user_id=p_auth_user_id and status='ACTIVE';
 if v_actor_id is null then raise exception 'ACTOR_INACTIVE'; end if;
 if not private.actor_has_org_permission(v_actor_id,p_organization_id,'organization.manage')
  and not private.actor_has_org_permission(v_actor_id,p_organization_id,'organization.members.manage')
 then raise exception 'MEMBERSHIP_MANAGE_PERMISSION_REQUIRED'; end if;
 if not exists(select 1 from public.organizations where id=p_organization_id and status='ACTIVE' and onboarding_state='ACTIVE')
 then raise exception 'ORGANIZATION_NOT_ACTIVE'; end if;
 select * into v_inv from public.organization_invitations
 where id=p_invitation_id and organization_id=p_organization_id and purpose='MEMBER_INVITE'
 for update;
 if v_inv.id is null then raise exception 'INVITATION_NOT_FOUND'; end if;
 if v_inv.status<>'PENDING' then raise exception 'INVITATION_NOT_PENDING'; end if;
 update public.organization_invitations set status='REVOKED' where id=v_inv.id;
 return jsonb_build_object('invitation_id',v_inv.id,'status','REVOKED');
end
$revoke_member_invitation$;
revoke all on function public.server_revoke_member_invitation(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.server_revoke_member_invitation(uuid,uuid,uuid) to service_role;

revoke all on function public.server_create_member_invitation(uuid,uuid,text,text) from public,anon,authenticated;
revoke all on function public.server_update_organization_membership(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.server_create_member_invitation(uuid,uuid,text,text) to service_role;
grant execute on function public.server_update_organization_membership(uuid,uuid,uuid,text,text) to service_role;
