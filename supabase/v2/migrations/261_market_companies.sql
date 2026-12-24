-- Enerlectra Market: companies, so Market shows who works with whom (layer 1 of the ecosystem plan).
-- A company page lists only what published deals say about it: its deals, the other companies on those
-- deals, where and in which technology. Nothing about a company is written from outside those deals.
--
-- How a deal's party becomes a company:
--  * market_company_names holds every way a company is written, by a strict key (legal suffixes such as
--    Ltd or Limited removed, nothing else). A party links to a company on its own only when its key is
--    already there. Every new name is PROPOSED and waits for a person.
--  * A company is public only when a person sets it to PUBLISHED. NOT_A_COMPANY keeps names such as
--    "Kenyan SMEs" or a project name from being proposed again.
--  * claimed_organization_id is for later: a company that proves who it is can be linked to its
--    Enerlectra organisation. Nothing sets it yet.
-- Additive only: no existing table or row changes. market_deal() gains a companies column.

create table public.market_companies (
 id uuid primary key default gen_random_uuid(),
 slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) between 2 and 80),
 name text not null check (length(name) between 2 and 120),
 status text not null default 'PROPOSED' check (status in ('PROPOSED','PUBLISHED','HIDDEN','NOT_A_COMPANY')),
 claimed_organization_id uuid references public.organizations(id) on delete set null,
 reviewed_at timestamptz,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);

create table public.market_company_names (
 name_key text primary key check (name_key ~ '^[a-z0-9&]+( [a-z0-9&]+)*$' and length(name_key) between 2 and 120),
 company_id uuid not null references public.market_companies(id) on delete cascade,
 written_as text not null check (length(written_as) between 2 and 120),
 created_at timestamptz not null default now()
);
create index market_company_names_company on public.market_company_names (company_id);

create table public.market_deal_companies (
 deal_id uuid not null references public.market_items(id) on delete cascade,
 company_id uuid not null references public.market_companies(id) on delete cascade,
 party_text text not null check (length(party_text) between 1 and 120),
 matched_by text not null check (matched_by in ('SAME_NAME','KNOWN_NAME','REVIEWED')),
 created_at timestamptz not null default now(),
 primary key (deal_id, company_id)
);
create index market_deal_companies_company on public.market_deal_companies (company_id);

alter table public.market_companies enable row level security;
alter table public.market_company_names enable row level security;
alter table public.market_deal_companies enable row level security;
revoke all on public.market_companies, public.market_company_names, public.market_deal_companies from public, anon, authenticated;
grant select, insert, update, delete on public.market_companies, public.market_company_names, public.market_deal_companies to service_role;

-- One published company and what the published deals say about it, for /market/company/:slug.
create function public.market_company(p_slug text)
returns table (id uuid, slug text, name text, claimed boolean, deals jsonb, partners jsonb)
language sql stable security definer set search_path = '' as $$
 with c as (
   select * from public.market_companies where slug = lower(p_slug) and status = 'PUBLISHED'
 ), d as (
   select i.id, i.headline, i.deal_type, i.amount_text, i.countries, i.technologies,
          coalesce(i.publisher, s.name) as publisher, coalesce(i.published_at, i.collected_at) as published_at
   from c join public.market_deal_companies l on l.company_id = c.id
   join public.market_items i on i.id = l.deal_id and i.status = 'PUBLISHED'
   join public.market_sources s on s.id = i.source_id
 )
 select c.id, c.slug, c.name, c.claimed_organization_id is not null,
   coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'headline', d.headline, 'deal_type', d.deal_type,
       'amount_text', d.amount_text, 'countries', d.countries, 'technologies', d.technologies,
       'publisher', d.publisher, 'published_at', d.published_at) order by d.published_at desc) from d), '[]'::jsonb),
   coalesce((select jsonb_agg(p order by p->>'name') from (
       select distinct jsonb_build_object('slug', o.slug, 'name', o.name) as p
       from d join public.market_deal_companies l2 on l2.deal_id = d.id
       join public.market_companies o on o.id = l2.company_id and o.status = 'PUBLISHED' and o.id <> c.id) x), '[]'::jsonb)
 from c
$$;
revoke all on function public.market_company(text) from public;
grant execute on function public.market_company(text) to anon, authenticated, service_role;

-- market_deal() as in 258, plus the published companies linked to the deal, so its brief page links them.
drop function public.market_deal(uuid);
create function public.market_deal(p_id uuid)
returns table (
 id uuid, headline text, summary text, why_it_matters text, deal_type text, amount_text text, amount_usd numeric,
 countries text[], technologies text[], parties text[], source_url text, publisher text, source_name text,
 shared_by text, source_kind text, published_at timestamptz, collected_at timestamptz, tender_deadline text,
 companies jsonb
) language sql stable security definer set search_path = '' as $$
 with target as (
   select coalesce(case when m.status = 'HELD' then m.duplicate_of end, m.id) as id
   from public.market_items m where m.id = p_id
 )
 select i.id, i.headline, i.summary, i.why_it_matters, i.deal_type, i.amount_text, i.amount_usd,
        i.countries, i.technologies, i.parties, coalesce(i.original_url, i.url), coalesce(i.publisher, s.name), s.name,
        i.shared_by, s.kind, coalesce(i.published_at, i.collected_at), i.collected_at, i.tender_deadline,
        coalesce((select jsonb_agg(jsonb_build_object('party', l.party_text, 'slug', c.slug, 'name', c.name) order by c.name)
                  from public.market_deal_companies l join public.market_companies c on c.id = l.company_id and c.status = 'PUBLISHED'
                  where l.deal_id = i.id), '[]'::jsonb)
 from target t
 join public.market_items i on i.id = t.id
 join public.market_sources s on s.id = i.source_id
 where i.status = 'PUBLISHED'
$$;
revoke all on function public.market_deal(uuid) from public;
grant execute on function public.market_deal(uuid) to anon, authenticated, service_role;
