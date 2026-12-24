import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { readFile } from 'node:fs/promises';
import { companyNameKey, partyCompanyKey, notOneCompany, companySlug, planCompanyLinks, profileIndexable } from '../server/src/services/marketCompanies.ts';
import { renderCompanyPage } from '../server/src/routes/marketCompanyPage.ts';
import { renderDealPage } from '../server/src/routes/marketDealPage.ts';
import { createPublicMarketCompanyRouter } from '../server/src/routes/publicMarketCompanies.ts';

const D1 = '0c6da793-1111-4222-8333-444455556666', D2 = '98dcf5ef-1111-4222-8333-444455556666', D3 = 'c8550d6a-1111-4222-8333-444455556666';

test('a company name key ignores case, accents, punctuation and legal form, and nothing else', () => {
  assert.equal(companyNameKey('Shera Energy Ltd'), companyNameKey('Shera Energy Limited'));
  assert.equal(companyNameKey('Côte d’Ivoire Énergies S.A.'), 'cote divoire energies');
  assert.notEqual(companyNameKey('Absa Group'), companyNameKey('Absa Bank Zambia'), 'A parent and a country company stay apart');
  assert.notEqual(companyNameKey('Stanbic Bank'), companyNameKey('Stanbic Bank Zambia'));
  assert.notEqual(companyNameKey('Scatec'), companyNameKey('Scatec Solar'), 'Words in the name are never dropped');
  assert.deepEqual(partyCompanyKey('African Development Bank Group'), { key: 'afdb', viaKnownName: true });
  assert.deepEqual(partyCompanyKey('AfDB'), { key: 'afdb', viaKnownName: false });
  assert.deepEqual(partyCompanyKey('U.S. International Development Finance Corporation'), { key: 'dfc', viaKnownName: true });
  assert.equal(notOneCompany('Kenyan SMEs'), 'Describes a group, not one company');
  assert.equal(notOneCompany('Global distributors collective'), null);
  assert.equal(companySlug('AXIAN Energy'), 'axian-energy'); assert.equal(companySlug('Johnson & Johnson'), 'johnson-and-johnson');
  assert.equal(companySlug('...'), 'company');
});

test('only certain matches link on their own; every new name is a proposal for a person', () => {
  const deals = [
    { id: D1, parties: ['African Development Bank Group', 'Kenyan SMEs'] },
    { id: D2, parties: ['AXIAN Energy', 'EAAIF'] },
    { id: D3, parties: ['EAAIF', 'DEG', 'Shera Energy Ltd', 'Shera Energy Limited'] },
    { id: 'aaaaaaaa-1111-4222-8333-444455556666', parties: ['African Development Bank', 'Chimpili'] },
    { id: 'bbbbbbbb-1111-4222-8333-444455556666', parties: null },
  ];
  const known = [{ key: 'deg', companyId: 'c-deg', slug: 'deg', status: 'PUBLISHED' }, { key: 'chimpili', companyId: 'c-chim', slug: 'chimpili', status: 'NOT_A_COMPANY' }];
  const { links, proposed, skipped } = planCompanyLinks(deals, known);
  assert.deepEqual(proposed.map(p => [p.name, p.slug, p.dealIds.length]), [
    ['African Development Bank', 'african-development-bank', 2], ['AXIAN Energy', 'axian-energy', 1], ['EAAIF', 'eaaif', 2], ['Shera Energy Ltd', 'shera-energy', 1]]);
  assert.deepEqual(proposed.find(p => p.key === 'afdb').writtenAs, ['African Development Bank Group', 'African Development Bank']);
  const deg = links.find(l => l.key === 'deg');
  assert.deepEqual([deg.companyId, deg.matchedBy], ['c-deg', 'SAME_NAME'], 'A known company links by its exact key');
  assert.equal(links.find(l => l.party === 'African Development Bank Group').matchedBy, 'KNOWN_NAME');
  assert.equal(links.filter(l => l.dealId === D3 && l.key === 'shera energy').length, 1, 'Two spellings on one deal link once');
  assert.deepEqual(skipped.map(s => [s.party, s.reason]), [['Kenyan SMEs', 'Describes a group, not one company'], ['Chimpili', 'Marked as not a company']]);
  const taken = planCompanyLinks([{ id: D1, parties: ['Deg Holdings Ltd'] }], [{ key: 'other', companyId: 'x', slug: 'deg-holdings', status: 'PUBLISHED' }]);
  assert.equal(taken.proposed[0].slug, 'deg-holdings-2', 'Slugs never collide');
});

const company = { id: 'c1', slug: 'eaaif', name: 'EAAIF <b>', claimed: false,
  deals: [{ id: D2, headline: 'AXIAN Energy lands $50M EAAIF loan', deal_type: 'FINANCING', amount_text: '$50M', countries: ['Africa'], technologies: [], publisher: 'Dealroom', published_at: '2026-12-17T08:00:00Z' }],
  partners: [{ slug: 'axian-energy', name: 'AXIAN Energy' }, { slug: '../admin', name: 'bad' }] };

