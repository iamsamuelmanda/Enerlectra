-- A customer response records evidence against a sent revision. It never raises
-- an invoice, changes stock, starts an installation, or verifies a signer.
create table public.quote_customer_review_links(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,quote_id uuid not null,quote_version timestamptz not null,
 token_hash text not null unique check(token_hash~'^[a-f0-9]{64}$'),
 created_by uuid not null,created_at timestamptz not null default now(),expires_at timestamptz not null,
 revoked_at timestamptz,revoked_by uuid,
 decision text check(decision in ('APPROVED','DECLINED')),decided_at timestamptz,decided_by_name text,
 finalized_invoice_id uuid,
 foreign key(organization_id,quote_id) references public.quotes(organization_id,id),
 foreign key(organization_id,finalized_invoice_id) references public.invoices(organization_id,id),
 check(expires_at>created_at),
 check((revoked_at is null and revoked_by is null) or (revoked_at is not null and revoked_by is not null)),
 check((decision is null and decided_at is null and decided_by_name is null) or
       (decision is not null and decided_at is not null and decided_by_name is not null and length(btrim(decided_by_name)) between 2 and 100))
);
create index quote_customer_review_quote_idx on public.quote_customer_review_links(organization_id,quote_id,created_at desc);
alter table public.quote_customer_review_links enable row level security;
alter table public.quote_customer_review_links force row level security;
revoke all on public.quote_customer_review_links from public,anon,authenticated,service_role;
grant select(id,organization_id,quote_id,quote_version,created_at,expires_at,revoked_at,decision,decided_at,decided_by_name,finalized_invoice_id)
 on public.quote_customer_review_links to service_role;

create function public.issue_quote_customer_review(p_org uuid,p_actor uuid,p_quote uuid,p_version timestamptz,p_token_hash text)
returns jsonb language plpgsql security definer set search_path='' set row_security=off as $$
declare q public.quotes%rowtype;v_now timestamptz:=clock_timestamp();v_expiry timestamptz;v_id uuid;
begin
 perform private.sales_guard(p_org,p_actor);
 select * into q from public.quotes where organization_id=p_org and id=p_quote for update;
 if not found or q.status<>'SENT' or q.updated_at is distinct from p_version or q.total<=0 or
   (q.valid_until is not null and q.valid_until<(v_now at time zone 'Africa/Lusaka')::date)
 then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
 if exists(select 1 from public.quote_customer_review_links where organization_id=p_org and quote_id=p_quote and quote_version=q.updated_at and decision is not null)
 then raise exception 'QUOTE_REVIEW_ALREADY_DECIDED';end if;
 v_expiry:=v_now+interval '7 days';
 if q.valid_until is not null then v_expiry:=least(v_expiry,(q.valid_until+1)::timestamp at time zone 'Africa/Lusaka');end if;
 update public.quote_customer_review_links set revoked_at=v_now,revoked_by=p_actor
  where organization_id=p_org and quote_id=p_quote and revoked_at is null and decision is null;
 insert into public.quote_customer_review_links(organization_id,quote_id,quote_version,token_hash,created_by,created_at,expires_at)
 values(p_org,p_quote,q.updated_at,p_token_hash,p_actor,v_now,v_expiry) returning id into v_id;
 return jsonb_build_object('id',v_id,'expiresAt',v_expiry);
end $$;

create function public.revoke_quote_customer_review(p_org uuid,p_actor uuid,p_quote uuid,p_link uuid)
returns boolean language plpgsql security definer set search_path='' set row_security=off as $$
begin
 perform private.sales_guard(p_org,p_actor);
 perform 1 from public.quotes where organization_id=p_org and id=p_quote for update;
 if not found then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
 update public.quote_customer_review_links set revoked_at=coalesce(revoked_at,clock_timestamp()),revoked_by=coalesce(revoked_by,p_actor)
  where organization_id=p_org and quote_id=p_quote and id=p_link and decision is null;
 if not found then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
 return true;
end $$;

