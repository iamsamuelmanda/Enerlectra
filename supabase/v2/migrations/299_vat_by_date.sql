-- 299: VAT by date, and the VAT type kept on every line.
--
-- The 2027 Budget proposes 16.5% from 1 January 2027 and an end to zero-rating of energy-saving appliances. Neither is
-- confirmed law here, so both are only PREPARED: nothing reads a change until its legal reference is recorded.
--   * vat_changes says from which day a rule applies. The day an invoice is issued decides its rate.
--   * Every new line keeps its VAT type, because zero-rated and exempt are both 0% but are not the same to ZRA.
--   * Existing lines are left exactly as they are. Credit notes use the rate of the invoice they correct.
--   * An invoice is dated by the day in Zambia. It was dated by UTC, which is still yesterday for two hours.
begin;
set local lock_timeout = '5s';

create table public.vat_changes (
  kind text not null check (kind in ('STANDARD_RATE','ZERO_RATING_REVIEW')),
  effective_from date not null,
  -- For ZERO_RATING_REVIEW there is no rate: what was called zero-rated before must be chosen again.
  rate numeric(5,2) check (rate > 0 and rate <= 100),
  source text not null check (length(btrim(source)) between 1 and 500),
  legal_reference text check (length(btrim(legal_reference)) between 5 and 500),
  confirmed_at timestamptz,
  -- When the tax invoice provider was seen charging this rate for real. Until then no real tax invoice goes out at it.
  provider_ready_at timestamptz,
  primary key (kind, effective_from),
  check ((kind = 'STANDARD_RATE') = (rate is not null)),
  check ((confirmed_at is null) = (legal_reference is null))
);
alter table public.vat_changes enable row level security;
alter table public.vat_changes force row level security;
create policy vat_changes_service_only on public.vat_changes for select to service_role using (true);
revoke all on public.vat_changes from public, anon, authenticated, service_role;
-- The app reads this and can never change it.
grant select on public.vat_changes to service_role;

insert into public.vat_changes (kind, effective_from, rate, source, legal_reference, confirmed_at, provider_ready_at) values
  ('STANDARD_RATE', '2000-01-01', 16, 'The rate in force when Enerlectra began. The date only means "before any change below".', 'Value Added Tax Act, standard rate', now(), now()),
  ('STANDARD_RATE', '2027-01-01', 16.5, 'ZRA 2027 Budget Highlights; National Assembly Bill 83 of 2026. Not confirmed as law.', null, null, null);
insert into public.vat_changes (kind, effective_from, source) values
  ('ZERO_RATING_REVIEW', '2027-01-01', 'ZRA 2027 Budget Highlights: end of zero-rating of energy-saving appliances. Not confirmed as law, and the products are not listed.');

create function public.standard_vat_rate(p_day date) returns numeric
language sql stable security definer set search_path = '' as $$
  select c.rate from public.vat_changes c where c.kind = 'STANDARD_RATE' and c.confirmed_at is not null and c.effective_from <= p_day
   order by c.effective_from desc limit 1
$$;

create function private.former_vat_rate(p_rate numeric, p_day date) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.vat_changes c where c.kind = 'STANDARD_RATE' and c.confirmed_at is not null and c.effective_from <= p_day and c.rate = p_rate)
     and p_rate is distinct from public.standard_vat_rate(p_day)
$$;

-- The day from which an older "zero-rated" choice no longer counts. Confirmed late, it starts on the day it was confirmed.
create function public.zero_rating_review_day(p_day date) returns date
language sql stable security definer set search_path = '' as $$
  select max(greatest(c.effective_from, (c.confirmed_at at time zone 'Africa/Lusaka')::date)) from public.vat_changes c
   where c.kind = 'ZERO_RATING_REVIEW' and c.confirmed_at is not null and c.effective_from <= p_day
$$;

alter table public.sales_document_lines add column vat_category text check (vat_category in ('A','C3','D')),
  add column vat_checked_on date;
alter table public.sales_document_lines add constraint sales_document_lines_vat_type_rate check (vat_category is null or (vat_category = 'A') = (tax_rate > 0));
alter table public.invoices alter column issue_date set default ((now() at time zone 'Africa/Lusaka')::date);

