create table public.native_quote_installation_handoffs(
 organization_id uuid not null,quote_id uuid not null,installation_id uuid not null,
 quote_version timestamptz not null,linked_by uuid not null,linked_at timestamptz not null default now(),
 confirmed_equipment jsonb not null check(jsonb_typeof(confirmed_equipment)='array' and jsonb_array_length(confirmed_equipment)>0),
 primary key(organization_id,quote_id),unique(organization_id,installation_id),
 foreign key(organization_id,quote_id) references public.quotes(organization_id,id),
 foreign key(organization_id,installation_id) references public.installation_orders(organization_id,id)
);
alter table public.native_quote_installation_handoffs enable row level security;
alter table public.native_quote_installation_handoffs force row level security;
revoke all on public.native_quote_installation_handoffs from public,anon,authenticated,service_role;
grant select on public.native_quote_installation_handoffs to service_role;

-- Release only approved equipment into an existing native order or a newly
-- opened order after a staff site check. Never move or reserve stock here.
create function public.handoff_native_quote_to_installation(p_org uuid,p_actor uuid,p_quote uuid,p_version timestamptz,
 p_site uuid,p_existing uuid,p_lines integer[])
returns jsonb language plpgsql security definer set search_path='' set row_security=off as $$
declare
 q public.quotes%rowtype;v_handoff public.native_quote_installation_handoffs%rowtype;
 v_install public.installation_orders%rowtype;v_equipment jsonb;v_detail jsonb;
begin
 perform private.sales_guard(p_org,p_actor);
 if not private.stock_actor_can(p_org,p_actor,'site.read') or not private.stock_actor_can(p_org,p_actor,'customer.read')
   or not private.stock_actor_can(p_org,p_actor,'work.execute') then raise exception 'QUOTE_INSTALL_DENIED';end if;
 if not exists(select 1 from public.organization_capabilities where organization_id=p_org and capability_key='INSTALLATION' and status='ENABLED')
 then raise exception 'QUOTE_INSTALL_DISABLED';end if;
 select * into q from public.quotes where organization_id=p_org and id=p_quote for update;
 if not found or q.status<>'ACCEPTED' or q.updated_at is distinct from p_version or
   not exists(select 1 from public.invoices where organization_id=p_org and quote_id=p_quote and status='ISSUED')
 then raise exception 'QUOTE_INSTALL_NOT_ACCEPTED';end if;
 if p_site is null or (q.site_id is not null and q.site_id<>p_site) or
   not exists(select 1 from public.sites where organization_id=p_org and id=p_site and status='ACTIVE' and
     (customer_id=q.customer_id or (customer_id is null and q.site_id=p_site)))
 then raise exception 'QUOTE_INSTALL_SITE_MISMATCH';end if;
 if coalesce(cardinality(p_lines),0) not between 1 and 100 or
   (select count(distinct line) from unnest(p_lines) line)<>cardinality(p_lines)
 then raise exception 'QUOTE_INSTALL_EQUIPMENT_REQUIRED';end if;
 select coalesce(jsonb_agg(jsonb_build_object('lineNumber',l.line_number,'productId',l.product_id,'description',l.description,'quantity',l.quantity) order by l.line_number),'[]'::jsonb)
 into v_equipment from public.sales_document_lines l
 join public.stock_products p on p.organization_id=l.organization_id and p.id=l.product_id
 where l.organization_id=p_org and l.document_kind='QUOTE' and l.document_id=p_quote and l.line_number=any(p_lines);
 if jsonb_array_length(v_equipment)<>cardinality(p_lines) then raise exception 'QUOTE_INSTALL_EQUIPMENT_REQUIRED';end if;
 select * into v_handoff from public.native_quote_installation_handoffs where organization_id=p_org and quote_id=p_quote;
 if found then
  select * into v_install from public.installation_orders where organization_id=p_org and id=v_handoff.installation_id;
  if v_handoff.quote_version is distinct from p_version or v_handoff.confirmed_equipment is distinct from v_equipment or
     v_install.site_id is distinct from p_site or (p_existing is not null and p_existing<>v_handoff.installation_id)
  then raise exception 'QUOTE_INSTALL_ALREADY_LINKED';end if;
  return jsonb_build_object('installationId',v_handoff.installation_id,'duplicate',true);
 end if;
 v_detail:=jsonb_build_object('quoteId',q.id,'quoteNumber',q.quote_number,'quoteVersion',q.updated_at,
   'acceptedAt',q.accepted_at,'equipment',v_equipment,'confirmedSiteId',p_site);
 if p_existing is null then
  insert into public.installation_orders(organization_id,customer_id,site_id,title,details,status,created_by,last_actor_id)
   values(p_org,q.customer_id,p_site,'Installation for quote '||q.quote_number,jsonb_build_object('nativeQuoteHandoff',v_detail),'OPEN',p_actor,p_actor)
   returning * into v_install;
 else
  select * into v_install from public.installation_orders where organization_id=p_org and id=p_existing and
    customer_id=q.customer_id and site_id=p_site and status not in ('INSTALLED','CANCELLED') for update;
  if not found or v_install.details?'nativeQuoteHandoff' then raise exception 'QUOTE_INSTALL_TARGET_MISMATCH';end if;
  update public.installation_orders set details=details||jsonb_build_object('nativeQuoteHandoff',v_detail),
    last_actor_id=p_actor,updated_at=clock_timestamp() where organization_id=p_org and id=v_install.id;
 end if;
 insert into public.native_quote_installation_handoffs(organization_id,quote_id,installation_id,quote_version,linked_by,confirmed_equipment)
 values(p_org,p_quote,v_install.id,q.updated_at,p_actor,v_equipment);
 return jsonb_build_object('installationId',v_install.id,'duplicate',false);
end $$;
revoke all on function public.handoff_native_quote_to_installation(uuid,uuid,uuid,timestamptz,uuid,uuid,integer[]) from public,anon,authenticated;
grant execute on function public.handoff_native_quote_to_installation(uuid,uuid,uuid,timestamptz,uuid,uuid,integer[]) to service_role;
