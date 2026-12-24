-- 248: measure Ellie's candidate models from production, and choose her model without a redeploy.
--
-- ellie_model_probes records how fast and how reliably a candidate model answers Ellie's real
-- instructions on a sample workspace, using the server's own provider credentials. Nothing
-- here changes the live model.
-- platform_ellie_model is one platform-wide setting. When enabled, Ellie's conversations use
-- that provider and model (the credentials still come from the server's environment); when
-- disabled or empty, the environment settings apply as before. Backend only.
begin;
set local lock_timeout = '5s';

create table if not exists public.ellie_model_probes (
  id uuid primary key default gen_random_uuid(),
  probe_run uuid not null,
  provider text not null check (length(provider) between 1 and 40),
  model text not null check (length(model) between 1 and 200),
  question_key text not null check (length(question_key) between 1 and 60),
  ok boolean not null,
  latency_ms integer not null check (latency_ms >= 0),
  error_kind text check (error_kind is null or length(error_kind) <= 60),
  error_detail text check (error_detail is null or length(error_detail) <= 300),
  answer_chars integer,
  answer_sample text check (answer_sample is null or length(answer_sample) <= 600),
  created_at timestamptz not null default now()
);
create index if not exists ellie_model_probes_recent_idx on public.ellie_model_probes (provider, model, created_at desc);
alter table public.ellie_model_probes enable row level security;
alter table public.ellie_model_probes force row level security;
revoke all on public.ellie_model_probes from public, anon, authenticated, service_role;
grant select, insert on public.ellie_model_probes to service_role;

create table if not exists public.platform_ellie_model (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  provider text check (provider is null or provider in ('cloudflare','groq','huggingface','openai','together','fireworks')),
  model text check (model is null or length(model) between 1 and 200),
  note text check (note is null or length(note) <= 500),
  updated_at timestamptz not null default now(),
  check (not enabled or (provider is not null and model is not null))
);
insert into public.platform_ellie_model (id) values (true) on conflict (id) do nothing;
alter table public.platform_ellie_model enable row level security;
alter table public.platform_ellie_model force row level security;
revoke all on public.platform_ellie_model from public, anon, authenticated, service_role;
grant select on public.platform_ellie_model to service_role;

commit;
