-- Saving someone from a conversation as a prospect kept the digits of their address as a phone
-- number. That is right for SMS and WhatsApp, but an email like "john99@example.com" became the
-- phone "+99". An email sender now keeps their email address instead.
create or replace function public.save_conversation_prospect(p_org uuid, p_actor uuid, p_contact uuid, p_name text)
returns uuid language plpgsql set search_path = '' as $$
declare
  contact public.communication_contacts%rowtype;
  new_party uuid;
  prospect_role uuid;
  allowed integer;
  phone text;
  email text;
begin
  if p_org is null or p_actor is null or p_contact is null or length(btrim(coalesce(p_name, ''))) not between 1 and 200 then
    raise exception 'PROSPECT_INVALID';
  end if;
  select count(distinct p.key) into allowed from public.memberships m
    join public.actors a on a.id = m.actor_id and a.status = 'ACTIVE'
    join public.membership_roles mr on mr.membership_id = m.id
    join public.role_permissions rp on rp.role_id = mr.role_id
    join public.permissions p on p.id = rp.permission_id and p.key in ('relationship.write', 'communication.read')
    where m.organization_id = p_org and m.actor_id = p_actor and m.status = 'ACTIVE';
  if allowed <> 2 then raise exception 'PROSPECT_AUTHORITY_REQUIRED'; end if;

  select * into contact from public.communication_contacts where organization_id = p_org and id = p_contact for update;
  if not found then raise exception 'PROSPECT_CONTACT_NOT_FOUND'; end if;
  if contact.customer_id is not null or contact.verification_status = 'VERIFIED' then raise exception 'PROSPECT_ALREADY_CUSTOMER'; end if;
  if contact.verification_status = 'REJECTED' then raise exception 'PROSPECT_CONTACT_IGNORED'; end if;
  if contact.party_id is not null then return contact.party_id; end if;

  if contact.channel = 'EMAIL' then
    email := nullif(lower(btrim(regexp_replace(coalesce(contact.external_contact_id, ''), '^email:', ''))), '');
  else
    phone := '+' || nullif(regexp_replace(coalesce(contact.external_contact_id, ''), '[^0-9]', '', 'g'), '');
  end if;
  insert into public.parties (organization_id, party_kind, display_name, phone, email, metadata)
    values (p_org, 'PERSON', btrim(p_name), phone, email, jsonb_build_object('source', 'conversation', 'channel', contact.channel, 'savedBy', p_actor))
    returning id into new_party;
  select id into prospect_role from public.party_relationship_types where organization_id = p_org and key = 'PROSPECT' and is_active;
  if prospect_role is not null then
    insert into public.party_relationships (organization_id, party_id, relationship_type_id, metadata)
      values (p_org, new_party, prospect_role, jsonb_build_object('source', 'conversation', 'actorId', p_actor));
  end if;
  update public.communication_contacts
    set party_id = new_party, display_name = coalesce(display_name, btrim(p_name)),
        metadata = metadata || jsonb_build_object('prospect_saved_by', p_actor, 'prospect_saved_at', now()), updated_at = now()
    where organization_id = p_org and id = p_contact;
  return new_party;
end;
$$;
