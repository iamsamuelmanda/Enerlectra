-- Optional Market-to-Platform handoff. The buyer's verified email, active
-- purchasing authority, latest supplier reply and exact commercial terms are
-- checked inside the transaction. A Market offer cannot reserve or move stock.
create table public.market_offer_purchase_origins (
  organization_id uuid not null,
  purchase_order_id uuid not null,
  source_quote_id uuid not null unique,
  source_request_id uuid not null,
  confirmed_by_actor_id uuid not null references public.actors(id),
  confirmed_at timestamptz not null default now(),
  offer_snapshot jsonb not null check (jsonb_typeof(offer_snapshot)='object'),
  primary key (organization_id,purchase_order_id),
  foreign key (organization_id,purchase_order_id) references public.purchase_orders(organization_id,id) on delete cascade
);
alter table public.market_offer_purchase_origins enable row level security;
revoke all on public.market_offer_purchase_origins from public,anon,authenticated;
grant select,insert on public.market_offer_purchase_origins to service_role;

create function private.current_market_offer(p_org uuid,p_actor uuid,p_offer uuid)
returns jsonb language plpgsql security definer set search_path='' set row_security=off as $$
declare q public.market_sourcing_quotes%rowtype; r public.market_sourcing_requests%rowtype;
 e public.market_sourcing_enquiries%rowtype; a public.market_sourcing_approvals%rowtype;
 reply public.market_sourcing_inbound_emails%rowtype; buyer text; qty numeric; amount numeric; unit numeric;
 currency text; delivery date; expires date; offer jsonb; existing uuid;
