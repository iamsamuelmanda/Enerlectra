-- Enerlectra Market: reliability corrections from the live audit of 28 Dec 2026.
--
-- 1. Publication evidence. Each reviewed story keeps the sentence of its source that states the deal
--    (evidence_quote), the project it is about (project_key, e.g. zambia:mailo:3) and the stage it reports
--    (milestone). Stories Ellie could not confirm are HELD for a person instead of published.
-- 2. One project, several reports. A second report of the same project at the same stage is HELD with
--    duplicate_of pointing at the card that stays, and is listed on that card as another source. A new
--    stage of the same project is its own card. Held reports and duplicates are never pruned, so the
--    evidence behind a card is not lost.
-- 3. Reviewable corrections. Changes to published cards (taking one off the feed, a name, a tag) are
--    proposed as rows in market_corrections with the old value, the new value, the reason and the
--    evidence. A person approves each one; market_apply_correction applies it only if the field still
--    holds the old value, and records when. Nothing is deleted.
-- 4. Official procurement portals as an opportunity source (ZPPA e-GP): public notice pages only,
--    with the tender reference kept on the lead.
-- Additive: existing rows keep working; the public functions gain columns.

alter table public.market_items
  add column evidence_quote text check (evidence_quote is null or length(evidence_quote) <= 600),
  add column project_key text check (project_key is null or project_key ~ '^[a-z0-9-]+(:[a-z0-9-]+){1,3}$'),
  add column milestone text check (milestone is null or milestone in ('TENDER_OPEN','AWARDED','APPROVED','PPA_SIGNED','FINANCIAL_CLOSE','FUNDING',
    'ACQUIRED','INVESTED','CONSTRUCTION','COMMISSIONED','POLICY','PARTNERSHIP','OTHER'));
create index market_items_project on public.market_items (project_key) where project_key is not null;
create index market_items_duplicate on public.market_items (duplicate_of) where duplicate_of is not null;

-- Skipped and failed stories still go after 14 days, but never a report that another card rests on.
create or replace function public.market_prune() returns integer language sql security definer set search_path = '' as $$
 with gone as (
  delete from public.market_items m
  where m.status in ('SKIPPED','FAILED') and m.collected_at < pg_catalog.now() - interval '14 days'
    and m.duplicate_of is null
    and not exists (select 1 from public.market_items d where d.duplicate_of = m.id)
  returning 1)
 select count(*)::integer from gone
$$;
revoke all on function public.market_prune() from public, anon, authenticated;
grant execute on function public.market_prune() to service_role;

-- Other outlets' reports of a published card: publisher and link only.
create function public.market_also_reported(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
 select coalesce(jsonb_agg(jsonb_build_object('publisher', coalesce(d.publisher, s.name), 'url', coalesce(d.original_url, d.url),
          'published_at', coalesce(d.published_at, d.collected_at)) order by coalesce(d.published_at, d.collected_at)), '[]'::jsonb)
 from public.market_items d join public.market_sources s on s.id = d.source_id
 where d.duplicate_of = p_id and d.status in ('HELD','SKIPPED') and s.kind <> 'SUBMISSION'
$$;
revoke all on function public.market_also_reported(uuid) from public, anon, authenticated;
grant execute on function public.market_also_reported(uuid) to service_role;

drop function public.market_deal_feed(integer, timestamptz, text, text, text);
create function public.market_deal_feed(
 p_limit integer default 30, p_before timestamptz default null,
 p_type text default null, p_country text default null, p_technology text default null
) returns table (
 id uuid, headline text, summary text, why_it_matters text, deal_type text, amount_text text, amount_usd numeric,
 countries text[], technologies text[], parties text[], source_url text, publisher text, source_name text,
 shared_by text, source_kind text, published_at timestamptz, collected_at timestamptz, tender_deadline text,
 project_key text, milestone text, also_reported jsonb
) language sql stable security definer set search_path = '' as $$
 select i.id, i.headline, i.summary, i.why_it_matters, i.deal_type, i.amount_text, i.amount_usd,
        i.countries, i.technologies, i.parties, coalesce(i.original_url, i.url), coalesce(i.publisher, s.name), s.name,
        i.shared_by, s.kind, coalesce(i.published_at, i.collected_at), i.collected_at, i.tender_deadline,
        i.project_key, i.milestone, public.market_also_reported(i.id)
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

-- market_deal() as in 261, plus the other reports of the deal and the other published stages of its project.
drop function public.market_deal(uuid);
create function public.market_deal(p_id uuid)
returns table (
 id uuid, headline text, summary text, why_it_matters text, deal_type text, amount_text text, amount_usd numeric,
 countries text[], technologies text[], parties text[], source_url text, publisher text, source_name text,
 shared_by text, source_kind text, published_at timestamptz, collected_at timestamptz, tender_deadline text,
 companies jsonb, project_key text, milestone text, also_reported jsonb, project_stages jsonb
) language sql stable security definer set search_path = '' as $$
 with target as (
   select coalesce(case when m.status in ('HELD','SKIPPED') then m.duplicate_of end, m.id) as id
   from public.market_items m where m.id = p_id
 )
 select i.id, i.headline, i.summary, i.why_it_matters, i.deal_type, i.amount_text, i.amount_usd,
        i.countries, i.technologies, i.parties, coalesce(i.original_url, i.url), coalesce(i.publisher, s.name), s.name,
        i.shared_by, s.kind, coalesce(i.published_at, i.collected_at), i.collected_at, i.tender_deadline,
        coalesce((select jsonb_agg(jsonb_build_object('party', l.party_text, 'slug', c.slug, 'name', c.name) order by c.name)
                  from public.market_deal_companies l join public.market_companies c on c.id = l.company_id and c.status = 'PUBLISHED'
                  where l.deal_id = i.id), '[]'::jsonb),
        i.project_key, i.milestone, public.market_also_reported(i.id),
        coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'headline', o.headline, 'milestone', o.milestone,
                    'published_at', coalesce(o.published_at, o.collected_at)) order by coalesce(o.published_at, o.collected_at))
                  from public.market_items o where o.project_key = i.project_key and o.status = 'PUBLISHED' and o.id <> i.id), '[]'::jsonb)
 from target t
 join public.market_items i on i.id = t.id
 join public.market_sources s on s.id = i.source_id
 where i.status = 'PUBLISHED'
