-- Isolated candidate, not applied to production; migration number reserved after reconciliation.
-- Existing service-only connection records hold per-account due time and expiring lease.
alter table public.integration_connections
  add column gmail_sync_due_at timestamptz,
  add column gmail_sync_lease_token uuid,
  add column gmail_sync_lease_expires_at timestamptz,
  add constraint integration_connections_gmail_sync_lease_pair check (
    (gmail_sync_lease_token is null) = (gmail_sync_lease_expires_at is null)
  );
create index integration_connections_gmail_schedule_idx
  on public.integration_connections (gmail_sync_due_at, last_sync_at, id)
  where provider_key='GOOGLE_WORKSPACE' and status='ACTIVE';

-- NULL requested ID is the automatic scheduler; a specific ID requires its trusted tenant context.
-- Manual and automatic requests share the same lease; manual requests bypass cooldown, not scope.
create function public.claim_gmail_sync(p_limit integer default 5, p_connection_id uuid default null, p_organization_id uuid default null)
returns table(connection_id uuid, organization_id uuid, lease_token uuid)
language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if (p_connection_id is null) <> (p_organization_id is null) then raise exception 'GMAIL_SYNC_TENANT_REQUIRED'; end if;
  return query with candidates as (
    select c.id from public.integration_connections c
    where c.provider_key='GOOGLE_WORKSPACE' and c.status='ACTIVE'
      and c.access_scopes @> '{"read":true}'::jsonb
      and c.configuration @> '{"granted_provider_scopes":["https://www.googleapis.com/auth/gmail.readonly"]}'::jsonb
      and c.credential_ciphertext is not null
      and (c.gmail_sync_lease_expires_at is null or c.gmail_sync_lease_expires_at <= clock_timestamp())
      and ( (p_connection_id is not null and c.id=p_connection_id and c.organization_id=p_organization_id)
        or (p_connection_id is null and coalesce(c.last_error_code,'') not in ('CREDENTIAL_EXPIRED','CREDENTIAL_REVOKED','GOOGLE_REFRESH_FAILED','GOOGLE_REFRESH_TOKEN_MISSING')
          and coalesce(c.gmail_sync_due_at,c.last_sync_at + interval '2 minutes',c.created_at)<=clock_timestamp()) )
      order by coalesce(c.gmail_sync_due_at,c.last_sync_at + interval '2 minutes',c.created_at), c.id
      for update skip locked limit case when p_connection_id is not null then 1 else greatest(1,least(coalesce(p_limit,5),5)) end
  ) update public.integration_connections c set
    gmail_sync_lease_token=gen_random_uuid(), gmail_sync_lease_expires_at=clock_timestamp()+interval '10 minutes'
    from candidates where c.id=candidates.id
    returning c.id,c.organization_id,c.gmail_sync_lease_token;
end; $$;

-- Only a current lease holder can change the next due time or release the lease.
create function public.finish_gmail_sync(p_organization_id uuid,p_connection_id uuid,p_lease_token uuid,p_has_work boolean)
returns boolean language plpgsql security invoker set search_path=pg_catalog,public as $$
declare changed integer;
begin
  update public.integration_connections c set gmail_sync_due_at=clock_timestamp()+case when p_has_work is true then interval '2 minutes' else interval '5 minutes' end,
    gmail_sync_lease_token=null,gmail_sync_lease_expires_at=null
  where c.id=p_connection_id and c.organization_id=p_organization_id and c.gmail_sync_lease_token=p_lease_token
    and c.gmail_sync_lease_expires_at>clock_timestamp();
  get diagnostics changed=row_count;
  return changed=1;
end; $$;

-- Lock the owning connection throughout canonical page persistence. A stale or revoked lease cannot advance the cursor.
create function public.persist_gmail_sync_page_fenced(
  p_organization_id uuid,p_connection_id uuid,p_lease_token uuid,p_sync_run_id uuid,p_credential_hash text,
  p_records jsonb,p_next_cursor text,p_watermark_at timestamptz)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  perform 1 from public.integration_connections c where c.organization_id=p_organization_id and c.id=p_connection_id
    and c.gmail_sync_lease_token=p_lease_token and c.gmail_sync_lease_expires_at>clock_timestamp()
    and c.provider_key='GOOGLE_WORKSPACE' and c.status='ACTIVE' and c.access_scopes @> '{"read":true}'::jsonb
    and c.configuration @> '{"granted_provider_scopes":["https://www.googleapis.com/auth/gmail.readonly"]}'::jsonb
    and c.credential_ciphertext is not null
    and encode(sha256(convert_to(c.credential_ciphertext,'UTF8')),'hex')=p_credential_hash for update;
  if not found then raise exception 'GMAIL_SYNC_LEASE_LOST'; end if;
  return public.persist_integration_sync_page(p_organization_id,p_connection_id,p_sync_run_id,'gmail_messages',p_records,p_next_cursor,p_watermark_at);
end; $$;
revoke all on function public.claim_gmail_sync(integer,uuid,uuid) from public,anon,authenticated;
revoke all on function public.finish_gmail_sync(uuid,uuid,uuid,boolean) from public,anon,authenticated;
revoke all on function public.persist_gmail_sync_page_fenced(uuid,uuid,uuid,uuid,text,jsonb,text,timestamptz) from public,anon,authenticated;
grant execute on function public.claim_gmail_sync(integer,uuid,uuid) to service_role;
grant execute on function public.finish_gmail_sync(uuid,uuid,uuid,boolean) to service_role;
grant execute on function public.persist_gmail_sync_page_fenced(uuid,uuid,uuid,uuid,text,jsonb,text,timestamptz) to service_role;
