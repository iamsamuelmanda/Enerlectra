import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPublicMarketRouter } from '../server/src/routes/publicMarket.ts';
import { renderDealPage } from '../server/src/routes/marketDealPage.ts';
import { cacheSecondsFor, isOpenOpportunity, openOpportunities, routeOf, toOpportunity } from '../server/src/services/marketOpportunities.ts';
import { htmlEquipmentRequirements } from '../server/src/services/marketEquipmentRequirements.ts';
import { sourcingCarriesThrough } from '../server/src/services/marketSourcingRequests.ts';
import { createPublicMarketSourcingRouter } from '../server/src/routes/publicMarketSourcing.ts';

// Server side of Market's open opportunities. The page itself is tested in market-opportunities-page.test.mjs.
// Fictional notices only: the buyers, addresses and jobs below don't exist.
const NOW = new Date('2026-12-20T18:00:00Z');
const pass = code => ({ code, result: 'PASS', evidence: 'ok' });
const emailRfq = (extra = {}) => ({
  id: '11111111-1111-4111-8111-111111111111', title: 'Request for quotation: 15 kVA solar system for Mwanza Clinic', buyer_name: 'Mwanza Health Trust',
  buyer_notice_url: 'https://mwanzahealth.example.org/rfq/solar-15kva', province: 'Central', districts: ['Kabwe'], work_kind: 'SMALL_COMMERCIAL',
  approx_kva: '15', requirements: ['ERB_LICENCE', 'PACRA', 'NOT_A_CODE'], first_deadline: '2027-01-08T10:00:00Z', status: 'VERIFIED',
  verified_at: '2026-12-20T09:00:00Z', updated_at: '2026-12-20T09:00:00Z',
  checks: ['published_by_buyer', 'invites_pack_request', 'live_with_time', 'in_scope', 'channel_named', 'requirements_listed', 'no_warning_signs'].map(pass),
  response_email: 'procurement@mwanzahealth.example.org', ...extra,
});
const formalTender = (extra = {}) => emailRfq({
  id: '22222222-2222-4222-8222-222222222222', title: 'Invitation for bids: solar for 12 schools', status: 'REVIEW', work_kind: 'LARGE_MULTI_SITE', approx_kva: null,
  requirements: [], verified_at: null, checks: [pass('published_by_buyer'),
    { code: 'discovery_only', result: 'REVIEW', evidence: 'Formal tender: use the official bid process in the notice; the RFQ email workflow does not apply.' }], ...extra,
});

test('a job is listed only when read at the buyer’s own notice, still open, and no check failed or warned', () => {
  assert.equal(isOpenOpportunity(emailRfq(), NOW), true);
  assert.equal(isOpenOpportunity(formalTender(), NOW), false, 'A discovery lead leaves its submission route and amendments for a person to confirm');
  assert.equal(isOpenOpportunity(formalTender({ status: 'VERIFIED', verified_at: '2026-12-20T09:00:00Z' }), NOW), false, 'Even if its status says otherwise');
  // A result read only from a PDF: the deadline is found, but amendments and the submission route are unchecked.
  const pdfOnly = emailRfq({ status: 'REVIEW', verified_at: null, checks: [{ code: 'published_by_buyer', result: 'PASS', evidence: 'Read the PDF hosted on the configured buyer site.' },
    { code: 'pdf_reviewed', result: 'REVIEW', evidence: 'PDF discovery only; confirm amendments and submission route on the buyer site.' }] });
  assert.equal(isOpenOpportunity(pdfOnly, NOW), false, 'PDF-only result');
  assert.equal(isOpenOpportunity({ ...pdfOnly, status: 'VERIFIED', verified_at: '2026-12-20T09:00:00Z' }, NOW), false, 'PDF-only result, whatever its status');
  assert.equal(isOpenOpportunity(emailRfq({ verified_at: null }), NOW), false, 'Never verified');
  for (const code of ['published_by_buyer', 'live_with_time', 'channel_named']) {
    assert.equal(isOpenOpportunity(emailRfq({ checks: emailRfq().checks.filter(c => c.code !== code) }), NOW), false, 'Missing ' + code);
  }
  assert.equal(isOpenOpportunity(emailRfq({ first_deadline: '2026-12-20T17:59:00Z' }), NOW), false, 'Deadline passed');
  assert.equal(isOpenOpportunity(emailRfq({ first_deadline: null }), NOW), false, 'No deadline');
  assert.equal(isOpenOpportunity(emailRfq({ buyer_notice_url: null }), NOW), false, 'No buyer notice');
  assert.equal(isOpenOpportunity(emailRfq({ buyer_notice_url: 'http://mwanzahealth.example.org/rfq' }), NOW), false, 'Not https');
  for (const status of ['FOUND', 'REVIEW', 'REJECTED', 'CLOSED']) assert.equal(isOpenOpportunity(emailRfq({ status }), NOW), false, status);
  assert.equal(isOpenOpportunity(emailRfq({ checks: [{ code: 'published_by_buyer', result: 'REVIEW', evidence: 'PDF unreadable' }] }), NOW), false, 'Notice not read');
  assert.equal(isOpenOpportunity(emailRfq({ checks: [pass('published_by_buyer'), { code: 'no_warning_signs', result: 'REVIEW', evidence: 'fee' }] }), NOW), false, 'Fee or personal payment');
  assert.equal(isOpenOpportunity(emailRfq({ checks: [pass('published_by_buyer'), { code: 'channel_named', result: 'REVIEW', evidence: 'gmail' }] }), NOW), false, 'Address not on the buyer');
  assert.equal(isOpenOpportunity(emailRfq({ checks: [pass('published_by_buyer'), { code: 'closed_status', result: 'FAIL', evidence: 'awarded' }] }), NOW), false);
  assert.equal(isOpenOpportunity(emailRfq({ checks: null }), NOW), false);
});