$$;
revoke all on function public.market_deal(uuid) from public;
grant execute on function public.market_deal(uuid) to anon, authenticated, service_role;

-- Reviewable corrections to Market records. Proposed by a script or a person, approved by a person,
-- applied only if the record still holds the value the correction was written against.
create table public.market_corrections (
 id uuid primary key default gen_random_uuid(),
 batch text not null check (batch ~ '^[a-z0-9-]{3,60}$'),
 target text not null check (target in ('ITEM','COMPANY')),
 item_id uuid references public.market_items(id) on delete restrict,
 company_id uuid references public.market_companies(id) on delete restrict,
 field text not null check (field in ('status','evidence_quote','original_url','publisher','duplicate_of','headline','summary','why_it_matters','deal_type','amount_text','amount_usd',
   'countries','technologies','parties','project_key','milestone','company_name','company_status','company_link')),
 old_value jsonb not null,
 new_value jsonb not null,
 reason text not null check (length(reason) between 3 and 400),
 evidence text check (evidence is null or length(evidence) <= 2000),
 evidence_url text check (evidence_url is null or (evidence_url ~ '^https://' and length(evidence_url) <= 2000)),
 status text not null default 'PROPOSED' check (status in ('PROPOSED','APPROVED','APPLIED','REJECTED','STALE')),
 proposed_by text not null check (length(proposed_by) between 2 and 120),
 proposed_at timestamptz not null default now(),
 decided_by text check (decided_by is null or length(decided_by) between 2 and 120),
 decided_at timestamptz,
 applied_at timestamptz,
 check ((target = 'ITEM') = (item_id is not null)),
 check ((target = 'COMPANY') = (company_id is not null)),
 check (field <> 'company_link' or target = 'ITEM'),
 check ((field in ('company_name','company_status')) = (target = 'COMPANY'))
);
create index market_corrections_batch on public.market_corrections (batch, status);
alter table public.market_corrections enable row level security;
revoke all on public.market_corrections from public, anon, authenticated;
grant select, insert, update on public.market_corrections to service_role;