create function private.quote_vat_outdated(p_organization_id uuid, p_quote_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.sales_document_lines l, (select (pg_catalog.now() at time zone 'Africa/Lusaka')::date as today) d
   where l.organization_id = p_organization_id and l.document_kind = 'QUOTE' and l.document_id = p_quote_id
     and ((l.vat_category = 'A' and l.tax_rate <> public.standard_vat_rate(d.today))
       or (l.vat_category is null and private.former_vat_rate(l.tax_rate, d.today))
       -- Zero-rated then, or 0% from before the type was kept, so nobody knows.
       or (l.tax_rate = 0 and (l.vat_category = 'C3' or (l.vat_category is null and l.vat_checked_on is null))
           and coalesce(l.vat_checked_on, '-infinity'::date) < public.zero_rating_review_day(d.today))))
$$;

-- Run by the database owner once the law is published, never by the app. Gives back what was issued under the old
-- rule since the change began, because those invoices need correcting.
create function private.confirm_vat_change(p_kind text, p_prepared_from date, p_starts_on date, p_legal_reference text)
returns table (organization_id uuid, invoice_number text, issue_date date) language plpgsql security invoker set search_path = '' as $$
begin
  if length(btrim(coalesce(p_legal_reference, ''))) < 5 or p_starts_on is null then raise exception 'VAT_LEGAL_REFERENCE_REQUIRED'; end if;
  update public.vat_changes c set effective_from = p_starts_on, legal_reference = btrim(p_legal_reference), confirmed_at = pg_catalog.now()
   where c.kind = p_kind and c.effective_from = p_prepared_from and c.confirmed_at is null;
  if not found then raise exception 'VAT_CHANGE_NOT_PREPARED'; end if;
  return query select i.organization_id, i.invoice_number, i.issue_date from public.invoices i
   where i.status = 'ISSUED' and i.issue_date >= p_starts_on and exists (select 1 from public.sales_document_lines l
     where l.organization_id = i.organization_id and l.document_kind = 'INVOICE' and l.document_id = i.id
       and case when p_kind = 'STANDARD_RATE' then private.former_vat_rate(l.tax_rate, i.issue_date) else l.tax_rate = 0 and l.vat_category is distinct from 'D' end)
   order by 1, 2;
end $$;

