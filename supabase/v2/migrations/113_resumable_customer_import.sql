-- V2 migration 113: resumable, tenant-scoped customer import ledger.
create table public.customer_import_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  batch_id uuid not null,
  row_key text not null check (length(btrim(row_key)) between 1 and 200),
  result_status text not null check (result_status in ('IMPORTED','DUPLICATE_SKIPPED')),
  customer_id uuid references public.customers(id) on delete set null,
  duplicate_customer_id uuid references public.customers(id) on delete set null,
  source_row integer not null check (source_row >= 0),
  created_by_actor_id uuid not null references public.actors(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (organization_id,row_key)
);
create index customer_import_records_batch_idx on public.customer_import_records(organization_id,batch_id,created_at);
alter table public.customer_import_records enable row level security;
alter table public.customer_import_records force row level security;
create policy customer_import_records_read on public.customer_import_records for select to authenticated
using ((select private.has_org_permission(organization_id,'customer.read')));
grant select on public.customer_import_records to authenticated;
grant select,insert on public.customer_import_records to service_role;

create or replace function public.import_customer_record(
  p_organization_id uuid,p_actor_id uuid,p_batch_id uuid,p_row_key text,
  p_name text,p_email text default null,p_phone text default null,p_external_ref text default null,
  p_duplicate_mode text default 'skip',p_correlation_id text default null
) returns table(result_status text,customer_id uuid,duplicate_customer_id uuid)
language plpgsql security definer set search_path = '' as $function$
declare v_existing public.customer_import_records%rowtype; v_duplicate public.customers%rowtype; v_customer public.customers%rowtype;
begin
  if p_organization_id is null or p_actor_id is null or p_batch_id is null then raise exception 'CUSTOMER_IMPORT_CONTEXT_REQUIRED'; end if;
  if p_row_key is null or pg_catalog.length(pg_catalog.btrim(p_row_key)) not between 1 and 200 then raise exception 'CUSTOMER_IMPORT_ROW_KEY_INVALID'; end if;
  if p_name is null or pg_catalog.length(pg_catalog.btrim(p_name)) not between 1 and 250 then raise exception 'CUSTOMER_NAME_REQUIRED'; end if;
  if p_duplicate_mode not in ('skip','create') then raise exception 'CUSTOMER_IMPORT_DUPLICATE_MODE_INVALID'; end if;
  if p_email is not null and pg_catalog.length(p_email)>320 then raise exception 'CUSTOMER_EMAIL_INVALID'; end if;
  if p_phone is not null and pg_catalog.length(p_phone)>80 then raise exception 'CUSTOMER_PHONE_INVALID'; end if;
  if not exists (
    select 1 from public.organizations o join public.memberships m on m.organization_id=o.id
    join public.actors a on a.id=m.actor_id
    where o.id=p_organization_id and o.status='ACTIVE' and m.actor_id=p_actor_id and m.status='ACTIVE' and a.status='ACTIVE'
  ) then raise exception 'CUSTOMER_IMPORT_ACTOR_NOT_ACTIVE_MEMBER'; end if;
  perform pg_catalog.set_config('app.actor_id',p_actor_id::text,true);
  if not private.has_org_permission(p_organization_id,'customer.write') then raise exception 'CUSTOMER_WRITE_PERMISSION_REQUIRED'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_organization_id::text||':'||p_row_key,0));
  select * into v_existing from public.customer_import_records r
    where r.organization_id=p_organization_id and r.row_key=p_row_key;
  if v_existing.id is not null then
    return query select v_existing.result_status,v_existing.customer_id,v_existing.duplicate_customer_id;
    return;
  end if;
  select * into v_duplicate from public.customers c
    where c.organization_id=p_organization_id and (
      (p_external_ref is not null and c.external_ref=p_external_ref) or
      (p_email is not null and pg_catalog.lower(c.email)=pg_catalog.lower(p_email)) or
      (p_phone is not null and pg_catalog.regexp_replace(coalesce(c.phone,''),'[^0-9]','','g')=pg_catalog.regexp_replace(p_phone,'[^0-9]','','g'))
    ) order by c.created_at asc limit 1;
  if v_duplicate.id is not null and p_duplicate_mode='skip' then
    insert into public.customer_import_records(organization_id,batch_id,row_key,result_status,duplicate_customer_id,source_row,created_by_actor_id)
    values(p_organization_id,p_batch_id,p_row_key,'DUPLICATE_SKIPPED',v_duplicate.id,
      coalesce(nullif(pg_catalog.substring(p_row_key, ':([0-9]+)$'),''),'0')::integer,p_actor_id);
    return query select 'DUPLICATE_SKIPPED'::text,null::uuid,v_duplicate.id;
    return;
  end if;
  insert into public.customers(organization_id,external_ref,name,phone,email,status,metadata)
  values(p_organization_id,nullif(pg_catalog.btrim(coalesce(p_external_ref,'')),''),pg_catalog.btrim(p_name),
    nullif(pg_catalog.btrim(coalesce(p_phone,'')),''),nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_email,''))),''),'ACTIVE',
    pg_catalog.jsonb_build_object('source','customer_import','importBatchId',p_batch_id::text))
  returning * into v_customer;
  insert into public.customer_import_records(organization_id,batch_id,row_key,result_status,customer_id,duplicate_customer_id,source_row,created_by_actor_id)
  values(p_organization_id,p_batch_id,p_row_key,'IMPORTED',v_customer.id,
    case when v_duplicate.id is not null then v_duplicate.id else null end,
    coalesce(nullif(pg_catalog.substring(p_row_key, ':([0-9]+)$'),''),'0')::integer,p_actor_id);
  return query select 'IMPORTED'::text,v_customer.id,v_duplicate.id;
end;
$function$;
revoke execute on function public.import_customer_record(uuid,uuid,uuid,text,text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.import_customer_record(uuid,uuid,uuid,text,text,text,text,text,text,text) to service_role;
