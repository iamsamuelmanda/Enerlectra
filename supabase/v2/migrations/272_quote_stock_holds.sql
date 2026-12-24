-- An explicit, time-limited stock hold on a sent or accepted quote.
-- Saving/sending a quote does not create a hold.
create table public.quote_stock_holds (
 organization_id uuid not null,id uuid not null,quote_id uuid not null,product_id uuid not null,location_id uuid not null,
 quantity numeric(14,3) not null check(quantity>0),created_by uuid not null,created_at timestamptz not null default now(),
 expires_at timestamptz not null,invalidated_at timestamptz,released_at timestamptz,released_by uuid,release_reason text,
 primary key(organization_id,id),
 foreign key(organization_id,quote_id) references public.quotes(organization_id,id),
 foreign key(organization_id,product_id,location_id) references public.stock_levels(organization_id,product_id,location_id),
 check((released_at is null and released_by is null and release_reason is null) or
       (released_at is not null and released_by is not null and length(btrim(release_reason)) between 1 and 500))
);
create index quote_stock_holds_level on public.quote_stock_holds(organization_id,product_id,location_id,expires_at) where released_at is null and invalidated_at is null;
create index quote_stock_holds_quote on public.quote_stock_holds(organization_id,quote_id);
alter table public.quote_stock_holds enable row level security;
alter table public.quote_stock_holds force row level security;
revoke all on public.quote_stock_holds from public,anon,authenticated,service_role;
grant select on public.quote_stock_holds to service_role;

create function public.reserve_quote_stock(p_org uuid,p_actor uuid,p_id uuid,p_quote uuid,p_product uuid,p_location uuid,p_quantity numeric)
returns public.quote_stock_holds language plpgsql security definer set search_path='' as $$
declare v_quote public.quotes%rowtype;v_hold public.quote_stock_holds%rowtype;v_on_hand numeric;v_reserved numeric;v_wanted numeric;v_for_quote numeric;v_until timestamptz;
begin
 if p_org is null or p_actor is null or p_id is null or p_quantity is null or
    p_quantity not between 0.001 and 99999999999.999 or p_quantity<>round(p_quantity,3)
 then raise exception 'QUOTE_HOLD_INVALID'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||':quote-hold:'||p_id,0));
 select * into v_hold from public.quote_stock_holds where organization_id=p_org and id=p_id;
 if found then
  if (v_hold.quote_id,v_hold.product_id,v_hold.location_id,v_hold.quantity,v_hold.created_by)
    is distinct from (p_quote,p_product,p_location,p_quantity,p_actor) then raise exception 'QUOTE_HOLD_CONFLICT';end if;
  return v_hold;
 end if;
 select * into v_quote from public.quotes where organization_id=p_org and id=p_quote for update;
 if not found or v_quote.status not in ('SENT','ACCEPTED') or
   (v_quote.status='SENT' and v_quote.valid_until is not null and v_quote.valid_until<(now() at time zone 'Africa/Lusaka')::date)
 then raise exception 'QUOTE_HOLD_QUOTE_NOT_OPEN';end if;
 if not exists(select 1 from public.stock_products where organization_id=p_org and id=p_product and status='ACTIVE')
   or not exists(select 1 from public.stock_locations where organization_id=p_org and id=p_location and status='ACTIVE')
 then raise exception 'QUOTE_HOLD_LOCATION_UNKNOWN';end if;
 select sum(quantity) into v_wanted from public.sales_document_lines where organization_id=p_org and document_kind='QUOTE' and document_id=p_quote and product_id=p_product;
 if v_wanted is null then raise exception 'QUOTE_HOLD_ITEM_NOT_FOUND';end if;
 select quantity into v_on_hand from public.stock_levels where organization_id=p_org and product_id=p_product and location_id=p_location for update;
 if not found then raise exception 'QUOTE_HOLD_LOCATION_UNKNOWN';end if;
 select coalesce(sum(h.quantity),0) into v_reserved from public.quote_stock_holds h
 join public.quotes q on q.organization_id=h.organization_id and q.id=h.quote_id and q.status in ('SENT','ACCEPTED')
 where h.organization_id=p_org and h.product_id=p_product and h.location_id=p_location and h.released_at is null and h.invalidated_at is null and h.expires_at>clock_timestamp();
 select coalesce(sum(quantity),0) into v_for_quote from public.quote_stock_holds
 where organization_id=p_org and quote_id=p_quote and product_id=p_product and released_at is null and invalidated_at is null and expires_at>clock_timestamp();
 if v_wanted<v_for_quote+p_quantity then raise exception 'QUOTE_HOLD_ABOVE_QUANTITY';end if;
 if v_on_hand<v_reserved+p_quantity then raise exception 'QUOTE_HOLD_UNAVAILABLE';end if;
 v_until:=clock_timestamp()+interval '7 days';
 if v_quote.status='SENT' and v_quote.valid_until is not null then
  v_until:=least(v_until,((v_quote.valid_until+1)::timestamp at time zone 'Africa/Lusaka'));
 end if;
 if v_until<=clock_timestamp() then raise exception 'QUOTE_HOLD_QUOTE_NOT_OPEN';end if;
 insert into public.quote_stock_holds(organization_id,id,quote_id,product_id,location_id,quantity,created_by,expires_at)
 values(p_org,p_id,p_quote,p_product,p_location,p_quantity,p_actor,v_until) returning * into v_hold;
 return v_hold;