CREATE OR REPLACE FUNCTION private.write_sales_lines(p_organization_id uuid, p_kind text, p_document_id uuid, p_lines jsonb, OUT subtotal numeric, OUT tax_total numeric)
 RETURNS record
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare line jsonb; n integer := 0; qty numeric; price numeric; rate numeric; product uuid; description text; line_sub numeric; line_tax numeric;
  category text; today date := (pg_catalog.now() at time zone 'Africa/Lusaka')::date; standard numeric := public.standard_vat_rate((pg_catalog.now() at time zone 'Africa/Lusaka')::date);
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 200 then raise exception 'SALES_LINES_REQUIRED'; end if;
  delete from public.sales_document_lines where organization_id = p_organization_id and document_kind = p_kind and document_id = p_document_id;
  subtotal := 0; tax_total := 0;
  for line in select value from jsonb_array_elements(p_lines) loop
    n := n + 1;
    if jsonb_typeof(line) is distinct from 'object' or exists (select 1 from jsonb_object_keys(line) k where k not in ('productId','description','quantity','unitPrice','taxRate','vatCategory')) then
      raise exception 'SALES_LINE_INVALID';
    end if;
    begin
      qty := (line->>'quantity')::numeric; price := (line->>'unitPrice')::numeric; rate := (line->>'taxRate')::numeric; category := nullif(line->>'vatCategory', '');
      product := nullif(line->>'productId', '')::uuid;
    exception when others then raise exception 'SALES_LINE_INVALID';
    end;
    -- The date decides the standard rate, not the screen. A screen or a quote still showing another rate is told, so
    -- a total never changes without anyone seeing it.
    if category is not null and category not in ('A','C3','D') then raise exception 'SALES_LINE_INVALID'; end if;
    if category = 'A' then
      if rate is not null and rate <> standard then raise exception 'SALES_VAT_RATE_CHANGED'; end if;
      rate := standard;
    elsif category is not null then
      if coalesce(rate, 0) <> 0 then raise exception 'SALES_LINE_INVALID'; end if;
      rate := 0;
    else
      rate := coalesce(rate, 0);
      if rate = standard then category := 'A';
      elsif private.former_vat_rate(rate, today) then raise exception 'SALES_VAT_RATE_CHANGED';
      end if;
    end if;
    description := btrim(coalesce(line->>'description', ''));
    if product is not null then
      if description = '' then select name into description from public.stock_products where organization_id = p_organization_id and id = product; end if;
      if not exists (select 1 from public.stock_products where organization_id = p_organization_id and id = product) then raise exception 'SALES_PRODUCT_INVALID'; end if;
    end if;
    if description is null or length(description) not between 1 and 300 or qty is null or qty <= 0 or qty > 1000000 or qty <> round(qty, 3)
      or price is null or price < 0 or price > 1e10 or price <> round(price, 2) or rate < 0 or rate > 100 then
      raise exception 'SALES_LINE_INVALID';
    end if;
    line_sub := round(qty * price, 2);
    line_tax := round(line_sub * rate / 100, 2);
    insert into public.sales_document_lines (organization_id, document_kind, document_id, line_number, product_id, description, quantity, unit_price, tax_rate, line_subtotal, line_tax, vat_category, vat_checked_on)
    values (p_organization_id, p_kind, p_document_id, n, product, description, qty, price, rate, line_sub, line_tax, category, today);
    subtotal := subtotal + line_sub; tax_total := tax_total + line_tax;
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public.accept_quote(p_organization_id uuid, p_actor_id uuid, p_quote_id uuid, p_invoice_id uuid, p_payload jsonb)
 RETURNS invoices
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET row_security TO 'off'
AS $function$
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
  -- The customer agreed to a total. If VAT has changed since, they need to see the new one first.
  if private.quote_vat_outdated(p_organization_id, p_quote_id) then raise exception 'SALES_QUOTE_VAT_CHANGED'; end if;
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
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('productId', product_id, 'description', description, 'quantity', quantity, 'unitPrice', unit_price, 'taxRate', tax_rate, 'vatCategory', vat_category)) order by line_number), '[]'::jsonb)
    into lines from public.sales_document_lines where organization_id = p_organization_id and document_kind = 'QUOTE' and document_id = p_quote_id;
  invoice := private.raise_invoice(p_organization_id, p_actor_id, p_invoice_id, customer, quote.site_id, quote.id, quote.currency, due,
    'From quote ' || quote.quote_number, lines, jsonb_build_object('quoteId', quote.id) || p_payload);
  update public.quotes set customer_id=customer, status = 'ACCEPTED', accepted_at = pg_catalog.now(), accepted_by_name = who, acceptance_reference = ref, updated_at = pg_catalog.now()
  where organization_id = p_organization_id and id = p_quote_id;
  return invoice;
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_credit_note(p_organization_id uuid, p_actor_id uuid, p_credit_id uuid, p_payload jsonb)
 RETURNS credit_notes
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET row_security TO 'off'
AS $function$
declare note public.credit_notes%rowtype; invoice public.invoices%rowtype; inv_line public.sales_document_lines%rowtype; ob public.collection_obligations%rowtype;
  line jsonb; line_no integer; qty numeric; restock_qty numeric; restock uuid; cond text; reason text; sub numeric := 0; tax numeric := 0; line_sub numeric; credited numeric;
  outstanding numeric; reduce numeric; movement uuid; n integer := 0;
