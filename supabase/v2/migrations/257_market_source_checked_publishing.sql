-- Enerlectra Market: publish only what the original source states (QA report 18 Dec 2026, B2).
-- * Ellie now reads the original announcement, not a news-aggregator headline. Keep the
--   resolved original link and the text she read, so every card can be checked later.
-- * Tenders are published only as open calls with a deadline the source states.
-- * A story that repeats a published deal points at it instead of becoming another card.
-- * Submitted deals wait (SUBMITTED) until their source page is read; anything that
--   cannot be confirmed is HELD for a person. Neither state is ever public.
-- Additive: existing rows and the public feed keep working unchanged until re-reviewed.

alter table public.market_items
  add column original_url text check (original_url ~ '^https?://' and length(original_url) <= 2000),
  add column source_text text check (length(source_text) <= 8000),
  add column tender_deadline text check (length(tender_deadline) <= 80),
  add column duplicate_of uuid references public.market_items(id) on delete set null;

alter table public.market_items drop constraint market_items_status_check;
alter table public.market_items add constraint market_items_status_check
  check (status in ('NEW','PUBLISHED','SKIPPED','FAILED','SUBMITTED','HELD'));
create index market_items_submitted on public.market_items (collected_at) where status = 'SUBMITTED';

alter table public.market_sources drop constraint market_sources_kind_check;
alter table public.market_sources add constraint market_sources_kind_check check (kind in ('FEED','SHARED_POST','SUBMISSION'));
insert into public.market_sources (id, name, kind, feed_url, region)
values ('submitted', 'Submitted for review', 'SUBMISSION', null, 'AFRICA')
on conflict (id) do nothing;

-- The public feed links the original source and shows a tender's deadline.
drop function public.market_deal_feed(integer, timestamptz, text, text, text);
create function public.market_deal_feed(
 p_limit integer default 30, p_before timestamptz default null,
 p_type text default null, p_country text default null, p_technology text default null
) returns table (
 id uuid, headline text, summary text, why_it_matters text, deal_type text, amount_text text, amount_usd numeric,
 countries text[], technologies text[], parties text[], source_url text, publisher text, source_name text,
 shared_by text, source_kind text, published_at timestamptz, collected_at timestamptz, tender_deadline text
) language sql stable security definer set search_path = '' as $$
 select i.id, i.headline, i.summary, i.why_it_matters, i.deal_type, i.amount_text, i.amount_usd,
        i.countries, i.technologies, i.parties, coalesce(i.original_url, i.url), coalesce(i.publisher, s.name), s.name,
        i.shared_by, s.kind, coalesce(i.published_at, i.collected_at), i.collected_at, i.tender_deadline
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
