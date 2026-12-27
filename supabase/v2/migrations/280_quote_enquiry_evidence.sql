-- Keep the exact customer enquiry with its existing quote without copying private
-- conversation text into a quote/review/invoice. Customer and prospect identity
-- checks happen again on every save/read, not merely in the UI.
alter table public.quotes add column source_enquiry_message_id uuid;
alter table public.quotes add constraint quotes_source_enquiry_fk
  foreign key (organization_id,source_enquiry_message_id)
  references public.communication_messages(organization_id,id) on delete set null (source_enquiry_message_id);
create index quotes_source_enquiry_idx on public.quotes(organization_id,source_enquiry_message_id)
  where source_enquiry_message_id is not null;

create function private.quote_enquiry_matches(p_org uuid,p_message uuid,p_customer uuid,p_prospect uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(
   select 1 from public.communication_messages m
   join public.communication_contacts c on c.organization_id=m.organization_id and c.id=m.contact_id
   where m.organization_id=p_org and m.id=p_message and m.direction='INBOUND'
     and ((p_customer is not null and c.customer_id=p_customer and c.verification_status='VERIFIED')
       or (p_customer is null and p_prospect is not null and c.party_id=p_prospect
           and c.customer_id is null and c.verification_status in ('UNMATCHED','PENDING')))
 );
$$;
revoke all on function private.quote_enquiry_matches(uuid,uuid,uuid,uuid) from public,anon,authenticated;

create function public.read_quote_enquiry(p_org uuid,p_actor uuid,p_message uuid,p_customer uuid,p_prospect uuid)
returns jsonb language plpgsql stable security definer set search_path='' set row_security=off as $$
begin
 if not private.stock_actor_can(p_org,p_actor,'communication.read')
   or not (private.stock_actor_can(p_org,p_actor,'sales.read') or private.stock_actor_can(p_org,p_actor,'sales.write'))
 then return null; end if;
 if not private.quote_enquiry_matches(p_org,p_message,p_customer,p_prospect) then return null; end if;
 return (select jsonb_build_object('id',m.id,'channel',m.channel,'text',m.text_body,'at',m.occurred_at)
   from public.communication_messages m where m.organization_id=p_org and m.id=p_message);
end;
$$;
revoke all on function public.read_quote_enquiry(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_quote_enquiry(uuid,uuid,uuid,uuid,uuid) to service_role;

create or replace function public.save_quote(p_organization_id uuid, p_actor_id uuid, p_quote_id uuid, p_payload jsonb)
returns public.quotes language plpgsql security definer set search_path = '' set row_security = off as $$
declare quote public.quotes%rowtype; customer uuid; prospect uuid; candidate public.customers%rowtype; site uuid; valid date; totals record; v_currency text; enquiry uuid;
begin
  if p_organization_id is null or p_actor_id is null or p_quote_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('customerId','prospectPartyId','siteId','validUntil','currency','notes','lines','sourceEnquiryMessageId')) then
    raise exception 'SALES_QUOTE_INVALID';
  end if;
  perform private.sales_guard(p_organization_id, p_actor_id);
  begin
    customer := nullif(p_payload->>'customerId', '')::uuid;
    prospect := nullif(p_payload->>'prospectPartyId', '')::uuid;
    site := nullif(p_payload->>'siteId', '')::uuid;
    enquiry := nullif(p_payload->>'sourceEnquiryMessageId', '')::uuid;
    valid := nullif(p_payload->>'validUntil', '')::date;
  exception when others then raise exception 'SALES_QUOTE_INVALID';
  end;
  v_currency := coalesce(nullif(p_payload->>'currency', ''), 'ZMW');
  if v_currency !~ '^[A-Z]{3}$' then raise exception 'SALES_QUOTE_INVALID'; end if;
  if (customer is null) = (prospect is null) then raise exception 'SALES_QUOTE_RECIPIENT_REQUIRED'; end if;
  if prospect is not null then
    if not private.stock_actor_can(p_organization_id,p_actor_id,'relationship.read') then raise exception 'SALES_PROSPECT_AUTHORITY_REQUIRED'; end if;
    if not exists (select 1 from public.parties where organization_id=p_organization_id and id=prospect) then raise exception 'SALES_PROSPECT_INVALID'; end if;
    select * into candidate from public.customers where organization_id=p_organization_id and party_id=prospect;
    if found then
      if candidate.status <> 'ACTIVE' then raise exception 'SALES_CUSTOMER_INVALID'; end if;
      customer := candidate.id;
    elsif not exists (select 1 from public.party_relationships r join public.party_relationship_types t
      on t.organization_id=r.organization_id and t.id=r.relationship_type_id
      where r.organization_id=p_organization_id and r.party_id=prospect and r.status='ACTIVE' and t.key='PROSPECT' and t.is_active) then
      raise exception 'SALES_PROSPECT_INVALID';
    end if;
  elsif not exists (select 1 from public.customers where organization_id = p_organization_id and id = customer and status = 'ACTIVE') then
    raise exception 'SALES_CUSTOMER_INVALID';
  end if;
  if site is not null and not exists (select 1 from public.sites where organization_id = p_organization_id and id = site and status = 'ACTIVE' and (customer_id is null or customer_id = customer)) then raise exception 'SALES_SITE_INVALID'; end if;
  select * into quote from public.quotes where organization_id = p_organization_id and id = p_quote_id for update;
  if found and quote.status <> 'DRAFT' then raise exception 'SALES_QUOTE_NOT_DRAFT'; end if;
  if enquiry is not null then
    if not private.stock_actor_can(p_organization_id,p_actor_id,'communication.read') then raise exception 'SALES_ENQUIRY_AUTHORITY_REQUIRED'; end if;
    if not private.quote_enquiry_matches(p_organization_id,enquiry,customer,prospect) then raise exception 'SALES_ENQUIRY_INVALID'; end if;
  elsif found and private.quote_enquiry_matches(p_organization_id,quote.source_enquiry_message_id,customer,prospect) then
    enquiry := quote.source_enquiry_message_id;
  end if;
  if not found then
    insert into public.quotes (id, organization_id, quote_number, customer_id, prospect_party_id, site_id, valid_until, currency, notes, created_by_actor_id)
    values (p_quote_id, p_organization_id, private.next_sales_number(p_organization_id, 'QUOTE'), customer, prospect, site, valid, v_currency,
      nullif(btrim(coalesce(p_payload->>'notes', '')), ''), p_actor_id)
    returning * into quote;
  elsif prospect is null and quote.prospect_party_id is not null and exists (select 1 from public.customers c where c.organization_id=p_organization_id and c.id=customer and c.party_id=quote.prospect_party_id) then
    -- Preserve the origin of a quote that is now linked to that same customer.
    prospect := quote.prospect_party_id;
  end if;
  select * into totals from private.write_sales_lines(p_organization_id, 'QUOTE', p_quote_id, p_payload->'lines');
  update public.quotes set customer_id = customer, prospect_party_id = prospect, source_enquiry_message_id = enquiry, site_id = site, valid_until = valid, currency = v_currency,
    notes = nullif(btrim(coalesce(p_payload->>'notes', '')), ''), subtotal = totals.subtotal, tax_total = totals.tax_total,
    total = totals.subtotal + totals.tax_total, updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_quote_id returning * into quote;
  return quote;
end;
$$;

