-- Enerlectra Market: people who follow Market by email, and the weekly email Ellie writes for them.
-- Private tables: RLS on, no policies, so only the server (service role) reads or writes them.
-- channel leaves room for WhatsApp later; only EMAIL is used today.
create table if not exists public.market_followers (
  id uuid primary key default gen_random_uuid(),
  channel text not null default 'EMAIL' check (channel in ('EMAIL', 'WHATSAPP')),
  address text not null check (char_length(address) between 3 and 320),
  status text not null default 'PENDING' check (status in ('PENDING', 'CONFIRMED', 'UNSUBSCRIBED')),
  -- Only a hash of the confirmation token is kept; the token itself is only in the email.
  confirm_token_hash text,
  confirm_sent_at timestamptz,
  confirm_requests integer not null default 0,
  -- The words shown next to the box when the person signed up, kept as the record of what they agreed to.
  consent_text text not null,
  signup_page text check (signup_page is null or char_length(signup_page) <= 200),
  -- Reserved: companies, countries or technologies a follower chooses later. Unused today.
  interests jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  unsubscribed_at timestamptz,
  unique (channel, address)
);
create index if not exists market_followers_confirm_token on public.market_followers (confirm_token_hash) where confirm_token_hash is not null;
create index if not exists market_followers_status on public.market_followers (status, created_at);

create table if not exists public.market_digests (
  id uuid primary key default gen_random_uuid(),
  -- The Monday (Africa/Lusaka) the email is for.
  week_of date not null unique,
  status text not null default 'DRAFT' check (status in ('DRAFT', 'APPROVED', 'SENDING', 'SENT', 'SKIPPED', 'EXPIRED', 'FAILED')),
  subject text not null,
  intro text,
  deal_ids uuid[] not null default '{}',
  html text not null,
  text_body text not null,
  review_token_hash text,
  preview_sent_at timestamptz,
  approved_at timestamptz,
  sent_at timestamptz,
  provider_ref text,
  failure text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.market_followers enable row level security;
alter table public.market_digests enable row level security;
revoke all on table public.market_followers from anon, authenticated;
revoke all on table public.market_digests from anon, authenticated;
grant select, insert, update, delete on table public.market_followers to service_role;
grant select, insert, update, delete on table public.market_digests to service_role;