begin
  if p_organization_id is null or p_actor_id is null or p_credit_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('invoiceId','reason','lines','restockLocationId','condition')) then
    raise exception 'SALES_CREDIT_INVALID';
  end if;
  perform private.sales_guard(p_organization_id, p_actor_id);
  select * into note from public.credit_notes where organization_id = p_organization_id and id = p_credit_id;
  if found then return note; end if;
  begin
    select * into invoice from public.invoices where organization_id = p_organization_id and id = (p_payload->>'invoiceId')::uuid for update;
    restock := nullif(p_payload->>'restockLocationId', '')::uuid;
  exception when others then raise exception 'SALES_CREDIT_INVALID';
  end;
  cond := coalesce(nullif(p_payload->>'condition', ''), 'GOOD');
  reason := btrim(coalesce(p_payload->>'reason', ''));
  if invoice.id is null then raise exception 'SALES_INVOICE_NOT_FOUND'; end if;
  if invoice.status <> 'ISSUED' then raise exception 'SALES_INVOICE_VOID'; end if;
  if length(reason) not between 3 and 1000 then raise exception 'SALES_REASON_REQUIRED'; end if;
  if cond not in ('GOOD','FAULTY') then raise exception 'SALES_CREDIT_INVALID'; end if;
  if restock is not null and not private.stock_actor_can(p_organization_id, p_actor_id, 'stock.write') then raise exception 'STOCK_AUTHORITY_REQUIRED'; end if;
  if jsonb_typeof(p_payload->'lines') is distinct from 'array' or jsonb_array_length(p_payload->'lines') < 1 then raise exception 'SALES_LINES_REQUIRED'; end if;
  for line in select value from jsonb_array_elements(p_payload->'lines') loop
    begin line_no := (line->>'lineNumber')::integer; qty := (line->>'quantity')::numeric;
    exception when others then raise exception 'SALES_LINE_INVALID';
    end;
    select * into inv_line from public.sales_document_lines where organization_id = p_organization_id and document_kind = 'INVOICE'
      and document_id = invoice.id and line_number = line_no for update;
    if not found or qty is null or qty <= 0 or qty <> round(qty, 3) then raise exception 'SALES_LINE_INVALID'; end if;
    if qty > inv_line.quantity - inv_line.quantity_credited then raise exception 'SALES_OVER_CREDIT'; end if;
    -- Always the VAT the invoice charged, whatever the rate is today. Worked out as "credited after" less "credited
    -- before", so crediting a line in parts returns exactly what the line charged and never a ngwee more.
    credited := inv_line.quantity_credited;
    line_sub := round((credited + qty) * inv_line.unit_price, 2) - round(credited * inv_line.unit_price, 2);
    sub := sub + line_sub;
    tax := tax + round(round((credited + qty) * inv_line.unit_price, 2) * inv_line.tax_rate / 100, 2)
      - round(round(credited * inv_line.unit_price, 2) * inv_line.tax_rate / 100, 2);
    update public.sales_document_lines set quantity_credited = quantity_credited + qty
    where organization_id = p_organization_id and document_kind = 'INVOICE' and document_id = invoice.id and line_number = line_no;
    -- Goods that were delivered can come back into stock with the credit.
    if restock is not null and inv_line.product_id is not null then
      restock_qty := least(qty, inv_line.quantity_delivered - inv_line.quantity_restocked);
      if restock_qty > 0 then
        n := n + 1;
        movement := private.derived_uuid(p_credit_id, 'restock-' || line_no);
        perform public.record_stock_movement(p_organization_id, p_actor_id, movement, jsonb_strip_nulls(jsonb_build_object('productId', inv_line.product_id,
          'movementType', 'RETURN', 'quantity', restock_qty, 'toLocationId', restock, 'condition', cond, 'serialNumbers', line->'serialNumbers',
          'referenceType', 'CUSTOMER', 'referenceId', invoice.customer_id)));
        perform private.tag_stock_movement(p_organization_id, movement, 'CREDIT_NOTE', p_credit_id);
        update public.sales_document_lines set quantity_restocked = quantity_restocked + restock_qty
        where organization_id = p_organization_id and document_kind = 'INVOICE' and document_id = invoice.id and line_number = line_no;
      end if;
    end if;
  end loop;
  -- First reduce what is still owed; anything already paid beyond that is a refund due.
  select * into ob from public.collection_obligations where organization_id = p_organization_id and id = invoice.collection_obligation_id for update;
  outstanding := greatest(ob.amount_due - ob.amount_allocated, 0);
  reduce := least(sub + tax, outstanding);
  if reduce > 0 then
    if ob.amount_due - reduce = 0 then
      update public.collection_obligations set status = 'CANCELLED', updated_at = pg_catalog.now(),
        metadata = metadata || jsonb_build_object('creditedBy', p_credit_id) where organization_id = p_organization_id and id = ob.id;
    else
      update public.collection_obligations set amount_due = amount_due - reduce,
        status = case when amount_allocated >= amount_due - reduce then 'PAID' else status end, updated_at = pg_catalog.now(),
        metadata = metadata || jsonb_build_object('creditedBy', p_credit_id) where organization_id = p_organization_id and id = ob.id;
    end if;
  end if;
  insert into public.credit_notes (id, organization_id, credit_number, invoice_id, customer_id, reason, subtotal, tax_total, total, reduced_balance, refund_due, refund_status, request_payload, created_by_actor_id)
  values (p_credit_id, p_organization_id, private.next_sales_number(p_organization_id, 'CREDIT_NOTE'), invoice.id, invoice.customer_id, reason, sub, tax, sub + tax,
    reduce, sub + tax - reduce, case when sub + tax - reduce > 0 then 'DUE' else 'NONE' end, p_payload, p_actor_id)
  returning * into note;
  return note;
end;
$function$;

revoke all on function private.former_vat_rate(numeric,date), private.quote_vat_outdated(uuid,uuid), private.confirm_vat_change(text,date,date,text) from public, anon, authenticated, service_role;
revoke all on function public.standard_vat_rate(date), public.zero_rating_review_day(date) from public, anon, authenticated;
grant execute on function public.standard_vat_rate(date), public.zero_rating_review_day(date) to service_role;

commit;
