-- Enerlectra Market: a live feed of energy deals and financing on enerlectra.com/market.
-- Collectors read public news feeds every few minutes, and energy businesses can
-- share their own LinkedIn deal posts. Ellie turns each story or post into a deal
-- record (who, what, how much, where, why it matters to an energy business) or
-- skips it. Nothing is written by hand. Only published deals are readable, through
-- market_deal_feed(); stories Ellie skipped are deleted after 14 days.

create table public.market_sources (
 id text primary key check (id ~ '^[a-z0-9-]{2,60}$'),
 name text not null check (length(name) between 2 and 120),
 kind text not null default 'FEED' check (kind in ('FEED','SHARED_POST')),
 feed_url text unique check (feed_url ~ '^https://'),
 region text not null default 'GLOBAL' check (region in ('ZAMBIA','AFRICA','GLOBAL')),
 enabled boolean not null default true,
 last_fetched_at timestamptz,
 last_status text,
 last_new_items integer not null default 0,
 etag text,
 last_modified text,
 created_at timestamptz not null default now(),
 check ((kind = 'FEED') = (feed_url is not null))
);

create table public.market_items (
 id uuid primary key default gen_random_uuid(),
 source_id text not null references public.market_sources(id) on delete cascade,
 url text not null check (url ~ '^https?://' and length(url) <= 2000),
 url_hash text not null unique check (url_hash ~ '^[a-f0-9]{64}$'),
 title_hash text not null check (title_hash ~ '^[a-f0-9]{64}$'),
 source_title text not null check (length(source_title) between 1 and 500),
 source_excerpt text check (length(source_excerpt) <= 2000),
 publisher text check (length(publisher) <= 200),
 published_at timestamptz,
 collected_at timestamptz not null default now(),
 shared_by text check (length(shared_by) between 2 and 120),
 status text not null default 'NEW' check (status in ('NEW','PUBLISHED','SKIPPED','FAILED')),
 attempts integer not null default 0,
 reviewed_at timestamptz,
 model text,
 -- The deal, as Ellie read it from the story.
 headline text check (length(headline) <= 200),
 summary text check (length(summary) <= 600),
 why_it_matters text check (length(why_it_matters) <= 400),
 deal_type text check (deal_type in ('FINANCING','INVESTMENT','ACQUISITION','PPA','TENDER','GRANT','PROJECT','POLICY','PARTNERSHIP','PRICE')),
 amount_text text check (length(amount_text) <= 60),
 amount_usd numeric(16,2) check (amount_usd is null or amount_usd >= 0),
 countries text[] not null default '{}',
 technologies text[] not null default '{}',
 parties text[] not null default '{}',
 relevance smallint check (relevance between 0 and 100),
 skip_reason text check (length(skip_reason) <= 200)
);
create index market_items_new on public.market_items (collected_at) where status = 'NEW';
create index market_items_feed on public.market_items (published_at desc nulls last, collected_at desc) where status = 'PUBLISHED';
create index market_items_title on public.market_items (title_hash);

alter table public.market_sources enable row level security;
alter table public.market_items enable row level security;
revoke all on public.market_sources, public.market_items from public, anon, authenticated;
grant select, insert, update, delete on public.market_sources, public.market_items to service_role;

-- The public feed: published deals only, newest first, optional filters.
create function public.market_deal_feed(
 p_limit integer default 30, p_before timestamptz default null,
 p_type text default null, p_country text default null, p_technology text default null
) returns table (
 id uuid, headline text, summary text, why_it_matters text, deal_type text, amount_text text, amount_usd numeric,
 countries text[], technologies text[], parties text[], source_url text, publisher text, source_name text,
 shared_by text, source_kind text, published_at timestamptz, collected_at timestamptz
) language sql stable security definer set search_path = '' as $$
 select i.id, i.headline, i.summary, i.why_it_matters, i.deal_type, i.amount_text, i.amount_usd,
        i.countries, i.technologies, i.parties, i.url, coalesce(i.publisher, s.name), s.name,
        i.shared_by, s.kind, coalesce(i.published_at, i.collected_at), i.collected_at
 from public.market_items i join public.market_sources s on s.id = i.source_id
 where i.status = 'PUBLISHED'
   and (p_before is null or coalesce(i.published_at, i.collected_at) < p_before)
   and (p_type is null or i.deal_type = upper(p_type))
   and (p_country is null or exists (select 1 from unnest(i.countries) c where lower(c) = lower(p_country)))
   and (p_technology is null or exists (select 1 from unnest(i.technologies) t where lower(t) = lower(p_technology)))
 order by coalesce(i.published_at, i.collected_at) desc, i.collected_at desc
 limit least(greatest(coalesce(p_limit, 30), 1), 100)
$$;
revoke all on function public.market_deal_feed(integer, timestamptz, text, text, text) from public;
grant execute on function public.market_deal_feed(integer, timestamptz, text, text, text) to anon, authenticated, service_role;

-- Starting sources: public RSS/Atom feeds that carry energy deal and financing news.
insert into public.market_sources (id, name, feed_url, region) values
 ('gnews-zambia-energy', 'Google News: Zambia energy', 'https://news.google.com/rss/search?q=Zambia+(solar+OR+energy+OR+electricity+OR+hydropower)+when:7d&hl=en&gl=ZM&ceid=ZM:en', 'ZAMBIA'),
 ('gnews-africa-solar-finance', 'Google News: African solar finance', 'https://news.google.com/rss/search?q=Africa+solar+(financing+OR+investment+OR+funding+OR+loan)+when:7d&hl=en&gl=US&ceid=US:en', 'AFRICA'),
 ('gnews-minigrid-offgrid', 'Google News: mini-grids and off-grid solar', 'https://news.google.com/rss/search?q=(mini-grid+OR+%22off-grid+solar%22+OR+%22pay-as-you-go+solar%22)+(funding+OR+raises+OR+investment+OR+deal)+when:7d&hl=en&gl=US&ceid=US:en', 'AFRICA'),
 ('gnews-africa-ppa-storage', 'Google News: African PPAs and storage', 'https://news.google.com/rss/search?q=Africa+(%22power+purchase+agreement%22+OR+%22battery+storage%22+OR+%22financial+close%22)+when:7d&hl=en&gl=US&ceid=US:en', 'AFRICA'),
 ('esi-africa', 'ESI Africa', 'https://www.esi-africa.com/feed/', 'AFRICA'),
 ('pv-magazine', 'pv magazine', 'https://www.pv-magazine.com/feed/', 'GLOBAL'),
 ('energy-storage-news', 'Energy-Storage.news', 'https://www.energy-storage.news/feed/', 'GLOBAL')
on conflict (id) do nothing;
insert into public.market_sources (id, name, kind, feed_url, region)
values ('linkedin-shared', 'Shared from LinkedIn', 'SHARED_POST', null, 'AFRICA')
on conflict (id) do nothing;

-- Housekeeping, run by the collector: skipped and failed stories go after 14 days.
create function public.market_prune() returns integer language sql security definer set search_path = '' as $$
 with gone as (
  delete from public.market_items
  where status in ('SKIPPED','FAILED') and collected_at < pg_catalog.now() - interval '14 days'
  returning 1)
 select count(*)::integer from gone
$$;
revoke all on function public.market_prune() from public, anon, authenticated;
grant execute on function public.market_prune() to service_role;
