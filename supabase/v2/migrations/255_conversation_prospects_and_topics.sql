-- Conversations: who is this person, and what is the chat about.
--
-- Who: a person who writes in can be saved as a Prospect (interested, not buying yet) using
-- the contacts (parties) and relationship roles Enerlectra already has. When they buy,
-- make_party_customer turns them into a customer as before; the chat then follows them to
-- their customer record automatically and the Prospect role ends (kept as history).
-- What: a few tags per chat (Enquiry, Quote, Payment, Fault, Token), like WhatsApp labels.

alter table public.communication_contacts add column party_id uuid;
alter table public.communication_contacts
  add constraint communication_contacts_party_fkey foreign key (organization_id, party_id)
  references public.parties(organization_id, id) on delete set null (party_id);
create index communication_contacts_party_idx on public.communication_contacts (organization_id, party_id) where party_id is not null;

alter table public.communication_contacts add column topics text[] not null default '{}';
alter table public.communication_contacts add constraint communication_contacts_topics_check
  check (topics <@ array['ENQUIRY','QUOTE','PAYMENT','FAULT','TOKEN']::text[] and cardinality(topics) <= 5);

-- Save the person behind a new chat as a prospect: one contact, the Prospect role, the chat linked.
create function public.save_conversation_prospect(p_org uuid, p_actor uuid, p_contact uuid, p_name text)
returns uuid language plpgsql set search_path = '' as $$
declare
  contact public.communication_contacts%rowtype;
  new_party uuid;
  prospect_role uuid;
  allowed integer;
  phone text;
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

  phone := '+' || nullif(regexp_replace(coalesce(contact.external_contact_id, ''), '[^0-9]', '', 'g'), '');
  insert into public.parties (organization_id, party_kind, display_name, phone, metadata)
    values (p_org, 'PERSON', btrim(p_name), phone, jsonb_build_object('source', 'conversation', 'channel', contact.channel, 'savedBy', p_actor))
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
revoke all on function public.save_conversation_prospect(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.save_conversation_prospect(uuid, uuid, uuid, text) to service_role;

-- When a prospect becomes a customer (any way a customer record gets their contact), their
-- chats move to the customer record and the Prospect role ends, kept as history.
create function private.conversation_prospect_became_customer() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.party_id is null or (tg_op = 'UPDATE' and old.party_id is not distinct from new.party_id) then return new; end if;
  update public.communication_contacts c
    set customer_id = new.id, verification_status = 'VERIFIED',
        verified_by_actor_id = (c.metadata->>'prospect_saved_by')::uuid, verified_at = now(), updated_at = now()
    where c.organization_id = new.organization_id and c.party_id = new.party_id
      and c.verification_status in ('UNMATCHED', 'PENDING') and c.customer_id is null
      and c.metadata ? 'prospect_saved_by'
      and exists (select 1 from public.memberships m where m.organization_id = new.organization_id
        and m.actor_id = (c.metadata->>'prospect_saved_by')::uuid and m.status = 'ACTIVE');
  update public.party_relationships r set status = 'ENDED', valid_to = greatest(now(), r.valid_from + interval '1 second'), updated_at = now()
    where r.organization_id = new.organization_id and r.party_id = new.party_id and r.status <> 'ENDED'
      and r.relationship_type_id in (select t.id from public.party_relationship_types t where t.organization_id = new.organization_id and t.key = 'PROSPECT');
  return new;
end;
$$;
revoke all on function private.conversation_prospect_became_customer() from public, anon, authenticated;
create trigger customers_prospect_conversations after insert or update of party_id on public.customers
  for each row execute function private.conversation_prospect_became_customer();
