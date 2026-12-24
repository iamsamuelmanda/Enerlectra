-- Enerlectra Market sourcing: private buyer requests, the supplier enquiries Ellie sends for them,
-- and the supplier replies that come back by email (Resend email.received).
--
--  - Everything here is private. Only the service role reads or writes; buyers and suppliers have
--    no access to these tables, and nothing is published.
--  - Each enquiry has its own reply token. Ellie sends the enquiry with Reply-To
--    sr-<token>@<reply domain>, and a reply is matched to the enquiry by that address.
--  - A reply is saved once per Resend email id, however often Resend retries the webhook.
--  - A reply is MATCHED only to the enquiry it answers and that enquiry's own request: the
--    (enquiry_id, request_id) pair must exist together in market_sourcing_enquiries, so a reply
--    cannot be filed under another buyer's request. Anything not confidently matched is HELD with
--    no enquiry or request, for a person to review.
--  - Supplier text is stored as data. Nothing in it is executed or followed.

create table public.market_sourcing_requests (
  id uuid primary key default gen_random_uuid(),
  buyer_email text not null check (buyer_email ~ '^[^\s@<>"]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$'),
  summary text not null check (length(summary) between 1 and 2000),
  status text not null default 'OPEN' check (status in ('OPEN', 'CLOSED', 'CANCELLED')),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);

create table public.market_sourcing_enquiries (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.market_sourcing_requests(id) on delete cascade,
  supplier_name text not null check (length(supplier_name) between 1 and 200),
  supplier_email text not null check (supplier_email ~ '^[^\s@<>"]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$'),
  reply_token text not null unique check (reply_token ~ '^[a-z2-7]{32}$'),
  -- The Message-ID header Ellie sets on the outbound enquiry, <...>. Used only as supporting evidence.
  outbound_message_id text unique check (outbound_message_id is null or outbound_message_id ~ '^<[^<>\s]{1,250}>$'),
  status text not null default 'DRAFT' check (status in ('DRAFT', 'SENT', 'REVOKED', 'CLOSED')),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (id, request_id)
);
create index market_sourcing_enquiries_request on public.market_sourcing_enquiries (request_id);

create table public.market_sourcing_inbound_emails (
  id uuid primary key default gen_random_uuid(),
  resend_email_id uuid not null unique,
  webhook_message_id text not null check (length(webhook_message_id) between 1 and 200),
  received_at timestamptz not null default now(),
  from_address text not null default '',
  to_addresses text[] not null default '{}',
  cc_addresses text[] not null default '{}',
  subject text not null default '' check (length(subject) <= 500),
  message_id text,
  in_reply_to text[] not null default '{}',
  reference_ids text[] not null default '{}',
  text_body text check (text_body is null or length(text_body) <= 100000),
  html_body text check (html_body is null or length(html_body) <= 200000),
  attachments jsonb not null default '[]'::jsonb check (jsonb_typeof(attachments) = 'array'),
  authentication jsonb not null default '{}'::jsonb check (jsonb_typeof(authentication) = 'object'),
  auto_reply boolean not null default false,
  match_status text not null check (match_status in ('MATCHED', 'HELD')),
  hold_reason text,
  match_evidence text[] not null default '{}',
  candidate_enquiry_ids uuid[] not null default '{}',
  enquiry_id uuid,
  request_id uuid,
  reviewed_at timestamptz,
  foreign key (enquiry_id, request_id) references public.market_sourcing_enquiries (id, request_id),
  check (
    (match_status = 'MATCHED' and enquiry_id is not null and request_id is not null and hold_reason is null)
    or (match_status = 'HELD' and enquiry_id is null and request_id is null and hold_reason is not null)
  )
);
create index market_sourcing_inbound_request on public.market_sourcing_inbound_emails (request_id) where request_id is not null;
create index market_sourcing_inbound_held on public.market_sourcing_inbound_emails (received_at) where match_status = 'HELD';

alter table public.market_sourcing_requests enable row level security;
alter table public.market_sourcing_enquiries enable row level security;
alter table public.market_sourcing_inbound_emails enable row level security;
revoke all on public.market_sourcing_requests from anon, authenticated;
revoke all on public.market_sourcing_enquiries from anon, authenticated;
revoke all on public.market_sourcing_inbound_emails from anon, authenticated;
