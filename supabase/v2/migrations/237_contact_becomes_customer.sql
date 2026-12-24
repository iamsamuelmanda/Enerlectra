-- 237: One customer list. A contact can become a customer without a duplicate.
--
-- Every customer already has a linked contact (party, migration 151), so the
-- Customers screen now shows one list of contacts with their roles. Until now,
-- adding a customer always created a new contact, so a supplier, payer or site
-- owner who started buying had to be entered twice.
-- - customers_sync_party: a new customer row may name an existing contact
--   (party_id) in the same organisation that is not yet a customer; that contact
--   is linked instead of creating another one. Its own reference is kept.
-- - make_party_customer: turns a contact into a customer and records the
--   Customer role. Repeating it returns the same customer.

create or replace function public.sync_customer_party()
returns trigger
language plpgsql
security definer
set search_path = ''
set row_security = off
as $function$
declare
  v_party_id uuid;
begin
  if tg_op = 'INSERT' then
    if new.party_id is not null then
      update public.parties
      set metadata = metadata || pg_catalog.jsonb_build_object('legacy_customer_id', new.id, 'became_customer_at', pg_catalog.now()),
          updated_at = pg_catalog.now()
      where id = new.party_id
        and organization_id = new.organization_id
        and not (metadata ? 'legacy_customer_id')
        and not exists (select 1 from public.customers c where c.organization_id = new.organization_id and c.party_id = new.party_id);
      if not found then
        raise exception 'CUSTOMER_PARTY_LINK_INVALID';
      end if;
      return new;
    end if;
    insert into public.parties (
      organization_id, party_kind, display_name, email, phone, external_ref, metadata
    ) values (
      new.organization_id, 'UNCLASSIFIED', new.name, new.email, new.phone,
      case when new.external_ref is null then null else 'legacy-customer:' || new.external_ref end,
      pg_catalog.jsonb_build_object('source','customers','legacy_customer_id',new.id)
    ) returning id into v_party_id;
    new.party_id := v_party_id;
    return new;
  end if;

  if new.party_id is null then
    raise exception 'CUSTOMER_PARTY_LINK_REQUIRED';
  end if;

  update public.parties
  set display_name = new.name,
      email = new.email,
      phone = new.phone,
      -- A contact that became a customer keeps its own reference until the customer gets one.
      external_ref = case
        when new.external_ref is not null then 'legacy-customer:' || new.external_ref
        when old.external_ref is null then external_ref
        else null end,
      updated_at = pg_catalog.now()
  where id = new.party_id
    and organization_id = new.organization_id
    and metadata->>'legacy_customer_id' = new.id::text;

  if not found then
    raise exception 'CUSTOMER_PARTY_LINK_INVALID';
  end if;
  return new;
end;
$function$;

revoke all on function public.sync_customer_party() from public, anon, authenticated;

create or replace function public.make_party_customer(
  p_organization_id uuid, p_actor_id uuid, p_party_id uuid
) returns public.customers
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  contact public.parties%rowtype;
  customer public.customers%rowtype;
  customer_role uuid;
  permission_count integer;
begin
  if p_organization_id is null or p_actor_id is null or p_party_id is null then
    raise exception 'CONTACT_CUSTOMER_INVALID';
  end if;
  select count(distinct p.key) into permission_count from public.memberships m
  join public.actors a on a.id = m.actor_id and a.status = 'ACTIVE'
  join public.organizations o on o.id = m.organization_id and o.status = 'ACTIVE'
  join public.membership_roles mr on mr.membership_id = m.id
  join public.role_permissions rp on rp.role_id = mr.role_id
  join public.permissions p on p.id = rp.permission_id and p.key in ('customer.write','relationship.write')
  where m.organization_id = p_organization_id and m.actor_id = p_actor_id and m.status = 'ACTIVE';
  if permission_count <> 2 then raise exception 'CONTACT_CUSTOMER_AUTHORITY_REQUIRED'; end if;

  select * into contact from public.parties where organization_id = p_organization_id and id = p_party_id for update;
  if not found then raise exception 'CONTACT_CUSTOMER_NOT_FOUND'; end if;

  select * into customer from public.customers where organization_id = p_organization_id and party_id = p_party_id;
  if not found then
    insert into public.customers (organization_id, party_id, name, email, phone, status, metadata)
    values (p_organization_id, p_party_id, contact.display_name, contact.email, contact.phone, 'ACTIVE',
            pg_catalog.jsonb_build_object('source', 'contact', 'createdBy', p_actor_id))
    returning * into customer;
  end if;

  select id into customer_role from public.party_relationship_types
  where organization_id = p_organization_id and key = 'CUSTOMER' and is_active;
  if customer_role is not null and not exists (
    select 1 from public.party_relationships
    where organization_id = p_organization_id and party_id = p_party_id and relationship_type_id = customer_role and status = 'ACTIVE'
  ) then
    insert into public.party_relationships (organization_id, party_id, relationship_type_id, metadata)
    values (p_organization_id, p_party_id, customer_role, pg_catalog.jsonb_build_object('source', 'make_party_customer', 'actorId', p_actor_id));
  end if;
  return customer;
end;
$function$;

revoke all on function public.make_party_customer(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.make_party_customer(uuid, uuid, uuid) to service_role;
