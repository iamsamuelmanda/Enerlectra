-- Enerlectra Market sourcing, part 3: the installer's private request (no workspace account) and
-- the small set of permitted sources Ellie reads after a request comes in. Builds on 264 and 265.
--
--  - A request starts PENDING_EMAIL. The installer proves the email address by opening the private
--    link sent to it; only then is it OPEN and does Ellie search. The link's key is never stored,
--    only its SHA-256, and it is the only way to view, approve or cancel the request.
--  - A source names the supplier it belongs to and where Ellie may read it: a sitemap of public
--    product pages (robots.txt still applies page by page) or a stock feed the supplier opted into.
--  - What Ellie found, and why each supplier was left out, is kept on the request (search_notes).
--  - Everything stays private: RLS on, service role only.

alter table public.market_sourcing_requests drop constraint market_sourcing_requests_status_check;
alter table public.market_sourcing_requests
  add constraint market_sourcing_requests_status_check check (status in ('PENDING_EMAIL', 'OPEN', 'CLOSED', 'CANCELLED')),
  add column request_key_hash text check (request_key_hash is null or request_key_hash ~ '^[0-9a-f]{64}$'),
  add column consent_text text check (consent_text is null or length(consent_text) <= 1000),
  add column verify_sent_at timestamptz,
  add column email_verified_at timestamptz,
  add column search_ran_at timestamptz,
  add column search_notes jsonb not null default '{}'::jsonb check (jsonb_typeof(search_notes) = 'object'),
  add constraint market_sourcing_requests_open_is_verified check (status <> 'OPEN' or email_verified_at is not null or request_key_hash is null);
create index market_sourcing_requests_buyer on public.market_sourcing_requests (buyer_email, created_at);

alter table public.market_supply_sources
  add column supplier_id uuid references public.market_suppliers(id),
  add column sitemap_url text check (sitemap_url is null or sitemap_url ~ '^https://[^\s/]+'),
  add column feed_url text check (feed_url is null or feed_url ~ '^https://[^\s/]+'),
  add constraint market_supply_sources_where_to_read check (
    (kind = 'PUBLIC_CATALOGUE' and permission = 'ROBOTS_ALLOWED_PAGES' and base_url is not null)
    or (kind = 'SUPPLIER_FEED' and permission = 'SUPPLIER_OPT_IN' and feed_url is not null)
    or (kind = 'DEALER_LIST' and permission = 'PUBLISHED_DEALER_LIST')
  );