-- Applies one APPROVED correction. Returns APPLIED, or STALE when the record no longer holds old_value
-- (someone changed it since the correction was written), in which case nothing changes.
create function public.market_apply_correction(p_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
 c public.market_corrections%rowtype;
 current_value jsonb;
begin
 select * into c from public.market_corrections where id = p_id for update;
 if not found or c.status <> 'APPROVED' then raise exception 'MARKET_CORRECTION_NOT_APPROVED'; end if;
 if c.field = 'company_link' then
   -- new_value: {"deal_id": ..., "company_id": ..., "party_text": ...}; old_value must be null (the link did not exist).
   if exists (select 1 from public.market_deal_companies where deal_id = (c.new_value->>'deal_id')::uuid and company_id = (c.new_value->>'company_id')::uuid) then
     update public.market_corrections set status = 'STALE' where id = p_id; return 'STALE';
   end if;
   insert into public.market_deal_companies (deal_id, company_id, party_text, matched_by)
   values ((c.new_value->>'deal_id')::uuid, (c.new_value->>'company_id')::uuid, c.new_value->>'party_text', 'REVIEWED');
 elsif c.target = 'ITEM' then
   execute pg_catalog.format('select to_jsonb(%I) from public.market_items where id = $1 for update', c.field) into current_value using c.item_id;
   if coalesce(current_value, 'null'::jsonb) is distinct from c.old_value then
     update public.market_corrections set status = 'STALE' where id = p_id;
     return 'STALE';
   end if;
   if c.field in ('countries','technologies','parties') then
     execute pg_catalog.format('update public.market_items set %I = (select coalesce(array_agg(v), ''{}'') from jsonb_array_elements_text($1) v) where id = $2', c.field)
       using c.new_value, c.item_id;
   elsif c.field = 'amount_usd' then
     update public.market_items set amount_usd = (c.new_value #>> '{}')::numeric where id = c.item_id;
   elsif c.field = 'duplicate_of' then
     update public.market_items set duplicate_of = (c.new_value #>> '{}')::uuid where id = c.item_id;
   elsif c.field = 'status' then
     -- Taking a card off the feed holds it with the reason; it is never deleted.
     update public.market_items set status = c.new_value #>> '{}',
       skip_reason = case when c.new_value #>> '{}' = 'PUBLISHED' then null else pg_catalog.left('Correction: ' || c.reason, 200) end where id = c.item_id;
   else
     execute pg_catalog.format('update public.market_items set %I = $1 #>> ''{}'' where id = $2', c.field) using c.new_value, c.item_id;
   end if;
 elsif c.field = 'company_name' then
   select to_jsonb(name) into current_value from public.market_companies where id = c.company_id for update;
   if current_value is distinct from c.old_value then update public.market_corrections set status = 'STALE' where id = p_id; return 'STALE'; end if;
   update public.market_companies set name = c.new_value #>> '{}', updated_at = pg_catalog.now(), reviewed_at = pg_catalog.now() where id = c.company_id;
 elsif c.field = 'company_status' then
   select to_jsonb(status) into current_value from public.market_companies where id = c.company_id for update;
   if current_value is distinct from c.old_value then update public.market_corrections set status = 'STALE' where id = p_id; return 'STALE'; end if;
   update public.market_companies set status = c.new_value #>> '{}', updated_at = pg_catalog.now(), reviewed_at = pg_catalog.now() where id = c.company_id;
 else
   raise exception 'MARKET_CORRECTION_FIELD_UNSUPPORTED';
 end if;
 update public.market_corrections set status = 'APPLIED', applied_at = pg_catalog.now() where id = p_id;
 return 'APPLIED';
end
$$;
revoke all on function public.market_apply_correction(uuid) from public, anon, authenticated;
grant execute on function public.market_apply_correction(uuid) to service_role;

-- Official procurement portals: public notice pages read one at a time, never a search behind a CAPTCHA or a login.
alter table public.market_demand_sources drop constraint market_demand_sources_kind_check;
alter table public.market_demand_sources add constraint market_demand_sources_kind_check check (kind in ('BUYER_PAGE','FORWARDED','OFFICIAL_PORTAL'));
alter table public.market_demand_sources drop constraint market_demand_sources_permission_check;
alter table public.market_demand_sources add constraint market_demand_sources_permission_check
  check (permission in ('ROBOTS_ALLOWED_PAGES','FORWARDED_BY_PERSON','PUBLIC_NOTICE_PAGES'));
alter table public.market_demand_sources drop constraint market_demand_sources_check;
alter table public.market_demand_sources add constraint market_demand_sources_check check (
  (kind = 'BUYER_PAGE' and buyer_domain is not null and list_url is not null and permission = 'ROBOTS_ALLOWED_PAGES')
  or (kind = 'FORWARDED' and permission = 'FORWARDED_BY_PERSON')
  or (kind = 'OFFICIAL_PORTAL' and buyer_domain is not null and list_url is not null and permission = 'PUBLIC_NOTICE_PAGES'));
-- ZPPA's e-GP portal: the ten latest tenders on its public home page, and each tender's public details page.
-- Its full tender list sits behind a CAPTCHA and is never read. Disabled until a person switches it on.
insert into public.market_demand_sources (name, kind, buyer_name, buyer_domain, list_url, permission, enabled)
select 'ZPPA e-GP latest tenders', 'OFFICIAL_PORTAL', 'Zambia Public Procurement Authority (e-GP)', 'eprocure.zppa.org.zm',
       'https://eprocure.zppa.org.zm/epps/home.do', 'PUBLIC_NOTICE_PAGES', false
where not exists (select 1 from public.market_demand_sources where kind = 'OFFICIAL_PORTAL' and buyer_domain = 'eprocure.zppa.org.zm');
-- LISTED: a portal tender verified on its own notice page and shown as open. It is bid on the portal by the
-- supplier, so the email introduction path (which reads VERIFIED) never picks it up.
alter table public.market_demand_leads drop constraint market_demand_leads_status_check;
alter table public.market_demand_leads add constraint market_demand_leads_status_check
  check (status in ('FOUND', 'VERIFIED', 'LISTED', 'REVIEW', 'REJECTED', 'OFFERING', 'NO_FIT', 'INTRODUCED', 'CLOSED'));
alter table public.market_demand_leads
  add column tender_reference text check (tender_reference is null or length(tender_reference) between 3 and 80),
  add column submission_route text check (submission_route is null or length(submission_route) between 3 and 200),
  add column scope text check (scope is null or length(scope) <= 1200),
  add column deadline_history jsonb not null default '[]'::jsonb check (jsonb_typeof(deadline_history) = 'array');