-- Resolve or decide with the same row-lock order as issuance and finalization.
-- Only the canonical public projection leaves this function; never identifiers,
-- customer/site data, staff notes, inventory, token hash, or claimed signer name.
create function public.respond_to_quote_review(p_token_hash text,p_decision text default null,p_name text default null)
returns jsonb language plpgsql security definer set search_path='' set row_security=off as $$
declare l public.quote_customer_review_links%rowtype;q public.quotes%rowtype;v_lines jsonb;v_business text;
begin
 if p_token_hash is null or p_token_hash!~'^[a-f0-9]{64}$' then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
 select * into l from public.quote_customer_review_links where token_hash=p_token_hash;
 if not found then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
 select * into q from public.quotes where organization_id=l.organization_id and id=l.quote_id for update;
 if not found then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
 select * into l from public.quote_customer_review_links where id=l.id and token_hash=p_token_hash for update;
 if not found or l.revoked_at is not null or l.expires_at<=clock_timestamp() then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
 if not exists(select 1 from public.organizations where id=l.organization_id and status='ACTIVE') or
    not exists(select 1 from public.organization_capabilities where organization_id=l.organization_id and capability_key='SALES' and status='ENABLED')
 then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
 if l.decision is not null then
  if p_decision is not null and (p_decision is distinct from l.decision or btrim(p_name) is distinct from l.decided_by_name) then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
  return jsonb_build_object('decision',l.decision,'decidedAt',l.decided_at);
 end if;
 if q.status<>'SENT' or q.updated_at is distinct from l.quote_version or
  (q.valid_until is not null and q.valid_until<(clock_timestamp() at time zone 'Africa/Lusaka')::date)
 then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
 if p_decision is not null then
  if p_decision not in ('APPROVED','DECLINED') or length(btrim(coalesce(p_name,''))) not between 2 and 100
   or p_name~'[[:cntrl:]]' then raise exception 'QUOTE_REVIEW_INVALID';end if;
  update public.quote_customer_review_links set decision=p_decision,decided_at=clock_timestamp(),decided_by_name=btrim(p_name)
   where id=l.id returning * into l;
  return jsonb_build_object('decision',l.decision,'decidedAt',l.decided_at);
 end if;
 select name into v_business from public.organizations where id=l.organization_id;
 select coalesce(jsonb_agg(jsonb_build_object('description',description,'quantity',quantity,
  'unitPrice',unit_price,'lineTotal',line_subtotal+line_tax) order by line_number),'[]'::jsonb)
 into v_lines from public.sales_document_lines where organization_id=l.organization_id and document_kind='QUOTE' and document_id=l.quote_id;
 return jsonb_build_object('businessName',v_business,'quoteNumber',q.quote_number,'currency',q.currency,'subtotal',q.subtotal,
  'tax',q.tax_total,'total',q.total,'expiresAt',l.expires_at,'lines',v_lines);
end $$;

create function public.finalize_quote_customer_review(p_org uuid,p_actor uuid,p_quote uuid,p_link uuid,p_due date)
returns public.invoices language plpgsql security definer set search_path='' set row_security=off as $$
declare q public.quotes%rowtype;l public.quote_customer_review_links%rowtype;v_invoice public.invoices%rowtype;
begin
 perform private.sales_guard(p_org,p_actor);
 if not exists(select 1 from public.organization_capabilities where organization_id=p_org and capability_key='COLLECTIONS' and status='ENABLED')
 then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
 select * into q from public.quotes where organization_id=p_org and id=p_quote for update;
 if not found then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
 select * into l from public.quote_customer_review_links where organization_id=p_org and quote_id=p_quote and id=p_link for update;
 if not found or l.revoked_at is not null or l.decision is distinct from 'APPROVED' then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
 if l.finalized_invoice_id is not null then
  select * into v_invoice from public.invoices where organization_id=p_org and id=l.finalized_invoice_id;
  if not found or v_invoice.status='VOID' then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
  return v_invoice;
 end if;
 if q.status<>'SENT' or q.updated_at is distinct from l.quote_version then raise exception 'QUOTE_REVIEW_UNAVAILABLE';end if;
 -- The customer's approval may be retained beyond link expiry. Existing native
 -- acceptance rules still enforce the quote's validity and invoice due date.
 perform set_config('enerlectra.quote_review_finalize',l.id::text,true);
 select * into v_invoice from public.accept_quote(p_org,p_actor,p_quote,l.id,
  jsonb_build_object('acceptedByName',l.decided_by_name,'acceptanceReference','Customer review '||l.id,'dueDate',p_due));
 update public.quote_customer_review_links set finalized_invoice_id=v_invoice.id where id=l.id;
 return v_invoice;
end $$;
revoke all on function public.issue_quote_customer_review(uuid,uuid,uuid,timestamptz,text), public.revoke_quote_customer_review(uuid,uuid,uuid,uuid),
 public.respond_to_quote_review(text,text,text), public.finalize_quote_customer_review(uuid,uuid,uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.issue_quote_customer_review(uuid,uuid,uuid,timestamptz,text), public.revoke_quote_customer_review(uuid,uuid,uuid,uuid),
 public.respond_to_quote_review(text,text,text), public.finalize_quote_customer_review(uuid,uuid,uuid,uuid,date) to service_role;

-- Preserve the current customer's decision if staff still have a manual
-- acceptance form open. Native accept_quote rolls back any attempted invoice
-- if this transition is refused, including a concurrent response.
create function private.require_quote_review_finalization()
returns trigger language plpgsql security definer set search_path='' set row_security=off as $$
declare l public.quote_customer_review_links%rowtype;
begin
 if new.status='ACCEPTED' and old.status='SENT' then
  select * into l from public.quote_customer_review_links where organization_id=old.organization_id and quote_id=old.id
   and quote_version=old.updated_at and decision is not null and revoked_at is null order by decided_at desc limit 1;
  if found and (l.decision<>'APPROVED' or current_setting('enerlectra.quote_review_finalize',true) is distinct from l.id::text or
    new.acceptance_reference is distinct from 'Customer review '||l.id or new.accepted_by_name is distinct from l.decided_by_name)
  then raise exception 'QUOTE_REVIEW_ALREADY_DECIDED';end if;
 end if;
 return new;
end $$;
create trigger require_quote_review_finalization before update of status on public.quotes
 for each row execute function private.require_quote_review_finalization();
revoke all on function private.require_quote_review_finalization() from public,anon,authenticated;