end $$;

create function public.release_quote_stock(p_org uuid,p_actor uuid,p_hold uuid,p_reason text)
returns public.quote_stock_holds language plpgsql security definer set search_path='' as $$
declare v_hold public.quote_stock_holds%rowtype;
begin
 if p_org is null or p_actor is null or length(btrim(coalesce(p_reason,''))) not between 1 and 500 then raise exception 'QUOTE_HOLD_INVALID';end if;
 select * into v_hold from public.quote_stock_holds where organization_id=p_org and id=p_hold for update;
 if not found then raise exception 'QUOTE_HOLD_NOT_FOUND';end if;
 if v_hold.released_at is not null then return v_hold;end if;
 update public.quote_stock_holds set released_at=clock_timestamp(),released_by=p_actor,release_reason=btrim(p_reason)
  where organization_id=p_org and id=p_hold returning * into v_hold;
 return v_hold;
end $$;

create function public.list_active_stock_holds(p_org uuid,p_products uuid[])
returns table(product_id uuid,location_id uuid,reserved numeric)
language sql stable security definer set search_path='' as $$
 select h.product_id,h.location_id,sum(h.quantity) from public.quote_stock_holds h
 join public.quotes q on q.organization_id=h.organization_id and q.id=h.quote_id and q.status in ('SENT','ACCEPTED')
 where h.organization_id=p_org and h.product_id=any(p_products) and h.released_at is null and h.invalidated_at is null and h.expires_at>now()
 group by h.product_id,h.location_id
$$;

-- All existing stock movements continue using stock_levels. A stock write
-- cannot consume an active hold; release it explicitly before issuing stock.
create function private.keep_stock_holds_available()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_reserved numeric;
begin
 if new.quantity>=old.quantity then return new;end if;
 select reserved into v_reserved from public.list_active_stock_holds(old.organization_id,array[old.product_id])
  where location_id=old.location_id;
 if new.quantity<coalesce(v_reserved,0) then raise exception 'QUOTE_HOLD_STOCK_RESERVED';end if;
 return new;
end $$;
create trigger prevent_held_stock_reduction before update of quantity on public.stock_levels
 for each row execute function private.keep_stock_holds_available();

revoke all on function public.reserve_quote_stock(uuid,uuid,uuid,uuid,uuid,uuid,numeric) from public,anon,authenticated;
revoke all on function public.release_quote_stock(uuid,uuid,uuid,text) from public,anon,authenticated;
revoke all on function public.list_active_stock_holds(uuid,uuid[]) from public,anon,authenticated;
revoke all on function private.keep_stock_holds_available() from public,anon,authenticated;
grant execute on function public.reserve_quote_stock(uuid,uuid,uuid,uuid,uuid,uuid,numeric),public.release_quote_stock(uuid,uuid,uuid,text),public.list_active_stock_holds(uuid,uuid[]) to service_role;

-- Read on-hand and held in the same statement snapshot for a truthful preview.
create function public.quote_stock_availability(p_org uuid,p_products uuid[])
returns table(product_id uuid,location_id uuid,on_hand numeric,reserved numeric,available numeric,checked_at timestamptz)
language sql stable security definer set search_path='' as $$
 select l.product_id,l.location_id,l.quantity,coalesce(h.reserved,0),greatest(0,l.quantity-coalesce(h.reserved,0)),now()
 from public.stock_levels l join public.stock_locations x on x.organization_id=l.organization_id and x.id=l.location_id and x.status='ACTIVE'
 left join public.list_active_stock_holds(p_org,p_products) h on h.product_id=l.product_id and h.location_id=l.location_id
 where l.organization_id=p_org and l.product_id=any(p_products)
$$;
revoke all on function public.quote_stock_availability(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.quote_stock_availability(uuid,uuid[]) to service_role;

-- A sent quote may be reopened for editing. Do not resurrect a hold if
-- the revised quote is later sent again.
create function private.invalidate_closed_quote_holds()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.status is distinct from new.status and new.status not in ('SENT','ACCEPTED') then
  update public.quote_stock_holds set invalidated_at=clock_timestamp()
   where organization_id=new.organization_id and quote_id=new.id and released_at is null and invalidated_at is null;
 end if;
 return new;
end $$;
create trigger invalidate_closed_quote_holds after update of status on public.quotes
 for each row execute function private.invalidate_closed_quote_holds();
revoke all on function private.invalidate_closed_quote_holds() from public,anon,authenticated;
