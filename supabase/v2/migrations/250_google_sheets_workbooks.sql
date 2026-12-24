-- Google Sheets as a working app: every spreadsheet a business chose with the
-- Google Picker stays in its list, is read live tab by tab, and may be edited.
-- Like the rest of the Picker boundary these are private service tables.
create table public.google_sheets_picker_files (
 organization_id uuid not null references public.organizations(id) on delete cascade,
 connection_id uuid not null,
 google_subject text not null check (length(google_subject) between 1 and 255),
 file_id text not null check (file_id ~ '^[a-zA-Z0-9_-]{12,128}$'),
 title text not null check (length(title) between 1 and 500),
 added_by uuid references public.actors(id) on delete set null,
 added_at timestamptz not null default now(),
 opened_at timestamptz,
 primary key (organization_id, connection_id, file_id),
 foreign key (organization_id,connection_id) references public.integration_connections(organization_id,id) on delete cascade
);
create index google_sheets_picker_files_subject on public.google_sheets_picker_files (organization_id, connection_id, google_subject);

-- Who changed which cells, never the values themselves.
create table public.google_sheets_picker_edits (
 id bigint generated always as identity primary key,
 organization_id uuid not null references public.organizations(id) on delete cascade,
 connection_id uuid not null,
 actor_id uuid references public.actors(id) on delete set null,
 file_id text not null check (file_id ~ '^[a-zA-Z0-9_-]{12,128}$'),
 sheet_id integer not null check (sheet_id >= 0),
 row_index integer not null check (row_index >= 0),
 column_index integer not null check (column_index >= 0),
 cell_count integer not null check (cell_count between 1 and 52),
 edited_at timestamptz not null default now(),
 foreign key (organization_id,connection_id) references public.integration_connections(organization_id,id) on delete cascade
);
create index google_sheets_picker_edits_org on public.google_sheets_picker_edits (organization_id, edited_at desc);

alter table public.google_sheets_picker_files enable row level security;
alter table public.google_sheets_picker_edits enable row level security;
revoke all on public.google_sheets_picker_files, public.google_sheets_picker_edits from public, anon, authenticated;
grant select,insert,update,delete on public.google_sheets_picker_files to service_role;
grant select,insert on public.google_sheets_picker_edits to service_role;

-- A spreadsheet saved by the earlier one-file preview joins the list.
insert into public.google_sheets_picker_files (organization_id,connection_id,google_subject,file_id,title,added_at,opened_at)
select organization_id,connection_id,google_subject,snapshot->>'id',left(coalesce(nullif(snapshot->>'title',''),'Spreadsheet'),500),read_at,read_at
from public.google_sheets_picker_snapshots
where snapshot->>'id' ~ '^[a-zA-Z0-9_-]{12,128}$'
on conflict do nothing;

-- Disconnecting, relinking another Google account or withdrawing read access
-- also forgets the chosen spreadsheets.
create or replace function public.clear_google_sheets_picker_on_disconnect() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.status = 'REVOKED' or old.configuration->'provider_identity'->>'subject'
      is distinct from new.configuration->'provider_identity'->>'subject'
    or (old.access_scopes @> '{"read":true}'::jsonb and not new.access_scopes @> '{"read":true}'::jsonb) then
  delete from public.google_sheets_picker_requests where organization_id=new.organization_id and connection_id=new.id;
  delete from public.google_sheets_picker_grants where organization_id=new.organization_id and connection_id=new.id;
  delete from public.google_sheets_picker_snapshots where organization_id=new.organization_id and connection_id=new.id;
  delete from public.google_sheets_picker_files where organization_id=new.organization_id and connection_id=new.id;
 end if;
 return new;
end
$$;
revoke all on function public.clear_google_sheets_picker_on_disconnect() from public,anon,authenticated;
