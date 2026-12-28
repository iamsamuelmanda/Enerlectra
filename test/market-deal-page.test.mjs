import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { readFile } from 'node:fs/promises';
import { createPublicMarketRouter } from '../server/src/routes/publicMarket.ts';
import { renderDealPage, outboundLink } from '../server/src/routes/marketDealPage.ts';
import { briefPath, filtersFrom, filtersQuery, latestStory } from '../website/market/market.js';
import { backHref, shareDeal } from '../website/market/market-deal.js';

const ID = '0c6da793-1111-4222-8333-444455556666', MERGED = '856b4295-1111-4222-8333-444455556666';
const row = { id: ID, headline: 'AfDB approves $400m loan for Nigeria <power> reforms', summary: 'The African Development Bank approved a $400 million loan.',
  why_it_matters: 'More grid investment could follow.', deal_type: 'FINANCING', amount_text: '$400 million', countries: ['Nigeria'], technologies: [],
  parties: ['African Development Bank'], source_url: 'https://www.esi-africa.com/finance/afdb-nigeria-loan/', publisher: 'ESI Africa', shared_by: null,
  source_kind: 'FEED', published_at: '2026-12-16T09:00:00Z', tender_deadline: null };

test('each deal has its own brief page, with the source linked and nothing invented', async () => {
  const calls = [];
  const db = { rpc: async (name, args) => { calls.push([name, args]);
    if (args.p_id === ID || args.p_id === MERGED) return { data: [row], error: null };
    if (args.p_id === 'ffffffff-1111-4222-8333-444455556666') return { data: null, error: { message: 'down' } };
    return { data: [], error: null }; } };
  const app = express(); app.use('/api/public/market', createPublicMarketRouter(db));
  const server = app.listen(0); const base = 'http://127.0.0.1:' + server.address().port + '/api/public/market/deals/';
  try {
    const ok = await fetch(base + ID + '/page');
    assert.equal(ok.status, 200); assert.match(ok.headers.get('content-type'), /text\/html/); assert.match(ok.headers.get('cache-control'), /s-maxage/);
    const html = await ok.text();
    assert.match(html, /<link rel="canonical" href="https:\/\/enerlectra.com\/market\/deal\/0c6da793-1111-4222-8333-444455556666">/);
    assert.match(html, /<meta property="og:title" content="AfDB approves \$400m loan for Nigeria &lt;power&gt; reforms \| Enerlectra Market">/);
    assert.doesNotMatch(html, /<power>/, 'Card text is escaped');
    assert.match(html, /<script defer src="\/_vercel\/insights\/script.js"><\/script>/, 'Visits to a deal page are counted like the Market page');
    assert.match(html, /href="https:\/\/www.esi-africa.com\/finance\/afdb-nigeria-loan\/" rel="noopener noreferrer nofollow" target="_blank">Read the original source</);
    assert.match(html, /What happened[\s\S]*What the source confirms[\s\S]*<dt>Amount<\/dt><dd>\$400 million<\/dd>/);
    assert.match(html, /not a claim from the source/, 'Why it matters is labelled as Ellie’s reading');
    assert.match(html, /data-share-url="https:\/\/enerlectra.com\/market\/deal\//);
    assert.doesNotMatch(html, /news\.google\.com/);
    const merged = await fetch(base + MERGED + '/page', { redirect: 'manual' });
    assert.deepEqual([merged.status, merged.headers.get('location')], [301, '/market/deal/' + ID], 'A merged card sends people to the card that stayed');
    const missing = await fetch(base + 'aaaaaaaa-1111-4222-8333-444455556666/page');
    assert.equal(missing.status, 404); assert.match(await missing.text(), /noindex/);
    const before = calls.length;
    assert.equal((await fetch(base + 'not-an-id/page')).status, 404); assert.equal(calls.length, before, 'A bad id never reaches the database');
    assert.equal((await fetch(base + 'ffffffff-1111-4222-8333-444455556666/page')).status, 503);
    assert.deepEqual(calls[0], ['market_deal', { p_id: ID }]);
  } finally { server.close(); }
  assert.doesNotMatch(renderDealPage({ ...row, source_url: 'javascript:alert(1)', why_it_matters: null }), /javascript:|Why it matters/);
  assert.equal(outboundLink('https://x.example.com/a'), 'https://x.example.com/a'); assert.equal(outboundLink('data:text/html,x'), null);
  const config = JSON.parse(await readFile(new URL('../website/vercel.json', import.meta.url), 'utf8'));
  assert.equal(config.rewrites[0].source, '/market/deal/:id', 'The brief page rewrite comes before the catch-all rules');
  assert.equal(config.rewrites[0].destination, 'https://enerlectra.onrender.com/api/public/market/deals/:id/page');
});

test('the feed keeps filters in the address, says when the latest story was, and returns readers to where they were', async () => {
  assert.equal(briefPath(ID.toUpperCase()), '/market/deal/' + ID); assert.equal(briefPath('../../admin'), null);
  assert.deepEqual(filtersFrom('?type=tender&country=Zambia'), { type: 'TENDER', country: 'Zambia' });
  assert.deepEqual(filtersFrom('?type=gossip&country=%3Cscript%3E'), { type: '', country: '' });
  assert.equal(filtersQuery({ type: 'TENDER', country: 'South Africa' }), '?type=tender&country=South+Africa');
  assert.equal(filtersQuery({ type: '', country: '' }), '');
  const now = Date.parse('2026-12-18T12:00:00Z');
  assert.equal(latestStory([{ publishedAt: '2026-12-18T09:00:00Z' }, { publishedAt: '2026-12-18T11:00:00Z' }], now), 'Live · latest deal 1 hour ago');
  assert.equal(latestStory([], now), 'No deals published yet');
  // Audit 28 Dec 2026: three days without a new deal is not "live", and an old date never reads as live.
  assert.equal(latestStory([{ publishedAt: '2026-12-15T12:00:00Z' }], now), 'Latest deal 3 days ago');
  assert.equal(latestStory([{ publishedAt: '2026-12-01T12:00:00Z' }], now), 'Latest deal on 1 Dec 2026');
  assert.equal(backHref(JSON.stringify({ url: '/market/?type=tender&country=Zambia' })), '/market/?type=tender&country=Zambia');
  for (const saved of [JSON.stringify({ url: 'https://evil.example.com/' }), JSON.stringify({ url: '//evil.example.com/market/' }), '{bad', null])
    assert.equal(backHref(saved), '/market/');
  const button = { dataset: { shareUrl: 'https://enerlectra.com/market/deal/' + ID, shareTitle: 'AfDB' } }, status = { textContent: '' };
  let copied = null;
  assert.equal(await shareDeal(button, status, { clipboard: { writeText: async t => { copied = t; } } }), 'copied');
  assert.equal(copied, button.dataset.shareUrl); assert.equal(status.textContent, 'Link copied.');
  let shared = null;
  assert.equal(await shareDeal(button, status, { share: async d => { shared = d; } }), 'shared');
  assert.deepEqual(shared, { title: 'AfDB', url: button.dataset.shareUrl });
});

test('search engines get a sitemap of every published brief page', async () => {
  const calls = [];
  const page1 = Array.from({ length: 100 }, (_, i) => ({ id: ID.slice(0, -2) + String(i).padStart(2, '0'), published_at: new Date(Date.UTC(2026, 11, 18, 0, 0, 0) - i * 3600_000).toISOString() }));
  const db = { rpc: async (name, args) => {
    if (name === 'market_company_sitemap') return { data: [{ slug: 'african-development-bank', last_deal_at: '2026-12-16T09:00:00Z' }, { slug: '../admin', last_deal_at: null }], error: null };
    calls.push([name, args]);
    return args.p_before ? { data: [{ id: MERGED, published_at: '2026-12-01T08:00:00Z' }, { id: '../bad', published_at: null }], error: null } : { data: page1, error: null }; } };
  const app = express(); app.use('/api/public/market', createPublicMarketRouter(db));
  const server = app.listen(0); const base = 'http://127.0.0.1:' + server.address().port + '/api/public/market/deals/';
  try {
    const res = await fetch(base + 'sitemap.xml');
    assert.equal(res.status, 200); assert.match(res.headers.get('content-type'), /application\/xml/);
    const xml = await res.text();
    assert.match(xml, /<loc>https:\/\/enerlectra.com\/market\/<\/loc>/);
    assert.match(xml, new RegExp('<loc>https://enerlectra.com/market/deal/' + MERGED + '</loc><lastmod>2026-12-01</lastmod>'));
    assert.equal((xml.match(/\/market\/deal\//g) ?? []).length, 101, 'Every page of the feed is listed, and a bad id is left out');
    assert.doesNotMatch(xml, /bad/);
    assert.match(xml, /<loc>https:\/\/enerlectra.com\/market\/company\/african-development-bank<\/loc><lastmod>2026-12-16<\/lastmod>/);
    assert.doesNotMatch(xml, /admin/, 'A bad company slug is left out');
    assert.equal(calls.length, 2); assert.equal(calls[1][1].p_before, page1[99].published_at);
    const down = express(); down.use('/m', createPublicMarketRouter({ rpc: async () => ({ data: null, error: { message: 'down' } }) }));
    const s2 = down.listen(0);
    try { assert.equal((await fetch('http://127.0.0.1:' + s2.address().port + '/m/deals/sitemap.xml')).status, 503); } finally { s2.close(); }
    const noCompanies = express(); noCompanies.use('/m', createPublicMarketRouter({ rpc: async (name) => name === 'market_company_sitemap'
      ? { data: null, error: { message: 'missing function' } } : { data: [{ id: ID, published_at: '2026-12-02T08:00:00Z' }], error: null } }));
    const s3 = noCompanies.listen(0);
    try {
      const partial = await fetch('http://127.0.0.1:' + s3.address().port + '/m/deals/sitemap.xml');
      assert.equal(partial.status, 200, 'Without company pages the deals are still listed');
      const text = await partial.text();
      assert.match(text, new RegExp('/market/deal/' + ID)); assert.doesNotMatch(text, /\/market\/company\//);
    } finally { s3.close(); }
  } finally { server.close(); }
  const config = JSON.parse(await readFile(new URL('../website/vercel.json', import.meta.url), 'utf8'));
  assert.ok(config.rewrites.some(r => r.source === '/market/sitemap.xml' && r.destination === 'https://enerlectra.onrender.com/api/public/market/deals/sitemap.xml'));
  assert.match(await readFile(new URL('../website/robots.txt', import.meta.url), 'utf8'), /Sitemap: https:\/\/enerlectra.com\/market\/sitemap.xml/);
  const sql = await readFile(new URL('../supabase/v2/migrations/262_market_company_sitemap.sql', import.meta.url), 'utf8');
  assert.match(sql, /c\.status = 'PUBLISHED'/); assert.match(sql, /i\.status = 'PUBLISHED'/);
  assert.match(sql, /having count\(i\.id\) >= 2 or c\.claimed_organization_id is not null/, 'Same rule as the company page: two deals, or claimed');
});