test('a company page shows only its published deals and partners, escaped, and stays out of search until it has two deals', () => {
  const html = renderCompanyPage(company);
  assert.match(html, /<link rel="canonical" href="https:\/\/enerlectra.com\/market\/company\/eaaif">/);
  assert.match(html, /<meta name="robots" content="noindex, follow">/, 'One deal: reachable, not indexed');
  assert.doesNotMatch(html, /EAAIF <b>/); assert.match(html, /EAAIF &lt;b&gt; appears in one deal on Enerlectra Market/);
  assert.match(html, /href="\/market\/deal\/98dcf5ef-1111-4222-8333-444455556666">AXIAN Energy lands \$50M EAAIF loan<\/a>/);
  assert.match(html, /Financing · \$50M · 17 Dec 2026 · reported by Dealroom/);
  assert.match(html, /<a href="\/market\/company\/axian-energy">AXIAN Energy<\/a>/); assert.doesNotMatch(html, /admin/);
  assert.match(html, /not written or checked by EAAIF/);
  const two = renderCompanyPage({ ...company, deals: [...company.deals, { ...company.deals[0], id: D3, headline: 'Second' }] });
  assert.doesNotMatch(two, /noindex/); assert.match(two, /appears in 2 deals/);
  assert.equal(profileIndexable({ deals: [1], claimed: true }), true);
});

test('a deal page links its parties to published company pages and leaves the rest as written', () => {
  const html = renderDealPage({ id: D2, headline: 'AXIAN Energy lands $50M EAAIF loan', deal_type: 'FINANCING', parties: ['AXIAN Energy', 'EAAIF <x>'],
    companies: [{ party: 'AXIAN Energy', slug: 'axian-energy', name: 'AXIAN Energy' }, { party: 'EAAIF <x>', slug: 'Bad Slug', name: 'x' }] });
  assert.match(html, /<dt>Who<\/dt><dd><a href="\/market\/company\/axian-energy">AXIAN Energy<\/a>, EAAIF &lt;x&gt;<\/dd>/);
  assert.match(renderDealPage({ id: D2, headline: 'h', parties: ['Mulilo'] }), /<dt>Who<\/dt><dd>Mulilo<\/dd>/, 'Before migration 261 nothing changes');
});

test('the company route serves published companies only, and a bad slug never reaches the database', async () => {
  const calls = [];
  const db = { rpc: async (name, args) => { calls.push([name, args]);
    if (args.p_slug === 'eaaif') return { data: [company], error: null };
    if (args.p_slug === 'down') return { data: null, error: { message: 'down' } };
    return { data: [], error: null }; } };
  const app = express(); app.use('/api/public/market/companies', createPublicMarketCompanyRouter(db));
  const server = app.listen(0); const base = 'http://127.0.0.1:' + server.address().port + '/api/public/market/companies/';
  try {
    const ok = await fetch(base + 'eaaif/page');
    assert.equal(ok.status, 200); assert.match(ok.headers.get('content-type'), /text\/html/); assert.match(ok.headers.get('cache-control'), /s-maxage/);
    assert.match(await ok.text(), /Deals on Market/);
    const missing = await fetch(base + 'nobody/page'); assert.equal(missing.status, 404); assert.match(await missing.text(), /noindex/);
    assert.equal((await fetch(base + 'down/page')).status, 503);
    const before = calls.length;
    assert.equal((await fetch(base + 'Bad_Slug/page')).status, 404); assert.equal(calls.length, before);
    assert.deepEqual(calls[0], ['market_company', { p_slug: 'eaaif' }]);
  } finally { server.close(); }
});

test('company pages are rewritten on the website, and the new tables are private', async () => {
  const config = JSON.parse(await readFile(new URL('../website/vercel.json', import.meta.url), 'utf8'));
  assert.ok(config.rewrites.some(r => r.source === '/market/company/:slug' && r.destination === 'https://enerlectra.onrender.com/api/public/market/companies/:slug/page'));
  assert.equal(config.rewrites[0].source, '/market/deal/:id');
  const sql = await readFile(new URL('../supabase/v2/migrations/261_market_companies.sql', import.meta.url), 'utf8');
  assert.match(sql, /revoke all on public\.market_companies, public\.market_company_names, public\.market_deal_companies from public, anon, authenticated/);
  for (const table of ['market_companies', 'market_company_names', 'market_deal_companies']) assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`));
  assert.match(sql, /status = 'PUBLISHED'[\s\S]*i\.status = 'PUBLISHED'/, 'Only published companies and deals are read');
  assert.doesNotMatch(sql, /\b(update|delete from|insert into) public\.market_items/i, 'The migration changes no deal');
});

test('company links on Market pages look like links, and deal details sit on their own line', async () => {
  const css = await readFile(new URL('../website/market/market.css', import.meta.url), 'utf8');
  const rule = css.match(/\.market-brief-facts dd a,\.market-company-deal a,\.market-company-partners a\{([^}]*)\}/);
  assert.ok(rule, 'Who links, deal links and Worked with links share one link style');
  assert.match(rule[1], /text-decoration:underline/); assert.match(rule[1], /color:#244d35/);
  assert.match(css, /\.market-company-partners a:focus-visible\{outline:2px solid/);
  assert.match(css, /\.market-company-deal span\{display:block/);
});
