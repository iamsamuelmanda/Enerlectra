import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { followerEmail, followConfig, requestFollow, confirmFollow, mondayOf, lusakaMidnight, pickDeals, groundedIntro, buildDigest,
  prepareDigest, decideDigest, sendApprovedDigest, followTick, tokenHash, sameToken, CONSENT_TEXT } from '../server/src/services/marketFollow.ts';
import { createPublicMarketFollowRouter } from '../server/src/routes/publicMarketFollow.ts';
import { startFollow } from '../website/market/market-follow.js';

// A tiny in-memory stand-in for the Supabase query builder: only what marketFollow uses.
function fakeDb(tables = {}, rpcRows = []) {
  const store = { market_followers: [], market_digests: [], ...tables };
  let ids = 0;
  const from = (name) => {
    const rows = store[name];
    const q = { filters: [], op: 'select', patch: null, wantRows: false, countOnly: false };
    const match = (r) => q.filters.every(f => f(r));
    const run = () => {
      if (q.op === 'insert') {
        const row = { id: `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`, created_at: new Date().toISOString(), ...q.patch };
        if (name === 'market_digests' && rows.some(r => r.week_of === row.week_of)) return { data: null, error: { message: 'duplicate' } };
        rows.push(row); return { data: [row], error: null };
      }
      const hit = rows.filter(match);
      if (q.op === 'update') { hit.forEach(r => Object.assign(r, q.patch)); return { data: hit, error: null }; }
      if (q.op === 'delete') { for (const r of hit) rows.splice(rows.indexOf(r), 1); return { data: hit, error: null }; }
      return { data: hit, error: null, count: hit.length };
    };
    const api = {
      select(_cols, opts) { if (q.op === 'select') q.countOnly = Boolean(opts?.head); q.wantRows = true; return api; },
      insert(row) { q.op = 'insert'; q.patch = row; return api; },
      update(patch) { q.op = 'update'; q.patch = patch; return api; },
      delete() { q.op = 'delete'; return api; },
      eq(k, v) { q.filters.push(r => r[k] === v); return api; },
      gte(k, v) { q.filters.push(r => r[k] != null && r[k] >= v); return api; },
      lt(k, v) { q.filters.push(r => r[k] != null && r[k] < v); return api; },
      async maybeSingle() { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
      async single() { const r = run(); return { data: r.data?.[0] ?? null, error: r.error ?? (r.data?.length ? null : { message: 'none' }) }; },
      then(resolve, reject) { const r = run(); return Promise.resolve(q.countOnly ? { count: r.count ?? 0, error: r.error } : r).then(resolve, reject); },
    };
    return api;
  };
  return { store, from, rpc: async () => ({ data: rpcRows, error: null }) };
}

function fakeResend(status = 200) {
  const calls = [];
  const resend = async (method, path, body, key) => { calls.push({ method, path, body, key });
    if (method === 'PATCH' && path.startsWith('/contacts/')) return { status: 404, body: {} };
    return { status, body: { id: 'prov_1' } }; };
  return { calls, resend };
}
const config = { apiKey: 're_test', segmentId: 'seg_1', from: 'Enerlectra Market <market@news.example.com>', replyTo: null, reviewer: 'owner@example.com', site: 'https://enerlectra.com' };

test('only plain email addresses are accepted', () => {
  assert.equal(followerEmail('  Mary@Solar.co.zm '), 'mary@solar.co.zm');
  for (const bad of ['mary', 'mary@', '@x.com', 'a@b', 'a..b@x.com', 'a@x.c', 'a b@x.com', '<a@x.com>', 42, 'a@-x.com']) assert.equal(followerEmail(bad), null, String(bad));
});

test('the sign-up stays closed until the email provider is configured', () => {
  assert.equal(followConfig({}), null);
  assert.equal(followConfig({ RESEND_API_KEY: 'k', RESEND_MARKET_SEGMENT_ID: 's' }), null);
  assert.equal(followConfig({ RESEND_API_KEY: 'k', RESEND_MARKET_SEGMENT_ID: 's', MARKET_FOLLOW_FROM: 'f', MARKET_FOLLOW_DISABLED: 'true' }), null);
  const cfg = followConfig({ RESEND_API_KEY: 'k', RESEND_MARKET_SEGMENT_ID: 's', MARKET_FOLLOW_FROM: 'f', MARKET_DIGEST_REVIEWER: 'not an email' });
  assert.equal(cfg.reviewer, null); assert.equal(cfg.site, 'https://enerlectra.com');
});

test('signing up sends one confirmation and keeps only a hash of its token', async () => {
  const db = fakeDb(); const { calls, resend } = fakeResend();
  const now = new Date('2026-12-18T10:00:00Z');
  await requestFollow({ db, config, resend, now: () => now }, { email: 'Mary@Solar.co.zm', page: '/market/deal/abc' });
  const [row] = db.store.market_followers;
  assert.equal(row.address, 'mary@solar.co.zm'); assert.equal(row.status, 'PENDING'); assert.equal(row.consent_text, CONSENT_TEXT);
  assert.equal(row.signup_page, '/market/deal/abc');
  assert.equal(calls.length, 1); assert.equal(calls[0].path, '/emails');
  const token = calls[0].body.text.match(/t=([\w-]+)/)[1];
  assert.equal(row.confirm_token_hash, tokenHash(token)); assert.ok(!JSON.stringify(row).includes(token));
  // Asking again the same day sends nothing more; a fourth request ever sends nothing.
  await requestFollow({ db, config, resend, now: () => now }, { email: 'mary@solar.co.zm' });
  assert.equal(calls.length, 1);
  await requestFollow({ db, config, resend, now: () => new Date('2026-12-20T10:00:00Z') }, { email: 'mary@solar.co.zm' });
  assert.equal(calls.length, 2);
  row.confirm_requests = 3;
  await requestFollow({ db, config, resend, now: () => new Date('2026-12-25T10:00:00Z') }, { email: 'mary@solar.co.zm' });
  assert.equal(calls.length, 2);
  await assert.rejects(requestFollow({ db, config, resend }, { email: 'nope' }), /MARKET_FOLLOW_EMAIL_INVALID/);
});

test('the daily cap protects the free email allowance', async () => {
  const now = new Date('2026-12-18T10:00:00Z');
  const db = fakeDb({ market_followers: Array.from({ length: 2 }, (_, i) => ({ id: 'x' + i, channel: 'EMAIL', address: `p${i}@x.com`, status: 'PENDING', confirm_sent_at: '2026-12-18T09:00:00.000Z' })) });
  const { resend } = fakeResend();
  await assert.rejects(requestFollow({ db, config, resend, now: () => now, env: { MARKET_FOLLOW_DAILY_CONFIRMS: '2' } }, { email: 'new@x.com' }), /MARKET_FOLLOW_BUSY/);
});

test('confirming adds the address to the Market segment, once, and old links expire', async () => {
  const db = fakeDb(); const { calls, resend } = fakeResend();
  const t0 = new Date('2026-12-18T10:00:00Z');
  await requestFollow({ db, config, resend, now: () => t0 }, { email: 'eugene@ds.co.zm' });
  const token = calls[0].body.text.match(/t=([\w-]+)/)[1];
  assert.equal(await confirmFollow({ db, config, resend, now: () => t0 }, 'wrong-token-wrong-token-xx'), 'INVALID');
  assert.equal(await confirmFollow({ db, config, resend, now: () => t0 }, token), 'CONFIRMED');
  assert.equal(db.store.market_followers[0].status, 'CONFIRMED');
  const created = calls.find(c => c.method === 'POST' && c.path === '/contacts');
  assert.deepEqual(created.body, { email: 'eugene@ds.co.zm', unsubscribed: false, segments: [{ id: 'seg_1' }] });
  assert.equal(await confirmFollow({ db, config, resend, now: () => t0 }, token), 'ALREADY');
  const db2 = fakeDb(); const r2 = fakeResend();
  await requestFollow({ db: db2, config, resend: r2.resend, now: () => t0 }, { email: 'late@x.com' });
  const late = r2.calls[0].body.text.match(/t=([\w-]+)/)[1];
  assert.equal(await confirmFollow({ db: db2, config, resend: r2.resend, now: () => new Date('2026-12-26T10:00:00Z') }, late), 'INVALID');
});

test('weeks run Monday to Monday in Lusaka time', () => {
  assert.equal(mondayOf(new Date('2026-12-20T15:00:00Z')), '2026-12-14'); // Sunday 17:00 Lusaka
  assert.equal(mondayOf(new Date('2026-12-20T22:30:00Z')), '2026-12-21'); // Monday 00:30 Lusaka
  assert.equal(lusakaMidnight('2026-12-21').toISOString(), '2026-12-20T22:00:00.000Z');
});

const deals = [
  { id: 'd1', headline: 'AfDB approves $400m for Nigeria grid', summary: 'The African Development Bank approved $400 million.', deal_type: 'FINANCING', amount_text: '$400 million', amount_usd: 400000000, countries: ['Nigeria'], parties: ['African Development Bank'], published_at: '2026-12-16T08:00:00Z' },
  { id: 'd2', headline: 'Zambia opens 100 MW solar tender', summary: 'ZESCO opened a tender for 100 MW.', deal_type: 'TENDER', amount_text: null, amount_usd: null, countries: ['Zambia'], parties: ['ZESCO'], published_at: '2026-12-17T08:00:00Z' },
  { id: 'old', headline: 'Old deal', published_at: '2026-12-01T08:00:00Z' },
];

test('the week keeps only its own deals, biggest first', () => {
  const picked = pickDeals(deals, new Date('2026-12-13T22:00:00Z'), new Date('2026-12-20T22:00:00Z'));
  assert.deepEqual(picked.map(d => d.id), ['d1', 'd2']);
});

test("Ellie's opening is kept only when it says nothing the cards don't", () => {
  const week = deals.slice(0, 2);
  assert.equal(groundedIntro('The African Development Bank approved $400 million for Nigeria. Zambia opened a 100 MW tender.', week),
    'The African Development Bank approved $400 million for Nigeria. Zambia opened a 100 MW tender.');
  assert.equal(groundedIntro('The bank approved $500 million for Nigeria.', week), null, 'an invented number');
  assert.equal(groundedIntro('Big week. Siemens joined the Nigeria deal.', week), null, 'an invented name');
  assert.equal(groundedIntro('Enerlectra customers should look at Zambia.', week), null);
  assert.equal(groundedIntro('See https://x.com for Zambia.', week), null);
});

test('the weekly email links each deal on Market, escapes text and carries the unsubscribe link', () => {
  const evil = [{ ...deals[0], headline: 'Deal <script>alert(1)</script>' }, deals[1]];
  const d = buildDigest({ weekOf: '2026-12-21', deals: evil, intro: null, site: 'https://enerlectra.com', total: 5 });
  assert.match(d.subject, /^5 new deals on Enerlectra Market: Deal <script>/);
  assert.ok(!d.html.includes('<script>')); assert.ok(d.html.includes('&lt;script&gt;'));
  assert.ok(d.html.includes('https://enerlectra.com/market/deal/d1?utm_source=market-email&amp;utm_medium=email&amp;utm_campaign=weekly-2026-12-21'));
  assert.ok(d.html.includes('{{{RESEND_UNSUBSCRIBE_URL}}}')); assert.ok(d.text.includes('{{{RESEND_UNSUBSCRIBE_URL}}}'));
  assert.ok(d.html.includes('See 3 more on Market')); assert.ok(d.html.includes('African Development Bank, ZESCO'));
  assert.deepEqual(d.dealIds, ['d1', 'd2']);
});

test('Sunday makes one draft and sends the reviewer a preview; nothing goes to subscribers', async () => {
  const db = fakeDb({}, deals); const { calls, resend } = fakeResend();
  const adapter = { complete: async () => ({ content: 'Zambia opened a 100 MW tender. Nigeria got $400 million.' }) };
  const now = new Date('2026-12-20T15:00:00Z');
  const first = await prepareDigest({ db, config, resend, adapter, model: 'm', now: () => now }, '2026-12-21');
  assert.equal(first.prepared, true); assert.equal(first.deals, 2);
  const [digest] = db.store.market_digests;
  assert.equal(digest.status, 'DRAFT'); assert.equal(digest.intro, 'Zambia opened a 100 MW tender. Nigeria got $400 million.');
  assert.equal(calls.length, 1); assert.deepEqual(calls[0].body.to, ['owner@example.com']);
  assert.ok(!calls.some(c => c.path === '/broadcasts'));
  assert.equal((await prepareDigest({ db, config, resend, adapter, model: 'm', now: () => now }, '2026-12-21')).reason, 'EXISTS');
  const empty = fakeDb({}, []);
  await prepareDigest({ db: empty, config, resend, adapter: null, now: () => now }, '2026-12-21');
  assert.equal(empty.store.market_digests[0].status, 'SKIPPED');
});

test('only an approved email is sent, once, and an unapproved one never goes late', async () => {
  const db = fakeDb({}, deals); const { calls, resend } = fakeResend();
  const sunday = new Date('2026-12-20T15:00:00Z');
  await prepareDigest({ db, config, resend, adapter: null, now: () => sunday }, '2026-12-21');
  const token = calls[0].body.text.match(/t=([\w-]+)/)[1], id = db.store.market_digests[0].id;
  const monday = new Date('2026-12-21T06:00:00Z'); // 08:00 Lusaka
  assert.deepEqual(await sendApprovedDigest({ db, config, resend, now: () => monday }, '2026-12-21'), { sent: false }, 'not approved yet');
  assert.equal(await decideDigest({ db, config, resend, now: () => sunday }, id, 'bad-token-bad-token-bad', 'approve'), 'INVALID');
  assert.equal(await decideDigest({ db, config, resend, now: () => sunday }, id, token, 'approve'), 'APPROVED');
  assert.equal(await decideDigest({ db, config, resend, now: () => sunday }, id, token, 'skip'), 'ALREADY');
  assert.deepEqual(await sendApprovedDigest({ db, config, resend, now: () => monday }, '2026-12-21'), { sent: true });
  const broadcast = calls.find(c => c.path === '/broadcasts');
  assert.equal(broadcast.body.segment_id, 'seg_1'); assert.equal(broadcast.body.send, true); assert.ok(broadcast.key.startsWith('market-weekly-'));
  assert.equal(db.store.market_digests[0].status, 'SENT'); assert.equal(db.store.market_digests[0].provider_ref, 'prov_1');
  assert.deepEqual(await sendApprovedDigest({ db, config, resend, now: () => monday }, '2026-12-21'), { sent: false }, 'never twice');
  // A draft nobody approved: too late after Monday, then expired.
  const db2 = fakeDb({}, deals); const r2 = fakeResend();
  await prepareDigest({ db: db2, config, resend: r2.resend, adapter: null, now: () => sunday }, '2026-12-21');
  const t2 = r2.calls[0].body.text.match(/t=([\w-]+)/)[1];
  assert.equal(await decideDigest({ db: db2, config, resend: r2.resend, now: () => new Date('2026-12-22T09:00:00Z') }, db2.store.market_digests[0].id, t2, 'approve'), 'TOO_LATE');
  await followTick({ db: db2, config, resend: r2.resend, adapter: null, now: () => new Date('2026-12-23T09:00:00Z') });
  assert.equal(db2.store.market_digests[0].status, 'EXPIRED');
  assert.ok(!r2.calls.some(c => c.path === '/broadcasts'));
});

test('a failed send is recorded and not retried by itself', async () => {
  const db = fakeDb({ market_digests: [{ id: 'g1', week_of: '2026-12-21', status: 'APPROVED', subject: 's', html: 'h', text_body: 't' }] });
  const { resend } = fakeResend(500);
  assert.deepEqual(await sendApprovedDigest({ db, config, resend, now: () => new Date('2026-12-21T06:00:00Z') }, '2026-12-21'), { sent: false });
  assert.equal(db.store.market_digests[0].status, 'FAILED');
});

test('tokens compare safely', () => {
  assert.equal(sameToken('a'.repeat(30), tokenHash('a'.repeat(30))), true);
  assert.equal(sameToken('a'.repeat(30), tokenHash('b'.repeat(30))), false);
  assert.equal(sameToken('short', tokenHash('short')), false);
  assert.equal(sameToken('a'.repeat(30), null), false);
});

async function serve(db, env, resend) {
  const app = express(); app.use(express.json());
  app.use('/api/public/market/follow', createPublicMarketFollowRouter(db, { env, resend }));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  return { url: `http://127.0.0.1:${server.address().port}/api/public/market/follow`, close: () => server.close() };
}
const openEnv = { RESEND_API_KEY: 'k', RESEND_MARKET_SEGMENT_ID: 'seg_1', MARKET_FOLLOW_FROM: 'Market <m@x.com>' };

test('routes: closed without configuration, honeypot, confirm only by button', async () => {
  const closed = await serve(fakeDb(), {}, fakeResend().resend);
  try {
    assert.deepEqual(await (await fetch(closed.url + '/status')).json(), { open: false, consent: CONSENT_TEXT });
    assert.equal((await fetch(closed.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":"a@x.com"}' })).status, 503);
  } finally { closed.close(); }
  const db = fakeDb(); const r = fakeResend();
  const open = await serve(db, openEnv, r.resend);
  try {
    assert.equal((await (await fetch(open.url + '/status')).json()).open, true);
    const noTable = await serve({ from: () => ({ select: () => Promise.resolve({ error: { message: 'relation does not exist' } }) }) }, openEnv, r.resend);
    try { assert.equal((await (await fetch(noTable.url + '/status')).json()).open, false, 'closed until migration 263 is applied'); } finally { noTable.close(); }
    const bot = await fetch(open.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":"a@x.com","website":"spam"}' });
    assert.equal(bot.status, 202); assert.equal(db.store.market_followers.length, 0);
    const bad = await fetch(open.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":"nope"}' });
    assert.equal(bad.status, 400); assert.equal((await bad.json()).code, 'MARKET_FOLLOW_EMAIL_INVALID');
    assert.equal((await fetch(open.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":"a@x.com"}' })).status, 202);
    const token = r.calls[0].body.text.match(/t=([\w-]+)/)[1];
    const view = await fetch(open.url + '/confirm?t=' + token);
    assert.equal(view.status, 200); assert.match(await view.text(), /<button class="btn dark" type="submit">Confirm<\/button>/);
    assert.equal(db.store.market_followers[0].status, 'PENDING', 'opening the link alone confirms nothing');
    const done = await fetch(open.url + '/confirm', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 't=' + token });
    assert.equal(done.status, 200); assert.match(await done.text(), /You’re signed up/);
    assert.equal(db.store.market_followers[0].status, 'CONFIRMED');
    assert.equal((await fetch(open.url + '/review?d=00000000-0000-4000-8000-000000000099&t=' + 'x'.repeat(30))).status, 404);
  } finally { open.close(); }
});

// A hand-made stand-in for the few DOM calls the box makes (no browser or jsdom in CI).
function fakePage(placeCount = 1) {
  const el = () => ({ textContent: '', hidden: false, disabled: false, children: [], listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; }, replaceChildren(...kids) { this.children = kids; },
    querySelector(sel) { this.found ??= {}; return (this.found[sel] ??= el()); } });
  const places = Array.from({ length: placeCount }, () => ({ ...el(), hidden: true }));
  const doc = { querySelectorAll: () => places, createElement: () => ({ ...el(), set innerHTML(v) { this.html = v; } }) };
  return { doc, places };
}

test('the box appears only when the sign-up is open', async () => {
  const closedPage = fakePage();
  assert.equal(await startFollow(closedPage.doc, async () => ({ ok: true, json: async () => ({ open: false }) }), '/market/'), 0);
  assert.equal(closedPage.places[0].hidden, true); assert.equal(closedPage.places[0].children.length, 0);
  const downPage = fakePage();
  assert.equal(await startFollow(downPage.doc, async () => { throw new Error('offline'); }, '/market/'), 0);
  assert.equal(downPage.places[0].hidden, true);
  const openPage = fakePage();
  assert.equal(await startFollow(openPage.doc, async () => ({ ok: true, json: async () => ({ open: true, consent: CONSENT_TEXT }) }), '/market/deal/x'), 1);
  const [place] = openPage.places, [form] = place.children;
  assert.equal(place.hidden, false);
  assert.match(form.html, /type="email"/); assert.match(form.html, /name="website"/);
  assert.equal(form.querySelector('.market-follow-consent').textContent, CONSENT_TEXT + ' We email you once to confirm first.');
  assert.equal(typeof form.listeners.submit, 'function');
});
