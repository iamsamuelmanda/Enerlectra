// Enerlectra Market: follow Market by email (migration 263).
// 1. sign up: a visitor leaves an email address; we send one confirmation email. Nothing more is
//    sent until they press Confirm on the page that email links to (double opt-in).
// 2. confirm: the address joins the follower list here and the Market segment at the email provider (Resend).
// 3. each Sunday: the week's published deals become a draft email. Ellie writes a short opening from
//    those deals only. A reviewer gets a preview and approves or skips it. Nothing is sent without that.
// 4. each Monday: an approved email goes to the segment as one Resend broadcast. Resend adds the
//    one-click unsubscribe link and counts opens and clicks.
// Without RESEND_API_KEY, RESEND_MARKET_SEGMENT_ID and MARKET_FOLLOW_FROM the sign-up stays closed.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createInferenceAdapter, type InferenceAdapter } from 'enerlectra-core/ai/inference-adapter.js';
import { inferenceEnvFor } from './ellieModelSetting.js';
import { DEFAULT_MARKET_MODEL } from './marketDealFeed.js';

type Fetch = typeof fetch;
type Env = NodeJS.ProcessEnv;
export const CONSENT_TEXT = 'Get new African energy deals from Enerlectra Market by email every Monday. Unsubscribe from any email.';
const RESEND = 'https://api.resend.com';
const DAY = 864e5;
const LUSAKA_OFFSET = 2 * 3600e3; // Africa/Lusaka is UTC+2 all year.

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

export function sameToken(token: unknown, hash: string | null | undefined): boolean {
  if (typeof token !== 'string' || !/^[\w-]{20,100}$/.test(token) || !hash) return false;
  const a = Buffer.from(tokenHash(token), 'hex'), b = Buffer.from(hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A plain, sendable email address, lower-cased. Anything unusual is refused rather than guessed. */
export function followerEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(email)) return null;
  if (email.includes('..') || !/\.[a-z]{2,}$/.test(email)) return null;
  return email;
}

export type FollowConfig = { apiKey: string; segmentId: string; from: string; replyTo: string | null; reviewer: string | null; site: string };
export function followConfig(env: Env = process.env): FollowConfig | null {
  if (env.MARKET_FOLLOW_DISABLED === 'true') return null;
  const apiKey = env.RESEND_API_KEY?.trim(), segmentId = env.RESEND_MARKET_SEGMENT_ID?.trim(), from = env.MARKET_FOLLOW_FROM?.trim();
  if (!apiKey || !segmentId || !from) return null;
  return { apiKey, segmentId, from, replyTo: followerEmail(env.MARKET_FOLLOW_REPLY_TO) ?? null,
    reviewer: followerEmail(env.MARKET_DIGEST_REVIEWER) ?? null, site: (env.MARKET_PUBLIC_SITE?.trim() || 'https://enerlectra.com').replace(/\/+$/, '') };
}

