#!/usr/bin/env node
// Enerlectra Market website: live deals only, new deals appear on their own,
// filters, load more, submitting a deal for review, and the home page preview.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('../../website/', import.meta.url).pathname;
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' };
const site = createServer(async (req, res) => {
  let path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  if (path.endsWith('/')) path += 'index.html';
  try { const body = await readFile(join(root, path)); res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
}).listen(0, '127.0.0.1');
await new Promise(r => site.once('listening', r));
const origin = 'http://127.0.0.1:' + site.address().port;

// Real deal ids are UUIDs; each card's headline opens that deal's brief page.
const uid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const deal = (i, extra = {}) => ({ id: uid(i), headline: 'Deal number ' + i + ': SunCo raises $' + i + ' million for Zambian mini-grids',
  summary: 'SunCo raised money from a development bank.', whyItMatters: 'More capital for mini-grids in Zambia.', type: 'FINANCING',
  amount: '$' + i + ' million', amountUsd: i * 1e6, countries: ['Zambia'], technologies: ['mini-grid'], parties: ['SunCo'],
  sourceUrl: 'https://news.example.com/' + i, publisher: 'ESI Africa', sharedBy: null, fromLinkedIn: false,
  publishedAt: new Date(Date.now() - i * 3600_000).toISOString(), ...extra });

// A fictional open opportunity, as the server lists it after reading the buyer's own notice.
const opportunity = { id: '11111111-1111-4111-8111-111111111111', title: 'Request for quotation: 15 kVA solar system for Mwanza Clinic',
  buyer: 'Mwanza Health Trust', noticeUrl: 'https://mwanzahealth.example.org/rfq/solar-15kva', where: 'Kabwe, Central Province',
  forWho: 'Installers who take on small commercial solar installs, around 15 kVA.', requirements: ['ERB licence', 'PACRA registration'],
  respondBy: '2027-01-08T10:00:00.000Z', respondByLabel: 'Fri, 8 Jan 2027, 12:00 Lusaka time', route: 'EMAIL_PACK',
  nextStep: 'Ask the buyer for the bid documents by email before Fri, 8 Jan 2027, 12:00 Lusaka time, as the notice says.', checkedAt: '2026-12-20T09:00:00Z' };

const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });
try {
  for (const width of [390, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    let deals = Array.from({ length: 20 }, (_, i) => deal(i + 1));
    const shared = [], requests = [], signups = [];
    let followOpen = false;
    await context.route('**/api/market/**', async route => {
      const url = new URL(route.request().url());
      requests.push(url.pathname + url.search);
      if (url.pathname === '/api/market/posts') {
        const body = route.request().postDataJSON(); shared.push(body);
        return body.url.startsWith('https://www.') ? route.fulfill({ status: 202, json: { received: true, duplicate: false } })
          : route.fulfill({ status: 400, json: { code: 'MARKET_POST_LINK_INVALID' } });
      }
      if (url.pathname === '/api/market/opportunities') return route.fulfill({ json: { opportunities: [opportunity], generatedAt: new Date().toISOString() } });
      if (url.pathname === '/api/market/sourcing/status') return route.fulfill({ json: { open: true, ready: false, consent: 'x' } });
      if (url.pathname === '/api/market/follow/status' && route.request().method() === 'GET') {
        return route.fulfill({ json: { open: followOpen, consent: 'Get Enerlectra Market by email.' } });
      }
      if (url.pathname === '/api/market/follow' && route.request().method() === 'POST') {
        signups.push(route.request().postDataJSON());
        return route.fulfill({ status: 202, json: { accepted: true } });
      }
      const type = url.searchParams.get('type'), before = url.searchParams.get('before'), limit = Number(url.searchParams.get('limit'));
      let list = deals.filter(d => !type || d.type === type);
      if (before) list = list.filter(d => d.publishedAt < before);
      const page = list.slice(0, limit);
      if (before && !page.length) page.push(deal(99, { id: uid(990), headline: 'An older deal from last month' }));
      return route.fulfill({ json: { deals: page, next: page.length > 0 && page.length === limit ? page.at(-1).publishedAt : null, generatedAt: new Date().toISOString() } });
    });
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    await context.addInitScript(() => {
      const real = window.setInterval;
      window.setInterval = (fn, ms, ...rest) => real(fn, ms >= 60_000 ? 400 : ms, ...rest);
    });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const closedStatus = page.waitForResponse(r => new URL(r.url()).pathname === '/api/market/follow/status');
    await page.goto(origin + '/market/');
    assert.equal((await (await closedStatus).json()).open, false);
    assert.equal(await page.locator('[data-market-follow]').isVisible(), false, 'Newsletter stays hidden when sign-up is closed');
    // Open opportunities come first and answer the installer's question; news follows under its own heading.
    const opps = page.getByRole('list', { name: 'Open opportunities' });
    const opp = opps.getByRole('listitem').first();
    await opp.getByRole('heading', { name: /Mwanza Clinic/ }).waitFor();
    for (const fact of ['Who it’s for', 'What the notice asks for', 'Respond by', 'Next step']) assert.equal(await opp.getByText(fact, { exact: true }).count(), 1, fact);
    assert.equal(await opp.getByRole('link', { name: 'View the buyer’s notice' }).getAttribute('href'), opportunity.noticeUrl);
    assert.equal(await page.getByText('Ask Ellie to check your fit').count(), 0, 'Not offered until Ellie can do it');
    assert.equal(await page.locator('#market-opps-empty').isVisible(), false);
    // Ways to start: "Find work" with the count; "Find equipment" stays hidden while requests would go nowhere.
    await page.getByRole('link', { name: /Find work I can take on/ }).getByText('1 open job, each checked against the buyer’s own notice.').waitFor();
    assert.equal(await page.getByRole('link', { name: /Find equipment/ }).count(), 0);
    await page.getByRole('heading', { name: 'Market news' }).waitFor();
    const feed = page.getByRole('list', { name: 'Latest deals' });
    await feed.getByRole('link', { name: /Deal number 1:/ }).waitFor();
    assert.equal(await feed.getByRole('listitem').filter({ has: page.getByRole('heading') }).count(), 20);
    assert.equal(await page.getByText(/Background briefs|Evelyn Hone/).count(), 0, 'Nothing hand-written on the page');
    await page.getByText(/^Live · latest deal/).waitFor();
    // A new deal arrives while the page is open.
    deals = [deal(0, { id: uid(1000), headline: 'Fresh: Kenya signs 40 MW solar PPA', type: 'PPA', amount: null, publishedAt: new Date().toISOString() }), ...deals];
    await page.getByRole('button', { name: 'Show 1 new deal' }).click();
    await feed.getByRole('link', { name: /Fresh: Kenya signs 40 MW/ }).waitFor();
    assert.match(await feed.locator('li.market-deal').first().innerText(), /Fresh: Kenya/);
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('#market-new').isVisible(), false, 'Shown deals are not offered again');
    assert.equal(await feed.getByRole('link', { name: /Fresh: Kenya/ }).count(), 1);
    await page.screenshot({ path: process.env.MARKET_SHOT_DIR ? process.env.MARKET_SHOT_DIR + '/market-' + width + '.png' : '/dev/null', fullPage: false }).catch(() => {});
    // Older deals.
    await page.getByRole('button', { name: 'Load more deals' }).click();
    await feed.getByText('An older deal from last month').waitFor();
    // Filter by type.
    await page.getByRole('button', { name: 'PPAs' }).click();
    await page.waitForFunction(() => document.querySelectorAll('#market-feed li.market-deal').length === 1);
    assert.ok(requests.some(r => r.includes('type=PPA')));
    await page.getByRole('button', { name: 'Tenders' }).click();
    await page.getByText(/No deals of this kind yet/).waitFor();
    // Audit 28 Dec 2026: a filter shows fewer deals, not an older Market. The line still gives Market's newest deal.
    await page.getByText(/^Live · latest deal (just now|\d+ min ago)/).waitFor();
    // The email box comes after the news, so the first screens are jobs and deals.
    assert.ok(await page.evaluate(() => {
      const news = document.getElementById('market-feed-title'), follow = document.querySelector('[data-market-follow]');
      return !!(news.compareDocumentPosition(follow) & Node.DOCUMENT_POSITION_FOLLOWING);
    }), 'Email sign-up after Market news');
    // Submit a deal for review: a bad link is refused, a good one is received and nothing is promised.
    const form = page.locator('#market-share-form');
    await form.getByLabel('Link to the announcement or notice').fill('https://example.com/not-a-notice');
    await form.getByLabel('Company name').fill('SunCo');
    await form.getByLabel('What it announces').fill('SunCo has signed a 10 MW solar power purchase agreement with a copper mine in Zambia.');
    await form.getByRole('button', { name: 'Submit for review' }).click();
    await page.getByText(/Paste the full https:\/\/ link/).waitFor();
    await form.getByLabel('Link to the announcement or notice').fill('https://www.sunco.example/news/10-mw-solar-ppa');
    await form.getByRole('button', { name: 'Submit for review' }).click();
    await page.getByText(/We check every submission against its source/).waitFor();
    assert.equal(await page.getByText(/within a few minutes/).count(), 0, 'The form promises no publication time');
    assert.equal(shared.at(-1).company, 'SunCo'); assert.equal(shared.at(-1).website, '');
    // Home page preview.
    await page.goto(origin + '/');
    const preview = page.getByRole('list', { name: 'Newest deals' });
    await preview.getByRole('link', { name: /Fresh: Kenya/ }).waitFor();
    assert.equal(await preview.locator('li.market-deal').count(), 3);
    // With sign-ups open, the newsletter form is visible and submits to its own route.
    followOpen = true;
    await page.goto(origin + '/market/');
    const follow = page.locator('[data-market-follow]');
    await follow.getByRole('heading', { name: 'Get new deals every Monday' }).waitFor();
    await follow.getByLabel('Email address').fill('reader@example.test');
    await follow.getByRole('button', { name: 'Sign up' }).click();
    await follow.getByText(/Check your inbox for an email from Enerlectra Market/).waitFor();
    assert.deepEqual(signups, [{ email: 'reader@example.test', website: '', page: '/market/' }]);
    assert.deepEqual(errors, []);
    await context.close();
  }
  // Nothing yet: the page says Ellie is collecting, not a blank.
  // An official portal tender (audit 28 Dec 2026): reference, scope, stated terms and unknowns on a phone, before any news.
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const egp = { id: '33333333-3333-4333-8333-333333333333', title: 'TENDER FOR SUPPLY CONSTRUCTION /INSTALLATION AND COMMISSIONING OF A PHOTOVOLTAIC (PV) SOLAR POWER SYSTEM',
      buyer: 'Evelyn hone college management board', noticeUrl: 'https://eprocure.zppa.org.zm/epps/cft/prepareViewCfTWS.do?resourceId=33463076', where: null,
      forWho: 'Installers who take on solar work.', requirements: [], respondBy: '2099-01-11T08:00:00.000Z', respondByLabel: 'Mon, 11 Jan 2027, 10:00 Lusaka time', route: 'EGP',
      nextStep: 'Register as a supplier on ZPPA e-GP, get the bid documents there and submit online before Mon, 11 Jan 2027, 10:00 Lusaka time.', checkedAt: new Date().toISOString(),
      reference: '23338/1/1325/2026', scope: 'PV SOLAR SYSTEM\nLot 1: Administration Block 2\nLot 2: Business Block', submission: 'ZPPA e-GP: ONLINE VIA EGP',
      terms: ['Works, Open Bidding National', 'No Participation Fee', 'Bid Securing Declaration Required', '2 lots'],
      unknown: ['System size and equipment list: not on the public notice', 'Budget or contract value: not on the public notice'] };
    const old = deal(1, { publishedAt: new Date(Date.now() - 3 * 86_400_000).toISOString() });
    await context.route('**/api/market/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/market/opportunities') return route.fulfill({ json: { opportunities: [egp], generatedAt: new Date().toISOString() } });
      if (path.endsWith('/status')) return route.fulfill({ json: { open: false, ready: false } });
      return route.fulfill({ json: { deals: [old], next: null, generatedAt: new Date().toISOString() } });
    });
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
    const page = await context.newPage();
    await page.goto(origin + '/market/');
    const card = page.getByRole('list', { name: 'Open opportunities' }).getByRole('listitem').first();
    await card.getByText('23338/1/1325/2026').waitFor();
    for (const fact of ['Tender reference', 'What is being bought', 'Terms on the notice', 'Not stated on the notice', 'How to bid', 'Respond by', 'Next step'])
      assert.equal(await card.getByText(fact, { exact: true }).count(), 1, fact);
    assert.equal(await card.getByText('What the notice asks for', { exact: true }).count(), 0, 'No guessed papers for a portal tender');
    assert.equal(await card.getByRole('link', { name: 'View the notice on ZPPA e-GP' }).getAttribute('href'), egp.noticeUrl);
    const top = await card.boundingBox(), news = await page.getByRole('heading', { name: 'Market news' }).boundingBox();
    assert.ok(top.y < news.y, 'The open tender comes before the news on a phone');
    assert.ok(top.y < 844, 'The open tender starts on the first screen of a phone, at ' + Math.round(top.y));
    await page.getByText(/^Latest deal 3 days ago$/).waitFor();
    assert.equal(await page.getByText(/^Live/).count(), 0, 'Three days without a deal is not called live');
    await page.screenshot({ path: process.env.MARKET_SHOT_DIR ? process.env.MARKET_SHOT_DIR + '/market-egp-390.png' : '/dev/null', fullPage: false }).catch(() => {});
    await context.close();
  }
  const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
  await context.route('**/api/market/**', route => route.fulfill({ json: { deals: [], next: null, generatedAt: new Date().toISOString() } }));
  const page = await context.newPage();
  await page.goto(origin + '/market/');
  await page.getByText(/Ellie is reading today’s energy news/).waitFor();
  // No open opportunity: the section and "Find work" say so plainly, with nothing filled in from the news.
  await page.getByText('No verified open opportunities right now.', { exact: true }).first().waitFor();
  await page.screenshot({ path: process.env.MARKET_SHOT_DIR ? process.env.MARKET_SHOT_DIR + '/market-no-opportunities-390.png' : '/dev/null', fullPage: true }).catch(() => {});
  await context.close();
  // A reported tender in the news says so, and a closed one says closed.
  const tenders = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await tenders.route('**/api/market/**', route => new URL(route.request().url()).pathname === '/api/market/opportunities'
    ? route.fulfill({ json: { opportunities: [], generatedAt: new Date().toISOString() } })
    : route.fulfill({ json: { deals: [
      deal(1, { type: 'TENDER', headline: 'Utility opens 300 MW battery tender', tenderDeadline: 'December 30, 2099' }),
      deal(2, { type: 'TENDER', headline: 'Ministry tender for rural solar', tenderDeadline: 'January 5, 2020' })], next: null, generatedAt: new Date().toISOString() } }));
  const tenderPage = await tenders.newPage();
  await tenderPage.goto(origin + '/market/');
  await tenderPage.getByText('Closes December 30, 2099').waitFor();
  await tenderPage.getByText('Closed January 5, 2020').waitFor();
  assert.equal(await tenderPage.getByText(/Reported call\. Ellie hasn’t checked the buyer’s own notice/).count(), 2);
  await tenderPage.screenshot({ path: process.env.MARKET_SHOT_DIR ? process.env.MARKET_SHOT_DIR + '/market-reported-tenders-1280.png' : '/dev/null', fullPage: true }).catch(() => {});
  await tenders.close();
  // The verified opportunity can start an equipment request, but a closed or unready path cannot.
  for (const width of [390,1280]) {
    const ready = await browser.newContext({ viewport: { width, height: 800 } });
    const submitted=[];
    const line={id:'a'.repeat(24),description:'Hybrid inverter 48V',quantity:1,unit:'EACH',model:'PMP482505012',sourceUrl:'https://mwanzahealth.example.org/boq.pdf',page:3,row:12,guideline:false};
    const current={...opportunity,respondBy:new Date(Date.now()+7*86400000).toISOString(),equipment:[line]};
    const delivery=new Date(Date.now()+28*86400000).toISOString().slice(0,10),expiry=new Date(Date.now()+14*86400000).toISOString().slice(0,10);
    const requestId=uid(90);
    const complete={kind:'FULL',suppliers:['Fixture local supplier'],deliveredTotal:{currency:'ZMW',amount:15000},quantity:1,latestDelivery:delivery,caveats:[],commercial:{ready:true,missing:[],exactModel:'PMP482505012',landedCostEvidence:'Supplier states all costs included',validUntil:expiry,warranty:'5 years'}};
    const importCandidate={supplierName:'Fixture direct exporter',model:'PMP482505012',quantity:1,goodsSubtotal:{amount:500,currency:'USD'},handover:{term:'FCA',place:'Johannesburg warehouse'},origin:'Netherlands',packing:'one package',validUntil:expiry,warranty:'5 years',needBy:delivery,destination:'Lusaka, Zambia'};
    const incomplete={...complete,suppliers:['Fixture other supplier'],deliveredTotal:{currency:'USD',amount:450},commercial:{ready:false,missing:['All-in freight/delivery, insurance, taxes, duties and clearing without excluded charges']}};
    await ready.route('**/api/market/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/market/sourcing/status') return route.fulfill({ json: { open: true, ready: true, consent: 'x' } });
      if (path === '/api/market/opportunities') return route.fulfill({ json: { opportunities: [current], generatedAt: new Date().toISOString() } });
      if (path === '/api/market/sourcing/requests') {submitted.push(route.request().postDataJSON());return route.fulfill({status:202,json:{accepted:true}});}
      if (path.endsWith('/verify')) return route.fulfill({json:{stage:'IN_PROGRESS',item:{quantity:1,model:'PMP482505012',destination:'Lusaka, Zambia',needBy:delivery},opportunity:{...current,stillOpen:true},opportunityLine:{...line,stillCurrent:true},answer:{state:'OPTIONS_READY',options:[complete,incomplete],notes:[],importCandidates:[importCandidate]}}});
      return route.fulfill({ json: { deals: [], next: null, generatedAt: new Date().toISOString() } });
    });
    const page = await ready.newPage(); const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin + '/market/');
    assert.equal(await page.getByRole('link', { name: /Find equipment/ }).getAttribute('href'), '/market/source/');
    await page.getByRole('link',{name:'Cost equipment for this job'}).click();
    await page.getByRole('heading',{name:current.title}).waitFor();
    await page.getByLabel('Equipment quantities Ellie found in the notice').selectOption(line.id);
    assert.equal(await page.getByLabel('Exact item or model').inputValue(),'PMP482505012');
    assert.equal(await page.getByLabel('Quantity',{exact:true}).inputValue(),'1');
    await page.getByText('PDF page 3.',{exact:false}).waitFor();
    await page.getByLabel('Deliver to (town or city)').fill('Lusaka');
    await page.getByLabel('Needed by').fill(delivery);
    await page.getByLabel('Your email').fill('fixture@example.test');
    await page.getByRole('button',{name:'Ask Ellie'}).click();
    await page.getByText('Check the published equipment line before asking Ellie to source it.').waitFor();
    assert.equal(submitted.length,0);
    await page.getByLabel('I checked this line against the latest full requirements, including quantity, unit and model.').check();
    await page.getByRole('button',{name:'Ask Ellie'}).click();
    await page.getByText('Check your email for a private link.').waitFor();
    assert.equal(submitted.length,1);assert.equal(submitted[0].opportunity_id,current.id);assert.equal(submitted[0].opportunity_line_id,line.id);assert.equal(submitted[0].opportunity_line_confirmed,'true');
    await page.goto(origin+'/market/source/#r='+requestId+'&k='+'a'.repeat(43));
    await page.getByText('Can this project make money?').waitFor();
    await page.getByText('Selected equipment: 1 × Hybrid inverter 48V (PDF page 3).').waitFor();
    await page.getByText('Still to verify: All-in freight/delivery, insurance, taxes, duties and clearing without excluded charges').waitFor();
    assert.equal(await page.locator('select').first().locator('option').count(),1,'unconfirmed import must not be selectable');
    await page.getByLabel('Expected project revenue (K)').fill('50000');
    await page.getByLabel('All remaining project costs (K)').fill('25000');
    await page.getByLabel('Target profit margin % (optional)').fill('20');
    await page.getByLabel('I checked the full scope and all cash costs and revenue on a consistent basis.').check();
    await page.getByRole('button',{name:'Check project costs'}).click();
    await page.getByText('Meets your stated cash margin target').waitFor();
    await page.getByText(/Modelled cash surplus before any unlisted costs: K10,000.00/).waitFor();
    await page.getByText('Prepare funding evidence',{exact:true}).click();
    const funding=page.locator('details').filter({has:page.getByText('Prepare funding evidence',{exact:true})});
    assert.notEqual(await funding.getByLabel('Project name').inputValue(),'','Buyer notice title is reused');
    await funding.getByLabel('Project name').fill('Fixture installation');
    await funding.getByLabel('Buyer notice or contract reference').fill('Tender 42');
    await funding.getByLabel('Own cash available for this project (K)').fill('5000');
    await funding.getByLabel('Own cash source or evidence reference').fill('Budget 12');
    const d=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
    const schedule=funding.locator('fieldset');
    assert.deepEqual(await schedule.locator('input[name="amount"]').evaluateAll(els=>els.map(e=>e.value)),['15000','25000','50000']);
    await funding.getByRole('button',{name:'Check funding gap'}).click();
    await funding.getByText('Not enough evidence to calculate a funding gap').waitFor();
    for(const [i,date] of [d(1),d(3),d(4)].entries()){
      await schedule.nth(i).getByLabel('Expected cash date').fill(date);
      await schedule.nth(i).getByLabel('Payment terms or evidence reference').fill('Fixture payment terms');
    }
    await schedule.nth(2).getByLabel('Amount (K)').fill('30000');
    await funding.getByRole('button',{name:'Add cash schedule item'}).click();
    await schedule.nth(3).getByLabel('Type').selectOption('CUSTOMER_RECEIPT');
    await schedule.nth(3).getByLabel('Description').fill('Advance payment');
    await schedule.nth(3).getByLabel('Amount (K)').fill('20000');
    await schedule.nth(3).getByLabel('Expected cash date').fill(d(2));
    await schedule.nth(3).getByLabel('Payment terms or evidence reference').fill('Fixture advance terms');
    await funding.getByLabel('I reviewed these dates, cash amounts and references against the full project scope.').check();
    await funding.getByRole('button',{name:'Check funding gap'}).click();
    await funding.getByText('Estimated peak cash gap: K15,000.00').waitFor();
    await funding.getByText('If customer receipts arrive 30 days late: K35,000.00').waitFor();
    await funding.getByText('Review the private evidence pack',{exact:true}).click();
    await funding.getByText(/Nothing has been sent to a finance provider/).waitFor();
    const dl=page.waitForEvent('download');await funding.getByRole('button',{name:'Download private evidence pack'}).click();assert.equal((await dl).suggestedFilename(),'enerlectra-project-funding-evidence.txt');
    await schedule.nth(0).getByLabel('Amount (K)').fill('14000');
    assert.equal(await funding.getByRole('button',{name:'Download private evidence pack'}).count(),0,'changing the schedule invalidates export');

    await page.getByLabel('All remaining project costs (K)').fill('35000');
    await page.getByRole('button',{name:'Check project costs'}).click();
    await page.getByText('Below your stated cash margin target').waitFor();
    await page.getByRole('heading',{name:'Check a direct import route'}).waitFor();
    await page.getByRole('button',{name:'Calculate independent landed estimate'}).click();
    await page.getByText('No landed estimate yet — missing evidence:').waitFor();
    await page.getByLabel('Kwacha per supplier quote currency').fill('22.744');
    await page.getByLabel('Exchange rate date',{exact:true}).fill(new Date().toISOString().slice(0,10));
    await page.getByLabel('Exchange rate source',{exact:true}).fill('Test bank rate');
    for(const label of ['Remaining origin/export charges after named handover','International freight to Zambia','Cargo insurance','Customs duty and any additional import levy','Import VAT or other applicable tax','Clearing and brokerage','Delivery from entry point to the requested site','Other charges (handling, storage, fees, contingency)']){
      await page.getByLabel(label+' (K)',{exact:true}).fill(label==='International freight to Zambia'?'1500':'0');
      await page.getByLabel(label+' — evidence reference',{exact:true}).fill('Fixture carrier or clearing quote');
    }
    await page.getByLabel('Freight provider’s estimated arrival at destination').fill(delivery);
    await page.getByLabel('Arrival quote reference').fill('Test freight ETA');
    await page.getByLabel('I checked the independent evidence covers the same goods, quantity, handover, destination and import date; no charges are counted twice.').check();
    await page.getByRole('button',{name:'Calculate independent landed estimate'}).click();
    await page.getByText('Estimated arrival meets need-by date').waitFor();
    await page.getByText(/Estimated landed cash cost: K12,872.00/).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'no horizontal overflow');
    assert.deepEqual(errors,[]);
    await ready.close();
  }
  // A job that closes while the page is open drops off, and the page says there is none, with no reload.
  const closing = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await closing.addInitScript(() => { const real = window.setInterval; window.setInterval = (fn, ms, ...rest) => real(fn, ms >= 60_000 ? 400 : ms, ...rest); });
  const closesSoon = { ...opportunity, respondBy: new Date(Date.now() + 2500).toISOString() };
  await closing.route('**/api/market/**', route => new URL(route.request().url()).pathname === '/api/market/opportunities'
    ? route.fulfill({ json: { opportunities: [closesSoon], generatedAt: new Date().toISOString() } })
    : route.fulfill({ json: { deals: [], next: null, generatedAt: new Date().toISOString() } }));
  const closingPage = await closing.newPage();
  await closingPage.goto(origin + '/market/');
  await closingPage.getByRole('list', { name: 'Open opportunities' }).getByRole('heading', { name: /Mwanza Clinic/ }).waitFor();
  await closingPage.locator('#market-opps-empty').waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await closingPage.locator('#market-opps li').count(), 0);
  await closingPage.getByRole('link', { name: /Find work I can take on/ }).getByText('No verified open opportunities right now.').waitFor();
  await closing.close();
} finally { await browser.close(); site.close(); }
console.log('Enerlectra Market: open opportunities apart from the news, live deals on phone and desktop — new deals arrive on their own, load more, filters, empty state, deal review form and the home preview.');
