-- 129: extend durable identity review to customers, assets and sites.
create index if not exists customers_org_normalized_email_idx
  on public.customers (organization_id, lower(trim(email))) where email is not null;
create index if not exists customers_org_normalized_phone_idx
  on public.customers (organization_id, regexp_replace(phone, '[^0-9+]', '', 'g')) where phone is not null;
create index if not exists assets_org_normalized_serial_idx
  on public.assets (organization_id, upper(regexp_replace(serial_number, '[^A-Za-z0-9]', '', 'g')))
  where serial_number is not null;
create index if not exists sites_org_normalized_identity_idx
  on public.sites (
    organization_id,
    lower(trim(name)),
    lower(regexp_replace(address, '[^A-Za-z0-9]', '', 'g'))
  ) where name is not null and address is not null;

create or replace function public.find_customer_identity_candidates(
  p_organization_id uuid,
  p_email text default null,
  p_phone text default null
)
returns table(id uuid, email text, phone text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select c.id, c.email, c.phone
  from public.customers c
  where c.organization_id = p_organization_id
    and (
      (p_email is not null and lower(trim(c.email)) = lower(trim(p_email)))
      or
      (p_phone is not null and regexp_replace(c.phone, '[^0-9+]', '', 'g') = regexp_replace(p_phone, '[^0-9+]', '', 'g'))
    )
  limit 10;
$$;

create or replace function public.find_asset_identity_candidates(
  p_organization_id uuid,
  p_serial_number text
)
returns table(id uuid, serial_number text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select a.id, a.serial_number
  from public.assets a
  where a.organization_id = p_organization_id
    and p_serial_number is not null
    and upper(regexp_replace(a.serial_number, '[^A-Za-z0-9]', '', 'g')) =
        upper(regexp_replace(p_serial_number, '[^A-Za-z0-9]', '', 'g'))
  limit 10;
$$;

create or replace function public.find_site_identity_candidates(
  p_organization_id uuid,
  p_name text,
  p_address text
)
returns table(id uuid, name text, address text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select s.id, s.name, s.address
  from public.sites s
  where s.organization_id = p_organization_id
    and p_name is not null and p_address is not null
    and lower(trim(s.name)) = lower(trim(p_name))
    and lower(regexp_replace(s.address, '[^A-Za-z0-9]', '', 'g')) =
        lower(regexp_replace(p_address, '[^A-Za-z0-9]', '', 'g'))
  limit 10;
$$;

revoke all on function public.find_customer_identity_candidates(uuid, text, text) from public, anon, authenticated;
revoke all on function public.find_asset_identity_candidates(uuid, text) from public, anon, authenticated;
revoke all on function public.find_site_identity_candidates(uuid, text, text) from public, anon, authenticated;
grant execute on function public.find_customer_identity_candidates(uuid, text, text) to service_role;
grant execute on function public.find_asset_identity_candidates(uuid, text) to service_role;
grant execute on function public.find_site_identity_candidates(uuid, text, text) to service_role;

create or replace function public.enqueue_integration_identity_resolution()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.entity_type not in ('CUSTOMER', 'ASSET', 'SITE') then return new; end if;
  if tg_op = 'UPDATE' and new.current_payload_hash is not distinct from old.current_payload_hash
      and new.current_normalized is not distinct from old.current_normalized then
    return new;
  end if;
  insert into public.integration_identity_resolution_jobs (
    organization_id, source_record_id, status, attempt_count, available_at, locked_at, error_code, updated_at
  ) values (
    new.organization_id, new.id, 'QUEUED', 0, now(), null, null, now()
  )
  on conflict (organization_id, source_record_id) do update
    set status = 'QUEUED', attempt_count = 0, available_at = now(),
        locked_at = null, error_code = null, completed_at = null, updated_at = now();
  return new;
end;
$$;

drop trigger if exists integration_source_record_identity_enqueue on public.integration_source_records;
create trigger integration_source_record_identity_enqueue
  after insert or update of current_payload_hash, current_normalized on public.integration_source_records
  for each row execute function public.enqueue_integration_identity_resolution();
revoke all on function public.enqueue_integration_identity_resolution() from public, anon, authenticated;
grant execute on function public.enqueue_integration_identity_resolution() to service_role;
