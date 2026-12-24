-- Enerlectra Market: one published deal by id, for its own brief page (/market/deal/:id).
-- A card that was merged into another (HELD with duplicate_of) answers with the card it was merged into,
-- so links people already shared keep working. Nothing else that is not PUBLISHED is ever returned.
create or replace function public.market_deal(p_id uuid)
returns table (
 id uuid, headline text, summary text, why_it_matters text, deal_type text, amount_text text, amount_usd numeric,
 countries text[], technologies text[], parties text[], source_url text, publisher text, source_name text,
 shared_by text, source_kind text, published_at timestamptz, collected_at timestamptz, tender_deadline text
) language sql stable security definer set search_path = '' as $$
 with target as (
   select coalesce(case when m.status = 'HELD' then m.duplicate_of end, m.id) as id
   from public.market_items m where m.id = p_id
 )
 select i.id, i.headline, i.summary, i.why_it_matters, i.deal_type, i.amount_text, i.amount_usd,
        i.countries, i.technologies, i.parties, coalesce(i.original_url, i.url), coalesce(i.publisher, s.name), s.name,
        i.shared_by, s.kind, coalesce(i.published_at, i.collected_at), i.collected_at, i.tender_deadline
 from target t
 join public.market_items i on i.id = t.id
 join public.market_sources s on s.id = i.source_id
 where i.status = 'PUBLISHED'
$$;
revoke all on function public.market_deal(uuid) from public;
grant execute on function public.market_deal(uuid) to anon, authenticated, service_role;
