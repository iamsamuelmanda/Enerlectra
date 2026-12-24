-- Reconcile the existing import receipt contract: it exists in production but
-- was absent from Peekaboo. Preserve history and use one native import path.
create table if not exists public.customer_import_records (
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
alter table public.customer_import_records add column if not exists request_fingerprint text;
create index if not exists customer_import_records_batch_idx
 on public.customer_import_records(organization_id,batch_id,created_at);
create index if not exists customer_import_records_customer_idx
 on public.customer_import_records(organization_id,customer_id) where customer_id is not null;
create index if not exists customer_import_records_duplicate_idx
 on public.customer_import_records(organization_id,duplicate_customer_id) where duplicate_customer_id is not null;

do $$
begin
 if not exists(select 1 from pg_constraint where conrelid='public.customer_import_records'::regclass and conname='customer_import_records_request_fingerprint_check') then
  alter table public.customer_import_records add constraint customer_import_records_request_fingerprint_check
   check (request_fingerprint is null or request_fingerprint ~ '^[a-f0-9]{64}$');
 end if;
 if not exists(select 1 from pg_constraint where conrelid='public.customer_import_records'::regclass and conname='customer_import_records_customer_tenant_fk') then
  alter table public.customer_import_records add constraint customer_import_records_customer_tenant_fk
   foreign key(organization_id,customer_id) references public.customers(organization_id,id) on delete set null(customer_id);
 end if;
 if not exists(select 1 from pg_constraint where conrelid='public.customer_import_records'::regclass and conname='customer_import_records_duplicate_tenant_fk') then
  alter table public.customer_import_records add constraint customer_import_records_duplicate_tenant_fk
   foreign key(organization_id,duplicate_customer_id) references public.customers(organization_id,id) on delete set null(duplicate_customer_id);
 end if;
end $$;
alter table public.customer_import_records drop constraint if exists customer_import_records_customer_id_fkey;
alter table public.customer_import_records drop constraint if exists customer_import_records_duplicate_customer_id_fkey;
alter table public.customer_import_records enable row level security;
alter table public.customer_import_records force row level security;
drop policy if exists customer_import_records_read on public.customer_import_records;
create policy customer_import_records_read on public.customer_import_records for select to authenticated
 using ((select private.has_org_permission(organization_id,'customer.read')));
revoke all on public.customer_import_records from public,anon,authenticated,service_role;
grant select on public.customer_import_records to authenticated;
grant select,insert on public.customer_import_records to service_role;

-- Both preview and execution use the same authoritative field and match rules.
create or replace function private.normalize_customer_import_fields(
 p_name text,p_email text,p_phone text,p_external_ref text,p_duplicate_mode text
) returns jsonb language plpgsql immutable set search_path='' as $function$
declare
 v_name text:=pg_catalog.btrim(p_name);
 v_email text:=nullif(pg_catalog.lower(pg_catalog.btrim(p_email)),'');
 v_phone text:=nullif(pg_catalog.btrim(p_phone),'');
 v_reference text:=nullif(pg_catalog.btrim(p_external_ref),'');
begin
 if v_name is null or pg_catalog.length(v_name) not between 1 and 200 then raise exception 'CUSTOMER_NAME_REQUIRED'; end if;
 if p_duplicate_mode is null or p_duplicate_mode not in ('skip','create') then raise exception 'CUSTOMER_IMPORT_DUPLICATE_MODE_INVALID'; end if;
 if v_email is not null and (pg_catalog.length(v_email)>320 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then raise exception 'CUSTOMER_EMAIL_INVALID'; end if;
 if v_phone is not null and (v_phone !~ '^\+?[0-9[:space:]().-]{7,25}$' or pg_catalog.length(pg_catalog.regexp_replace(v_phone,'[^0-9]','','g'))<7) then raise exception 'CUSTOMER_PHONE_INVALID'; end if;
 if v_reference is not null and pg_catalog.length(v_reference)>200 then raise exception 'CUSTOMER_REFERENCE_INVALID'; end if;
 return pg_catalog.jsonb_build_object('name',v_name,'email',v_email,'phone',v_phone,'externalRef',v_reference,'duplicateMode',p_duplicate_mode);
end;
$function$;
revoke all on function private.normalize_customer_import_fields(text,text,text,text,text) from public,anon,authenticated,service_role;

create or replace function private.find_customer_import_duplicate(
 p_organization_id uuid,p_reference text,p_email text,p_phone text
) returns public.customers language sql stable security definer set search_path='' as $function$
 select c.* from public.customers c where c.organization_id=p_organization_id and (
  (p_reference is not null and c.external_ref=p_reference) or
  (p_email is not null and pg_catalog.lower(c.email)=p_email) or
  (p_phone is not null and pg_catalog.regexp_replace(coalesce(c.phone,''),'[^0-9]','','g')=pg_catalog.regexp_replace(p_phone,'[^0-9]','','g'))
 ) order by c.created_at,c.id limit 1;
$function$;
revoke all on function private.find_customer_import_duplicate(uuid,text,text,text) from public,anon,authenticated,service_role;

create or replace function public.preview_customer_import(
 p_organization_id uuid,p_actor_id uuid,p_rows jsonb
) returns jsonb language plpgsql security definer set search_path='' as $function$
declare
 v_row record; v_fields jsonb; v_previous jsonb; v_duplicate public.customers%rowtype;
 v_match jsonb; v_virtual jsonb:='[]'::jsonb; v_results jsonb:='[]'::jsonb; v_duplicates integer:=0;
begin
 if p_rows is null or pg_catalog.jsonb_typeof(p_rows)<>'array' or pg_catalog.jsonb_array_length(p_rows) not between 1 and 250 then raise exception 'CUSTOMER_IMPORT_SIZE_INVALID'; end if;
 if not exists (
  select 1 from public.organizations o join public.memberships m on m.organization_id=o.id
  join public.actors a on a.id=m.actor_id
  where o.id=p_organization_id and o.status='ACTIVE' and m.actor_id=p_actor_id and m.status='ACTIVE' and a.status='ACTIVE'
 ) then raise exception 'CUSTOMER_IMPORT_ACTOR_NOT_ACTIVE_MEMBER'; end if;
 perform pg_catalog.set_config('app.actor_id',p_actor_id::text,true);
 if not private.has_org_permission(p_organization_id,'customer.write') then raise exception 'CUSTOMER_WRITE_PERMISSION_REQUIRED'; end if;
 if not private.has_org_permission(p_organization_id,'customer.read') then raise exception 'CUSTOMER_READ_PERMISSION_REQUIRED'; end if;
 for v_row in select value,(ordinality-1)::integer as row_index from pg_catalog.jsonb_array_elements(p_rows) with ordinality loop
  v_fields:=private.normalize_customer_import_fields(v_row.value->>'name',v_row.value->>'email',v_row.value->>'phone',v_row.value->>'externalRef',coalesce(v_row.value->>'duplicateMode','skip'));
  v_duplicate:=private.find_customer_import_duplicate(p_organization_id,v_fields->>'externalRef',v_fields->>'email',v_fields->>'phone');
  v_match:=null;
  if v_duplicate.id is not null then
   v_match:=pg_catalog.jsonb_build_object('id',v_duplicate.id,'name',v_duplicate.name,'email',v_duplicate.email,'phone',v_duplicate.phone);
  else
   select value into v_previous from pg_catalog.jsonb_array_elements(v_virtual) where
    (v_fields->>'externalRef' is not null and value->>'externalRef'=v_fields->>'externalRef') or
    (v_fields->>'email' is not null and value->>'email'=v_fields->>'email') or
    (v_fields->>'phone' is not null and pg_catalog.regexp_replace(coalesce(value->>'phone',''),'[^0-9]','','g')=pg_catalog.regexp_replace(v_fields->>'phone','[^0-9]','','g'))
    limit 1;
   if v_previous is not null then
    v_match:=pg_catalog.jsonb_build_object('id','file-row-'||(v_previous->>'rowIndex'),'name',v_previous->>'name','email',v_previous->>'email','phone',v_previous->>'phone');
   end if;
  end if;
  if v_match is not null then v_duplicates:=v_duplicates+1; end if;
  if v_match is null or v_fields->>'duplicateMode'='create' then
   v_virtual:=v_virtual||pg_catalog.jsonb_build_array(v_fields||pg_catalog.jsonb_build_object('rowIndex',v_row.row_index));
  end if;
  v_results:=v_results||pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('rowIndex',v_row.row_index,'duplicate',v_match));
 end loop;
 return pg_catalog.jsonb_build_object('rows',v_results,'duplicateCount',v_duplicates);
end;
$function$;
revoke all on function public.preview_customer_import(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.preview_customer_import(uuid,uuid,jsonb) to service_role;

create or replace function public.import_customer_record(
 p_organization_id uuid,p_actor_id uuid,p_batch_id uuid,p_row_key text,
 p_name text,p_email text default null,p_phone text default null,p_external_ref text default null,
 p_duplicate_mode text default 'skip',p_correlation_id text default null
) returns table(result_status text,customer_id uuid,duplicate_customer_id uuid)
language plpgsql security definer set search_path='' as $function$
declare
 v_existing public.customer_import_records%rowtype;
 v_duplicate public.customers%rowtype;
 v_customer public.customers%rowtype;
 v_row_key text; v_source_row integer; v_fingerprint text; v_fields jsonb;
 v_name text; v_email text; v_phone text; v_reference text;
begin
 if p_organization_id is null or p_actor_id is null or p_batch_id is null then raise exception 'CUSTOMER_IMPORT_CONTEXT_REQUIRED'; end if;
 v_row_key:=pg_catalog.lower(pg_catalog.btrim(p_row_key));
 if v_row_key is null or v_row_key !~ ('^'||p_batch_id::text||':[0-9]{1,3}$') then raise exception 'CUSTOMER_IMPORT_ROW_KEY_INVALID'; end if;
 -- Capture digits, not the leading colon. The old expression yielded ':0'.
 v_source_row:=pg_catalog.substring(v_row_key, ':([0-9]+)$')::integer;
 if v_source_row>249 or v_row_key<>(p_batch_id::text||':'||v_source_row::text) then raise exception 'CUSTOMER_IMPORT_ROW_KEY_INVALID'; end if;
 v_fields:=private.normalize_customer_import_fields(p_name,p_email,p_phone,p_external_ref,p_duplicate_mode);
 v_name:=v_fields->>'name'; v_email:=v_fields->>'email'; v_phone:=v_fields->>'phone'; v_reference:=v_fields->>'externalRef';
 v_fingerprint:=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
  (v_fields||pg_catalog.jsonb_build_object('actorId',p_actor_id,'batchId',p_batch_id))::text,'UTF8')),'hex');
 -- Serialize imports within this organisation, including distinct batches
 -- matching the same contact. Other organisations do not share this lock.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_organization_id::text||':customer-import',0));
 -- Recheck after any wait, immediately before recovering or committing a row.
 if not exists (
  select 1 from public.organizations o join public.memberships m on m.organization_id=o.id
  join public.actors a on a.id=m.actor_id
  where o.id=p_organization_id and o.status='ACTIVE' and m.actor_id=p_actor_id and m.status='ACTIVE' and a.status='ACTIVE'
 ) then raise exception 'CUSTOMER_IMPORT_ACTOR_NOT_ACTIVE_MEMBER'; end if;
 perform pg_catalog.set_config('app.actor_id',p_actor_id::text,true);
 if not private.has_org_permission(p_organization_id,'customer.write') then raise exception 'CUSTOMER_WRITE_PERMISSION_REQUIRED'; end if;
 if not private.has_org_permission(p_organization_id,'customer.read') then raise exception 'CUSTOMER_READ_PERMISSION_REQUIRED'; end if;
 select * into v_existing from public.customer_import_records r
  where r.organization_id=p_organization_id and r.row_key=v_row_key;
 if v_existing.id is not null then
  if v_existing.request_fingerprint is null then raise exception 'CUSTOMER_IMPORT_LEGACY_RECEIPT_REVIEW_REQUIRED'; end if;
  if v_existing.request_fingerprint is distinct from v_fingerprint
    or v_existing.created_by_actor_id is distinct from p_actor_id
    or v_existing.batch_id is distinct from p_batch_id then raise exception 'CUSTOMER_IMPORT_REQUEST_CONFLICT'; end if;
  return query select v_existing.result_status,v_existing.customer_id,v_existing.duplicate_customer_id;
  return;
 end if;
 v_duplicate:=private.find_customer_import_duplicate(p_organization_id,v_reference,v_email,v_phone);
 if v_duplicate.id is not null and p_duplicate_mode='skip' then
  insert into public.customer_import_records(organization_id,batch_id,row_key,result_status,duplicate_customer_id,source_row,created_by_actor_id,request_fingerprint)
  values(p_organization_id,p_batch_id,v_row_key,'DUPLICATE_SKIPPED',v_duplicate.id,v_source_row,p_actor_id,v_fingerprint);
  return query select 'DUPLICATE_SKIPPED'::text,null::uuid,v_duplicate.id;
  return;
 end if;
 insert into public.customers(organization_id,external_ref,name,phone,email,status,metadata)
 values(p_organization_id,v_reference,v_name,v_phone,v_email,'ACTIVE',
  pg_catalog.jsonb_build_object('source','customer_import','importBatchId',p_batch_id::text))
 returning * into v_customer;
 insert into public.customer_import_records(organization_id,batch_id,row_key,result_status,customer_id,duplicate_customer_id,source_row,created_by_actor_id,request_fingerprint)
 values(p_organization_id,p_batch_id,v_row_key,'IMPORTED',v_customer.id,
  case when v_duplicate.id is not null then v_duplicate.id else null end,v_source_row,p_actor_id,v_fingerprint);
 return query select 'IMPORTED'::text,v_customer.id,v_duplicate.id;
end;
$function$;
revoke all on function public.import_customer_record(uuid,uuid,uuid,text,text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.import_customer_record(uuid,uuid,uuid,text,text,text,text,text,text,text) to service_role;
notify pgrst, 'reload schema';
