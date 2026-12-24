-- Enerlectra Market: the company pages search engines may index, for the Market sitemap.
-- Same rule as the page itself (profileIndexable in server/src/services/marketCompanies.ts): a published
-- company with two or more published deals, or one that has claimed its page. Each is dated by its newest
-- deal. Read-only; no table changes. Needs migration 261.
create function public.market_company_sitemap()
returns table (slug text, last_deal_at timestamptz)
language sql stable security definer set search_path = '' as $$
 select c.slug, max(coalesce(i.published_at, i.collected_at))
 from public.market_companies c
 left join public.market_deal_companies l on l.company_id = c.id
 left join public.market_items i on i.id = l.deal_id and i.status = 'PUBLISHED'
 where c.status = 'PUBLISHED'
 group by c.id, c.slug, c.claimed_organization_id
 having count(i.id) >= 2 or c.claimed_organization_id is not null
 order by c.slug
 limit 5000
$$;
revoke all on function public.market_company_sitemap() from public;
grant execute on function public.market_company_sitemap() to anon, authenticated, service_role;
