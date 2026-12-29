import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { parseFeed, looksLikeDeal, readDeal, linkedInPostUrl, submitDealForReview, submittedSourceUrl, verifySubmissions, pageMatchesClaim, reviewMarketItems,
  collectMarketSources, plainText, usdFromText, keepSourceAbbreviations, sameDeal, resolvePublishedLinks }
  from '../server/src/services/marketDealFeed.ts';
import { createPublicMarketRouter } from '../server/src/routes/publicMarket.ts';

const rss = `<?xml version="1.0"?><rss><channel><title>News</title>
<item><title>Zambian solar firm raises $12 million to expand mini-grids - ESI Africa</title>
<link>https://news.example.com/a?id=1</link><pubDate>Tue, 15 Dec 2026 08:00:00 GMT</pubDate>
<description><![CDATA[<a href="x">Zambian solar firm raises $12 million</a>&nbsp;<font>ESI Africa</font>]]></description><source url="https://esi">ESI Africa</source></item>
<item><title>Opinion: the future of energy</title><link>javascript:alert(1)</link></item>
<item><title>Kenya signs 40 MW solar PPA &amp; storage deal</title><link>https://news.example.com/b</link><description>The agreement covers 40 MW.</description></item>
</channel></rss>`;
const atom = `<feed><entry><title type="html">AfDB approves &#36;30m loan for off-grid solar</title><link rel="alternate" href="https://atom.example.com/c"/>
<updated>2026-12-14T10:00:00Z</updated><summary>The bank approved a $30m loan.</summary></entry></feed>`;

test('reads RSS and Atom news feeds, strips markup and refuses unsafe links', () => {
  const stories = parseFeed(rss);
  assert.equal(stories.length, 2);
  assert.equal(stories[0].title, 'Zambian solar firm raises $12 million to expand mini-grids');
  assert.equal(stories[0].publisher, 'ESI Africa');
  assert.equal(stories[0].publishedAt, '2026-12-15T08:00:00.000Z');
  assert.equal(stories[1].title, 'Kenya signs 40 MW solar PPA & storage deal');
  const [entry] = parseFeed(atom);
  assert.equal(entry.title, 'AfDB approves $30m loan for off-grid solar');
  assert.equal(entry.url, 'https://atom.example.com/c');
  assert.equal(plainText('<p>A&amp;B&#8217;s</p>'), 'A&B’s');
});

test('only energy deal headlines reach Ellie', () => {
  assert.equal(looksLikeDeal({ title: 'Zambian solar firm raises $12 million', excerpt: '' }), true);
  assert.equal(looksLikeDeal({ title: 'ZESCO signs power purchase agreement for 100 MW', excerpt: '' }), true);
  assert.equal(looksLikeDeal({ title: 'Football club signs striker', excerpt: '' }), false);
  assert.equal(looksLikeDeal({ title: 'Why solar matters', excerpt: 'An essay on sunshine.' }), false);
});

test('a deal record keeps only what the story states', () => {
  const story = { title: 'Zambian solar firm raises $12 million to expand mini-grids', excerpt: 'SunCo raised $12 million from Norfund.' };
  const deal = readDeal(JSON.stringify({ publish: true, dealType: 'financing', headline: 'SunCo raises $12m for Zambian mini-grids',
    summary: 'SunCo raised $12 million from Norfund.', whyItMatters: 'More mini-grid capital in Zambia.', amountText: '$12 million', amountUsd: 12000000,
    countries: ['Zambia', 'Zambia'], technologies: ['Mini-grid'], parties: ['SunCo', 'Norfund'], relevance: 92,
    evidence: 'Zambian solar firm raises $12 million to expand mini-grids', locations: ['Zambia'], primarilyEnergy: true }), story);
  assert.equal(deal.publish, true); assert.equal(deal.dealType, 'FINANCING'); assert.equal(deal.amountText, '$12 million');
  assert.equal(deal.amountUsd, 12000000); assert.deepEqual(deal.countries, ['Zambia']); assert.deepEqual(deal.technologies, ['mini-grid']);
  const invented = readDeal('Sure! {"publish":true,"dealType":"FINANCING","headline":"x","summary":"y","amountText":"$90 million","amountUsd":90000000,"relevance":80}', story);
  assert.equal(invented.amountText, null, 'An amount not in the story is dropped');
  assert.equal(invented.amountUsd, null);
  assert.equal(readDeal('{"publish":true,"dealType":"FINANCING","summary":"y","relevance":30}', story).publish, false, 'Low relevance is not published');
  assert.equal(readDeal('{"publish":true,"dealType":"GOSSIP","summary":"y","relevance":90}', story).publish, false);
  assert.equal(readDeal('not json', story), null);
});

