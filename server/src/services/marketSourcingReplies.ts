import { randomBytes } from 'node:crypto';
import { Webhook } from 'svix';
import type { SupabaseClient } from '@supabase/supabase-js';

// Enerlectra Market sourcing: supplier replies to enquiries Ellie sent for a buyer (migration 264).
//
// Each enquiry gets its own Reply-To address, sr-<token>@<reply domain>. A supplier answers from
// their normal inbox, Resend receives the mail and posts an email.received event. We:
//   1. verify the event with Resend's signature scheme (Svix) on the raw body,
//   2. read the full message back from Resend's Receiving API (the event carries metadata only),
//   3. match it to exactly one enquiry by the alias it was addressed to, with the thread headers
//      and the sender as supporting evidence,
//   4. save it once, however many times Resend retries.
// Anything that is not a confident match is HELD for a person to review and is never attached to
// a buyer's request. The reply's text is the supplier's words: it is stored as data and nothing in
// it is acted on. Matching reads only the envelope (recipients, thread headers, sender), never the
// body, so text in a reply cannot steer it to another request.

export const REPLY_ALIAS_PREFIX = 'sr-';
const TOKEN = /^[a-z2-7]{32}$/;
const EMAIL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESEND_API = 'https://api.resend.com';
export const MAX_TEXT = 100_000;
export const MAX_HTML = 200_000;
const MAX_SUBJECT = 500;
const MAX_ADDRESSES = 50;

// Free mail providers: a supplier on one of these is matched by the exact address, not the domain.
const SHARED_MAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'outlook.com',
  'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'zoho.com', 'gmx.com', 'mail.com']);

export type SourcingInboundConfig = { webhookSecret: string; apiKey: string; replyDomain: string };

/** Closed unless switched on and fully configured. Kept apart from the newsletter's Resend settings. */
export function sourcingInboundConfig(env: NodeJS.ProcessEnv): SourcingInboundConfig | null {
  if (env.MARKET_SOURCING_INBOUND_ENABLED !== 'true') return null;
  const webhookSecret = env.RESEND_SOURCING_WEBHOOK_SECRET?.trim();
  const apiKey = env.RESEND_SOURCING_API_KEY?.trim();
  const replyDomain = env.MARKET_SOURCING_REPLY_DOMAIN?.trim().toLowerCase();
  if (!webhookSecret || !apiKey || !replyDomain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(replyDomain)) return null;
  return { webhookSecret, apiKey, replyDomain };
}

/** A new unguessable reply token (160 bits, base32). */
export function newReplyToken(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  const bytes = randomBytes(20);
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return out;
}

export function replyAliasFor(token: string, replyDomain: string): string {
  if (!TOKEN.test(token)) throw new Error('INVALID_REPLY_TOKEN');
  return `${REPLY_ALIAS_PREFIX}${token}@${replyDomain.toLowerCase()}`;
}

// ---------- Signature ----------

export type WebhookHeaders = { id?: string; timestamp?: string; signature?: string };

/** Resend signs webhooks with Svix. Throws if the signature, its age or the body is wrong. */
export function verifyResendWebhook(rawBody: Buffer | string, headers: WebhookHeaders, secret: string): unknown {
  if (!headers.id || !headers.timestamp || !headers.signature) throw new Error('MISSING_SIGNATURE_HEADERS');
  // svix 2.x verify() throws on failure and returns nothing, so the event is read from the same
  // raw bytes that were verified (never from a re-serialised body).
  new Webhook(secret).verify(rawBody, { 'svix-id': headers.id, 'svix-timestamp': headers.timestamp, 'svix-signature': headers.signature });
  return JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody) as unknown;
}

export function receivedEmailId(event: unknown): string | null {
  if (!isRecord(event) || event.type !== 'email.received' || !isRecord(event.data)) return null;
  const id = event.data.email_id;
  return typeof id === 'string' && EMAIL_ID.test(id) ? id.toLowerCase() : null;
}

// ---------- Receiving API ----------

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type ReceivedEmail = {
  id: string; from: string; to: string[]; cc: string[]; receivedFor: string[]; subject: string;
  messageId: string | null; inReplyTo: string[]; references: string[]; headers: Record<string, string>;
  text: string | null; html: string | null; authentication: { spf?: string; dkim?: string; dmarc?: string };
  attachments: Array<{ id: string; filename: string | null; content_type: string | null; size: number | null }>;
};

