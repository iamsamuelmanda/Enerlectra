-- 277: Install an accepted quote's equipment from its installation order.
--
-- After a customer accepts a quote (invoice raised) and staff hand it to an
-- installation order (275), the installer records what went in: the location
-- it came from and, for serial-numbered products, the serials. Everything else
-- (product, quantity, customer, site, invoice line) comes from the quote, so
-- nothing is typed twice.
--
-- In one transaction this:
--   1. releases this quote's own stock holds for that equipment at that
--      location (holds otherwise block the issue, by design in 272);
--   2. delivers the invoice lines through the existing deliver_invoice step,
--      so stock leaves the location once and serial-numbered units become
--      site equipment (assets) at the installation's site;
--   3. links the delivery and the new equipment to the installation order, so
--      commissioning can pick them up.
-- It never sends anything to the customer and never touches payment or tokens.
create table public.quote_installation_deliveries(
 organization_id uuid not null,installation_id uuid not null,delivery_id uuid not null,
 quote_id uuid not null,invoice_id uuid not null,location_id uuid not null,
 asset_ids uuid[] not null default '{}',installed_by uuid not null,installed_at timestamptz not null default now(),
 primary key(organization_id,installation_id),unique(organization_id,delivery_id),
 foreign key(organization_id,installation_id) references public.installation_orders(organization_id,id),
 foreign key(organization_id,quote_id) references public.quotes(organization_id,id),
 foreign key(organization_id,invoice_id) references public.invoices(organization_id,id)
);
alter table public.quote_installation_deliveries enable row level security;
alter table public.quote_installation_deliveries force row level security;
revoke all on public.quote_installation_deliveries from public,anon,authenticated,service_role;
grant select on public.quote_installation_deliveries to service_role;