test('only LinkedIn post links can be shared', () => {
  assert.equal(linkedInPostUrl('https://www.linkedin.com/posts/sunco_solar-financing-activity-7400000000000000000-abcd/?utm_source=share'),
    'https://www.linkedin.com/posts/sunco_solar-financing-activity-7400000000000000000-abcd');
  assert.equal(linkedInPostUrl('https://linkedin.com/feed/update/urn:li:activity:7400000000000000000/'), 'https://www.linkedin.com/feed/update/urn:li:activity:7400000000000000000');
  for (const bad of ['https://www.linkedin.com/in/someone', 'https://evil.com/posts/x', 'http://www.linkedin.com.evil.com/posts/abc', 'javascript:alert(1)', 42])
    assert.equal(linkedInPostUrl(bad), null);
});

function memoryDb(rows = []) {
  const db = { rows, sources: [{ id: 'esi-africa', feed_url: 'https://feed.example.com/rss', etag: null, last_modified: null, enabled: true, kind: 'FEED' }], rpcs: [] };
  const table = name => {
    let filters = [], op = 'select', payload = null, countMode = false;
    const chain = {
      select(_c, opts) { if (opts?.count) countMode = true; return chain; },
      eq(k, v) { filters.push(r => r[k] === v); return chain; }, lt(k, v) { filters.push(r => r[k] < v); return chain; },
      gte(k, v) { filters.push(r => (r[k] ?? '') >= v); return chain; }, in(k, v) { filters.push(r => v.includes(r[k])); return chain; },
      is(k, v) { filters.push(r => (r[k] ?? null) === v); return chain; },
      like(k, v) { const re = new RegExp('^' + v.split('%').map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$'); filters.push(r => re.test(r[k] ?? '')); return chain; },
      order() { return chain; }, limit() { return chain; },
      update(p) { op = 'update'; payload = p; return chain; },
      upsert(p) { op = 'upsert'; payload = Array.isArray(p) ? p : [p]; return chain; },
      then(resolve) {
        const list = name === 'market_sources' ? db.sources : db.rows;
        if (op === 'upsert') { const added = payload.filter(p => !list.some(r => r.url_hash === p.url_hash)).map(p => ({ id: 'id' + list.length + Math.random(), attempts: 0, ...p }));
          list.push(...added); return resolve({ data: added.map(a => ({ id: a.id })), error: null }); }
        const hits = list.filter(r => filters.every(f => f(r)));
        if (op === 'update') { hits.forEach(r => Object.assign(r, payload)); return resolve({ data: null, error: null }); }
        return resolve(countMode ? { count: hits.length, data: null, error: null } : { data: hits, error: null });
      },
    };
    return chain;
  };
  db.from = table; db.rpc = async (name, args) => { db.rpcs.push([name, args]); return { data: name === 'market_prune' ? 0 : [], error: null }; };
  return db;
}

test('collecting keeps each story once and screens out non-deals', async () => {
  const db = memoryDb();
  const fetcher = async () => new Response(rss, { status: 200, headers: { etag: '"v1"' } });
  const first = await collectMarketSources(db, { fetcher });
  assert.deepEqual(first, [{ source: 'esi-africa', status: 'OK', added: 2 }]);
  assert.deepEqual(db.rows.map(r => r.status), ['NEW', 'NEW']);
  assert.equal(db.sources[0].etag, '"v1"');
  const again = await collectMarketSources(db, { fetcher });
  assert.equal(again[0].added, 0, 'Nothing is stored twice');
  assert.ok(db.rpcs.some(([name]) => name === 'market_prune'), 'Old skipped stories are cleaned up');
  const down = await collectMarketSources(db, { fetcher: async () => { throw new Error('offline'); } });
  assert.equal(down[0].status, 'UNREACHABLE');
});

test('Ellie publishes deals, skips the rest, and stops at the daily limit', async () => {
  const db = memoryDb([
    { id: 'a', status: 'NEW', attempts: 0, source_title: 'SunCo raises $12 million', source_excerpt: 'SunCo raised $12 million for mini-grids in Zambia.', publisher: 'ESI', published_at: '2026-12-15' },
    { id: 'b', status: 'NEW', attempts: 0, source_title: 'Solar conference opens', source_excerpt: '', publisher: 'ESI', published_at: '2026-12-15' },
    { id: 'c', status: 'NEW', attempts: 2, source_title: 'Broken', source_excerpt: '', publisher: 'ESI', published_at: '2026-12-15' }]);
  const answers = { 'SunCo raises $12 million': '{"publish":true,"dealType":"FINANCING","headline":"SunCo raises $12m","summary":"SunCo raised $12 million.","whyItMatters":"Capital.","amountText":"$12 million","relevance":90,"countries":["Zambia"],"locations":["Zambia"],"evidence":"SunCo raised $12 million for mini-grids in Zambia"}',
    'Solar conference opens': '{"publish":false,"skipReason":"An event, not a deal","relevance":10}', Broken: 'nonsense' };
  const adapter = { provider: 'test', complete: async ({ messages }) => ({ content: answers[JSON.parse(messages[1].content).title], model: 'm', provider: 'test' }) };
  const readSource = async () => ({ url: 'https://esi.example.com/story', title: '', text: '' });
  const result = await reviewMarketItems(db, { adapter, env: {}, readSource });
  assert.deepEqual([result.reviewed, result.published], [3, 1]);
  assert.equal(db.rows[0].original_url, 'https://esi.example.com/story', 'The card keeps the original source');
  assert.equal(db.rows[0].status, 'PUBLISHED'); assert.equal(db.rows[0].amount_text, '$12 million');
  assert.equal(db.rows[1].status, 'SKIPPED'); assert.equal(db.rows[1].skip_reason, 'An event, not a deal');
  assert.equal(db.rows[2].status, 'FAILED', 'After three failed readings a story is dropped');
  const capped = await reviewMarketItems(memoryDb([{ id: 'x', status: 'NEW', attempts: 0, reviewed_at: new Date().toISOString(), source_title: 't' }]), { adapter, env: { MARKET_DEAL_DAILY_LIMIT: '1' }, readSource });
  assert.equal(capped.reason, 'DAILY_LIMIT');
  assert.equal((await reviewMarketItems(memoryDb(), { env: {} })).reason, 'NO_MODEL_CREDENTIALS');
});

test('a submitted deal waits for its source page, and the pasted text never goes live', async () => {
  const db = memoryDb();
  const post = { url: 'https://www.linkedin.com/posts/sunco_activity-7400000000000000000-abcd', text: 'We are proud to announce a $5 million facility from Zambezi Bank to finance solar home systems in Zambia.', sharedBy: 'SunCo' };
  assert.deepEqual(await submitDealForReview(db, post), { received: true, duplicate: false });
  assert.equal(db.rows[0].status, 'SUBMITTED'); assert.equal(db.rows[0].source_id, 'submitted'); assert.equal(db.rows[0].shared_by, 'SunCo');
  assert.deepEqual(await submitDealForReview(db, post), { received: true, duplicate: true });
  for (const url of ['http://example.com/x', 'https://news.google.com/rss/articles/abc', 'https://www.linkedin.com/in/someone', 'javascript:alert(1)', 'https://localhost/x'])
    await assert.rejects(submitDealForReview(db, { ...post, url }), /LINK_INVALID/, url);
  await assert.rejects(submitDealForReview(db, { ...post, text: 'Short' }), /TEXT_TOO_SHORT/);
  await assert.rejects(submitDealForReview(db, { ...post, sharedBy: '' }), /COMPANY_REQUIRED/);
  assert.equal(submittedSourceUrl('https://www.zesco.co.zm/tenders/notice-12#top'), 'https://www.zesco.co.zm/tenders/notice-12', 'Official notices are accepted');
  // An official announcement that shows the deal goes to Ellie, with the page as her source.
  await submitDealForReview(db, { url: 'https://rea.org.zm/news/mini-grid-tender', sharedBy: 'REA', text: 'REA invites bids for 12 solar mini-grids in Luapula Province. Bids close on 30 January 2027.' });
  await submitDealForReview(db, { url: 'https://example.org/made-up', sharedBy: 'Someone', text: 'Enerlectra signs a $900 million deal with every utility in Africa, starting today.' });
  const pages = {
    'https://www.linkedin.com/posts/sunco_activity-7400000000000000000-abcd': null,
    'https://rea.org.zm/news/mini-grid-tender': { url: 'https://rea.org.zm/news/mini-grid-tender', title: 'Invitation to bid: solar mini-grids', description: '',
      text: 'The Rural Electrification Authority (REA) invites sealed bids for the design and construction of 12 solar mini-grids in Luapula Province. Bids close on 30 January 2027 at 10:00.' },
    'https://example.org/made-up': { url: 'https://example.org/made-up', title: 'Our blog', description: '', text: 'We like solar. This page says nothing about any agreement or any amount of money at all.' },
  };
  const result = await verifySubmissions(db, { readPage: async url => pages[url] });
  assert.deepEqual(result, { accepted: 1, held: 2 });
  const [linkedIn, rea, madeUp] = db.rows;
  assert.equal(rea.status, 'NEW'); assert.equal(rea.publisher, 'rea.org.zm'); assert.match(rea.source_text, /Bids close on 30 January 2027/);
  assert.equal(linkedIn.status, 'HELD'); assert.equal(linkedIn.skip_reason, 'The source page could not be read');
  assert.equal(madeUp.status, 'HELD'); assert.equal(madeUp.skip_reason, 'The source page does not show this deal');
  assert.equal(pageMatchesClaim('SunCo raised $12 million from Norfund for Zambian mini-grids', 'Norfund invests $15 million in SunCo Zambian mini-grids'), false,
    'Every figure in the claim must be on the page');
});

test('public routes: published deals with filters, and post sharing', async () => {
  const calls = [];
  const db = memoryDb();
  db.rpc = async (name, args) => { calls.push([name, args]); return { data: [{ id: 'd1', headline: 'SunCo raises $12m', summary: 's', why_it_matters: 'w', deal_type: 'FINANCING',
    amount_text: '$12 million', amount_usd: '12000000.00', countries: ['Zambia'], technologies: ['solar'], parties: [], source_url: 'https://news.example.com/a',
    publisher: 'ESI Africa', shared_by: null, source_kind: 'FEED', published_at: '2026-12-15T08:00:00Z', tender_deadline: null }], error: null }; };
  const app = express(); app.use(express.json()); app.use('/api/public/market', createPublicMarketRouter(db));
  const server = app.listen(0); const base = 'http://127.0.0.1:' + server.address().port + '/api/public/market';
  try {
    const ok = await fetch(base + '/deals?type=financing&country=Zambia&limit=1');
    assert.equal(ok.status, 200); assert.match(ok.headers.get('cache-control'), /s-maxage/);
    const body = await ok.json();
    assert.equal(body.deals[0].amountUsd, 12000000); assert.equal(body.deals[0].fromLinkedIn, false); assert.equal(body.deals[0].tenderDeadline, null); assert.equal(body.next, '2026-12-15T08:00:00Z');
    assert.deepEqual(calls[0], ['market_deal_feed', { p_limit: 1, p_before: null, p_type: 'FINANCING', p_country: 'Zambia', p_technology: null }]);
    for (const q of ['type=gossip', 'limit=500', 'country=%3Cscript%3E', 'before=yesterday']) assert.equal((await fetch(base + '/deals?' + q)).status, 400);
    const shared = await fetch(base + '/posts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      url: 'https://www.linkedin.com/feed/update/urn:li:activity:7400000000000000001', company: 'SunCo', text: 'SunCo has signed a 10 MW solar power purchase agreement with a mine in Zambia.' }) });
    assert.equal(shared.status, 202);
    const bad = await fetch(base + '/posts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'http://x.com/a', company: 'A', text: 'x' }) });
    assert.deepEqual([bad.status, (await bad.json()).code], [400, 'MARKET_POST_LINK_INVALID']);
    const bot = await fetch(base + '/posts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ website: 'spam' }) });
    assert.equal(bot.status, 202); assert.equal(db.rows.length, 1, 'The hidden field quietly drops bots');
  } finally { server.close(); }
});

test('the Market website shows only live deals, nothing hand-written', async () => {
  const { readFile, access } = await import('node:fs/promises');
  const page = await readFile(new URL('../website/market/index.html', import.meta.url), 'utf8');
  assert.match(page, /id="market-feed"/); assert.match(page, /id="market-share-form"/);
  assert.doesNotMatch(page, /market-brief|Background briefs|Evelyn Hone|ZamStats|REA’s/);
  for (const gone of ['activity/index.html', 'analysis/from-megawatts-to-supply/index.html', 'editorial.css'])
    await assert.rejects(access(new URL('../website/market/' + gone, import.meta.url)));
  const config = JSON.parse(await readFile(new URL('../website/vercel.json', import.meta.url), 'utf8'));
  assert.ok(config.rewrites.some(r => r.source === '/api/market/:path*' && r.destination === 'https://enerlectra.onrender.com/api/public/market/:path*'));
  // Vercel serves website/index.html before it reads rewrites, so the Market address needs a redirect.
  assert.ok(config.redirects.some(r => r.source === '/' && r.has?.[0]?.value === 'market.enerlectra.com' && r.destination === '/market/' && r.permanent === false));
  assert.equal(config.rewrites.some(r => r.source === '/'), false);
  const csp = config.headers.flatMap(h => h.headers).find(h => h.key === 'Content-Security-Policy').value;
  assert.doesNotMatch(csp, /workers\.dev/);
});

test('only African deals are published, and countries must be named in the story', () => {
  const indian = { title: 'ADB signs $200 million loan with AU Small Finance Bank for farm solar', excerpt: 'The loan will finance solar pumps for farmers in India.' };
  const tagged = readDeal(JSON.stringify({ publish: true, dealType: 'FINANCING', headline: 'ADB lends $200m', summary: 'A loan for farm solar.',
    amountText: '$200 million', countries: ['India', 'Zambia'], relevance: 80 }), indian);
  assert.deepEqual(tagged.countries, ['India'], 'Zambia is not in the story, so it is dropped');
  assert.equal(tagged.publish, false, 'A deal outside Africa is not published');
  const brazil = readDeal('{"publish":true,"dealType":"PRICE","headline":"Module prices rise","summary":"Prices rose.","countries":["Brazil"],"relevance":70}',
    { title: 'Solar module prices on the rise in Brazil', excerpt: '' });
  assert.equal(brazil.publish, false);
  const sa = readDeal('{"publish":true,"dealType":"PROJECT","headline":"Mulilo closes Rooikoppies","summary":"Financial close.","countries":["South Africa"],"locations":["South Africa"],"relevance":80,"evidence":"Mulilo reaches financial close on the 308 MWh Rooikoppies battery project in South Africa"}',
    { title: 'Mulilo reaches financial close on 308 MWh Rooikoppies battery project', excerpt: 'Mulilo reaches financial close on the 308 MWh Rooikoppies battery project in South Africa.' });
  assert.equal(sa.publish, true); assert.deepEqual(sa.countries, ['South Africa']);
  const regional = readDeal('{"publish":true,"dealType":"GRANT","headline":"AfDB and DFC co-finance","summary":"A framework.","countries":["Africa"],"locations":["Africa"],"relevance":70,"evidence":"AfDB and DFC sign a two-year framework to co-finance African projects"}',
    { title: 'AfDB and DFC sign a two-year framework to co-finance African projects', excerpt: '' });
  assert.equal(regional.publish, false, 'An Africa-wide framework with no energy asset or country in it is held for a person');
  assert.equal(regional.outcome, 'HOLD');
  assert.deepEqual(readDeal('{"publish":true,"dealType":"FINANCING","headline":"x","summary":"y","countries":["Kenya","Ghana"],"relevance":80}',
    { title: 'Kenyan and Ghanaian solar firms raise funds', excerpt: '' }).countries, ['Kenya', 'Ghana'], 'Adjective forms count');
  const drc = readDeal('{"publish":true,"dealType":"PROJECT","headline":"x","summary":"y","countries":["Democratic Republic of the Congo"],"locations":["Democratic Republic of the Congo"],"relevance":80,"evidence":"A solar mini-grid in the DRC was funded by the regional fund this week"}',
    { title: 'Solar mini-grid funded in the DRC', excerpt: 'A solar mini-grid in the DRC was funded by the regional fund this week.' });
  assert.deepEqual(drc.countries, ['Democratic Republic of the Congo']); assert.equal(drc.publish, true);
});

test('the same deal reported by two outlets is published once', async () => {
  const { sameDeal } = await import('../server/src/services/marketDealFeed.ts');
  const sunKing = { headline: 'Sun King lands $40M Stanbic facility', parties: ['Sun King', 'Stanbic Bank'], amountText: '$40M' };
  assert.equal(sameDeal(sunKing, { headline: 'Stanbic Bank And Sun King Launch US$40 Million Green Financing Facility', parties: ['Stanbic Bank', 'Sun King'], amount_text: 'US$40 Million' }), true,
    'The live duplicate: same parties, same amount in different wording');
  assert.equal(sameDeal(sunKing, { headline: 'Stanbic and Sun King launch $40M facility', parties: ['Stanbic Bank', 'Sun King'], amount_text: '$40M' }), true);
  const mulilo = { headline: 'Mulilo reaches financial close on 308 MWh Rooikoppies battery project', parties: ['Mulilo'], amountText: null };
  assert.equal(sameDeal(mulilo, { headline: 'Mulilo Achieves Financial Close for 77 MW Rooikoppies Battery Storage Project', parties: ['Mulilo'], amount_text: null }), true);
  assert.equal(sameDeal(sunKing, { headline: 'Sun King raises $100M securitisation in Kenya', parties: ['Sun King'], amount_text: '$100M' }), false,
    'Another deal by the same company stays');
  const db = memoryDb([{ id: 'old', status: 'PUBLISHED', collected_at: new Date().toISOString(), headline: 'Mulilo Achieves Financial Close for 77 MW Rooikoppies Battery Storage Project', parties: ['Mulilo'], amount_text: null },
    { id: 'new', status: 'NEW', attempts: 0, source_title: 'Mulilo reaches financial close on 308 MWh Rooikoppies battery project in South Africa', source_excerpt: '', published_at: '2026-12-16' }]);
  const adapter = { provider: 't', complete: async () => ({ content: '{"publish":true,"dealType":"PROJECT","headline":"Mulilo reaches financial close on 308 MWh Rooikoppies battery project","summary":"Financial close.","countries":["South Africa"],"locations":["South Africa"],"parties":["Mulilo"],"relevance":80,"evidence":"Mulilo reaches financial close on 308 MWh Rooikoppies battery project in South Africa"}', model: 'm', provider: 't' }) };
  const result = await reviewMarketItems(db, { adapter, env: {}, readSource: async () => ({ url: 'https://x.example.com/a', title: '', text: '' }) });
  assert.equal(result.published, 0);
  assert.equal(db.rows[1].duplicate_of, 'old');
  assert.equal(db.rows[1].status, 'HELD', 'The second report is kept as evidence beside the card, never pruned');
  assert.equal(db.rows[1].skip_reason, 'Same deal already published');
});

// --- QA report 18 Dec 2026 (Appendix B2): the live mistakes, as regressions. ---
const card = (fields) => JSON.stringify({ publish: true, headline: 'h', summary: 's', relevance: 80, countries: [], locations: fields.countries ?? [], ...fields });
const said = (story) => ({ evidence: story.text.split(/(?<=\.)\s/)[0] });

test('a loan or approved financing is never published as a grant', () => {
  const afdb = { title: 'AfDB approves $400 million loan to Nigeria for power sector reform', excerpt: '',
    text: 'The African Development Bank Group has approved a $400 million loan to Nigeria to support power sector reforms.' };
  const deal = readDeal(card({ dealType: 'GRANT', amountText: '$400 million', countries: ['Nigeria'], ...said(afdb) }), afdb);
  assert.equal(deal.dealType, 'FINANCING'); assert.equal(deal.publish, true); assert.equal(deal.amountUsd, 400_000_000);
  const egypt = { title: 'Egypt: AfDB approves financing for renewables', excerpt: '', text: 'The Bank approved up to US$100 million in financing for the programme in Egypt.' };
  assert.equal(readDeal(card({ dealType: 'GRANT', amountText: 'US$100 million', countries: ['Egypt'] }), egypt).dealType, 'FINANCING');
  const vague = { title: 'Kenyan SMEs to get Sh181m for clean energy', excerpt: '', text: 'Small businesses in Kenya will receive Sh181 million for clean energy equipment.' };
  const unclear = readDeal(card({ dealType: 'GRANT', amountText: 'Sh181 million', countries: ['Kenya'] }), vague);
  assert.equal(unclear.publish, false, 'When the source does not say what kind of money it is, nothing is guessed');
  assert.equal(unclear.skipReason, 'The source does not establish the deal type');
  const grant = { title: 'USADF grant for Zambian solar cooperative', excerpt: '', text: 'USADF awarded a $250,000 grant to a solar cooperative in Zambia.' };
  assert.equal(readDeal(card({ dealType: 'GRANT', amountText: '$250,000', countries: ['Zambia'], ...said(grant) }), grant).dealType, 'GRANT', 'A real grant stays a grant');
});

test('tenders are published only as open calls with a stated deadline', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  const shortlist = { title: 'Zambia shortlists bidders for $419.7m solar programme', excerpt: '', text: 'The Ministry of Energy shortlisted seven bidders for the programme in Zambia.' };
  const coverage = readDeal(card({ dealType: 'TENDER', countries: ['Zambia'] }), shortlist, { now });
  assert.equal(coverage.publish, false); assert.equal(coverage.skipReason, 'Tender coverage without an open deadline');
  const open = { title: 'REA invites bids for solar mini-grids', excerpt: '', text: 'The Rural Electrification Authority invites bids for 12 solar mini-grids in Zambia. Bids close on 30 January 2027 at 10:00.' };
  const call = readDeal(card({ dealType: 'TENDER', tenderDeadline: '30 January 2027', countries: ['Zambia'], ...said(open) }), open, { now });
  assert.equal(call.publish, true); assert.equal(call.tenderDeadline, '30 January 2027');
  const invented = readDeal(card({ dealType: 'TENDER', tenderDeadline: '15 March 2027', countries: ['Zambia'], ...said(open) }), open, { now });
  assert.equal(invented.tenderDeadline, null, 'A deadline not in the source is dropped'); assert.equal(invented.publish, false);
  const closed = { ...open, text: open.text.replace('30 January 2027', '30 November 2026') };
  assert.equal(readDeal(card({ dealType: 'TENDER', tenderDeadline: '30 November 2026', countries: ['Zambia'] }), closed, { now }).skipReason, 'The tender has closed');
  assert.equal(readDeal(card({ dealType: 'PROJECT', tenderDeadline: '30 January 2027', countries: ['Zambia'] }), open, { now }).tenderDeadline, null,
    'Only tenders carry a deadline');
});

test('amounts need a currency and the exact figure; US dollar values are worked out from the text', () => {
  const story = { title: 'Orascom signs 250 MW solar deal in Zambia', excerpt: '', text: 'Orascom signed a 20-year agreement for a 250 MW plant in Zambia, a $12 million first phase.' };
  for (const amountText of ['250 MW', '20-year', '59 MW', '$1 million'])
    assert.equal(readDeal(card({ dealType: 'PROJECT', amountText, countries: ['Zambia'] }), story).amountText, null, amountText);
  assert.equal(readDeal(card({ dealType: 'PROJECT', amountText: '$12 million', amountUsd: 12, countries: ['Zambia'] }), story).amountUsd, 12_000_000,
    'A wrong dollar value from the model is corrected from the text');
  assert.equal(usdFromText('US$9.2 million'), 9_200_000); assert.equal(usdFromText('$1.5bn'), 1_500_000_000);
  assert.equal(usdFromText('€42.4 million'), null); assert.equal(usdFromText('₹200 crore'), null); assert.equal(usdFromText('C$40 million'), null);
});

test('Ellie does not expand abbreviations wrongly, speak for Enerlectra or invent competition', () => {
  const axian = { title: 'EAAIF backs AXIAN Energy with follow-on loan', excerpt: '', text: 'EAAIF has provided a follow-on loan facility of up to $50m to AXIAN Energy for solar in Madagascar.' };
  const deal = readDeal(card({ dealType: 'FINANCING', amountText: '$50m', countries: ['Madagascar'],
    summary: 'The European Association of Development Finance Institutions (EAAIF) lent AXIAN Energy up to $50m.',
    whyItMatters: 'This could mean more capital for solar in Madagascar, increasing competition for Enerlectra.' }), axian);
  assert.equal(deal.summary, 'The EAAIF lent AXIAN Energy up to $50m.');
  assert.equal(deal.whyItMatters, '', 'A line about Enerlectra is dropped');
  const grips = readDeal(card({ dealType: 'INVESTMENT', countries: ['Zambia'], whyItMatters: 'More competition for solar installers in Zambia.' }),
    { title: 'GRIPS Energy invests in Zambian solar', excerpt: '', text: 'GRIPS Energy will invest in a solar plant in Zambia.' });
  assert.equal(grips.whyItMatters, '', 'Competition the source never mentions is dropped');
  assert.equal(keepSourceAbbreviations('AfDB (African Development Bank) lends', 'The African Development Bank and AfDB'), 'AfDB (African Development Bank) lends',
    'An expansion the source gives is kept');
});

test('one card per deal: the live AfDB, AMEA and duplicate-category cases', () => {
  const afdb = { headline: 'AfDB approves $400m loan for Nigeria power reforms', parties: ['African Development Bank'], amountText: '$400 million', countries: ['Nigeria'] };
  assert.equal(sameDeal(afdb, { headline: 'Nigeria secures US$400 million to strengthen electricity sector', parties: [], amount_text: 'US$400 million', countries: ['Nigeria'] }), true,
    'Same dollar amount in the same country, with no parties on the other card');
  assert.equal(sameDeal(afdb, { headline: 'African Development Bank Group backs Nigeria reform programme', parties: ['AfDB'], amount_text: '$400m', amount_usd: 400000000 }), true,
    'AfDB and African Development Bank Group are the same lender');
  const amea = { headline: 'AMEA Power secures financing for Egypt battery project', parties: ['AMEA Power', 'EBRD'], amountText: '$326 million', countries: ['Egypt'] };
  assert.equal(sameDeal(amea, { headline: 'EBRD lends $326m for 300MW/600MWh storage in Egypt', parties: ['European Bank for Reconstruction and Development'], amount_text: '$326m' }), true);
  assert.equal(sameDeal(afdb, { headline: 'AfDB approves $400m loan for Kenya roads', parties: ['AfDB'], amount_text: '$75m', countries: ['Kenya'] }), false,
    'The same lender with another amount and country is another deal');
});

test('published cards that still point at Google News get the publisher link, and nothing else changes', async () => {
  const g = id => 'https://news.google.com/rss/articles/CBMi' + id + 'AAAAAAAAAAAAAAAAAAAAAA?oc=5';
  const db = memoryDb([
    { id: 'a', status: 'PUBLISHED', url: g('a'), original_url: null, headline: 'A' },
    { id: 'b', status: 'PUBLISHED', url: g('b'), original_url: null, headline: 'B' },
    { id: 'c', status: 'PUBLISHED', url: g('c'), original_url: null, headline: 'C' },
    { id: 'd', status: 'PUBLISHED', url: g('d'), original_url: 'https://kept.example.com/d', headline: 'D' },
    { id: 'e', status: 'SKIPPED', url: g('e'), original_url: null, headline: 'E' },
    { id: 'f', status: 'PUBLISHED', url: 'https://www.esi-africa.com/f', original_url: null, headline: 'F' },
  ]);
  const asked = [];
  const found = { [g('a')]: 'https://www.esi-africa.com/finance/a/', [g('b')]: 'https://news.google.com/somewhere', [g('c')]: 'http://10.0.0.5/c' };
  const skip = new Set();
  const opts = { skip, findOriginal: async url => { asked.push(url); return found[url] ?? null; }, isPublic: async url => !url.includes('10.0.0.5') };
  assert.deepEqual(await resolvePublishedLinks(db, opts), { tried: 3, resolved: 1 });
  const row = id => db.rows.find(r => r.id === id);
  assert.equal(row('a').original_url, 'https://www.esi-africa.com/finance/a/');
  assert.equal(row('a').headline, 'A', 'Only the link changes');
  assert.equal(row('b').original_url, null, 'A Google link is never stored as the original');
  assert.equal(row('c').original_url, null, 'A private address is never stored');
  assert.equal(row('d').original_url, 'https://kept.example.com/d');
  assert.equal(row('e').original_url, null, 'Only published cards are touched');
  assert.equal(row('f').original_url, null, 'Direct links are left alone');
  assert.deepEqual(asked.sort(), [g('a'), g('b'), g('c')].sort());
  assert.deepEqual(await resolvePublishedLinks(db, opts), { tried: 0, resolved: 0 }, 'A link that could not be found is not retried straight away');
  const batched = memoryDb(Array.from({ length: 8 }, (_, i) => ({ id: 'x' + i, status: 'PUBLISHED', url: g('x' + i), original_url: null })));
  assert.deepEqual(await resolvePublishedLinks(batched, { skip: new Set(), batch: 5, findOriginal: async () => 'https://publisher.example.com/a', isPublic: async () => true }), { tried: 5, resolved: 5 });
});
