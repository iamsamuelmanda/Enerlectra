import { createHmac, timingSafeEqual } from 'node:crypto';
import { SMS_MAX_LENGTH } from './smsOutboundMessaging.js';

/**
 * Business phone: the company's own Android phone and SIM send and receive its SMS.
 *
 * The company installs the open-source "SMS Gateway for Android" app (Apache-2.0) on a
 * phone with its business SIM and turns on its Cloud Server mode. Enerlectra then uses
 * the company's own cloud login to send texts through that phone, and the phone posts
 * customer replies and delivery results back to Enerlectra.
 *
 * Nothing here is Enerlectra's account: the SIM, its airtime and the app login all
 * belong to the company. A self-hosted gateway server works the same way.
 */
export const PHONE_SMS_PROVIDER_KEY = 'PHONE_SMS_GATEWAY';
export const PHONE_GATEWAY_CLOUD_URL = 'https://api.sms-gate.app/3rdparty/v1';
export const PHONE_WEBHOOK_EVENTS = ['sms:received', 'sms:sent', 'sms:delivered', 'sms:failed', 'system:ping'] as const;
/** The phone checks in this often, so Enerlectra can tell when it goes quiet. */
export const PHONE_HEARTBEAT_SECONDS = 600;
/** Webhooks older or newer than this are refused, so a captured one can't be replayed later. */
export const PHONE_WEBHOOK_MAX_AGE_SECONDS = 300;

export interface PhoneGatewayCredentials {
  username: string;
  password: string;
  signingKey: string | null;
  simNumber: 1 | 2 | 3 | null;
  serverUrl: string;
}

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Only https servers on a public host name; no IP addresses or local names. */
export function phoneGatewayServerUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return PHONE_GATEWAY_CLOUD_URL;
  if (typeof value !== 'string' || value.length > 200) return null;
  let url: URL;
  try { url = new URL(value.trim()); } catch { return null; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || /^[0-9.]+$/.test(host) ||
      host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
  const path = url.pathname.replace(/\/+$/, '');
  return url.origin + (path || '/3rdparty/v1');
}

export function parsePhoneGatewayCredentials(value: Record<string, unknown>): PhoneGatewayCredentials {
  const username = typeof value.username === 'string' ? value.username.trim() : '';
  const password = typeof value.password === 'string' ? value.password.trim() : '';
  const signingKey = typeof value.signing_key === 'string' ? value.signing_key.trim() : '';
  const sim = value.sim_number === undefined || value.sim_number === null || value.sim_number === '' ? null : Number(value.sim_number);
  const serverUrl = phoneGatewayServerUrl(value.server_url);
  if (!/^[A-Za-z0-9_.@+-]{1,100}$/.test(username) || password.length < 4 || password.length > 200 || /\s/.test(password)) {
    throw new Error('PHONE_GATEWAY_CREDENTIALS_INVALID');
  }
  if (signingKey && (signingKey.length < 6 || signingKey.length > 200 || /\s/.test(signingKey))) throw new Error('PHONE_GATEWAY_SIGNING_KEY_INVALID');
  if (sim !== null && sim !== 1 && sim !== 2 && sim !== 3) throw new Error('PHONE_GATEWAY_SIM_INVALID');
  if (!serverUrl) throw new Error('PHONE_GATEWAY_SERVER_URL_INVALID');
  return { username, password, signingKey: signingKey || null, simNumber: sim as 1 | 2 | 3 | null, serverUrl };
}

/** What is stored, encrypted. */
export function storedPhoneGatewayCredentials(c: PhoneGatewayCredentials): Record<string, string> {
  return {
    username: c.username, password: c.password,
    ...(c.signingKey ? { signing_key: c.signingKey } : {}),
    ...(c.simNumber ? { sim_number: String(c.simNumber) } : {}),
    ...(c.serverUrl !== PHONE_GATEWAY_CLOUD_URL ? { server_url: c.serverUrl } : {}),
  };
}

function authorization(c: PhoneGatewayCredentials) {
  return 'Basic ' + Buffer.from(c.username + ':' + c.password, 'utf8').toString('base64');
}

async function call(c: PhoneGatewayCredentials, path: string, init: RequestInit, fetcher: FetchLike) {
  return fetcher(c.serverUrl + path, {
    ...init,
    headers: { authorization: authorization(c), accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}) },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
}

export interface PhoneDevice { id: string; name: string; lastSeen: string | null }

/** Checks the login and returns the phones registered on it. */
export async function listPhoneGatewayDevices(c: PhoneGatewayCredentials, fetcher: FetchLike = fetch): Promise<PhoneDevice[]> {
  let response: Response;
  try { response = await call(c, '/devices', { method: 'GET' }, fetcher); }
  catch { throw new Error('PHONE_GATEWAY_UNREACHABLE'); }
  if (response.status === 401 || response.status === 403) throw new Error('PHONE_GATEWAY_AUTH_REJECTED');
  if (!response.ok) throw new Error('PHONE_GATEWAY_UNREACHABLE');
  let payload: unknown;
  try { payload = await response.json(); } catch { throw new Error('PHONE_GATEWAY_UNREACHABLE'); }
  if (!Array.isArray(payload)) throw new Error('PHONE_GATEWAY_UNREACHABLE');
  return payload.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const d = item as Record<string, unknown>;
    if (typeof d.id !== 'string' || !d.id) return [];
    return [{ id: d.id.slice(0, 64), name: typeof d.name === 'string' ? d.name.slice(0, 80) : 'Phone',
      lastSeen: typeof d.lastSeen === 'string' && Number.isFinite(Date.parse(d.lastSeen)) ? d.lastSeen : null }];
  });
}

