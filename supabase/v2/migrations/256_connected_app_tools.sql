-- Connected apps (MCP): a business connects another app that speaks the Model Context
-- Protocol, and its tools become usable inside Enerlectra, by people on Home and by Ellie.
--
-- - An administrator adds the app's address and key; the key is stored encrypted by the
--   server, never returned.
-- - Its tools are listed with what each does: "reads" (looks things up) or "changes"
--   (changes data in that app). Every tool starts switched off; the administrator chooses.
-- - Every run is recorded: who ran it (a person or Ellie), when, and whether it worked.
-- Service role only; the API decides who may see, switch on or run a tool.

create table public.connected_apps (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  url text not null check (url ~ '^https://' and length(url) <= 300),
  auth_header text check (auth_header is null or auth_header ~ '^[A-Za-z][A-Za-z0-9-]{0,40}$'),
  credential_ciphertext text,
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'ERROR')),
  last_checked_at timestamptz,
  last_error text check (last_error is null or length(last_error) <= 300),
  created_by_actor_id uuid references public.actors(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id)
);
create index connected_apps_org_idx on public.connected_apps (organization_id, created_at);
create index connected_apps_actor_fk_idx on public.connected_apps (created_by_actor_id);

create table public.connected_app_tools (
  organization_id uuid not null,
  app_id uuid not null,
  name text not null check (name ~ '^[A-Za-z0-9_.-]{1,64}$'),
  title text check (title is null or length(title) <= 120),
  description text check (description is null or length(description) <= 1000),
  input_schema jsonb not null default '{"type":"object"}'::jsonb check (jsonb_typeof(input_schema) = 'object'),
  reads_only boolean not null default false,
  enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (organization_id, app_id, name),
  foreign key (organization_id, app_id) references public.connected_apps(organization_id, id) on delete cascade
);

create table public.connected_app_tool_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  app_id uuid not null,
  tool_name text not null,
  actor_id uuid references public.actors(id) on delete set null,
  run_by text not null check (run_by in ('PERSON', 'ELLIE')),
  status text not null check (status in ('SUCCEEDED', 'FAILED')),
  error text check (error is null or length(error) <= 300),
  created_at timestamptz not null default now(),
  foreign key (organization_id, app_id) references public.connected_apps(organization_id, id) on delete cascade
);
create index connected_app_tool_runs_org_idx on public.connected_app_tool_runs (organization_id, created_at desc);
create index connected_app_tool_runs_app_idx on public.connected_app_tool_runs (organization_id, app_id);
create index connected_app_tool_runs_actor_fk_idx on public.connected_app_tool_runs (actor_id);

do $$
declare t text;
begin
  foreach t in array array['connected_apps', 'connected_app_tools', 'connected_app_tool_runs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)', t || '_service_role', t);
  end loop;
end $$;
