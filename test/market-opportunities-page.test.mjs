import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { NO_OPPORTUNITIES, REPORTED_CALL, stillOpen, tenderClosed, workNote } from '../website/market/market.js';

// The Market page: open opportunities apart from the news, and the two ways to start.
// The browser check (scripts/ci/market-live-browser-check.mjs) drives the same page on phone and desktop.

test('a page left open drops a job the moment it closes', () => {
  const t = Date.parse('2027-01-08T10:00:00Z');
  const two = [{ respondBy: '2027-01-08T10:00:00.000Z' }, { respondBy: '2027-01-09T10:00:00.000Z' }];
  assert.equal(stillOpen(two, t - 1).length, 2);
  assert.equal(stillOpen(two, t).length, 1, 'A page left open drops a job the moment it closes');
  assert.equal(stillOpen([{ respondBy: 'not a date' }], t).length, 0);
});

test('Market news keeps reported tenders apart: they say Ellie hasn’t checked the buyer’s notice, and closed calls say closed', async () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  assert.equal(tenderClosed('December 30, 2026', now), false);
  assert.equal(tenderClosed('December 19, 2026', now), true);
  assert.equal(tenderClosed('December 20th, 2026', now), false, 'Open all of its last day');
  assert.equal(tenderClosed('end of the month', now), false, 'An unreadable date is never called closed');
  assert.match(REPORTED_CALL, /hasn’t checked the buyer’s own notice/);
  const page = await readFile(new URL('../website/market/index.html', import.meta.url), 'utf8');
  assert.ok(page.indexOf('id="market-opps-title"') < page.indexOf('id="market-feed-title"'), 'Open opportunities come before the news');
  assert.match(page, /<h2 id="market-feed-title" class="market-news-title">Market news<\/h2>/);
  assert.match(page, /No verified open opportunities right now\./);
  assert.doesNotMatch(page.slice(page.indexOf('id="market-opps-empty"'), page.indexOf('id="market-opps-error"')), /news|tender/i, 'The empty state is not filled with news or tenders');
  assert.doesNotMatch(page, /Ask Ellie to check your fit/, 'Not offered until Ellie can do it');
  assert.match(page, /<link rel="canonical" href="https:\/\/enerlectra.com\/market\/">/, 'Market’s address and SEO stay the same');
});

test('the two ways to start: hidden by default, "Find work" says honestly when there is nothing open, no people or partners yet', async () => {
  assert.equal(workNote(0), NO_OPPORTUNITIES);
  assert.equal(NO_OPPORTUNITIES, 'No verified open opportunities right now.');
  assert.equal(workNote(1), '1 open job, each checked against the buyer’s own notice.');
  assert.equal(workNote(3), '3 open jobs, each checked against the buyer’s own notice.');
  const page = await readFile(new URL('../website/market/index.html', import.meta.url), 'utf8');
  assert.match(page, /<section class="market-start" data-market-start hidden/);
  assert.match(page, /<li data-start="work" hidden><a href="#market-opps-title"><strong>Find work I can take on<\/strong>/);
  assert.match(page, /<li data-start="equipment" hidden><a href="\/market\/source\/"><strong>Find equipment<\/strong>/);
  assert.doesNotMatch(page, /Find someone|partners? I need|check your fit/i);
  assert.ok(page.indexOf('data-market-start') < page.indexOf('id="market-opps-title"'));
});

test('WhatsApp Channel updates can link to one job, and the follow link stays hidden until the Channel exists', async () => {
  const { jobAnchor, channelLink, MARKET_CHANNEL_URL } = await import('../website/market/market.js');
  assert.equal(jobAnchor('3ea63860-1b2c-4d5e-8f90-123456789abc'), 'job-3ea63860-1b2c-4d5e-8f90-123456789abc');
  assert.equal(jobAnchor('"><script>'), null, 'Odd ids get no anchor');
  assert.equal(jobAnchor(undefined), null);
  assert.equal(channelLink('https://whatsapp.com/channel/0029VaAbCdEfGhIjKlMn0o1p'), 'https://whatsapp.com/channel/0029VaAbCdEfGhIjKlMn0o1p');
  assert.equal(channelLink('https://wa.me/260970000000'), null, 'A phone number is not a Channel');
  assert.equal(channelLink('javascript:alert(1)'), null);
  assert.equal(channelLink(''), null);
  assert.equal(MARKET_CHANNEL_URL === '' || channelLink(MARKET_CHANNEL_URL) !== null, true, 'Set only to a real Channel link');
  const page = await readFile(new URL('../website/market/index.html', import.meta.url), 'utf8');
  assert.match(page, /<section class="market-channel" data-market-channel hidden/, 'Hidden until the Channel link is set');
  const config = JSON.parse(await readFile(new URL('../website/vercel.json', import.meta.url), 'utf8'));
  const wa = config.rewrites.filter(r => r.source.startsWith('/market/wa'));
  assert.deepEqual(wa.map(r => r.source), ['/market/wa/deal/:id', '/market/wa', '/market/wa/']);
  assert.ok(config.rewrites.indexOf(wa[0]) < config.rewrites.findIndex(r => r.source === '/market/deal/:id'));
});
