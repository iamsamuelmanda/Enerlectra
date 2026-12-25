// Webhook relay (Cloudflare Workers Free).
//
// Accepts WhatsApp and payment notifications at Cloudflare and keeps them in Supabase until the
// API server processes them, so nothing is lost while the server is asleep, restarting or
// briefly blocked. It answers the provider straight away.
//
// It never decides anything about a notification. The exact bytes and signature headers are
// stored, and the API server verifies and routes each one with its existing code. The one check
// made here is Meta's signature, so junk aimed at the WhatsApp address is not stored at all.
//
// Secrets (set with `wrangler secret put`):
//   SUPABASE_URL                https://<project>.supabase.co
//   SUPABASE_ANON_KEY           the public anon/publishable key
//   RELAY_SECRET                random string; its sha256 is in private.webhook_relay_secret
//   WHATSAPP_APP_SECRET         Meta app secret (same as BYOC_WHATSAPP_APP_SECRET on the server)
//   WHATSAPP_VERIFY_TOKEN       Meta verify token (same as BYOC_WHATSAPP_VERIFY_TOKEN)

export const MAX_BODY_BYTES = 256 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEPT_HEADERS = ['content-type', 'x-hub-signature-256', 'x-lenco-signature', 'signature', 'signature-input', 'content-digest', 'x-request-id'];

/** Which provider a path belongs to, or null for anything else. */
export function routeOf(method, path) {
  if (path === '/api/integrations/whatsapp/webhook') return method === 'GET' ? 'WHATSAPP_VERIFY' : method === 'POST' ? 'WHATSAPP' : null;
  if (method !== 'POST') return null;
  if (path === '/api/integrations/mobile-money/lenco') return 'LENCO';
  const pawapay = path.match(/^\/api\/integrations\/mobile-money\/pawapay\/([^/]+)$/);
  if (pawapay && UUID.test(pawapay[1])) return 'PAWAPAY';
  return null;
}

const encoder = new TextEncoder();
function sameText(a, b) {
  const x = encoder.encode(a), y = encoder.encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export async function validMetaSignature(secret, body, header) {
  if (!secret || typeof header !== 'string' || !/^sha256=[a-f0-9]{64}$/.test(header)) return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, body));
  const hex = Array.from(mac, b => b.toString(16).padStart(2, '0')).join('');
  return sameText(hex, header.slice(7));
}

async function readBody(request) {
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) return null;
  const bytes = new Uint8Array(await request.arrayBuffer());
  return bytes.byteLength > 0 && bytes.byteLength <= MAX_BODY_BYTES ? bytes : null;
}

function base64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export async function store(env, provider, path, headers, bytes, fetchImpl = fetch) {
  const kept = {};
  for (const name of KEPT_HEADERS) { const value = headers.get(name); if (value !== null) kept[name] = value; }
  const response = await fetchImpl(env.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/rpc/relay_webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: env.SUPABASE_ANON_KEY, authorization: 'Bearer ' + env.SUPABASE_ANON_KEY },
    body: JSON.stringify({ p_secret: env.RELAY_SECRET, p_provider: provider, p_path: path, p_headers: kept, p_body_base64: base64(bytes) }),
  });
  if (!response.ok) return 'ERROR';
  const outcome = await response.json().catch(() => null);
  return typeof outcome === 'string' ? outcome : 'ERROR';
}

/**
 * Tells the API server that a notification is waiting, so it drains at once instead of on its next
 * check. Optional: set NUDGE_URL (https://<api host>/api/integrations/relay/nudge) and NUDGE_SECRET
 * (the same value as WEBHOOK_RELAY_NUDGE_SECRET on the server). A failed announcement changes
 * nothing for the provider: the notification is already stored and the server's own check finds it.
 */
export function announce(env, fetchImpl = fetch) {
  if (!env.NUDGE_URL || !env.NUDGE_SECRET) return null;
  return fetchImpl(env.NUDGE_URL, { method: 'POST', headers: { 'x-relay-nudge': env.NUDGE_SECRET } }).then(() => undefined, () => undefined);
}

export async function handle(request, env, fetchImpl = fetch, ctx = undefined) {
  const url = new URL(request.url);
  const route = routeOf(request.method, url.pathname);
  if (!route) return new Response('Not found', { status: 404 });
  if (route === 'WHATSAPP_VERIFY') {
    const mode = url.searchParams.get('hub.mode'), token = url.searchParams.get('hub.verify_token') ?? '', challenge = url.searchParams.get('hub.challenge');
    if (mode !== 'subscribe' || !challenge || !env.WHATSAPP_VERIFY_TOKEN || !sameText(token, env.WHATSAPP_VERIFY_TOKEN)) return new Response('Forbidden', { status: 403 });
    return new Response(challenge, { status: 200, headers: { 'content-type': 'text/plain' } });
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.RELAY_SECRET) return new Response('Not configured', { status: 503 });
  const bytes = await readBody(request);
  if (!bytes) return new Response('Bad request', { status: 400 });
  if (route === 'WHATSAPP' && !(await validMetaSignature(env.WHATSAPP_APP_SECRET, bytes, request.headers.get('x-hub-signature-256')))) return new Response('Unauthorized', { status: 401 });
  if (route === 'LENCO' && !request.headers.get('x-lenco-signature')) return new Response('Unauthorized', { status: 401 });
  // A failure to store answers 503, so the provider sends the notification again later.
  const outcome = await store(env, route, url.pathname, request.headers, bytes, fetchImpl).catch(() => 'ERROR');
  if (outcome === 'STORED') {
    const announcement = announce(env, fetchImpl);
    if (announcement) { if (ctx?.waitUntil) ctx.waitUntil(announcement); else await announcement; }
    return new Response('OK', { status: 200 });
  }
  if (outcome === 'INVALID') return new Response('Bad request', { status: 400 });
  return new Response('Try again', { status: 503 });
}

export default { fetch: (request, env, ctx) => handle(request, env, fetch, ctx) };