create function public.install_quote_equipment(p_org uuid,p_actor uuid,p_installation uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' set row_security=off as $$
declare
 v_handoff public.native_quote_installation_handoffs%rowtype;v_install public.installation_orders%rowtype;
 v_done public.quote_installation_deliveries%rowtype;v_invoice public.invoices%rowtype;
 v_location uuid;v_item jsonb;v_given jsonb;v_lines jsonb:='[]'::jsonb;v_inv_line public.sales_document_lines%rowtype;
 v_delivery uuid;v_assets uuid[];v_serials jsonb;v_tracks boolean;
begin
 if p_org is null or p_actor is null or p_installation is null or jsonb_typeof(p_payload) is distinct from 'object'
   or exists(select 1 from jsonb_object_keys(p_payload) k where k not in ('locationId','serials'))
   or (p_payload ? 'serials' and jsonb_typeof(p_payload->'serials') is distinct from 'object')
 then raise exception 'QUOTE_INSTALL_EQUIPMENT_INVALID';end if;
 if not private.stock_actor_can(p_org,p_actor,'work.execute') or not private.stock_actor_can(p_org,p_actor,'stock.write')
 then raise exception 'QUOTE_INSTALL_DENIED';end if;
 begin v_location:=(p_payload->>'locationId')::uuid;
 exception when others then raise exception 'QUOTE_INSTALL_EQUIPMENT_INVALID';end;
 if v_location is null then raise exception 'QUOTE_INSTALL_EQUIPMENT_INVALID';end if;

 select * into v_install from public.installation_orders where organization_id=p_org and id=p_installation for update;
 if not found then raise exception 'QUOTE_INSTALL_NOT_FOUND';end if;
 select * into v_handoff from public.native_quote_installation_handoffs where organization_id=p_org and installation_id=p_installation;
 if not found then raise exception 'QUOTE_INSTALL_NOT_FROM_QUOTE';end if;

 -- Same request again: return what was recorded rather than issuing twice.
 select * into v_done from public.quote_installation_deliveries where organization_id=p_org and installation_id=p_installation;
 if found then
  if v_done.location_id<>v_location then raise exception 'QUOTE_INSTALL_ALREADY_RECORDED';end if;
  return jsonb_build_object('installationId',p_installation,'deliveryId',v_done.delivery_id,'assetIds',to_jsonb(v_done.asset_ids),'duplicate',true);
 end if;
 if v_install.status in ('INSTALLED','CANCELLED') or v_install.site_id is null then raise exception 'QUOTE_INSTALL_TARGET_MISMATCH';end if;

 select * into v_invoice from public.invoices where organization_id=p_org and quote_id=v_handoff.quote_id and status='ISSUED' for update;
 if not found then raise exception 'QUOTE_INSTALL_NOT_ACCEPTED';end if;

 for v_item in select value from jsonb_array_elements(v_handoff.confirmed_equipment) loop
  -- accept_quote copies the quote's lines in order, so quote line n is invoice line n; check the product too.
  select * into v_inv_line from public.sales_document_lines where organization_id=p_org and document_kind='INVOICE'
   and document_id=v_invoice.id and line_number=(v_item->>'lineNumber')::integer;
  if not found or v_inv_line.product_id is distinct from (v_item->>'productId')::uuid then raise exception 'QUOTE_INSTALL_INVOICE_MISMATCH';end if;
  if v_inv_line.quantity_delivered>0 then raise exception 'QUOTE_INSTALL_ALREADY_DELIVERED';end if;
  select tracks_serials into v_tracks from public.stock_products where organization_id=p_org and id=v_inv_line.product_id;
  v_given:=coalesce(p_payload->'serials'->(v_item->>'lineNumber'),'null'::jsonb);
  if v_tracks then
   if jsonb_typeof(v_given) is distinct from 'array' then raise exception 'STOCK_SERIALS_REQUIRED';end if;
   v_serials:=v_given;
  elsif v_given<>'null'::jsonb then raise exception 'STOCK_SERIALS_NOT_TRACKED';
  else v_serials:=null;end if;
  -- This quote's own holds on the equipment are released so the issue can use the stock they kept aside.
  perform public.release_quote_stock(p_org,p_actor,h.id,'Installed on '||v_install.title)
   from public.quote_stock_holds h
   where h.organization_id=p_org and h.quote_id=v_handoff.quote_id and h.product_id=v_inv_line.product_id
     and h.location_id=v_location and h.released_at is null and h.invalidated_at is null;
  v_lines:=v_lines||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('lineNumber',v_inv_line.line_number,'quantity',v_inv_line.quantity,'serialNumbers',v_serials)));
 end loop;

 v_delivery:=private.derived_uuid(p_installation,'quote-installation');
 perform public.deliver_invoice(p_org,p_actor,v_delivery,jsonb_build_object('invoiceId',v_invoice.id,'locationId',v_location,
   'installAtSiteId',v_install.site_id,'lines',v_lines));

 -- Link each new piece of site equipment back to the installation and quote.
 with made as (
  update public.assets a set metadata=a.metadata||jsonb_build_object('installationOrderId',p_installation,'quoteId',v_handoff.quote_id),updated_at=pg_catalog.now()
  from public.stock_movements m,jsonb_array_elements(v_lines) l(value)
  where m.organization_id=p_org and m.id=private.derived_uuid(v_delivery,'line-'||(l.value->>'lineNumber'))
    and a.organization_id=p_org and a.metadata->>'stockMovementId'=m.id::text
  returning a.id
 )
 select coalesce(array_agg(made.id order by made.id),'{}') into v_assets from made;

 insert into public.quote_installation_deliveries(organization_id,installation_id,delivery_id,quote_id,invoice_id,location_id,asset_ids,installed_by)
 values(p_org,p_installation,v_delivery,v_handoff.quote_id,v_invoice.id,v_location,v_assets,p_actor);
 update public.installation_orders set details=jsonb_set(details,'{nativeQuoteHandoff,installed}',
   jsonb_build_object('deliveryId',v_delivery,'locationId',v_location,'assetIds',to_jsonb(v_assets),'at',clock_timestamp(),'by',p_actor)),
   last_actor_id=p_actor,updated_at=clock_timestamp()
 where organization_id=p_org and id=p_installation;
 return jsonb_build_object('installationId',p_installation,'deliveryId',v_delivery,'assetIds',to_jsonb(v_assets),'duplicate',false);
end $$;
revoke all on function public.install_quote_equipment(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.install_quote_equipment(uuid,uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
