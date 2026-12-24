-- Enerlectra Market demand finder (Ellie finds solar jobs for installers).
--
-- First test, as Saint set it on 19 Dec 2026:
--  - Ellie finds a small solar RFQ that explicitly invites suppliers to email for the RFQ pack,
--    verifies it against the notice the buyer itself published, and offers it to the one best-fit
--    installer. If they decline she moves to the next qualified installer; if nobody fits she says so.
--  - The installer approves the exact request. Saint approves the first live send only.
--  - With sending off, Ellie still matches: each verified lead gets a preview of her pick and the exact
--    emails, so Saint can review the judgment before anyone is contacted.
--  - Ellie sends openly on the installer's behalf, names the installer as the bidder, copies them,
--    and uses a reply address unique to the lead. Every buyer reply is forwarded to the installer.
--  - The pass is a buyer actually sending the pack, recorded as PACK_RECEIVED. An automatic
--    acknowledgement never counts.
--
-- Everything here is private: only the service role reads or writes, nothing is published on Market.
-- Installers give service area, experience and availability. Certificates and staff papers stay
-- with the installer: declared_papers only records what they say they can provide on request.
-- Buyer and installer email text is stored as data; nothing in it is followed.

create table public.market_demand_installers (
  id uuid primary key default gen_random_uuid(),
  business_name text not null check (length(business_name) between 1 and 200),
  contact_name text check (contact_name is null or length(contact_name) between 1 and 200),
  email text not null unique check (email ~ '^[^\s@<>"]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$'),
  provinces text[] not null default '{}',
  districts text[] not null default '{}',
  work_kinds text[] not null check (cardinality(work_kinds) between 1 and 6 and work_kinds <@ array[
    'SMALL_COMMERCIAL', 'RESIDENTIAL', 'MAINTENANCE_RETROFIT', 'LARGE_MULTI_SITE', 'SOLAR_PUMPING']::text[]),
  experience_summary text not null check (length(experience_summary) between 1 and 2000),
  similar_jobs_count integer not null default 0 check (similar_jobs_count between 0 and 10000),
  max_job_kva numeric check (max_job_kva is null or max_job_kva > 0),
  available_from date not null,
  declared_papers text[] not null default '{}' check (declared_papers <@ array[
    'ERB_LICENCE', 'EIZ_FIRM', 'EIZ_PRACTISING', 'PACRA', 'ZRA_TAX_CLEARANCE', 'NAPSA_COMPLIANCE', 'WCF_COMPLIANCE', 'NCC_GRADE']::text[]),
  consent_at timestamptz not null,
  consent_version text not null check (length(consent_version) between 1 and 40),
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'PAUSED', 'WITHDRAWN')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (cardinality(provinces) + cardinality(districts) >= 1)
);

-- Where Ellie may look. BUYER_PAGE: a buyer's own procurement page, read only where robots.txt allows.
-- FORWARDED: a person passed Ellie a lead (for example a repost); its buyer domain must be confirmed by a person.
create table public.market_demand_sources (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 200),
  kind text not null check (kind in ('BUYER_PAGE', 'FORWARDED')),
  buyer_name text,
  buyer_domain text check (buyer_domain is null or buyer_domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  list_url text check (list_url is null or list_url ~ '^https://'),
  permission text not null check (permission in ('ROBOTS_ALLOWED_PAGES', 'FORWARDED_BY_PERSON')),
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  check ((kind = 'BUYER_PAGE' and buyer_domain is not null and list_url is not null and permission = 'ROBOTS_ALLOWED_PAGES')
      or (kind = 'FORWARDED' and permission = 'FORWARDED_BY_PERSON'))
);

