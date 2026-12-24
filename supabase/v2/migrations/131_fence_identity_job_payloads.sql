-- 130: fence identity-resolution workers against concurrent source-record updates.
alter table public.integration_identity_resolution_jobs
  add column if not exists source_payload_hash text;

update public.integration_identity_resolution_jobs j
set source_payload_hash = r.current_payload_hash
from public.integration_source_records r
where r.organization_id = j.organization_id
  and r.id = j.source_record_id
  and j.source_payload_hash is null;

alter table public.integration_identity_resolution_jobs
  alter column source_payload_hash set not null;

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
    organization_id, source_record_id, source_payload_hash, status, attempt_count,
    available_at, locked_at, error_code, updated_at
  ) values (
    new.organization_id, new.id, new.current_payload_hash, 'QUEUED', 0,
    now(), null, null, now()
  )
  on conflict (organization_id, source_record_id) do update
    set source_payload_hash = excluded.source_payload_hash,
        status = 'QUEUED', attempt_count = 0, available_at = now(),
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
