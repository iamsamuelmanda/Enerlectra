-- Canonical main sequence: 194 follows released reminder migration 193.
-- Parallel uncommitted Ellie migrations require rebasing and renumbering.
-- Contract-owned payment terms feed the existing Collections ledger atomically.
create table public.contract_payment_terms (
 id uuid not null,
 organization_id uuid not null,
 contract_id uuid not null,
 title text not null check(length(btrim(title)) between 1 and 250),
 amount_due numeric(14,2) not null check(amount_due>0),
 currency text not null check(currency ~ '^[A-Z]{3}$'),
 due_at timestamptz not null,
 agreement_reference text not null check(length(btrim(agreement_reference)) between 1 and 300),
 status text not null default 'AGREED' check(status in ('AGREED','CANCELLED')),
 collection_obligation_id uuid,
 created_by uuid not null,
 cancelled_by uuid,
 cancellation_note text,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 primary key(organization_id,id),
 unique(organization_id,collection_obligation_id),
 foreign key(organization_id,contract_id) references public.contracts(organization_id,id) on delete cascade,
 foreign key(organization_id,created_by) references public.memberships(organization_id,actor_id),
 foreign key(organization_id,cancelled_by) references public.memberships(organization_id,actor_id),
 foreign key(organization_id,collection_obligation_id) references public.collection_obligations(organization_id,id),
 check((status='CANCELLED' and collection_obligation_id is null and cancelled_by is not null and cancellation_note is not null and length(btrim(cancellation_note)) between 1 and 500)
  or(status='AGREED' and cancelled_by is null and cancellation_note is null))
);
create index contract_payment_terms_contract_idx on public.contract_payment_terms(organization_id,contract_id,created_at,id);
alter table public.contract_payment_terms enable row level security;
alter table public.contract_payment_terms force row level security;
revoke all on public.contract_payment_terms from public,anon,authenticated;
grant select,insert,update,delete on public.contract_payment_terms to service_role;
create policy service_role_all on public.contract_payment_terms to service_role using(true) with check(true);

create or replace function private.guard_contract_payment_term()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if (to_jsonb(new)-array['status','collection_obligation_id','cancelled_by','cancellation_note','updated_at'])
   is distinct from (to_jsonb(old)-array['status','collection_obligation_id','cancelled_by','cancellation_note','updated_at'])
  or old.status='CANCELLED' or old.collection_obligation_id is not null then
  raise exception 'CONTRACT_PAYMENT_TERM_IMMUTABLE';
 end if;
 return new;
end;
$$;
revoke all on function private.guard_contract_payment_term() from public,anon,authenticated;
create trigger guard_contract_payment_term before update on public.contract_payment_terms
 for each row execute function private.guard_contract_payment_term();

create or replace function public.change_contract_payment_term(
 p_organization_id uuid,p_contract_id uuid,p_actor_id uuid,p_term_id uuid,p_action text,p_payload jsonb default '{}'::jsonb
) returns public.contract_payment_terms language plpgsql security invoker set search_path='' as $$
declare c public.contracts%rowtype; t public.contract_payment_terms%rowtype; o public.collection_obligations%rowtype;
 value numeric; due timestamptz; existing boolean;