test('each opportunity says who it suits, what the notice asks for, when to respond and the next step, and never the buyer’s email', () => {
  const o = toOpportunity(emailRfq());
  assert.equal(o.title, 'Request for quotation: 15 kVA solar system for Mwanza Clinic');
  assert.equal(o.noticeUrl, 'https://mwanzahealth.example.org/rfq/solar-15kva');
  assert.equal(o.where, 'Kabwe, Central Province');
  assert.equal(o.forWho, 'Installers who take on small commercial solar installs, around 15 kVA.');
  assert.deepEqual(o.requirements, ['ERB licence', 'PACRA registration'], 'Unknown codes are dropped');
  assert.equal(o.respondByLabel, 'Fri, 8 Jan 2027, 12:00 Lusaka time');
  assert.equal(o.nextStep, 'Ask the buyer for the bid documents by email before Fri, 8 Jan 2027, 12:00 Lusaka time, as the notice says.');
  assert.doesNotMatch(JSON.stringify(o), /procurement@|evidence|match_preview/);
  const t = toOpportunity(formalTender({ title: null }));
  assert.equal(t.route, 'TENDER'); assert.match(t.nextStep, /^Bid through the official process in the notice before /);
  assert.equal(t.title, 'Solar work for Mwanza Health Trust');
  assert.equal(t.forWho, 'Installers who take on larger or multi-site solar jobs.');
  const route = evidence => routeOf({ checks: [{ code: 'discovery_only', result: 'REVIEW', evidence }] });
  assert.equal(route('Expression of interest or prequalification: review eligibility'), 'EOI');
  assert.equal(route('Request for quotation: review the buyer’s submission route'), 'RFQ');
  assert.equal(route('Direct request: check that the buyer is still seeking'), 'DIRECT');
  assert.equal(routeOf({ checks: [pass('published_by_buyer')] }), 'NOTICE');
});

function fakeDb(rows, error = null) {
  const calls = [];
  const query = { select(c) { calls.push(['select', c]); return query; }, in(c, v) { calls.push(['in', c, v]); return query; },
    gt(c, v) { calls.push(['gt', c, v]); return query; }, not(c, op, v) { calls.push(['not', c, op, v]); return query; },
    order(c, o) { calls.push(['order', c, o]); return query; }, limit(n) { calls.push(['limit', n]); return Promise.resolve({ data: rows, error }); } };
  return { calls, from(table) { calls.push(['from', table]); return query; }, rpc: async () => ({ data: [], error: null }) };
}

test('the opportunities route lists open jobs soonest first, says so honestly when there are none, and never reads the email column', async () => {
  const db = fakeDb([emailRfq(), formalTender({ first_deadline: '2026-12-01T10:00:00Z' })]);
  const list = await openOpportunities(db, NOW);
  assert.deepEqual(list.map(o => o.id), ['11111111-1111-4111-8111-111111111111']);
  assert.deepEqual(db.calls.find(c => c[0] === 'from'), ['from', 'market_demand_leads']);
  assert.doesNotMatch(db.calls.find(c => c[0] === 'select')[1], /response_email|match_preview/);
  assert.deepEqual(db.calls.find(c => c[0] === 'order'), ['order', 'first_deadline', { ascending: true }]);
  // Never cached past the soonest deadline, and never served stale.
  const soon = toOpportunity(emailRfq({ first_deadline: new Date(NOW.getTime() + 30_000).toISOString() }));
  assert.equal(cacheSecondsFor([soon, toOpportunity(emailRfq())], NOW), 30);
  assert.equal(cacheSecondsFor([toOpportunity(emailRfq())], NOW), 60);
  assert.equal(cacheSecondsFor([], NOW), 60);
  assert.equal(cacheSecondsFor([toOpportunity(emailRfq({ first_deadline: new Date(NOW.getTime() + 400).toISOString() }))], NOW), 0);
  for (const [rows, error, status, count] of [[[emailRfq({ first_deadline: '2099-01-01T00:00:00Z' })], null, 200, 1], [[], null, 200, 0], [null, { message: 'down' }, 503, null]]) {
    const app = express(); app.use('/api/public/market', createPublicMarketRouter(fakeDb(rows, error)));
    const server = app.listen(0);
    try {
      const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/public/market/opportunities');
      assert.equal(res.status, status);
      if (count != null) {
        const body = await res.json(); assert.equal(body.opportunities.length, count);
        assert.equal(res.headers.get('cache-control'), 'public, max-age=60, s-maxage=60');
        assert.doesNotMatch(res.headers.get('cache-control'), /stale/);
      }
    } finally { server.close(); }
  }
  const closing = express(); closing.use('/api/public/market', createPublicMarketRouter(fakeDb([emailRfq({ first_deadline: new Date(Date.now() + 20_000).toISOString() })])));
  const server = closing.listen(0);
  try {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/public/market/opportunities');
    const age = Number(res.headers.get('cache-control').match(/max-age=(\d+)/)[1]);
    assert.ok(age <= 20, 'A job closing in 20 seconds is cached for at most 20 seconds');
  } finally { server.close(); }
});