create table public.market_demand_leads (
  id uuid primary key default gen_random_uuid(),
  source_id uuid references public.market_demand_sources(id),
  found_url text not null unique check (found_url ~ '^https?://' and length(found_url) <= 2000),
  buyer_name text,
  buyer_domain text check (buyer_domain is null or buyer_domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  buyer_domain_basis text check (buyer_domain_basis in ('SOURCE', 'PERSON_CONFIRMED')),
  buyer_notice_url text check (buyer_notice_url is null or (buyer_notice_url ~ '^https://' and length(buyer_notice_url) <= 2000)),
  title text check (title is null or length(title) <= 300),
  province text,
  districts text[] not null default '{}',
  work_kind text check (work_kind is null or work_kind in ('SMALL_COMMERCIAL', 'RESIDENTIAL', 'MAINTENANCE_RETROFIT', 'LARGE_MULTI_SITE', 'SOLAR_PUMPING')),
  approx_kva numeric,
  response_email text check (response_email is null or response_email ~ '^[^\s@<>"]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$'),
  first_deadline timestamptz,
  requirements text[] not null default '{}',
  checks jsonb not null default '[]'::jsonb check (jsonb_typeof(checks) = 'array'),
  status text not null default 'FOUND' check (status in ('FOUND', 'VERIFIED', 'REVIEW', 'REJECTED', 'OFFERING', 'NO_FIT', 'INTRODUCED', 'CLOSED')),
  status_reasons text[] not null default '{}',
  verified_at timestamptz,
  outcome text check (outcome is null or outcome in ('PACK_RECEIVED', 'INVITED_TO_QUOTE', 'SHORTLISTED', 'QUESTION', 'DECLINED', 'NO_REPLY')),
  outcome_at timestamptz,
  outcome_inbound_id uuid,
  -- With sending off, Ellie still picks: the installer she would offer this lead to, why, and the exact
  -- emails she would send. Nobody is contacted. Recomputed each run while the lead waits.
  match_preview jsonb check (match_preview is null or jsonb_typeof(match_preview) = 'object'),
  match_previewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index market_demand_leads_notice on public.market_demand_leads (buyer_notice_url) where buyer_notice_url is not null;
create index market_demand_leads_status on public.market_demand_leads (status);

create table public.market_demand_offers (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.market_demand_leads(id) on delete cascade,
  installer_id uuid not null references public.market_demand_installers(id),
  rank integer not null check (rank >= 1),
  reason text not null check (length(reason) between 1 and 1000),
  to_confirm text[] not null default '{}',
  reply_token text not null unique check (reply_token ~ '^[a-z2-7]{32}$'),
  intro_reply_token text not null unique check (intro_reply_token ~ '^[a-z2-7]{32}$'),
  intro_message_sha256 text not null check (intro_message_sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'DRAFT' check (status in ('DRAFT', 'OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN')),
  respond_by timestamptz not null,
  offered_at timestamptz,
  responded_at timestamptz,
  resend_email_id text,
  send_error text,
  created_at timestamptz not null default now(),
  unique (lead_id, installer_id),
  unique (id, lead_id)
);
-- One installer at a time: a lead never has two live offers.
create unique index market_demand_one_live_offer on public.market_demand_offers (lead_id) where status in ('DRAFT', 'OFFERED', 'ACCEPTED');

create table public.market_demand_introductions (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null unique references public.market_demand_leads(id),
  offer_id uuid not null unique,
  installer_id uuid not null references public.market_demand_installers(id),
  to_email text not null check (to_email ~ '^[^\s@<>"]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$'),
  cc_email text not null check (cc_email ~ '^[^\s@<>"]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$'),
  subject text not null check (length(subject) between 1 and 300),
  body text not null check (length(body) between 1 and 8000),
  reply_token text not null unique check (reply_token ~ '^[a-z2-7]{32}$'),
  message_sha256 text not null check (message_sha256 ~ '^[0-9a-f]{64}$'),
  installer_approved_at timestamptz not null,
  -- Saint's yes for the first live send only. The send gate checks the approver is the configured operator.
  operator_approved_at timestamptz,
  operator_approved_by text,
  status text not null default 'APPROVED' check (status in ('APPROVED', 'SENDING', 'SENT', 'WITHDRAWN')),
  idempotency_key text not null unique,
  resend_email_id text,
  outbound_message_id text check (outbound_message_id is null or outbound_message_id ~ '^<[^<>\s]{1,250}>$'),
  sent_at timestamptz,
  send_error text,
  created_at timestamptz not null default now(),
  foreign key (offer_id, lead_id) references public.market_demand_offers (id, lead_id),
  unique (id, lead_id)
);

create table public.market_demand_inbound_emails (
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
  attachments jsonb not null default '[]'::jsonb check (jsonb_typeof(attachments) = 'array'),
  authentication jsonb not null default '{}'::jsonb check (jsonb_typeof(authentication) = 'object'),
  auto_reply boolean not null default false,
  kind text not null check (kind in ('BUYER_REPLY', 'INSTALLER_REPLY', 'UNMATCHED')),
  match_status text not null check (match_status in ('MATCHED', 'HELD')),
  hold_reason text,
  lead_id uuid,
  introduction_id uuid,
  offer_id uuid,
  classification text check (classification is null or classification in (
    'PACK_RECEIVED', 'AUTO_SENT_DOCUMENT', 'INVITED_TO_QUOTE', 'SHORTLISTED', 'QUESTION', 'DECLINED', 'AUTO_ACKNOWLEDGEMENT', 'OTHER',
    'INSTALLER_YES', 'INSTALLER_NO', 'INSTALLER_UNCLEAR')),
  classification_basis text[] not null default '{}',
  forwarded_at timestamptz,
  forward_resend_id text,
  forward_error text,
  foreign key (introduction_id, lead_id) references public.market_demand_introductions (id, lead_id),
  foreign key (offer_id, lead_id) references public.market_demand_offers (id, lead_id),
  check (
    (match_status = 'MATCHED' and lead_id is not null and hold_reason is null
      and ((kind = 'BUYER_REPLY' and introduction_id is not null and offer_id is null)
        or (kind = 'INSTALLER_REPLY' and offer_id is not null and introduction_id is null)))
    or (match_status = 'HELD' and lead_id is null and introduction_id is null and offer_id is null and hold_reason is not null)
  )
);
create index market_demand_inbound_forward on public.market_demand_inbound_emails (received_at)
  where match_status = 'MATCHED' and kind = 'BUYER_REPLY' and forwarded_at is null;

alter table public.market_demand_leads
  add constraint market_demand_leads_outcome_inbound foreign key (outcome_inbound_id) references public.market_demand_inbound_emails(id);

alter table public.market_demand_installers enable row level security;
alter table public.market_demand_sources enable row level security;
alter table public.market_demand_leads enable row level security;
alter table public.market_demand_offers enable row level security;
alter table public.market_demand_introductions enable row level security;
alter table public.market_demand_inbound_emails enable row level security;
revoke all on public.market_demand_installers from anon, authenticated;
revoke all on public.market_demand_sources from anon, authenticated;
revoke all on public.market_demand_leads from anon, authenticated;
revoke all on public.market_demand_offers from anon, authenticated;
revoke all on public.market_demand_introductions from anon, authenticated;
revoke all on public.market_demand_inbound_emails from anon, authenticated;