begin
 if not exists(select 1 from public.memberships m join public.actors a on a.id=m.actor_id and a.status='ACTIVE'
  join public.organizations org on org.id=m.organization_id and org.status='ACTIVE'
  join public.membership_roles mr on mr.membership_id=m.id join public.role_permissions rp on rp.role_id=mr.role_id
  join public.permissions p on p.id=rp.permission_id and p.key='organization.manage'
  where m.organization_id=p_organization_id and m.actor_id=p_actor_id and m.status='ACTIVE') then
  raise exception 'CONTRACT_PAYMENT_AUTHORITY_REQUIRED';
 end if;
 perform 1 from public.organization_capabilities where organization_id=p_organization_id and (capability_key='CONTRACT_MANAGEMENT' or (p_action='ISSUE' and capability_key='COLLECTIONS')) order by capability_key for share;
 if not exists(select 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='CONTRACT_MANAGEMENT' and status='ENABLED') then raise exception 'CAPABILITY_NOT_ENABLED';end if;
 if p_action not in ('CREATE','CANCEL','ISSUE') or p_action is null or p_term_id is null or jsonb_typeof(p_payload) is distinct from 'object' then raise exception 'CONTRACT_PAYMENT_INVALID';end if;
 select * into c from public.contracts where organization_id=p_organization_id and id=p_contract_id for update;
 if not found then raise exception 'CONTRACT_NOT_FOUND';end if;
 select * into t from public.contract_payment_terms where organization_id=p_organization_id and id=p_term_id for update;
 existing:=found;
 if existing and t.contract_id<>p_contract_id then raise exception 'CONTRACT_PAYMENT_TERM_CONFLICT';end if;
 if p_action='CREATE' then
  if jsonb_typeof(p_payload->'title') is distinct from 'string' or jsonb_typeof(p_payload->'amountDue') is distinct from 'number' or jsonb_typeof(p_payload->'currency') is distinct from 'string' or jsonb_typeof(p_payload->'dueDate') is distinct from 'string' or jsonb_typeof(p_payload->'agreementReference') is distinct from 'string' or exists(select 1 from jsonb_object_keys(p_payload) k where k not in ('title','amountDue','currency','dueDate','agreementReference')) then raise exception 'CONTRACT_PAYMENT_INVALID';end if;
  begin
   value:=(p_payload->>'amountDue')::numeric;
   if p_payload->>'dueDate' !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'CONTRACT_PAYMENT_INVALID';end if;
   due:=((p_payload->>'dueDate')::date::timestamp at time zone 'UTC');
  exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'CONTRACT_PAYMENT_INVALID';end;
  if value is null or value<=0 or value>=1e12 or value<>round(value,2)
   or coalesce(length(btrim(p_payload->>'title')),0) not between 1 and 250
   or coalesce(length(btrim(p_payload->>'agreementReference')),0) not between 1 and 300
   or coalesce(p_payload->>'currency','') !~ '^[A-Z]{3}$' or due is null then raise exception 'CONTRACT_PAYMENT_INVALID';end if;
  if existing then
   if t.title=btrim(p_payload->>'title') and t.amount_due=value and t.currency=p_payload->>'currency' and t.due_at=due and t.agreement_reference=btrim(p_payload->>'agreementReference') then return t;end if;
   raise exception 'CONTRACT_PAYMENT_TERM_CONFLICT';
  end if;
 end if;
 if p_action='ISSUE' then
  if p_payload<>'{}'::jsonb then raise exception 'CONTRACT_PAYMENT_INVALID';end if;
  if not exists(select 1 from public.organization_capabilities where organization_id=p_organization_id and capability_key='COLLECTIONS' and status='ENABLED') then raise exception 'COLLECTIONS_NOT_ENABLED';end if;
 end if;
 if p_action in ('CANCEL','ISSUE') and not existing then raise exception 'CONTRACT_PAYMENT_TERM_NOT_FOUND';end if;
 -- A retry of a completed issuance is a read of the same link, including after termination.
 if p_action='ISSUE' and t.collection_obligation_id is not null then return t;end if;
 if c.status in ('EXPIRED','TERMINATED') then raise exception 'CONTRACT_PAYMENTS_LOCKED';end if;
 if p_action='CREATE' then
  insert into public.contract_payment_terms(id,organization_id,contract_id,title,amount_due,currency,due_at,agreement_reference,created_by)
   values(p_term_id,p_organization_id,p_contract_id,btrim(p_payload->>'title'),value,p_payload->>'currency',due,btrim(p_payload->>'agreementReference'),p_actor_id) returning * into t;
 elsif p_action='CANCEL' then
  if exists(select 1 from jsonb_object_keys(p_payload) k where k<>'note') or coalesce(length(btrim(p_payload->>'note')),0) not between 1 and 500 then raise exception 'CONTRACT_PAYMENT_INVALID';end if;
  if t.status='CANCELLED' then return t;end if;
  if t.collection_obligation_id is not null then raise exception 'CONTRACT_PAYMENT_ALREADY_ISSUED';end if;
  update public.contract_payment_terms set status='CANCELLED',cancelled_by=p_actor_id,cancellation_note=btrim(p_payload->>'note'),updated_at=now()
   where organization_id=p_organization_id and id=p_term_id returning * into t;
 else
  if p_payload<>'{}'::jsonb then raise exception 'CONTRACT_PAYMENT_INVALID';end if;
  if c.status<>'ACTIVE' then raise exception 'CONTRACT_PAYMENT_ACTIVE_REQUIRED';end if;
  if t.status='CANCELLED' then raise exception 'CONTRACT_PAYMENT_CANCELLED';end if;
  if c.customer_id is null then raise exception 'CONTRACT_PAYMENT_CUSTOMER_REQUIRED';end if;
  select * into o from public.create_collection_obligation(p_organization_id,c.customer_id,p_actor_id,t.title,t.amount_due,t.currency,t.due_at,'contract-term:'||t.id::text);
  update public.collection_obligations set metadata=metadata||jsonb_build_object('contractId',p_contract_id,'contractPaymentTermId',t.id)
   where organization_id=p_organization_id and id=o.id;
  update public.contract_payment_terms set collection_obligation_id=o.id,updated_at=now()
   where organization_id=p_organization_id and id=p_term_id returning * into t;
 end if;
 -- Reuse the contract's existing append-only capture trigger, without exposing amounts in its customer-readable history.
 update public.contracts set details=jsonb_set(details,'{lastPaymentTermChange}',jsonb_build_object('termId',t.id,'action',p_action)),last_actor_id=p_actor_id,updated_at=now()
  where organization_id=p_organization_id and id=p_contract_id;
 return t;
end;
$$;
revoke all on function public.change_contract_payment_term(uuid,uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.change_contract_payment_term(uuid,uuid,uuid,uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
