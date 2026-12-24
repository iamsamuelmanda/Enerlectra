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
    await page.getByText(/^Live · latest story/).waitFor();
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
  // Sourcing genuinely ready: "Find equipment" appears and opens the request page.
  const ready = await browser.newContext({ viewport: { width: 390, height: 800 } });
  await ready.route('**/api/market/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/market/sourcing/status') return route.fulfill({ json: { open: true, ready: true, consent: 'x' } });
    if (path === '/api/market/opportunities') return route.fulfill({ json: { opportunities: [], generatedAt: new Date().toISOString() } });
    return route.fulfill({ json: { deals: [], next: null, generatedAt: new Date().toISOString() } });
  });
  const readyPage = await ready.newPage();
  await readyPage.goto(origin + '/market/');
  assert.equal(await readyPage.getByRole('link', { name: /Find equipment/ }).getAttribute('href'), '/market/source/');
  await readyPage.screenshot({ path: process.env.MARKET_SHOT_DIR ? process.env.MARKET_SHOT_DIR + '/market-sourcing-ready-390.png' : '/dev/null', fullPage: true }).catch(() => {});
  await ready.close();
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
