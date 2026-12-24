-- Picker credentials, state and snapshots are private service data. The API
-- binds a verified tenant, actor and current Google subject before each use.
create table public.google_sheets_picker_requests (
 id uuid primary key,
 organization_id uuid not null references public.organizations(id) on delete cascade,
 connection_id uuid not null,
 actor_id uuid not null references public.actors(id) on delete cascade,
 google_subject text not null check (length(google_subject) between 1 and 255),
 purpose text not null check (purpose in ('AUTH','SELECTION')),
 status text not null check (status in ('STARTED','RETURNED','CLAIMED','DONE')),
 state_digest text unique check (state_digest is null or state_digest ~ '^[a-f0-9]{64}$'),
 private_payload text,
 file_id text check (file_id is null or file_id ~ '^[a-zA-Z0-9_-]{12,128}$'),
 eligible_tab_ids integer[],
 grant_revision uuid,
 snapshot_revision uuid,
 expires_at timestamptz not null,
 foreign key (organization_id,connection_id) references public.integration_connections(organization_id,id) on delete cascade
);
create index google_sheets_picker_request_expiry on public.google_sheets_picker_requests (expires_at);
create index google_sheets_picker_request_scope on public.google_sheets_picker_requests (organization_id, connection_id, actor_id);
create table public.google_sheets_picker_grants (
 organization_id uuid not null references public.organizations(id) on delete cascade,
 connection_id uuid not null,
 google_subject text not null check (length(google_subject) between 1 and 255),
 revision uuid not null,
 sealed_grant text not null,
 primary key (organization_id, connection_id),
 foreign key (organization_id,connection_id) references public.integration_connections(organization_id,id) on delete cascade
);
create table public.google_sheets_picker_snapshots (
 organization_id uuid not null references public.organizations(id) on delete cascade,
 connection_id uuid not null,
 google_subject text not null check (length(google_subject) between 1 and 255),
 revision uuid not null,
 snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
 read_at timestamptz not null default now(),
 primary key (organization_id, connection_id),
 foreign key (organization_id,connection_id) references public.integration_connections(organization_id,id) on delete cascade
);
alter table public.google_sheets_picker_requests enable row level security;
alter table public.google_sheets_picker_grants enable row level security;
alter table public.google_sheets_picker_snapshots enable row level security;
revoke all on public.google_sheets_picker_requests, public.google_sheets_picker_grants,
 public.google_sheets_picker_snapshots from public, anon, authenticated;
grant select,insert,update,delete on public.google_sheets_picker_requests, public.google_sheets_picker_grants,
 public.google_sheets_picker_snapshots to service_role;

-- Commit only if the claimed receipt, current linked account, grant revision,
-- provider-verified file/tab and prior snapshot revision still all match.
create function public.commit_google_sheets_picker_snapshot(
 p_org uuid,p_connection uuid,p_actor uuid,p_subject text,p_receipt uuid,
 p_sheet_id integer,p_revision uuid,p_snapshot jsonb
) returns boolean language plpgsql security invoker set search_path='' as $$
declare
 picked public.google_sheets_picker_requests%rowtype;
 saved uuid;
begin
  perform 1 from public.integration_connections
  where id=p_connection and organization_id=p_org and provider_key='GOOGLE_WORKSPACE' and status='ACTIVE'
    and access_scopes @> '{"read":true}'::jsonb and configuration->'provider_identity'->>'subject'=p_subject
  for update;
 if not found then return false; end if;
