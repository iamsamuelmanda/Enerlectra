-- Existing prospect conversations and quotes share one party identity. No customer
-- is manufactured just to send a price; acceptance atomically uses the established
-- customer conversion, preserving every contact, message and relationship.
alter table public.quotes add column prospect_party_id uuid;
alter table public.quotes alter column customer_id drop not null;
alter table public.quotes add constraint quotes_recipient_required
  check (customer_id is not null or prospect_party_id is not null);
alter table public.quotes add constraint quotes_accepted_customer_required
  check (status <> 'ACCEPTED' or customer_id is not null);
alter table public.quotes add constraint quotes_prospect_party_fk
  foreign key (organization_id,prospect_party_id) references public.parties(organization_id,id);
-- If a quote has both identifiers they must resolve to the same business-owned party.
alter table public.customers add constraint customers_org_id_party_uniq unique (organization_id,id,party_id);
alter table public.quotes add constraint quotes_same_recipient_fk
  foreign key (organization_id,customer_id,prospect_party_id) references public.customers(organization_id,id,party_id);
create index quotes_prospect_party_idx on public.quotes(organization_id,prospect_party_id) where prospect_party_id is not null;

create or replace function public.save_quote(p_organization_id uuid, p_actor_id uuid, p_quote_id uuid, p_payload jsonb)
returns public.quotes language plpgsql security definer set search_path = '' set row_security = off as $$
declare quote public.quotes%rowtype; customer uuid; prospect uuid; candidate public.customers%rowtype; site uuid; valid date; totals record; v_currency text;
begin
  if p_organization_id is null or p_actor_id is null or p_quote_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('customerId','prospectPartyId','siteId','validUntil','currency','notes','lines')) then
    raise exception 'SALES_QUOTE_INVALID';
  end if;
  perform private.sales_guard(p_organization_id, p_actor_id);
  begin
    customer := nullif(p_payload->>'customerId', '')::uuid;
    prospect := nullif(p_payload->>'prospectPartyId', '')::uuid;
    site := nullif(p_payload->>'siteId', '')::uuid;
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
  update public.quotes set customer_id = customer, prospect_party_id = prospect, site_id = site, valid_until = valid, currency = v_currency,
    notes = nullif(btrim(coalesce(p_payload->>'notes', '')), ''), subtotal = totals.subtotal, tax_total = totals.tax_total,
    total = totals.subtotal + totals.tax_total, updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_quote_id returning * into quote;
  return quote;
end;
$$;

create or replace function public.accept_quote(p_organization_id uuid, p_actor_id uuid, p_quote_id uuid, p_invoice_id uuid, p_payload jsonb)
returns public.invoices language plpgsql security definer set search_path = '' set row_security = off as $$
declare quote public.quotes%rowtype; invoice public.invoices%rowtype; who text; ref text; due date; lines jsonb; recipient public.customers%rowtype; customer uuid;
begin
  if p_invoice_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('acceptedByName','acceptanceReference','dueDate')) then
    raise exception 'SALES_ACCEPTANCE_INVALID';
  end if;
  perform private.sales_guard(p_organization_id, p_actor_id);
  select * into invoice from public.invoices where organization_id = p_organization_id and id = p_invoice_id;
  if found then
    if invoice.quote_id is distinct from p_quote_id then raise exception 'SALES_REQUEST_CONFLICT'; end if;
    return invoice;
  end if;
  select * into quote from public.quotes where organization_id = p_organization_id and id = p_quote_id for update;
  if not found then raise exception 'SALES_QUOTE_NOT_FOUND'; end if;
  if quote.status not in ('SENT','DRAFT') then raise exception 'SALES_QUOTE_STATUS_INVALID'; end if;
  if quote.valid_until is not null and quote.valid_until < current_date then raise exception 'SALES_QUOTE_EXPIRED'; end if;
  who := btrim(coalesce(p_payload->>'acceptedByName', ''));
  if length(who) not between 2 and 200 then raise exception 'SALES_ACCEPTED_BY_REQUIRED'; end if;
  ref := nullif(btrim(coalesce(p_payload->>'acceptanceReference', '')), '');
  begin due := coalesce(nullif(p_payload->>'dueDate', '')::date, current_date + 14);
  exception when others then raise exception 'SALES_DUE_DATE_INVALID';
  end;
  customer := quote.customer_id;
  if customer is null then
    -- Conversion happens only in the same transaction as the accepted quote and
    -- invoice. The existing party conversion preserves chat and relationship history.
    select * into recipient from public.customers where organization_id=p_organization_id and party_id=quote.prospect_party_id;
    if not found then
      recipient := public.make_party_customer(p_organization_id,p_actor_id,quote.prospect_party_id);
    end if;
    if recipient.id is null or recipient.status <> 'ACTIVE' then raise exception 'SALES_CUSTOMER_INVALID'; end if;
    customer := recipient.id;
  end if;
  if not exists (select 1 from public.customers where organization_id=p_organization_id and id=customer and status='ACTIVE') then raise exception 'SALES_CUSTOMER_INVALID'; end if;
  if quote.site_id is not null and not exists (select 1 from public.sites where organization_id=p_organization_id and id=quote.site_id and status='ACTIVE' and (customer_id is null or customer_id=customer)) then raise exception 'SALES_SITE_INVALID'; end if;
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('productId', product_id, 'description', description, 'quantity', quantity, 'unitPrice', unit_price, 'taxRate', tax_rate)) order by line_number), '[]'::jsonb)
    into lines from public.sales_document_lines where organization_id = p_organization_id and document_kind = 'QUOTE' and document_id = p_quote_id;
  invoice := private.raise_invoice(p_organization_id, p_actor_id, p_invoice_id, customer, quote.site_id, quote.id, quote.currency, due,
    'From quote ' || quote.quote_number, lines, jsonb_build_object('quoteId', quote.id) || p_payload);
  update public.quotes set customer_id=customer, status = 'ACCEPTED', accepted_at = pg_catalog.now(), accepted_by_name = who, acceptance_reference = ref, updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_quote_id;
  return invoice;
end;
$$;

-- Preserve the service-only execution boundary; neither browser roles nor public callers get access.
revoke all on function public.save_quote(uuid,uuid,uuid,jsonb), public.accept_quote(uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.save_quote(uuid,uuid,uuid,jsonb), public.accept_quote(uuid,uuid,uuid,uuid,jsonb) to service_role;