/** Points the phone's notifications at Enerlectra. Stable ids, so connecting again replaces them. */
export async function registerPhoneGatewayWebhooks(c: PhoneGatewayCredentials, url: string, fetcher: FetchLike = fetch): Promise<void> {
  for (const event of PHONE_WEBHOOK_EVENTS) {
    let response: Response;
    try {
      response = await call(c, '/webhooks', { method: 'POST',
        body: JSON.stringify({ id: 'enerlectra-' + event.replace(':', '-'), url, event }) }, fetcher);
    } catch { throw new Error('PHONE_GATEWAY_UNREACHABLE'); }
    if (response.status === 401 || response.status === 403) throw new Error('PHONE_GATEWAY_AUTH_REJECTED');
    if (!response.ok) throw new Error('PHONE_GATEWAY_WEBHOOK_REJECTED');
  }
}

/** Asks the phone to check in every few minutes. Returns false if the service refused. */
export async function enablePhoneHeartbeat(c: PhoneGatewayCredentials, fetcher: FetchLike = fetch): Promise<boolean> {
  try {
    const response = await call(c, '/settings', { method: 'PATCH', body: JSON.stringify({ ping: { interval_seconds: PHONE_HEARTBEAT_SECONDS } }) }, fetcher);
    return response.ok;
  } catch { return false; }
}

export interface PhoneSendResult { messageId: string; state: string | null }

/**
 * Asks the phone to send one SMS. Our own message id is passed as the gateway's id,
 * so a repeated request for the same message can never send it twice.
 */
export async function sendPhoneGatewaySms(
  input: { recipientE164: string; text: string; messageId: string; credentials: PhoneGatewayCredentials },
  fetcher: FetchLike = fetch,
): Promise<PhoneSendResult> {
  const text = input.text.trim();
  if (!/^\+[1-9][0-9]{7,14}$/.test(input.recipientE164) || !text || text.length > SMS_MAX_LENGTH ||
      !/^[A-Za-z0-9_-]{1,36}$/.test(input.messageId)) throw new Error('SMS_OUTBOUND_PAYLOAD_INVALID');
  const c = input.credentials;
  let response: Response;
  try {
    response = await call(c, '/messages', { method: 'POST', body: JSON.stringify({
      id: input.messageId, textMessage: { text }, phoneNumbers: [input.recipientE164],
      withDeliveryReport: true, ttl: 6 * 60 * 60, ...(c.simNumber ? { simNumber: c.simNumber } : {}),
    }) }, fetcher);
  } catch {
    // The gateway may have queued it before the connection dropped.
    throw new Error('SMS_SEND_OUTCOME_UNKNOWN');
  }
  if (response.status === 401 || response.status === 403) throw new Error('SMS_PROVIDER_AUTH_REJECTED');
  // 409: this exact message was already queued earlier. It is the same message, not a second one.
  if (response.status === 409) return { messageId: input.messageId, state: null };
  // 503: the phone has not been online and its queue is full. Nothing was queued.
  if (response.status === 503) throw new Error('SMS_PROVIDER_REJECTED_PHONE_OFFLINE');
  if (response.status >= 400 && response.status < 500) throw new Error('SMS_PROVIDER_REJECTED_REQUEST');
  if (response.status !== 200 && response.status !== 201 && response.status !== 202) throw new Error('SMS_SEND_OUTCOME_UNKNOWN');
  let payload: Record<string, unknown> = {};
  try { const body = await response.json(); if (body && typeof body === 'object') payload = body as Record<string, unknown>; } catch { /* accepted */ }
  const state = typeof payload.state === 'string' ? payload.state : null;
  if (state === 'Failed') throw new Error('SMS_PROVIDER_REJECTED_FAILED');
  return { messageId: typeof payload.id === 'string' && payload.id ? payload.id.slice(0, 200) : input.messageId, state };
}

/**
 * The phone signs each notification: hex HMAC-SHA256 of the exact body bytes followed
 * by the X-Timestamp value, keyed with the signing key shown in the app's settings.
 */
export function phoneWebhookSignatureValid(signingKey: string, rawBody: Buffer, timestamp: string, signature: string, nowSeconds: number): boolean {
  if (!signingKey || !/^[0-9]{9,11}$/.test(timestamp) || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > PHONE_WEBHOOK_MAX_AGE_SECONDS) return false;
  const expected = createHmac('sha256', signingKey).update(rawBody).update(timestamp).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

/** Phone event -> communication_messages.delivery_status. */
export function phoneDeliveryStatus(event: unknown): 'SENT' | 'DELIVERED' | 'FAILED' | null {
  return event === 'sms:sent' ? 'SENT' : event === 'sms:delivered' ? 'DELIVERED' : event === 'sms:failed' ? 'FAILED' : null;
}

/** The address the phone posts to: the API's public address plus a per-connection key. */
export function phoneWebhookUrl(key: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const base = (env.PUBLIC_API_BASE_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9.-]+(:[0-9]+)?$/i.test(base)) return null;
  return base + '/api/customer-messages/phone/incoming?key=' + encodeURIComponent(key);
}
