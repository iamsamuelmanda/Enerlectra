import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handle, routeOf, MAX_BODY_BYTES } from './worker.mjs';

const env = { SUPABASE_URL: 'https://project.supabase.co/', SUPABASE_ANON_KEY: 'anon', RELAY_SECRET: 'r'.repeat(40), WHATSAPP_APP_SECRET: 'meta-secret', WHATSAPP_VERIFY_TOKEN: 'verify-me' };
const base = 'https://relay.example.workers.dev';
const pawapay = '/api/integrations/mobile-money/pawapay/3f2b8c1e-1d2a-4c3b-9a8e-7f6d5c4b3a21';

function supabase(answer = 'STORED', status = 200) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return new Response(JSON.stringify(answer), { status }); };
  return { calls, fetchImpl };
}
const signed = body => 'sha256=' + createHmac('sha256', env.WHATSAPP_APP_SECRET).update(body).digest('hex');

test('only the three notification addresses are answered', () => {
  assert.equal(routeOf('GET', '/api/integrations/whatsapp/webhook'), 'WHATSAPP_VERIFY');
  assert.equal(routeOf('POST', '/api/integrations/whatsapp/webhook'), 'WHATSAPP');
  assert.equal(routeOf('POST', '/api/integrations/mobile-money/lenco'), 'LENCO');
  assert.equal(routeOf('POST', pawapay), 'PAWAPAY');
  for (const [method, path] of [['GET', '/'], ['POST', '/api/integrations/events'], ['POST', '/api/integrations/mobile-money/pawapay/not-a-uuid'], ['PUT', '/api/integrations/mobile-money/lenco'], ['GET', '/api/integrations/mobile-money/lenco']])
    assert.equal(routeOf(method, path), null, method + ' ' + path);
});

test('Meta verification echoes the challenge only for the right token', async () => {
  const ok = await handle(new Request(base + '/api/integrations/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42'), env);
  assert.equal(ok.status, 200); assert.equal(await ok.text(), '42');
  const wrong = await handle(new Request(base + '/api/integrations/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42'), env);
  assert.equal(wrong.status, 403);
});

test('a signed WhatsApp notification is stored with its exact bytes and signature, then answered 200', async () => {
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
  const db = supabase();
  const res = await handle(new Request(base + '/api/integrations/whatsapp/webhook', { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-hub-signature-256': signed(body), cookie: 'secret' } }), env, db.fetchImpl);
  assert.equal(res.status, 200);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].url, 'https://project.supabase.co/rest/v1/rpc/relay_webhook');
  assert.equal(db.calls[0].init.headers.apikey, 'anon', 'only the public key is used');
  const sent = db.calls[0].body;
  assert.equal(sent.p_provider, 'WHATSAPP');
  assert.equal(sent.p_path, '/api/integrations/whatsapp/webhook');
  assert.equal(Buffer.from(sent.p_body_base64, 'base64').toString(), body, 'the bytes Meta signed are kept exactly');
  assert.equal(sent.p_headers['x-hub-signature-256'], signed(body));
  assert.equal(sent.p_headers.cookie, undefined, 'unrelated headers are dropped');
});

test('an unsigned or wrongly signed WhatsApp notification is refused and not stored', async () => {
  const db = supabase();
  for (const signature of [undefined, 'sha256=' + '0'.repeat(64)]) {
    const res = await handle(new Request(base + '/api/integrations/whatsapp/webhook', { method: 'POST', body: '{}', headers: signature ? { 'x-hub-signature-256': signature } : {} }), env, db.fetchImpl);
    assert.equal(res.status, 401);
  }
  assert.equal(db.calls.length, 0);
});

test('payment notifications are stored for the server to verify', async () => {
  const db = supabase();
  const lenco = await handle(new Request(base + '/api/integrations/mobile-money/lenco', { method: 'POST', body: '{"event":"collection.successful"}', headers: { 'x-lenco-signature': 'abc' } }), env, db.fetchImpl);
  assert.equal(lenco.status, 200);
  const noSignature = await handle(new Request(base + '/api/integrations/mobile-money/lenco', { method: 'POST', body: '{}' }), env, db.fetchImpl);
  assert.equal(noSignature.status, 401);
  const paw = await handle(new Request(base + pawapay, { method: 'POST', body: '{"depositId":"x"}' }), env, db.fetchImpl);
  assert.equal(paw.status, 200);
  assert.deepEqual(db.calls.map(call => call.body.p_provider), ['LENCO', 'PAWAPAY']);
});

test('when the notification cannot be stored the provider is told to try again', async () => {
  for (const db of [supabase('REFUSED'), supabase('STORED', 500), { fetchImpl: async () => { throw new Error('down'); } }]) {
    const res = await handle(new Request(base + '/api/integrations/mobile-money/lenco', { method: 'POST', body: '{}', headers: { 'x-lenco-signature': 'abc' } }), env, db.fetchImpl);
    assert.equal(res.status, 503);
  }
});

test('empty, oversized and unconfigured requests are refused', async () => {
  const db = supabase();
  const empty = await handle(new Request(base + pawapay, { method: 'POST', body: '' }), env, db.fetchImpl);
  assert.equal(empty.status, 400);
  const big = await handle(new Request(base + pawapay, { method: 'POST', body: 'x'.repeat(MAX_BODY_BYTES + 1) }), env, db.fetchImpl);
  assert.equal(big.status, 400);
  const unconfigured = await handle(new Request(base + pawapay, { method: 'POST', body: '{}' }), {}, db.fetchImpl);
  assert.equal(unconfigured.status, 503);
  assert.equal(db.calls.length, 0);
});
