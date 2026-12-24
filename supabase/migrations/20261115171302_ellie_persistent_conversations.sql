-- Durable, tenant-scoped Ellie conversations. Service-role access is mediated by
-- the authenticated tenant resolver in server/src/routes/ellie.ts.
create table if not exists public.ellie_conversations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  actor_id uuid not null references public.actors(id) on delete restrict,
  title text not null default 'New conversation' check (char_length(title) between 1 and 160),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','ARCHIVED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_message_at timestamptz,
  archived_at timestamptz,
  unique (id, organization_id)
);

create index if not exists ellie_conversations_actor_recent_idx
  on public.ellie_conversations (organization_id, actor_id, last_message_at desc nulls last)
  where archived_at is null;

create table if not exists public.ellie_conversation_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  conversation_id uuid not null,
  actor_id uuid references public.actors(id) on delete set null,
  role text not null check (role in ('USER','ASSISTANT','SYSTEM')),
  content text not null check (char_length(content) between 1 and 20000),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint ellie_conversation_messages_tenant_fk
    foreign key (conversation_id, organization_id)
    references public.ellie_conversations(id, organization_id) on delete cascade
);

create index if not exists ellie_conversation_messages_history_idx
  on public.ellie_conversation_messages (organization_id, conversation_id, created_at);

alter table public.ellie_conversations enable row level security;
alter table public.ellie_conversation_messages enable row level security;

-- No anon/authenticated policies are granted: application access must pass the
-- server-side tenant resolver and actor ownership checks before service-role queries.
revoke all on public.ellie_conversations from anon, authenticated;
revoke all on public.ellie_conversation_messages from anon, authenticated;
grant all on public.ellie_conversations to service_role;
grant all on public.ellie_conversation_messages to service_role;
