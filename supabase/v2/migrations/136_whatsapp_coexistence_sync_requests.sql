-- Durable one-time Meta WhatsApp Coexistence initial sync requests.
create table if not exists public.integration_whatsapp_sync_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  connection_id uuid not null,
  sync_type text not null check (sync_type in ('history', 'smb_app_state_sync')),
  status text not null check (status in ('REQUESTING', 'ACCEPTED', 'FAILED', 'COMPLETED', 'DECLINED', 'EXPIRED')),
  provider_request_id text,
  requested_at timestamptz not null default now(),
  accepted_at timestamptz,
  completed_at timestamptz,
  window_expires_at timestamptz not null,
  webhook_events_count integer not null default 0 check (webhook_events_count >= 0),
  last_webhook_at timestamptz,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, connection_id)
    references public.integration_connections (organization_id, id) on delete cascade,
  unique (organization_id, connection_id, sync_type)
);

alter table public.integration_whatsapp_sync_requests enable row level security;
alter table public.integration_whatsapp_sync_requests force row level security;
drop policy if exists integration_whatsapp_sync_requests_service_only on public.integration_whatsapp_sync_requests;
create policy integration_whatsapp_sync_requests_service_only
  on public.integration_whatsapp_sync_requests for all to service_role
  using (true) with check (true);
revoke all on public.integration_whatsapp_sync_requests from anon, authenticated;
grant all on public.integration_whatsapp_sync_requests to service_role;

create index if not exists integration_whatsapp_sync_requests_status_idx
  on public.integration_whatsapp_sync_requests (status, window_expires_at);

alter table public.integration_whatsapp_sync_requests
  add column if not exists last_progress text,
  add column if not exists last_chunk_order integer,
  add column if not exists last_phase smallint;

drop function if exists public.record_whatsapp_coexistence_sync_webhook(uuid, uuid, text, text, text, integer);
create or replace function public.record_whatsapp_coexistence_sync_webhook(
  p_organization_id uuid,
  p_connection_id uuid,
  p_sync_type text,
  p_request_id text,
  p_progress text,
  p_chunk_order integer,
  p_phase smallint,
  p_declined boolean
) returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  affected integer;
  history_complete boolean := false;
begin
  if p_sync_type not in ('history', 'smb_app_state_sync') then
    raise exception 'INVALID_WHATSAPP_SYNC_TYPE';
  end if;
  if p_phase is not null and p_phase not between 0 and 2 then
    raise exception 'INVALID_WHATSAPP_SYNC_PHASE';
  end if;
  history_complete :=
    p_sync_type = 'history' and coalesce(p_declined, false) = false
    and p_phase = 2 and case
      when p_progress ~ '^[0-9]+([.][0-9]+)?$' then p_progress::numeric >= 100
      else false end;
  update public.integration_whatsapp_sync_requests
     set webhook_events_count = webhook_events_count + 1,
         last_webhook_at = now(),
         last_progress = case
           when p_phase is null then last_progress
           when last_phase is null or p_phase > last_phase then
             case when p_progress ~ '^[0-9]+([.][0-9]+)?$' then p_progress else null end
           when p_phase = last_phase then
             case when p_progress ~ '^[0-9]+([.][0-9]+)?$' then
               case when last_progress ~ '^[0-9]+([.][0-9]+)?$'
                 then greatest(last_progress::numeric, p_progress::numeric)::text
                 else p_progress end
               else last_progress end
           else last_progress end,
         last_chunk_order = case
           when p_phase is null then last_chunk_order
           when last_phase is null or p_phase > last_phase then p_chunk_order
           when p_phase = last_phase and p_chunk_order is not null
             then greatest(coalesce(last_chunk_order, p_chunk_order), p_chunk_order)
           else last_chunk_order end,
         last_phase = case when p_phase is null then last_phase
           else greatest(coalesce(last_phase, p_phase), p_phase) end,
         status = case when status in ('COMPLETED', 'DECLINED') then status
           when coalesce(p_declined, false) then 'DECLINED'
           when history_complete then 'COMPLETED' else 'ACCEPTED' end,
         error_code = case when status in ('COMPLETED', 'DECLINED') then error_code
           when coalesce(p_declined, false) then 'WHATSAPP_HISTORY_SHARING_DECLINED'
           else null end,
         completed_at = case when history_complete then coalesce(completed_at, now())
           else completed_at end,
         updated_at = now()
   where organization_id = p_organization_id and connection_id = p_connection_id
     and sync_type = p_sync_type
     and (nullif(p_request_id, '') is null or provider_request_id = p_request_id);
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

revoke all on function public.record_whatsapp_coexistence_sync_webhook(uuid, uuid, text, text, text, integer, smallint, boolean)
  from public, anon, authenticated;
grant execute on function public.record_whatsapp_coexistence_sync_webhook(uuid, uuid, text, text, text, integer, smallint, boolean)
  to service_role;