export type Resend = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, idempotencyKey?: string) => Promise<{ status: number; body: Record<string, unknown> }>;
export function resendClient(config: Pick<FollowConfig, 'apiKey'>, fetcher: Fetch = fetch): Resend {
  return async (method, path, body, idempotencyKey) => {
    const response = await fetcher(RESEND + path, { method, signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const parsed = await response.json().catch(() => ({}));
    return { status: response.status, body: (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown> };
  };
}

export const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

// ---------- sign-up and confirmation ----------

type FollowDeps = { db: SupabaseClient; config: FollowConfig; resend: Resend; now?: () => Date; env?: Env };

/** Always answers the same way, so the form never reveals whether an address is already on the list. */
export async function requestFollow(deps: FollowDeps, input: { email: unknown; page?: unknown }): Promise<{ accepted: true }> {
  const email = followerEmail(input.email);
  if (!email) throw new Error('MARKET_FOLLOW_EMAIL_INVALID');
  const now = deps.now?.() ?? new Date();
  const page = typeof input.page === 'string' && /^\/market\/[\w/-]{0,180}$/.test(input.page) ? input.page : '/market/';
  const { data: existing, error } = await deps.db.from('market_followers')
    .select('id,status,confirm_sent_at,confirm_requests').eq('channel', 'EMAIL').eq('address', email).maybeSingle();
  if (error) throw new Error('MARKET_FOLLOW_UNAVAILABLE');
  if (existing?.status === 'CONFIRMED') return { accepted: true };
  // One confirmation email a day per address, three at most, so nobody can flood someone else's inbox.
  if (existing && ((existing.confirm_requests ?? 0) >= 3 || (existing.confirm_sent_at && now.getTime() - Date.parse(existing.confirm_sent_at) < DAY))) return { accepted: true };
  // The free email plan allows 100 emails a day. Keep room for the reviewer's preview.
  const dailyCap = Number(deps.env?.MARKET_FOLLOW_DAILY_CONFIRMS ?? 60);
  const { count } = await deps.db.from('market_followers').select('id', { count: 'exact', head: true })
    .gte('confirm_sent_at', new Date(now.getTime() - DAY).toISOString());
  if ((count ?? 0) >= (Number.isFinite(dailyCap) ? dailyCap : 60)) throw new Error('MARKET_FOLLOW_BUSY');
  const token = newToken();
  const row = { confirm_token_hash: tokenHash(token), confirm_sent_at: now.toISOString(), consent_text: CONSENT_TEXT, signup_page: page };
  const saved = existing
    ? await deps.db.from('market_followers').update({ ...row, status: 'PENDING', confirm_requests: (existing.confirm_requests ?? 0) + 1 }).eq('id', existing.id)
    : await deps.db.from('market_followers').insert({ ...row, channel: 'EMAIL', address: email, status: 'PENDING', confirm_requests: 1 });
  if (saved.error) throw new Error('MARKET_FOLLOW_UNAVAILABLE');
  const link = `${deps.config.site}/api/market/follow/confirm?t=${token}`;
  const sent = await deps.resend('POST', '/emails', {
    from: deps.config.from, to: [email], subject: 'Confirm your Enerlectra Market email',
    ...(deps.config.replyTo ? { reply_to: deps.config.replyTo } : {}),
    html: confirmEmailHtml(link), text: confirmEmailText(link),
  }, `market-confirm-${tokenHash(token).slice(0, 32)}`);
  if (sent.status >= 300) throw new Error('MARKET_FOLLOW_UNAVAILABLE');
  return { accepted: true };
}

function confirmEmailText(link: string) {
  return `Someone, hopefully you, asked to get new African energy deals from Enerlectra Market every Monday.\n\nTo confirm, open this link and press Confirm:\n${link}\n\nIf this wasn't you, ignore this email and nothing more will be sent.\n\nEnerlectra Market, enerlectra.com/market`;
}
function confirmEmailHtml(link: string) {
  const l = escapeHtml(link);
  return `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#17251d;max-width:560px">
<p>Someone, hopefully you, asked to get new African energy deals from Enerlectra Market every Monday.</p>
<p><a href="${l}" style="display:inline-block;background:#17251d;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none">Open the confirmation page</a></p>
<p style="font-size:14px;color:#4b5d50">If this wasn't you, ignore this email and nothing more will be sent.</p>
<p style="font-size:13px;color:#4b5d50">Enerlectra Market · <a href="https://enerlectra.com/market/">enerlectra.com/market</a></p></div>`;
}

export type ConfirmResult = 'CONFIRMED' | 'ALREADY' | 'INVALID';
/** Called only from the Confirm button (a POST), so link scanners that open emails can't confirm anyone. */
export async function confirmFollow(deps: FollowDeps, token: unknown): Promise<ConfirmResult> {
  if (typeof token !== 'string' || !/^[\w-]{20,100}$/.test(token)) return 'INVALID';
  const now = deps.now?.() ?? new Date();
  const { data: follower, error } = await deps.db.from('market_followers')
    .select('id,address,status,confirm_sent_at').eq('confirm_token_hash', tokenHash(token)).maybeSingle();
  if (error) throw new Error('MARKET_FOLLOW_UNAVAILABLE');
  if (!follower) return 'INVALID';
  if (follower.status === 'CONFIRMED') return 'ALREADY';
  if (!follower.confirm_sent_at || now.getTime() - Date.parse(follower.confirm_sent_at) > 7 * DAY) return 'INVALID';
  await addToSegment(deps, follower.address);
  const { error: saveError } = await deps.db.from('market_followers')
    .update({ status: 'CONFIRMED', confirmed_at: now.toISOString(), unsubscribed_at: null }).eq('id', follower.id);
  if (saveError) throw new Error('MARKET_FOLLOW_UNAVAILABLE');
  return 'CONFIRMED';
}

/** Puts the address in the Market segment, subscribed. Someone who unsubscribed and confirms again is subscribed again. */
async function addToSegment(deps: FollowDeps, email: string) {
  const path = `/contacts/${encodeURIComponent(email)}`;
  const updated = await deps.resend('PATCH', path, { unsubscribed: false });
  if (updated.status === 404) {
    const created = await deps.resend('POST', '/contacts', { email, unsubscribed: false, segments: [{ id: deps.config.segmentId }] });
    if (created.status >= 300) throw new Error('MARKET_FOLLOW_UNAVAILABLE');
    return;
  }
  if (updated.status >= 300) throw new Error('MARKET_FOLLOW_UNAVAILABLE');
  const joined = await deps.resend('POST', `${path}/segments/${encodeURIComponent(deps.config.segmentId)}`);
  if (joined.status >= 300 && joined.status !== 409) throw new Error('MARKET_FOLLOW_UNAVAILABLE');
}

/** Sign-ups nobody confirmed are deleted after 30 days. */
export async function forgetUnconfirmed(db: SupabaseClient, now: Date) {
  await db.from('market_followers').delete().eq('status', 'PENDING').lt('created_at', new Date(now.getTime() - 30 * DAY).toISOString());
}

// ---------- the weekly email ----------

export type DigestDeal = { id: string; headline: string; summary?: string | null; deal_type?: string | null; amount_text?: string | null;
  amount_usd?: number | string | null; countries?: string[] | null; technologies?: string[] | null; parties?: string[] | null; publisher?: string | null;
  published_at?: string | null };

/** The Monday (in Lusaka) of the week a moment falls in, as YYYY-MM-DD. */
export function mondayOf(moment: Date): string {
  const local = new Date(moment.getTime() + LUSAKA_OFFSET);
  const back = (local.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - back)).toISOString().slice(0, 10);
}
/** Midnight in Lusaka on a YYYY-MM-DD date, as a UTC instant. */
export const lusakaMidnight = (date: string) => new Date(Date.parse(date + 'T00:00:00Z') - LUSAKA_OFFSET);
const lusakaHour = (moment: Date) => new Date(moment.getTime() + LUSAKA_OFFSET).getUTCHours();
const lusakaDay = (moment: Date) => new Date(moment.getTime() + LUSAKA_OFFSET).getUTCDay();

const TYPE_LABEL: Record<string, string> = { FINANCING: 'Financing', INVESTMENT: 'Investment', ACQUISITION: 'Acquisition', PPA: 'Power purchase agreement',
  TENDER: 'Tender', GRANT: 'Grant', PROJECT: 'Project', POLICY: 'Policy', PARTNERSHIP: 'Partnership', PRICE: 'Prices' };
const MAX_DEALS = 10;

/** Biggest known amounts first, then newest. */
export function pickDeals(deals: DigestDeal[], from: Date, to: Date): DigestDeal[] {
  return deals.filter(d => { const t = Date.parse(String(d.published_at)); return Number.isFinite(t) && t >= from.getTime() && t < to.getTime(); })
    .sort((a, b) => (Number(b.amount_usd) || 0) - (Number(a.amount_usd) || 0) || Date.parse(String(b.published_at)) - Date.parse(String(a.published_at)));
}

const SYSTEM = `You write the two-sentence opening of a weekly email about African energy deals.
Use only the facts in the deal cards you are given. Do not add any number, name, country or claim that is not in the cards.
Do not mention Enerlectra. No greetings, no hype, no advice. Plain English, under 60 words. Reply with the two sentences only.`;

const SENTENCE_OPENERS = new Set(['the','a','an','this','these','that','two','three','four','five','several','both','in','on','at','across','among','meanwhile','also','elsewhere','other','others','most','many','new','big','busy','last','over','it','they','there','and','plus','one','another','deals','financing','investment','tenders','projects','funding','solar','wind','hydro','power']);

/** Ellie's opening, kept only if every number and capitalised name in it appears in the cards. */
export function groundedIntro(raw: string, deals: DigestDeal[]): string | null {
  const intro = raw.replace(/\s+/g, ' ').trim().replace(/^["']|["']$/g, '');
  if (!intro || intro.length > 420 || /enerlectra|https?:|www\./i.test(intro)) return null;
  const facts = deals.map(d => [d.headline, d.summary, d.amount_text, ...(d.countries ?? []), ...(d.technologies ?? []), ...(d.parties ?? [])].join(' ')).join(' ').toLowerCase();
  for (const number of intro.match(/\d[\d.,]*/g) ?? []) if (!facts.includes(number.replace(/[.,]$/, '').toLowerCase())) return null;
  const sentences = intro.split(/(?<=[.!?])\s+/);
  for (const sentence of sentences) {
    for (const [index, word] of sentence.split(/\s+/).entries()) {
      const name = word.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
      if (name.length < 2 || !/^\p{Lu}/u.test(name) || facts.includes(name.toLowerCase())) continue;
      // A sentence's first word is capitalised anyway; only plain opening words are let through there.
      if (index === 0 && SENTENCE_OPENERS.has(name.toLowerCase())) continue;
      return null;
    }
  }
  return intro;
}

export async function writeIntro(deals: DigestDeal[], adapter: InferenceAdapter | null, model: string): Promise<string | null> {
  if (!adapter || !deals.length) return null;
  try {
    const cards = deals.map(d => ({ headline: d.headline, summary: d.summary, type: d.deal_type, amount: d.amount_text, countries: d.countries, parties: d.parties }));
    const result = await adapter.complete({ model, maxTokens: 160, temperature: 0.2, messages: [
      { role: 'system', content: SYSTEM }, { role: 'user', content: JSON.stringify(cards) } ] });
    return groundedIntro(result.content, deals);
  } catch { return null; }
}

export function buildDigest(input: { weekOf: string; deals: DigestDeal[]; intro: string | null; site: string; total: number }) {
  const { weekOf, deals, intro, site, total } = input;
  const tag = `utm_source=market-email&utm_medium=email&utm_campaign=weekly-${weekOf}`;
  const link = (id: string) => `${site}/market/deal/${encodeURIComponent(id)}?${tag}`;
  const market = `${site}/market/?${tag}`;
  const count = total === 1 ? '1 new deal' : `${total} new deals`;
  const subject = deals.length ? `${count} on Enerlectra Market: ${clip(deals[0].headline, 70)}` : 'Enerlectra Market this week';
  const opening = intro ?? `${count[0].toUpperCase()}${count.slice(1)} on Enerlectra Market this week.`;
  const companies = [...new Set(deals.flatMap(d => d.parties ?? []).map(p => p.trim()).filter(Boolean))].slice(0, 12);
  const line = (d: DigestDeal) => [TYPE_LABEL[String(d.deal_type)] ?? null, d.amount_text, (d.countries ?? []).join(', ') || null].filter(Boolean).join(' · ');
  const more = total > deals.length ? total - deals.length : 0;
  const html = `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#17251d;max-width:600px">
<p style="font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:#4b5d50;margin:0 0 8px">Enerlectra Market · week of ${escapeHtml(longDate(weekOf))}</p>
<p>${escapeHtml(opening)}</p>
${deals.map(d => `<div style="border-top:1px solid #dfe7dc;padding:14px 0">
<a href="${escapeHtml(link(d.id))}" style="font-weight:bold;color:#17251d;text-decoration:none;font-size:17px">${escapeHtml(d.headline)}</a>
${line(d) ? `<div style="font-size:14px;color:#4b5d50;margin-top:4px">${escapeHtml(line(d))}</div>` : ''}
${d.summary ? `<div style="font-size:15px;margin-top:6px">${escapeHtml(clip(d.summary, 240))}</div>` : ''}
</div>`).join('\n')}
${companies.length ? `<p style="border-top:1px solid #dfe7dc;padding-top:14px;font-size:14px;color:#4b5d50"><b>Companies in these deals:</b> ${escapeHtml(companies.join(', '))}</p>` : ''}
<p><a href="${escapeHtml(market)}" style="display:inline-block;background:#17251d;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none">${more ? `See ${more} more on Market` : 'Open Market'}</a></p>
<p style="font-size:13px;color:#4b5d50">Each deal links to its original source on Market. You get this because you signed up on Enerlectra Market. <a href="{{{RESEND_UNSUBSCRIBE_URL}}}">Unsubscribe</a></p>
</div>`;
  const text = [`Enerlectra Market, week of ${longDate(weekOf)}`, '', opening, '',
    ...deals.flatMap(d => [d.headline, ...(line(d) ? [line(d)] : []), link(d.id), '']),
    ...(companies.length ? [`Companies in these deals: ${companies.join(', ')}`, ''] : []),
    more ? `See ${more} more on Market: ${market}` : `Open Market: ${market}`, '',
    'You get this because you signed up on Enerlectra Market. Unsubscribe: {{{RESEND_UNSUBSCRIBE_URL}}}'].join('\n');
  return { subject, html, text, dealIds: deals.map(d => d.id) };
}

const clip = (value: string, max: number) => value.length <= max ? value : value.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
function longDate(date: string) {
  return new Date(date + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

type DigestDeps = FollowDeps & { adapter?: InferenceAdapter | null; model?: string };

/** Sunday: turn the past week's deals into a draft and send the reviewer a preview. Runs once per week. */
export async function prepareDigest(deps: DigestDeps, weekOf: string) {
  const { data: existing } = await deps.db.from('market_digests').select('id').eq('week_of', weekOf).maybeSingle();
  if (existing) return { prepared: false, reason: 'EXISTS' as const };
  const to = lusakaMidnight(weekOf), from = new Date(to.getTime() - 7 * DAY);
  const { data, error } = await deps.db.rpc('market_deal_feed', { p_limit: 100, p_before: null, p_type: null, p_country: null, p_technology: null });
  if (error) throw new Error('MARKET_UNAVAILABLE');
  const week = pickDeals((data ?? []) as DigestDeal[], from, to);
  const deals = week.slice(0, MAX_DEALS);
  const env = deps.env ?? process.env;
  let adapter = deps.adapter ?? null;
  const model = deps.model ?? (env.MARKET_DEAL_MODEL?.trim() || DEFAULT_MARKET_MODEL);
  if (deps.adapter === undefined && env.CF_ACCOUNT_ID?.trim() && env.CF_API_TOKEN?.trim())
    adapter = createInferenceAdapter({ ...inferenceEnvFor('cloudflare', model, env), PLATFORM_ELLIE_INFERENCE_TIMEOUT_MS: '30000' }).adapter;
  const intro = await writeIntro(deals, adapter, model);
  const digest = buildDigest({ weekOf, deals, intro, site: deps.config.site, total: week.length });
  const token = newToken();
  const now = deps.now?.() ?? new Date();
  const { data: saved, error: saveError } = await deps.db.from('market_digests').insert({
    week_of: weekOf, status: deals.length ? 'DRAFT' : 'SKIPPED', subject: digest.subject, intro, deal_ids: digest.dealIds,
    html: digest.html, text_body: digest.text, review_token_hash: tokenHash(token), updated_at: now.toISOString(),
  }).select('id').single();
  if (saveError || !saved) return { prepared: false, reason: 'EXISTS' as const }; // another run got there first
  if (deps.config.reviewer && deals.length) {
    const review = `${deps.config.site}/api/market/follow/review?d=${saved.id}&t=${token}`;
    const sent = await deps.resend('POST', '/emails', { from: deps.config.from, to: [deps.config.reviewer],
      subject: `Review: Monday's Market email (${week.length} deal${week.length === 1 ? '' : 's'})`,
      html: `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#17251d;max-width:600px"><p>Monday's Market email is ready. Nothing goes to subscribers until you approve it.</p>
<p><a href="${escapeHtml(review)}" style="display:inline-block;background:#17251d;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none">Review and approve</a></p>
<p style="font-size:14px;color:#4b5d50">Subject: ${escapeHtml(digest.subject)}</p><hr>${digest.html.replace('{{{RESEND_UNSUBSCRIBE_URL}}}', '#')}</div>`,
      text: `Monday's Market email is ready. Nothing goes to subscribers until you approve it.\nReview and approve: ${review}\n\n${digest.text}`,
    }, `market-review-${saved.id}`);
    if (sent.status < 300) await deps.db.from('market_digests').update({ preview_sent_at: now.toISOString() }).eq('id', saved.id);
  }
  return { prepared: true, reason: null, id: saved.id as string, deals: deals.length };
}

export type DigestRow = { id: string; week_of: string; status: string; subject: string; html: string; text_body: string; review_token_hash: string | null; deal_ids: string[] };

/** The reviewer's decision, from the review page. Approving after Monday has passed does nothing. */
export async function decideDigest(deps: FollowDeps, id: unknown, token: unknown, action: unknown): Promise<'APPROVED' | 'SKIPPED' | 'INVALID' | 'TOO_LATE' | 'ALREADY'> {
  const digest = await reviewableDigest(deps.db, id, token);
  if (!digest) return 'INVALID';
  if (digest.status !== 'DRAFT') return 'ALREADY';
  const now = deps.now?.() ?? new Date();
  if (now.getTime() >= lusakaMidnight(digest.week_of).getTime() + DAY) return 'TOO_LATE';
  const status = action === 'approve' ? 'APPROVED' : action === 'skip' ? 'SKIPPED' : null;
  if (!status) return 'INVALID';
  const { error } = await deps.db.from('market_digests').update({ status, approved_at: status === 'APPROVED' ? now.toISOString() : null, updated_at: now.toISOString() })
    .eq('id', digest.id).eq('status', 'DRAFT');
  if (error) throw new Error('MARKET_FOLLOW_UNAVAILABLE');
  return status;
}

export async function reviewableDigest(db: SupabaseClient, id: unknown, token: unknown): Promise<DigestRow | null> {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data } = await db.from('market_digests').select('id,week_of,status,subject,html,text_body,review_token_hash,deal_ids').eq('id', id).maybeSingle();
  return data && sameToken(token, data.review_token_hash) ? data as DigestRow : null;
}

/** Monday from 07:00 in Lusaka: send this week's approved email once, as a broadcast to the segment. */
export async function sendApprovedDigest(deps: FollowDeps, weekOf: string) {
  const now = deps.now?.() ?? new Date();
  // Claim it first, so two runs can never send the same email twice.
  const { data: claimed } = await deps.db.from('market_digests').update({ status: 'SENDING', updated_at: now.toISOString() })
    .eq('week_of', weekOf).eq('status', 'APPROVED').select('id,subject,html,text_body').maybeSingle();
  if (!claimed) return { sent: false };
  const result = await deps.resend('POST', '/broadcasts', { segment_id: deps.config.segmentId, from: deps.config.from,
    ...(deps.config.replyTo ? { reply_to: deps.config.replyTo } : {}),
    subject: claimed.subject, html: claimed.html, text: claimed.text_body, name: `Market weekly ${weekOf}`, send: true }, `market-weekly-${claimed.id}`);
  const ok = result.status < 300;
  await deps.db.from('market_digests').update({ status: ok ? 'SENT' : 'FAILED', sent_at: ok ? now.toISOString() : null,
    provider_ref: typeof result.body.id === 'string' ? result.body.id : null, failure: ok ? null : `Email provider answered ${result.status}`,
    updated_at: now.toISOString() }).eq('id', claimed.id);
  return { sent: ok };
}

/** An email nobody approved by the end of Monday is not sent late. */
export async function expireUnapproved(db: SupabaseClient, now: Date) {
  const today = new Date(now.getTime() + LUSAKA_OFFSET).toISOString().slice(0, 10);
  await db.from('market_digests').update({ status: 'EXPIRED', updated_at: now.toISOString() }).eq('status', 'DRAFT').lt('week_of', today);
}

/** One check an hour. Render may sleep, so each step looks at what's due instead of relying on exact times. */
export async function followTick(deps: DigestDeps) {
  const now = deps.now?.() ?? new Date();
  await forgetUnconfirmed(deps.db, now);
  await expireUnapproved(deps.db, now);
  const day = lusakaDay(now), hour = lusakaHour(now);
  if (day === 0 && hour >= 16) await prepareDigest(deps, mondayOf(new Date(now.getTime() + DAY)));
  if (day === 1 && hour >= 7) await sendApprovedDigest(deps, mondayOf(now));
}

export function startMarketFollow(db: SupabaseClient, onError: (error: unknown) => void, env: Env = process.env) {
  const config = followConfig(env);
  if (!config) return () => undefined;
  const resend = resendClient(config);
  let running = false;
  const tick = () => {
    if (running) return; running = true;
    void followTick({ db, config, resend, env }).catch(onError).finally(() => { running = false; });
  };
  const first = setTimeout(tick, 120_000), timer = setInterval(tick, 60 * 60_000);
  first.unref?.(); timer.unref?.();
  return () => { clearTimeout(first); clearInterval(timer); };
}