test('a reported tender’s brief page says Ellie hasn’t checked the buyer’s notice', () => {
  const html = renderDealPage({ id: '5af153f8-0edd-4c9f-b245-0a7f19d8058c', headline: 'Utility launches 300 MW battery tender', deal_type: 'TENDER',
    tender_deadline: 'December 30, 2026', source_url: 'https://news.example.com/tender', publisher: 'Example News', published_at: '2026-12-10T11:00:00Z' });
  assert.match(html, /<dt>Buyer’s notice<\/dt><dd>Not checked by Ellie yet\./);
  assert.doesNotMatch(renderDealPage({ id: '5af153f8-0edd-4c9f-b245-0a7f19d8058c', headline: 'Loan', deal_type: 'FINANCING' }), /Buyer’s notice/);
});

// Fictional switch values only; nothing here is a real key or address.
const READY_ENV = { MARKET_SOURCING_REQUESTS_ENABLED: 'true', RESEND_SOURCING_API_KEY: 're_test', MARKET_SOURCING_FROM: 'Ellie <ellie@example.test>',
  MARKET_SOURCING_REPLY_DOMAIN: 'replies.example.test', MARKET_SOURCING_WORKER_ENABLED: 'true', MARKET_SOURCING_SEND_ENABLED: 'true',
  MARKET_SOURCING_INBOUND_ENABLED: 'true', RESEND_SOURCING_WEBHOOK_SECRET: 'whsec_test' };

test('"Find equipment" waits until a request can be carried through to an answer, not only accepted', async () => {
  assert.equal(sourcingCarriesThrough(READY_ENV, 1), true);
  assert.equal(sourcingCarriesThrough(READY_ENV, 0), false, 'No supplier source Ellie may read');
  for (const off of ['MARKET_SOURCING_REQUESTS_ENABLED', 'MARKET_SOURCING_WORKER_ENABLED', 'MARKET_SOURCING_SEND_ENABLED', 'MARKET_SOURCING_INBOUND_ENABLED', 'RESEND_SOURCING_WEBHOOK_SECRET']) {
    assert.equal(sourcingCarriesThrough({ ...READY_ENV, [off]: '' }, 3), false, off);
  }
  const status = async (env, sources) => {
    const store = { permittedSources: async () => { if (sources instanceof Error) throw sources; return Array.from({ length: sources }, (_, i) => ({ id: String(i) })); } };
    const app = express(); app.use('/s', createPublicMarketSourcingRouter(null, { env, store }));
    const server = app.listen(0);
    try { return await (await fetch('http://127.0.0.1:' + server.address().port + '/s/status')).json(); } finally { server.close(); }
  };
  const today = await status({}, 0);
  assert.deepEqual([today.open, today.ready], [false, false], 'Today: sourcing off');
  const formOnly = await status({ ...READY_ENV, MARKET_SOURCING_WORKER_ENABLED: 'false' }, 2);
  assert.deepEqual([formOnly.open, formOnly.ready], [true, false], 'A form that accepts requests but goes nowhere does not count');
  assert.deepEqual([(await status(READY_ENV, 0)).ready, (await status(READY_ENV, 2)).ready, (await status(READY_ENV, new Error('down'))).ready], [false, true, false]);
});


test('only safe buyer-origin structured equipment metadata is exposed for an existing verified opportunity',()=>{
 const lead=emailRfq();const own=htmlEquipmentRequirements('<table><tr><th>Description</th><th>Model</th><th>Qty</th><th>Unit</th></tr><tr><td>Hybrid inverter</td><td>PMP482505012</td><td>4</td><td>Each</td></tr></table>',lead.buyer_notice_url);
 lead.checks[0].equipment={...own,rows:[...own.rows,{...own.rows[0],sourceUrl:'https://elsewhere.example/secret.pdf'},{...own.rows[0],description:'contact secret@example.test for Solar equipment'}]};
 const o=toOpportunity(lead,NOW);assert.equal(o.equipment.length,1);
 assert.equal(toOpportunity(lead,new Date(NOW.getTime()+25*3600000)).equipment,undefined,'old source quantities are not presented as current');assert.equal(o.equipment[0].quantity,4);
 assert.equal(o.equipment[0].model,'PMP482505012');assert.doesNotMatch(JSON.stringify(o),/secret@example|elsewhere/);
 assert.equal(isOpenOpportunity({...lead,status:'REVIEW'},NOW),false);
});
