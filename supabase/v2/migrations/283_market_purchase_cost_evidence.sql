-- Market-to-Platform outcome evidence. Stock receipt stays the existing native operation;
-- the supplier's promised date and price remain immutable in the Market offer origin.
-- The actual landed total is a staff-reviewed documentary record, never a provider-verified
-- settlement or a posting to an accounting ledger. Corrections append a replacement record.
create table public.market_purchase_cost_evidence (
  id uuid primary key,
  organization_id uuid not null,
  purchase_order_id uuid not null,
  evidence_document_id uuid not null,
  actual_total numeric(14,2) not null check (actual_total > 0 and actual_total <= 999999999999.99),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  reference text not null check (length(btrim(reference)) between 3 and 200),
  recorded_by_actor_id uuid not null references public.actors(id),
  supersedes_id uuid,
  correction_reason text check (correction_reason is null or length(btrim(correction_reason)) between 3 and 400),
  recorded_at timestamptz not null default clock_timestamp(),
  unique (organization_id,purchase_order_id,id),
  foreign key (organization_id,purchase_order_id) references public.market_offer_purchase_origins(organization_id,purchase_order_id) on delete restrict,
  foreign key (organization_id,evidence_document_id) references public.evidence_documents(organization_id,id) on delete restrict,
  foreign key (organization_id,purchase_order_id,supersedes_id) references public.market_purchase_cost_evidence(organization_id,purchase_order_id,id) on delete restrict,
  check ((supersedes_id is null and correction_reason is null) or (supersedes_id is not null and correction_reason is not null and supersedes_id<>id))
);
create index market_purchase_cost_evidence_lookup on public.market_purchase_cost_evidence(organization_id,purchase_order_id,recorded_at desc,id desc);
create unique index market_purchase_cost_evidence_single_correction on public.market_purchase_cost_evidence(organization_id,purchase_order_id,supersedes_id) where supersedes_id is not null;
alter table public.market_purchase_cost_evidence enable row level security;
revoke all on public.market_purchase_cost_evidence from public,anon,authenticated;
grant select,insert on public.market_purchase_cost_evidence to service_role;

create function public.record_market_purchase_cost_evidence(
 p_organization_id uuid,p_actor_id uuid,p_order_id uuid,p_record_id uuid,p_document_id uuid,
 p_actual_total numeric,p_currency text,p_reference text,p_confirmed boolean,p_supersedes_id uuid default null,p_correction_reason text default null)
returns public.market_purchase_cost_evidence language plpgsql security definer set search_path='' set row_security=off as $$
declare po public.purchase_orders%rowtype; origin public.market_offer_purchase_origins%rowtype;
 current_record public.market_purchase_cost_evidence%rowtype; replay public.market_purchase_cost_evidence%rowtype;
 doc public.evidence_documents%rowtype; result public.market_purchase_cost_evidence%rowtype;
begin
 if not private.stock_actor_can(p_organization_id,p_actor_id,'purchasing.write')
   or not private.stock_actor_can(p_organization_id,p_actor_id,'observation.read') then raise exception 'MARKET_COST_AUTHORITY_REQUIRED';end if;
 if not exists(select 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='STOCK' and status='ENABLED') then raise exception 'STOCK_CAPABILITY_REQUIRED';end if;
 if p_confirmed is distinct from true or p_record_id is null or p_document_id is null or p_actual_total is null or p_actual_total<=0 or p_actual_total>999999999999.99 or p_actual_total<>round(p_actual_total,2)
  or p_currency is null or p_currency!~'^[A-Z]{3}$' or p_reference is null or length(btrim(p_reference)) not between 3 and 200
  or (p_supersedes_id is null and p_correction_reason is not null) or (p_supersedes_id is not null and (p_correction_reason is null or length(btrim(p_correction_reason)) not between 3 and 400))
 then raise exception 'MARKET_COST_INVALID';end if;
 select * into po from public.purchase_orders where organization_id=p_organization_id and id=p_order_id for update;
 select * into origin from public.market_offer_purchase_origins where organization_id=p_organization_id and purchase_order_id=p_order_id;
 if po.id is null or origin.purchase_order_id is null then raise exception 'MARKET_COST_ORDER_NOT_FOUND';end if;
 if po.status<>'RECEIVED' or not exists(select 1 from public.purchase_receipts where organization_id=p_organization_id and purchase_order_id=p_order_id)
   or (select count(*) from public.purchase_order_lines where organization_id=p_organization_id and purchase_order_id=p_order_id)<>1
   or not exists(select 1 from public.purchase_order_lines where organization_id=p_organization_id and purchase_order_id=p_order_id and quantity_ordered=quantity_received and quantity_ordered=(origin.offer_snapshot->>'quantity')::numeric)
   or p_currency is distinct from origin.offer_snapshot->>'currency' or po.currency is distinct from origin.offer_snapshot->>'currency'
 then raise exception 'MARKET_COST_SCOPE_NOT_RECEIVED';end if;
 select * into replay from public.market_purchase_cost_evidence where id=p_record_id and organization_id=p_organization_id and purchase_order_id=p_order_id;
 if found then
   if replay.recorded_by_actor_id<>p_actor_id or replay.evidence_document_id<>p_document_id or replay.actual_total<>p_actual_total or replay.currency<>p_currency
      or replay.reference<>btrim(p_reference) or replay.supersedes_id is distinct from p_supersedes_id or replay.correction_reason is distinct from nullif(btrim(p_correction_reason),'')
    then raise exception 'MARKET_COST_RECORD_CONFLICT';end if;
   return replay;
 end if;
 if exists(select 1 from public.market_purchase_cost_evidence where id=p_record_id)then raise exception 'MARKET_COST_RECORD_CONFLICT';end if;
 select * into doc from public.evidence_documents where organization_id=p_organization_id and id=p_document_id;
 if doc.id is null or doc.uploaded_at is null or doc.sha256 is null or doc.sha256!~'^[0-9a-fA-F]{64}$' or doc.status not in ('STORED','EXTRACTION_QUEUED','EXTRACTED','REVIEW_REQUIRED','APPROVED')
   then raise exception 'MARKET_COST_DOCUMENT_REQUIRED';end if;
 select * into current_record from public.market_purchase_cost_evidence where organization_id=p_organization_id and purchase_order_id=p_order_id order by recorded_at desc,id desc limit 1;
 if current_record.id is distinct from p_supersedes_id then raise exception 'MARKET_COST_STALE';end if;
 insert into public.market_purchase_cost_evidence(id,organization_id,purchase_order_id,evidence_document_id,actual_total,currency,reference,recorded_by_actor_id,supersedes_id,correction_reason)
 values(p_record_id,p_organization_id,p_order_id,p_document_id,p_actual_total,p_currency,btrim(p_reference),p_actor_id,p_supersedes_id,nullif(btrim(p_correction_reason),''))
 returning * into result;
 return result;
end;
$$;
revoke all on function public.record_market_purchase_cost_evidence(uuid,uuid,uuid,uuid,uuid,numeric,text,text,boolean,uuid,text) from public,anon,authenticated;
grant execute on function public.record_market_purchase_cost_evidence(uuid,uuid,uuid,uuid,uuid,numeric,text,text,boolean,uuid,text) to service_role;
