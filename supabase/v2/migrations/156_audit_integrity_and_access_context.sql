-- 156: make the operational audit trail permission-scoped and append-only.
-- Tenant aggregate deletion remains the sole supported deletion path.

alter table public.audit_records
  add column if not exists source text,
  add column if not exists source_ip inet,
  add column if not exists user_agent text,
  add column if not exists request_id text;

drop policy if exists audit_records_select_member on public.audit_records;
drop policy if exists audit_records_select_permission on public.audit_records;
create policy audit_records_select_permission
  on public.audit_records
  for select
  to authenticated
  using (
    private.is_active_member(organization_id)
    and private.has_org_permission(organization_id, 'audit.read')
  );

create or replace function private.reject_audit_record_mutation()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if tg_op = 'DELETE'
     and old.organization_id is not null
     and pg_catalog.current_setting('app.tenant_aggregate_purge_id', true)
         = old.organization_id::text
  then
    return old;
  end if;

  raise exception 'AUDIT_RECORDS_APPEND_ONLY';
end;
$function$;

drop trigger if exists audit_records_append_only on public.audit_records;
create trigger audit_records_append_only
  before update or delete on public.audit_records
  for each row execute function private.reject_audit_record_mutation();

revoke all privileges on table public.audit_records from anon, public;
revoke all privileges on table public.audit_records from authenticated;
grant select on table public.audit_records to authenticated;

-- The application audit writer uses the service role. It may append and read,
-- but it must not rewrite, delete, or truncate historical audit records.
revoke update, delete, truncate on table public.audit_records from service_role;
grant insert, select on table public.audit_records to service_role;