export async function fetchReceivedEmail(emailId: string, apiKey: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<ReceivedEmail> {
  if (!EMAIL_ID.test(emailId)) throw new Error('INVALID_EMAIL_ID');
  const response = await fetchImpl(`${RESEND_API}/emails/receiving/${encodeURIComponent(emailId)}`, {
    method: 'GET', headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }, signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`RESEND_RECEIVING_${response.status}`);
  const email = normalizeReceivedEmail(await response.json());
  if (!email || email.id !== emailId) throw new Error('RESEND_RECEIVING_MISMATCH');
  return email;
}

/** Turns the Receiving API's JSON into bounded plain fields. Nothing here is trusted. */
export function normalizeReceivedEmail(body: unknown): ReceivedEmail | null {
  if (!isRecord(body) || typeof body.id !== 'string' || !EMAIL_ID.test(body.id)) return null;
  const headers: Record<string, string> = {};
  if (isRecord(body.headers)) {
    for (const [name, value] of Object.entries(body.headers).slice(0, 200)) {
      const text = Array.isArray(value) ? value.filter(v => typeof v === 'string').join(' ') : value;
      if (typeof text === 'string') headers[name.toLowerCase()] = clean(text, 4000);
    }
  }
  const auth = isRecord(body.authentication) ? body.authentication : {};
  const authValue = (v: unknown) => (typeof v === 'string' ? v.toLowerCase().slice(0, 20) : undefined);
  return {
    id: body.id.toLowerCase(),
    from: bareAddress(typeof body.from === 'string' ? body.from : headers.from ?? '') ?? '',
    to: addressList(body.to), cc: addressList(body.cc), receivedFor: addressList(body.received_for),
    subject: clean(typeof body.subject === 'string' ? body.subject : '', MAX_SUBJECT),
    messageId: firstMessageId(typeof body.message_id === 'string' ? body.message_id : headers['message-id']),
    inReplyTo: messageIds(headers['in-reply-to']), references: messageIds(headers.references),
    headers,
    text: typeof body.text === 'string' ? clean(body.text, MAX_TEXT) : null,
    html: typeof body.html === 'string' ? clean(body.html, MAX_HTML) : null,
    authentication: { spf: authValue(auth.spf), dkim: authValue(auth.dkim), dmarc: authValue(auth.dmarc) },
    attachments: (Array.isArray(body.attachments) ? body.attachments : []).filter(isRecord).slice(0, 50).map(a => ({
      id: typeof a.id === 'string' ? a.id.slice(0, 64) : '',
      filename: typeof a.filename === 'string' ? clean(a.filename, 255) : null,
      content_type: typeof a.content_type === 'string' ? clean(a.content_type, 255) : null,
      size: typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : null,
    })),
  };
}

// ---------- Matching ----------

export type EnquiryRow = {
  id: string; request_id: string; supplier_email: string; reply_token: string;
  outbound_message_id: string | null; status: string; request_status: string;
};

export type MatchResult =
  | { status: 'MATCHED'; enquiryId: string; requestId: string; evidence: string[] }
  | { status: 'HELD'; reason: string; candidateEnquiryIds: string[]; evidence: string[] };

/** Reply tokens from the recipients the mail was actually delivered to, on our reply domain only. */
export function replyTokensOf(email: Pick<ReceivedEmail, 'to' | 'cc' | 'receivedFor'>, replyDomain: string): string[] {
  const tokens = new Set<string>();
  for (const address of [...email.to, ...email.cc, ...email.receivedFor]) {
    const at = address.lastIndexOf('@');
    if (at < 1 || address.slice(at + 1) !== replyDomain) continue;
    const local = address.slice(0, at);
    if (!local.startsWith(REPLY_ALIAS_PREFIX)) continue;
    const token = local.slice(REPLY_ALIAS_PREFIX.length);
    if (TOKEN.test(token)) tokens.add(token);
  }
  return [...tokens];
}

function addressedToDemandFinder(email: Pick<ReceivedEmail, 'to' | 'cc' | 'receivedFor'>, replyDomain: string): boolean {
  return [...email.to, ...email.cc, ...email.receivedFor].some(a => a.endsWith(`@${replyDomain}`) && /^d[fi]-[a-z2-7]{32}@/.test(a));
}

export function threadIdsOf(email: Pick<ReceivedEmail, 'inReplyTo' | 'references'>): string[] {
  return [...new Set([...email.inReplyTo, ...email.references])];
}

/**
 * Decides where a reply belongs. byToken holds the enquiries found for the reply tokens; byThread
 * the enquiries whose outbound Message-ID appears in In-Reply-To or References.
 */
export function matchSupplierReply(email: ReceivedEmail, tokens: string[], byToken: EnquiryRow[], byThread: EnquiryRow[]): MatchResult {
  const threadIds = new Set(byThread.map(e => e.id));
  const held = (reason: string, candidates: EnquiryRow[] = byThread, evidence: string[] = []): MatchResult =>
    ({ status: 'HELD', reason, candidateEnquiryIds: [...new Set(candidates.map(c => c.id))], evidence });

  if (tokens.length === 0) return held(byThread.length ? 'thread_headers_without_reply_alias' : 'no_reply_alias');
  if (tokens.length > 1) return held('several_reply_aliases', [...byToken, ...byThread]);
  const enquiry = byToken.find(e => e.reply_token === tokens[0]);
  if (!enquiry) return held('unknown_reply_alias');
  if (threadIds.size > 0 && !threadIds.has(enquiry.id)) return held('thread_points_to_another_enquiry', [enquiry, ...byThread]);
  if (enquiry.status !== 'SENT') return held('enquiry_not_open', [enquiry]);
  if (enquiry.request_status !== 'OPEN') return held('request_not_open', [enquiry]);
  if (!senderMatchesSupplier(email.from, enquiry.supplier_email)) return held('sender_is_not_the_supplier', [enquiry]);
  if (email.authentication.dmarc === 'fail' || (email.authentication.spf === 'fail' && email.authentication.dkim === 'fail')) {
    return held('sender_failed_authentication', [enquiry]);
  }
  const evidence = ['reply_alias', 'sender_matches_supplier'];
  evidence.push(threadIds.has(enquiry.id) ? 'thread_headers_match' : 'no_thread_headers');
  return { status: 'MATCHED', enquiryId: enquiry.id, requestId: enquiry.request_id, evidence };
}

export function senderMatchesSupplier(from: string, supplierEmail: string): boolean {
  const sender = bareAddress(from); const supplier = bareAddress(supplierEmail);
  if (!sender || !supplier) return false;
  if (sender === supplier) return true;
  const domain = supplier.slice(supplier.lastIndexOf('@') + 1);
  return !SHARED_MAIL_DOMAINS.has(domain) && sender.slice(sender.lastIndexOf('@') + 1) === domain;
}

export function isAutoReply(headers: Record<string, string>): boolean {
  const submitted = headers['auto-submitted']?.toLowerCase();
  const precedence = headers.precedence?.toLowerCase();
  return Boolean((submitted && submitted !== 'no') || headers['x-autoreply'] || headers['x-autorespond']
    || precedence === 'auto_reply' || precedence === 'bulk' || precedence === 'junk');
}

// ---------- Storage ----------

export type InboundRow = {
  resend_email_id: string; webhook_message_id: string; from_address: string; to_addresses: string[]; cc_addresses: string[];
  subject: string; message_id: string | null; in_reply_to: string[]; reference_ids: string[]; text_body: string | null;
  html_body: string | null; attachments: ReceivedEmail['attachments']; authentication: ReceivedEmail['authentication'];
  auto_reply: boolean; match_status: 'MATCHED' | 'HELD'; hold_reason: string | null; match_evidence: string[];
  candidate_enquiry_ids: string[]; enquiry_id: string | null; request_id: string | null;
};

export interface SourcingReplyStore {
  findInbound(resendEmailId: string): Promise<{ id: string; match_status: string } | null>;
  enquiriesByTokens(tokens: string[]): Promise<EnquiryRow[]>;
  enquiriesByMessageIds(messageIds: string[]): Promise<EnquiryRow[]>;
  /** Inserts once per resend_email_id. Returns false when the row already existed. */
  insertInbound(row: InboundRow): Promise<boolean>;
}

export function supabaseSourcingReplyStore(db: SupabaseClient): SourcingReplyStore {
  const enquiryColumns = 'id,request_id,supplier_email,reply_token,outbound_message_id,status,market_sourcing_requests!inner(status)';
  const toRow = (r: Record<string, unknown>): EnquiryRow => {
    const request = r.market_sourcing_requests as { status?: string } | Array<{ status?: string }> | null;
    const requestStatus = Array.isArray(request) ? request[0]?.status : request?.status;
    return { id: String(r.id), request_id: String(r.request_id), supplier_email: String(r.supplier_email), reply_token: String(r.reply_token),
      outbound_message_id: (r.outbound_message_id as string | null) ?? null, status: String(r.status), request_status: String(requestStatus ?? '') };
  };
  return {
    async findInbound(resendEmailId) {
      const { data, error } = await db.from('market_sourcing_inbound_emails').select('id,match_status').eq('resend_email_id', resendEmailId).maybeSingle();
      if (error) throw new Error(`SOURCING_STORE_READ: ${error.message}`);
      return (data as { id: string; match_status: string } | null) ?? null;
    },
    async enquiriesByTokens(tokens) {
      if (!tokens.length) return [];
      const { data, error } = await db.from('market_sourcing_enquiries').select(enquiryColumns).in('reply_token', tokens);
      if (error) throw new Error(`SOURCING_STORE_READ: ${error.message}`);
      return (data ?? []).map(r => toRow(r as Record<string, unknown>));
    },
    async enquiriesByMessageIds(messageIds) {
      if (!messageIds.length) return [];
      const { data, error } = await db.from('market_sourcing_enquiries').select(enquiryColumns).in('outbound_message_id', messageIds.slice(0, 100));
      if (error) throw new Error(`SOURCING_STORE_READ: ${error.message}`);
      return (data ?? []).map(r => toRow(r as Record<string, unknown>));
    },
    async insertInbound(row) {
      const { data, error } = await db.from('market_sourcing_inbound_emails')
        .upsert(row, { onConflict: 'resend_email_id', ignoreDuplicates: true }).select('id');
      if (error) throw new Error(`SOURCING_STORE_WRITE: ${error.message}`);
      return Array.isArray(data) && data.length > 0;
    },
  };
}

// ---------- One event, end to end ----------

export type ProcessOutcome =
  | { kind: 'IGNORED' }
  | { kind: 'DUPLICATE'; matchStatus: string }
  | { kind: 'SAVED'; match: MatchResult };

/** Called only after the signature is verified. Throws on Resend or storage failure so Resend retries. */
export async function processReceivedEmail(
  deps: { store: SourcingReplyStore; config: SourcingInboundConfig; fetchImpl?: FetchLike },
  event: unknown, webhookMessageId: string,
): Promise<ProcessOutcome> {
  const emailId = receivedEmailId(event);
  if (!emailId) return { kind: 'IGNORED' };
  const existing = await deps.store.findInbound(emailId);
  if (existing) return { kind: 'DUPLICATE', matchStatus: existing.match_status };

  const email = await fetchReceivedEmail(emailId, deps.config.apiKey, deps.fetchImpl);
  const tokens = replyTokensOf(email, deps.config.replyDomain);
  // Mail for the demand finder's own aliases (df-, di-) on a shared reply domain belongs to its endpoint, not here.
  if (!tokens.length && addressedToDemandFinder(email, deps.config.replyDomain)) return { kind: 'IGNORED' };
  const threadIds = threadIdsOf(email);
  const [byToken, byThread] = await Promise.all([deps.store.enquiriesByTokens(tokens), deps.store.enquiriesByMessageIds(threadIds)]);
  const match = matchSupplierReply(email, tokens, byToken, byThread);

  const inserted = await deps.store.insertInbound({
    resend_email_id: email.id, webhook_message_id: webhookMessageId.slice(0, 200), from_address: email.from,
    to_addresses: email.to, cc_addresses: email.cc, subject: email.subject, message_id: email.messageId,
    in_reply_to: email.inReplyTo, reference_ids: email.references, text_body: email.text, html_body: email.html,
    attachments: email.attachments, authentication: email.authentication, auto_reply: isAutoReply(email.headers),
    match_status: match.status, hold_reason: match.status === 'HELD' ? match.reason : null, match_evidence: match.evidence,
    candidate_enquiry_ids: match.status === 'HELD' ? match.candidateEnquiryIds : [],
    enquiry_id: match.status === 'MATCHED' ? match.enquiryId : null, request_id: match.status === 'MATCHED' ? match.requestId : null,
  });
  if (!inserted) {
    const row = await deps.store.findInbound(emailId);
    return { kind: 'DUPLICATE', matchStatus: row?.match_status ?? match.status };
  }
  return { kind: 'SAVED', match };
}

// ---------- helpers ----------

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clean(value: string, max: number): string {
  // Drop NUL and other control characters Postgres text or a later reader could trip on; keep tabs and newlines.
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, max);
}

export function bareAddress(value: string): string | null {
  const angle = value.match(/<([^<>\s]+@[^<>\s]+)>/);
  const candidate = (angle ? angle[1] : value).trim().toLowerCase();
  return /^[^\s@<>"]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$/.test(candidate) ? candidate : null;
}

function addressList(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  const out: string[] = [];
  for (const item of list.slice(0, MAX_ADDRESSES)) {
    if (typeof item !== 'string') continue;
    const address = bareAddress(item);
    if (address && !out.includes(address)) out.push(address);
  }
  return out;
}

function messageIds(value: string | undefined): string[] {
  if (!value) return [];
  return [...new Set((value.match(/<[^<>\s]{1,250}>/g) ?? []).slice(0, 50))];
}

function firstMessageId(value: string | undefined): string | null {
  return messageIds(value)[0] ?? null;
}
