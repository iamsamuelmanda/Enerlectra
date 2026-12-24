import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { drainRelayedWebhooks } from '../server/src/services/webhookRelayDrain.ts';

const row = (id, path, body, headers = { 'x-hub-signature-256': 'sha256=' + 'a'.repeat(64), 'content-type': 'application/json' }) =>
  ({ id, path, headers, body_base64: Buffer.from(body).toString('base64') });

function fakeDb(rows) {
  const finished = [];
  return { finished, rpc: async (name, args) => {
    if (name === 'claim_relayed_webhooks') return { data: rows, error: null };
    if (name === 'finish_relayed_webhook') { finished.push(args); return { error: null }; }
    throw new Error('unexpected ' + name);
  } };
}

test('each relayed notification goes through the server route with its original bytes and signature', async () => {
  const db = fakeDb([row('a', '/api/integrations/whatsapp/webhook', '{"object":"whatsapp_business_account"}')]);
  const calls = [];
  const result = await drainRelayedWebhooks(db, 'http://127.0.0.1:4000', async (url, init) => { calls.push({ url, init }); return { status: 200 }; });
  assert.equal(calls[0].url, 'http://127.0.0.1:4000/api/integrations/whatsapp/webhook');
  assert.equal(calls[0].init.body.toString(), '{"object":"whatsapp_business_account"}');
  assert.equal(calls[0].init.headers['x-hub-signature-256'], 'sha256=' + 'a'.repeat(64));
  assert.deepEqual(db.finished, [{ p_id: 'a', p_status: 200 }]);
  assert.deepEqual(result, { delivered: 1, refused: 0, retried: 0 });
});

test('refusals are final; server errors and outages are retried', async () => {
  const db = fakeDb([
    row('refused', '/api/integrations/mobile-money/lenco', '{}'),
    row('busy', '/api/integrations/mobile-money/lenco', '{}'),
    row('down', '/api/integrations/mobile-money/lenco', '{}'),
    row('odd-path', '/api/organization/billing', '{}'),
  ]);
  const answers = { refused: 401, busy: 503 };
  let i = 0; const order = ['refused', 'busy', 'down'];
  const result = await drainRelayedWebhooks(db, 'http://x', async () => { const id = order[i++]; if (id === 'down') throw new Error('ECONNREFUSED'); return { status: answers[id] }; });
  assert.deepEqual(db.finished.map(f => [f.p_id, f.p_status]), [['refused', 401], ['busy', 503], ['down', 0], ['odd-path', 404]]);
  assert.deepEqual(result, { delivered: 0, refused: 2, retried: 2 });
  assert.equal(i, 3, 'a path outside the three notification routes is never called');
});

test('the migration lets the Worker only add notifications, never read them', async () => {
  const sql = await readFile(new URL('../supabase/v2/migrations/259_webhook_relay_inbox.sql', import.meta.url), 'utf8');
  assert.match(sql, /grant execute on function public\.relay_webhook\(text, text, text, jsonb, text\) to anon;/);
  assert.match(sql, /revoke all on public\.webhook_relay_inbox from anon, authenticated;/);
  assert.match(sql, /grant execute on function public\.claim_relayed_webhooks\(integer\) to service_role;/);
  assert.doesNotMatch(sql, /claim_relayed_webhooks\(integer\) to anon/);
  assert.match(sql, /secret_sha256 = encode\(extensions\.digest\(p_secret, 'sha256'\), 'hex'\)/, 'only a hash of the relay secret is stored');
});
