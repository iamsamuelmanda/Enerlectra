-- Enerlectra Market sourcing, part 2: where Ellie looks for supply, the buyer's one approval,
-- approved sends and follow-ups, and the quotes read from supplier replies. Builds on 264.
--
--  - Private: RLS on, no access for anon or authenticated. Only the service role reads or writes.
--  - A supply source records why Ellie may read it (robots-allowed public product pages, a supplier's
--    opt-in feed, or a published dealer list) and is off until enabled.
--  - A listing is a claim seen at a time on a page. It is never a quote.
--  - An enquiry is sent only under an approval from the request's buyer that covers that exact
--    message (its SHA-256 is stored). Follow-ups are limited by the approval's count, spacing and end.
--  - Each send has one row per (enquiry, sequence) with a fixed idempotency key, so it goes once.
--  - A quote belongs to the enquiry's own request (composite key), keeps each fact's source, and
--    stays UNCONFIRMED while any required term rests only on an attachment nobody has checked.

alter table public.market_sourcing_requests
  add column item_model text check (item_model is null or length(item_model) between 1 and 200),
  add column alternatives text[] not null default '{}',
  add column quantity integer check (quantity is null or quantity between 1 and 100000),
  add column destination_city text check (destination_city is null or length(destination_city) between 1 and 120),
  add column destination_country text check (destination_country is null or length(destination_country) between 1 and 120),
  add column need_by date;

create table public.market_supply_sources (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 200),
  kind text not null check (kind in ('PUBLIC_CATALOGUE', 'DEALER_LIST', 'SUPPLIER_FEED')),
  base_url text check (base_url is null or base_url ~ '^https://[^\s/]+'),
  permission text not null check (permission in ('ROBOTS_ALLOWED_PAGES', 'SUPPLIER_OPT_IN', 'PUBLISHED_DEALER_LIST')),
  permission_note text not null check (length(permission_note) between 1 and 1000),
  permission_checked_at timestamptz not null,
  enabled boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.market_suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 200),
  sales_email text unique check (sales_email is null or sales_email ~ '^[^\s@<>"]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$'),
  city text,
  country text,
  serves_countries text[] not null default '{}',
  source_id uuid references public.market_supply_sources(id),
  opted_out_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.market_supply_listings (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references public.market_suppliers(id) on delete cascade,
  source_id uuid not null references public.market_supply_sources(id),
  model text not null check (length(model) between 1 and 200),
  model_key text not null check (model_key ~ '^[a-z0-9]{1,120}$'),
  price_amount numeric(14, 2) check (price_amount is null or price_amount > 0),
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  stock_label text not null default 'UNKNOWN' check (stock_label in ('IN_STOCK', 'OUT_OF_STOCK', 'BACKORDER', 'UNKNOWN')),
  quantity_available integer check (quantity_available is null or quantity_available >= 0),
  listing_url text check (listing_url is null or listing_url ~ '^https://'),
  seen_at timestamptz not null,
  unique (supplier_id, source_id, model_key)
);
create index market_supply_listings_model on public.market_supply_listings (model_key);

create table public.market_sourcing_approvals (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.market_sourcing_requests(id) on delete cascade,
  approved_by_email text not null,
  follow_up_max integer not null check (follow_up_max between 0 and 3),
  follow_up_after_days integer not null check (follow_up_after_days between 1 and 14),
  valid_until timestamptz not null,
  approved_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (id, request_id)
);

alter table public.market_sourcing_enquiries
  add column supplier_id uuid references public.market_suppliers(id),
  add column shortlist_reason text check (shortlist_reason is null or length(shortlist_reason) <= 1000),
  add column shortlist_unknowns text[] not null default '{}',
  add column approval_id uuid,
  add column approved_message_sha256 text check (approved_message_sha256 is null or approved_message_sha256 ~ '^[0-9a-f]{64}$'),
  add column followups_sent integer not null default 0 check (followups_sent between 0 and 3),
  add column last_sent_at timestamptz,
  add constraint market_sourcing_enquiries_approval_same_request
    foreign key (approval_id, request_id) references public.market_sourcing_approvals (id, request_id);

create table public.market_sourcing_sends (
  id uuid primary key default gen_random_uuid(),
  enquiry_id uuid not null references public.market_sourcing_enquiries(id) on delete cascade,
  sequence integer not null check (sequence between 0 and 3),
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 256),
  status text not null default 'PENDING' check (status in ('PENDING', 'SENT', 'FAILED')),
  resend_email_id text,
  message_id text,
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (enquiry_id, sequence)
);

create table public.market_sourcing_quotes (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null,
  enquiry_id uuid not null,
  inbound_email_id uuid not null unique references public.market_sourcing_inbound_emails(id),
  status text not null check (status in ('SUPPLIER_STATED', 'UNCONFIRMED', 'DECLINED')),
  facts jsonb not null check (jsonb_typeof(facts) = 'object'),
  unconfirmed_because text[] not null default '{}',
  checked_by_person boolean not null default false,
  checked_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (enquiry_id, request_id) references public.market_sourcing_enquiries (id, request_id),
  check (status <> 'SUPPLIER_STATED' or cardinality(unconfirmed_because) = 0)
);
create index market_sourcing_quotes_request on public.market_sourcing_quotes (request_id);

-- Matched supplier replies that have not been read into a quote yet (service role only).
create function public.market_sourcing_replies_to_read(p_limit integer)
returns table (id uuid, resend_email_id uuid, request_id uuid, enquiry_id uuid, text_body text, received_at timestamptz, attachments jsonb)
language sql stable set search_path = '' as $$
  select i.id, i.resend_email_id, i.request_id, i.enquiry_id, i.text_body, i.received_at, i.attachments
  from public.market_sourcing_inbound_emails i
  where i.match_status = 'MATCHED' and not i.auto_reply
    and not exists (select 1 from public.market_sourcing_quotes q where q.inbound_email_id = i.id)
  order by i.received_at
  limit least(greatest(p_limit, 1), 100);
$$;
revoke all on function public.market_sourcing_replies_to_read(integer) from public, anon, authenticated;
grant execute on function public.market_sourcing_replies_to_read(integer) to service_role;

alter table public.market_supply_sources enable row level security;
alter table public.market_suppliers enable row level security;
alter table public.market_supply_listings enable row level security;
alter table public.market_sourcing_approvals enable row level security;
alter table public.market_sourcing_sends enable row level security;
alter table public.market_sourcing_quotes enable row level security;
revoke all on public.market_supply_sources from anon, authenticated;
revoke all on public.market_suppliers from anon, authenticated;
revoke all on public.market_supply_listings from anon, authenticated;
revoke all on public.market_sourcing_approvals from anon, authenticated;
revoke all on public.market_sourcing_sends from anon, authenticated;
revoke all on public.market_sourcing_quotes from anon, authenticated;
