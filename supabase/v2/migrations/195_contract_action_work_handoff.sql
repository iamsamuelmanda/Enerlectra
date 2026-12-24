-- Contract actions retain a durable link to the existing Work lifecycle.
-- Canonical 195 follows released 194; parallel Ellie drafts must be rebased.
-- An agreed deadline may already be overdue when its work is recorded.
alter table public.work_items drop constraint work_items_check3;

create table public.contract_action_work_links (
 organization_id uuid not null,
 contract_id uuid not null,
 action_id uuid not null,
 work_item_id uuid not null,
 created_by_actor_id uuid not null references public.actors(id) on delete restrict,
 created_at timestamptz not null default now(),
 primary key(organization_id,contract_id,action_id),
 unique(organization_id,work_item_id),
 foreign key(organization_id,contract_id) references public.contracts(organization_id,id) on delete cascade,
 foreign key(organization_id,work_item_id) references public.work_items(organization_id,id) on delete restrict
);
alter table public.contract_action_work_links enable row level security;
alter table public.contract_action_work_links force row level security;
revoke all on public.contract_action_work_links from public,anon,authenticated;
grant select,insert on public.contract_action_work_links to service_role;

create or replace function public.create_contract_action_work(
 p_organization_id uuid,p_actor_id uuid,p_contract_id uuid,p_action_id uuid,p_correlation_id text default null
) returns setof public.work_items language plpgsql security invoker set search_path='' as $$
declare c public.contracts%rowtype; w public.work_items%rowtype; action jsonb; matches integer;
 owner_id uuid; due timestamptz; permission_count integer;
begin
 select count(distinct p.key) into permission_count from public.memberships m
 join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
 join public.organizations o on o.id=m.organization_id and o.status='ACTIVE'
 join public.membership_roles mr on mr.membership_id=m.id
 join public.role_permissions rp on rp.role_id=mr.role_id
 join public.permissions p on p.id=rp.permission_id and p.key in ('customer.read','work.read','work.execute')
 where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE';
 if permission_count<>3 then raise exception 'CONTRACT_WORK_AUTHORITY_REQUIRED';end if;
 perform 1 from public.organization_capabilities where organization_id=p_organization_id
  and capability_key='CONTRACT_MANAGEMENT' for share;
 if not exists(select 1 from public.organization_capabilities where organization_id=p_organization_id
  and capability_key='CONTRACT_MANAGEMENT' and status='ENABLED') then raise exception 'CAPABILITY_NOT_ENABLED';end if;
 select * into c from public.contracts where organization_id=p_organization_id and id=p_contract_id for update;
 if not found then raise exception 'CONTRACT_NOT_FOUND';end if;
 select w0.* into w from public.contract_action_work_links l join public.work_items w0
  on w0.organization_id=l.organization_id and w0.id=l.work_item_id
  where l.organization_id=p_organization_id and l.contract_id=p_contract_id and l.action_id=p_action_id;
 if found then return next w;return;end if;
 if c.status in ('EXPIRED','TERMINATED') then raise exception 'CONTRACT_ACTIONS_LOCKED';end if;
 select count(*) into matches from jsonb_array_elements(case when jsonb_typeof(c.obligations)='array' then c.obligations else '[]'::jsonb end) x
  where x->>'id'=p_action_id::text;
 if matches<>1 then raise exception 'CONTRACT_ACTION_NOT_FOUND';end if;
 select x into action from jsonb_array_elements(c.obligations) x where x->>'id'=p_action_id::text;
 if action->>'status' not in ('OPEN','IN_PROGRESS') or action->>'status' is null then raise exception 'CONTRACT_ACTION_TERMINAL';end if;
 if coalesce(length(btrim(action->>'title')),0) not between 1 and 250 then raise exception 'CONTRACT_ACTION_INVALID';end if;
 begin
  owner_id:=nullif(action->>'ownerId','')::uuid;
  due:=private.contract_reminder_timestamp(action->>'dueAt');
 exception when invalid_text_representation then raise exception 'CONTRACT_ACTION_INVALID';end;
 if nullif(action->>'dueAt','') is not null and due is null then raise exception 'CONTRACT_ACTION_INVALID';end if;
 -- Reuse an older task created by the previous UI when its source matches.
 -- Never silently attach an unrelated task that reused the reserved key.
 select * into w from public.work_items where organization_id=p_organization_id
  and idempotency_key='contract-action-followup:'||p_action_id::text for update;
 if found then
  if w.title<>left('Contract action: '||btrim(action->>'title'),250)
   or w.description is distinct from 'Follow up on contract action '||p_action_id::text||' for agreement '||p_contract_id::text||'.'
   or w.customer_id is distinct from c.customer_id or w.site_id is distinct from c.site_id then
   raise exception 'CONTRACT_WORK_SOURCE_CONFLICT';
  end if;
 else
  select * into w from public.create_independent_work_item(p_organization_id,p_actor_id,
   left('Contract action: '||btrim(action->>'title'),250),'INVESTIGATE',
   case when due<now() then 'HIGH' else 'NORMAL' end,
   'Follow up on contract action '||p_action_id::text||' for agreement '||p_contract_id::text||'.',
   c.customer_id,c.site_id,null,owner_id,due,'contract-action-followup:'||p_action_id::text,p_correlation_id);
 end if;
 insert into public.contract_action_work_links(organization_id,contract_id,action_id,work_item_id,created_by_actor_id)
 values(p_organization_id,p_contract_id,p_action_id,w.id,p_actor_id);
 return next w;
end;
$$;
revoke all on function public.create_contract_action_work(uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.create_contract_action_work(uuid,uuid,uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