select * into picked from public.google_sheets_picker_requests
  where id=p_receipt and organization_id=p_org and connection_id=p_connection and actor_id=p_actor
    and google_subject=p_subject and purpose='SELECTION' and status='CLAIMED'
    and p_sheet_id=any(eligible_tab_ids) and expires_at>pg_catalog.now()
  for update;
 if not found or p_snapshot->>'id' is distinct from picked.file_id
   or p_snapshot->'tab'->>'id' is distinct from p_sheet_id::text then return false; end if;
 perform 1 from public.google_sheets_picker_grants
  where organization_id=p_org and connection_id=p_connection and google_subject=p_subject and revision=picked.grant_revision
  for update;
 if not found then return false; end if;
 if picked.snapshot_revision is null then
  insert into public.google_sheets_picker_snapshots(organization_id,connection_id,google_subject,revision,snapshot)
   values(p_org,p_connection,p_subject,p_revision,p_snapshot)
   on conflict(organization_id,connection_id) do update set
     google_subject=excluded.google_subject,revision=excluded.revision,snapshot=excluded.snapshot,read_at=pg_catalog.now()
   where google_sheets_picker_snapshots.google_subject<>p_subject
   returning revision into saved;
 else
  update public.google_sheets_picker_snapshots set revision=p_revision,snapshot=p_snapshot,read_at=pg_catalog.now()
   where organization_id=p_org and connection_id=p_connection and google_subject=p_subject and revision=picked.snapshot_revision
   returning revision into saved;
 end if;
 if saved is null then return false; end if;
 update public.google_sheets_picker_requests set status='DONE' where id=p_receipt;
 return true;
end
$$;
revoke all on function public.commit_google_sheets_picker_snapshot(uuid,uuid,uuid,text,uuid,integer,uuid,jsonb)
 from public,anon,authenticated;
grant execute on function public.commit_google_sheets_picker_snapshot(uuid,uuid,uuid,text,uuid,integer,uuid,jsonb) to service_role;

-- The existing disconnect/pause/relink path owns Google account lifecycle.
-- Clear independent Picker data on revocation or a changed Google identity.
create function public.clear_google_sheets_picker_on_disconnect() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.status = 'REVOKED' or old.configuration->'provider_identity'->>'subject'
      is distinct from new.configuration->'provider_identity'->>'subject'
    or (old.access_scopes @> '{"read":true}'::jsonb and not new.access_scopes @> '{"read":true}'::jsonb) then
  delete from public.google_sheets_picker_requests where organization_id=new.organization_id and connection_id=new.id;
  delete from public.google_sheets_picker_grants where organization_id=new.organization_id and connection_id=new.id;
  delete from public.google_sheets_picker_snapshots where organization_id=new.organization_id and connection_id=new.id;
 end if;
 return new;
end
$$;
revoke all on function public.clear_google_sheets_picker_on_disconnect() from public,anon,authenticated;
create trigger clear_google_sheets_picker_on_disconnect
 after update of status,configuration,access_scopes on public.integration_connections
 for each row execute function public.clear_google_sheets_picker_on_disconnect();

-- Revalidate the same active Google account at the grant write, including the
-- disconnect/exchange race. Only an earlier successful claimed auth can save.
create function public.commit_google_sheets_picker_grant(
 p_org uuid,p_connection uuid,p_actor uuid,p_subject text,p_attempt uuid,
 p_revision uuid,p_sealed text
) returns boolean language plpgsql security invoker set search_path='' as $$
begin
  perform 1 from public.integration_connections
  where id=p_connection and organization_id=p_org and provider_key='GOOGLE_WORKSPACE' and status='ACTIVE'
   and access_scopes @> '{"read":true}'::jsonb and configuration->'provider_identity'->>'subject'=p_subject
  for update;
 if not found then return false; end if;
perform 1 from public.google_sheets_picker_requests
  where id=p_attempt and organization_id=p_org and connection_id=p_connection and actor_id=p_actor
   and google_subject=p_subject and purpose='AUTH' and status='CLAIMED' and expires_at>pg_catalog.now()
  for update;
 if not found then return false; end if;
 insert into public.google_sheets_picker_grants(organization_id,connection_id,google_subject,revision,sealed_grant)
 values(p_org,p_connection,p_subject,p_revision,p_sealed)
 on conflict(organization_id,connection_id) do update set
  google_subject=excluded.google_subject,revision=excluded.revision,sealed_grant=excluded.sealed_grant;
 update public.google_sheets_picker_requests set status='DONE' where id=p_attempt;
 return true;
end
$$;
revoke all on function public.commit_google_sheets_picker_grant(uuid,uuid,uuid,text,uuid,uuid,text)
 from public,anon,authenticated;
grant execute on function public.commit_google_sheets_picker_grant(uuid,uuid,uuid,text,uuid,uuid,text) to service_role;
