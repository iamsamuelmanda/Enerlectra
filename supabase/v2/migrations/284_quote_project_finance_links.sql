-- A project funding review must not infer relationships from matching names or notes.
-- Quote -> invoice -> installation is already native. Contract and whole purchase
-- order associations require an explicit, tenant-scoped owner review. No money moves.
create table public.quote_project_finance_links(
 id uuid primary key,
 organization_id uuid not null,
 quote_id uuid not null,
 contract_id uuid,
 purchase_order_id uuid,
 linked_by uuid not null references public.actors(id),
 linked_at timestamptz not null default clock_timestamp(),
 removed_by uuid references public.actors(id),
 removed_at timestamptz,
 removal_reason text,
 foreign key(organization_id,quote_id) references public.quotes(organization_id,id) on delete restrict,
 foreign key(organization_id,contract_id) references public.contracts(organization_id,id) on delete restrict,
 foreign key(organization_id,purchase_order_id) references public.purchase_orders(organization_id,id) on delete restrict,
 check((contract_id is not null)::integer+(purchase_order_id is not null)::integer=1),
 check((removed_at is null and removed_by is null and removal_reason is null) or (removed_at is not null and removed_by is not null and length(btrim(removal_reason)) between 3 and 400))
);
create unique index quote_project_finance_contract_once on public.quote_project_finance_links(organization_id,contract_id) where removed_at is null and contract_id is not null;
create unique index quote_project_finance_one_contract on public.quote_project_finance_links(organization_id,quote_id) where removed_at is null and contract_id is not null;
create unique index quote_project_finance_purchase_once on public.quote_project_finance_links(organization_id,purchase_order_id) where removed_at is null and purchase_order_id is not null;
create index quote_project_finance_quote on public.quote_project_finance_links(organization_id,quote_id) where removed_at is null;
alter table public.quote_project_finance_links enable row level security;
alter table public.quote_project_finance_links force row level security;
revoke all on public.quote_project_finance_links from public,anon,authenticated,service_role;
grant select on public.quote_project_finance_links to service_role;

create function public.change_quote_project_finance_link(p_org uuid,p_actor uuid,p_quote uuid,p_id uuid,p_kind text,p_target uuid,p_confirmed boolean,p_remove_reason text default null)
returns public.quote_project_finance_links language plpgsql security definer set search_path='' set row_security=off as $$
declare q public.quotes%rowtype;c public.contracts%rowtype;po public.purchase_orders%rowtype;l public.quote_project_finance_links%rowtype;
begin
 if not private.stock_actor_can(p_org,p_actor,'organization.manage') or not private.stock_actor_can(p_org,p_actor,'sales.read')
   or not private.stock_actor_can(p_org,p_actor,'sales.write') or not exists(select 1 from public.organization_capabilities where organization_id=p_org and capability_key='SALES' and status='ENABLED')
 then raise exception 'PROJECT_FINANCE_AUTHORITY_REQUIRED';end if;
 if p_id is null or p_confirmed is distinct from true or p_kind not in ('CONTRACT','PURCHASE_ORDER') then raise exception 'PROJECT_FINANCE_INVALID';end if;
 if p_kind='CONTRACT' and (not private.stock_actor_can(p_org,p_actor,'customer.read') or not exists(select 1 from public.organization_capabilities where organization_id=p_org and capability_key='CONTRACT_MANAGEMENT' and status='ENABLED'))
 or p_kind='PURCHASE_ORDER' and (not private.stock_actor_can(p_org,p_actor,'purchasing.read') or not exists(select 1 from public.organization_capabilities where organization_id=p_org and capability_key='STOCK' and status='ENABLED'))
 then raise exception 'PROJECT_FINANCE_AUTHORITY_REQUIRED';end if;
 select * into q from public.quotes where organization_id=p_org and id=p_quote for update;
 if not found then raise exception 'PROJECT_FINANCE_NOT_FOUND';end if;
 select * into l from public.quote_project_finance_links where organization_id=p_org and quote_id=p_quote and id=p_id for update;
 if p_remove_reason is not null then
   if l.id is null or (p_kind='CONTRACT') is distinct from (l.contract_id is not null) or p_target is distinct from coalesce(l.contract_id,l.purchase_order_id)
     or length(btrim(p_remove_reason)) not between 3 and 400 then raise exception 'PROJECT_FINANCE_INVALID';end if;
   if l.removed_at is not null then
     if l.removed_by=p_actor and l.removal_reason=btrim(p_remove_reason) then return l;end if;
     raise exception 'PROJECT_FINANCE_LINK_CONFLICT';
   end if;
   update public.quote_project_finance_links set removed_at=clock_timestamp(),removed_by=p_actor,removal_reason=btrim(p_remove_reason) where id=l.id returning * into l;
   return l;
 end if;
 if l.id is not null then
   if l.removed_at is null and l.linked_by=p_actor and p_target is not distinct from coalesce(l.contract_id,l.purchase_order_id) and (p_kind='CONTRACT')=(l.contract_id is not null) then return l;end if;
   raise exception 'PROJECT_FINANCE_LINK_CONFLICT';
 end if;
 if q.status not in ('DRAFT','SENT','ACCEPTED') or p_target is null then raise exception 'PROJECT_FINANCE_INVALID';end if;
 if p_kind='CONTRACT' then
   select * into c from public.contracts where organization_id=p_org and id=p_target for update;
   if c.id is null or q.customer_id is null or c.customer_id is distinct from q.customer_id or c.site_id is distinct from q.site_id
     or c.status not in ('ACTIVE','DRAFT') then raise exception 'PROJECT_FINANCE_SCOPE_MISMATCH';end if;
 else
   select * into po from public.purchase_orders where organization_id=p_org and id=p_target for update;
   if po.id is null or po.status in ('CANCELLED','CLOSED') or po.currency<>q.currency then raise exception 'PROJECT_FINANCE_SCOPE_MISMATCH';end if;
 end if;
 begin
 insert into public.quote_project_finance_links(id,organization_id,quote_id,contract_id,purchase_order_id,linked_by)
 values(p_id,p_org,p_quote,case when p_kind='CONTRACT' then p_target end,case when p_kind='PURCHASE_ORDER' then p_target end,p_actor)
 returning * into l;
 exception when unique_violation then raise exception 'PROJECT_FINANCE_LINK_CONFLICT';end;
 return l;
end;
$$;
revoke all on function public.change_quote_project_finance_link(uuid,uuid,uuid,uuid,text,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.change_quote_project_finance_link(uuid,uuid,uuid,uuid,text,uuid,boolean,text) to service_role;