begin
 if not private.stock_actor_can(p_org,p_actor,'purchasing.write') then raise exception 'PURCHASING_AUTHORITY_REQUIRED'; end if;
 if not exists(select 1 from public.organization_capabilities where organization_id=p_org and capability_key='STOCK' and status='ENABLED') then raise exception 'STOCK_CAPABILITY_REQUIRED'; end if;
 select lower(u.email) into buyer from public.actors ac join auth.users u on u.id=ac.auth_user_id
 where ac.id=p_actor and ac.status='ACTIVE' and u.email_confirmed_at is not null;
 if buyer is null then raise exception 'MARKET_OFFER_NOT_FOUND'; end if;
 select * into q from public.market_sourcing_quotes where id=p_offer;
 if not found then raise exception 'MARKET_OFFER_NOT_FOUND'; end if;
 select * into r from public.market_sourcing_requests where id=q.request_id and lower(buyer_email)=buyer and email_verified_at is not null for update;
 if not found then raise exception 'MARKET_OFFER_NOT_FOUND'; end if;
 select * into e from public.market_sourcing_enquiries where id=q.enquiry_id and request_id=r.id for update;
 select * into q from public.market_sourcing_quotes where id=p_offer for update;
 select * into a from public.market_sourcing_approvals where id=e.approval_id and request_id=r.id for update;
 select * into reply from public.market_sourcing_inbound_emails where id=q.inbound_email_id and request_id=r.id and enquiry_id=e.id;
 if r.status<>'OPEN' or e.status<>'SENT' or a.id is null or a.revoked_at is not null or a.valid_until<=now()
   or r.need_by is null or r.quantity is null or r.item_model is null or r.need_by<current_date or q.status<>'SUPPLIER_STATED' or cardinality(q.unconfirmed_because)>0
   or reply.id is null or reply.match_status<>'MATCHED' or reply.auto_reply
   or exists(select 1 from public.market_suppliers s where s.id=e.supplier_id and s.opted_out_at is not null)
   or exists(select 1 from public.market_sourcing_inbound_emails i where i.enquiry_id=e.id and i.request_id=r.id and i.match_status='MATCHED'
       and i.id<>reply.id and (i.received_at,i.id)>(reply.received_at,reply.id))
   or coalesce((q.facts->>'declined')::boolean,false) or coalesce((q.facts->>'optOut')::boolean,false)
 then raise exception 'MARKET_OFFER_STALE'; end if;
 begin
   qty:=(q.facts#>>'{quantityAvailable,value}')::numeric;
   amount:=(q.facts#>>'{deliveredTotal,value,amount}')::numeric;
   currency:=q.facts#>>'{deliveredTotal,value,currency}';
   delivery:=(q.facts#>>'{deliveryDate,value}')::date;
   expires:=(q.facts#>>'{validUntil,value}')::date;
   unit:=round(amount/nullif(qty,0),2);
 exception when others then raise exception 'MARKET_OFFER_TERMS_INVALID'; end;
 -- Available units are not necessarily quoted units. Only exact-quantity
 -- delivered totals represent a transferable price. Never round away cost.
 if qty is null or qty<>r.quantity or qty<=0 or amount is null or amount<=0 or amount>999999999999.99
   or amount<>round(amount,2) or amount<>unit*qty or currency is null or currency!~'^[A-Z]{3}$'
   or delivery is null or delivery<current_date or delivery>r.need_by or (expires is not null and expires<current_date)
   or coalesce(q.facts#>>'{deliveredTotal,words}','') !~* '(delivered|including delivery|incl[.]? delivery|landed|to your site)'
   or coalesce(q.facts#>>'{deliveredTotal,words}','') ~* '(exclud(es|ing|ed)|not includ(e|ed|ing)|extra|plus delivery)'
   or coalesce(q.facts#>>'{deliveryDate,words}','') !~* '(deliver|arrive)'
   or coalesce(q.facts#>>'{deliveryDate,words}','') ~* '(dispatch|shipment|shipping)'
 then raise exception 'MARKET_OFFER_TERMS_INVALID'; end if;
 select purchase_order_id into existing from public.market_offer_purchase_origins where source_quote_id=q.id and organization_id=p_org;
 if exists(select 1 from public.market_offer_purchase_origins where source_quote_id=q.id and organization_id<>p_org) then raise exception 'MARKET_OFFER_USED'; end if;
 offer:=jsonb_build_object('offerId',q.id,'requestId',r.id,'supplierName',e.supplier_name,'supplierEmail',e.supplier_email,
  'requestedModel',r.item_model,'alternatives',r.alternatives,'quantity',qty,'deliveredTotal',amount,'unitCost',unit,'currency',currency,
  'deliveryDate',delivery,'validUntil',expires,'destination',r.destination_city||', '||r.destination_country,'quotedAt',reply.received_at,'existingOrderId',existing,
  'quantityEvidence',q.facts#>>'{quantityAvailable,words}','priceEvidence',q.facts#>>'{deliveredTotal,words}','deliveryEvidence',q.facts#>>'{deliveryDate,words}');
 return offer||jsonb_build_object('version',md5((offer-'existingOrderId')::text));
end;
$$;
revoke all on function private.current_market_offer(uuid,uuid,uuid) from public,anon,authenticated;

create function public.read_market_offer_for_purchase(p_organization_id uuid,p_actor_id uuid,p_offer_id uuid)
returns jsonb language sql security definer set search_path='' set row_security=off as $$
 select private.current_market_offer(p_organization_id,p_actor_id,p_offer_id);
$$;
revoke all on function public.read_market_offer_for_purchase(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_market_offer_for_purchase(uuid,uuid,uuid) to service_role;

create function public.prepare_market_offer_purchase(p_organization_id uuid,p_actor_id uuid,p_offer_id uuid,p_order_id uuid,p_supplier_id uuid,p_product_id uuid,p_confirmed boolean,p_expected_version text)
returns public.purchase_orders language plpgsql security definer set search_path='' set row_security=off as $$
declare offer jsonb; existing uuid; po public.purchase_orders%rowtype;
begin
 if p_confirmed is distinct from true then raise exception 'MARKET_OFFER_CONFIRM_REQUIRED'; end if;
 offer:=private.current_market_offer(p_organization_id,p_actor_id,p_offer_id);
 if p_expected_version is distinct from offer->>'version' then raise exception 'MARKET_OFFER_STALE'; end if;
 existing:=nullif(offer->>'existingOrderId','')::uuid;
 if existing is not null then
   select * into po from public.purchase_orders where organization_id=p_organization_id and id=existing;
   if existing<>p_order_id or po.supplier_party_id<>p_supplier_id or not exists(select 1 from public.purchase_order_lines
     where organization_id=p_organization_id and purchase_order_id=existing and product_id=p_product_id)
   then raise exception 'MARKET_OFFER_USED'; end if;
   return po;
 end if;
 if exists(select 1 from public.purchase_orders where id=p_order_id) then raise exception 'MARKET_OFFER_USED'; end if;
 -- The staff member selects the matching supplier already in this workspace.
 -- No new vendor or product is manufactured from an email.
 if not exists(select 1 from public.parties where organization_id=p_organization_id and id=p_supplier_id
   and lower(email)=lower(offer->>'supplierEmail')) then raise exception 'MARKET_OFFER_SUPPLIER_MISMATCH'; end if;
 po:=public.save_purchase_order(p_organization_id,p_actor_id,p_order_id,jsonb_build_object(
   'supplierId',p_supplier_id,'expectedOn',offer->>'deliveryDate','currency',offer->>'currency',
   'notes','Prepared from Market supplier offer '||(offer->>'offerId')||'. Supplier-stated delivered price, not a reservation.',
   'lines',jsonb_build_array(jsonb_build_object('productId',p_product_id,'quantity',(offer->>'quantity')::numeric,'unitCost',(offer->>'unitCost')::numeric))));
 if po.total<>(offer->>'deliveredTotal')::numeric then raise exception 'MARKET_OFFER_TERMS_INVALID'; end if;
 insert into public.market_offer_purchase_origins(organization_id,purchase_order_id,source_quote_id,source_request_id,confirmed_by_actor_id,offer_snapshot)
 values(p_organization_id,po.id,p_offer_id,(offer->>'requestId')::uuid,p_actor_id,offer-'supplierEmail'-'existingOrderId');
 return po;
end;
$$;
revoke all on function public.prepare_market_offer_purchase(uuid,uuid,uuid,uuid,uuid,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.prepare_market_offer_purchase(uuid,uuid,uuid,uuid,uuid,uuid,boolean,text) to service_role;
