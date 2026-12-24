import { createHash } from 'node:crypto';
import { bareAddress, isAutoReply, senderMatchesSupplier, type ReceivedEmail } from './marketSourcingReplies.js';
import { onDomain, type LeadRow } from './marketDemandLeads.js';
import type { InstallerRow } from './marketDemandMatch.js';

// Enerlectra Market demand finder, part 3: the introduction and what comes back (migration 267).
//
// Ellie sends one short request for the RFQ pack, openly on the installer's behalf, to the address
// the buyer's own notice names. The installer is copied, named as the bidder, and has approved the
// exact words. Saint approves the first live send only. Replies come back to an address unique to
// the lead; every one is forwarded to the installer, because a copy alone doesn't guarantee they see
// it. The pass is a buyer actually sending the pack. An automatic acknowledgement never counts.

export const BUYER_ALIAS_PREFIX = 'df-';
export const INSTALLER_ALIAS_PREFIX = 'di-';
const TOKEN = /^[a-z2-7]{32}$/;

export type DemandConfig = {
  watch: boolean; send: boolean; inbound: boolean;
  apiKey: string | null; from: string | null; replyDomain: string | null; webhookSecret: string | null; operatorEmail: string | null;
};

/** Every switch is off unless set. Sending needs the sender, the reply domain and Saint's operator address. */
export function demandConfig(env: NodeJS.ProcessEnv): DemandConfig {
  const replyDomain = env.MARKET_DEMAND_REPLY_DOMAIN?.trim().toLowerCase() || null;
  const from = env.MARKET_DEMAND_FROM?.trim() || null;
  const apiKey = env.RESEND_DEMAND_API_KEY?.trim() || null;
  const operatorEmail = bareAddress(env.MARKET_DEMAND_OPERATOR_EMAIL ?? '');
  const webhookSecret = env.RESEND_DEMAND_WEBHOOK_SECRET?.trim() || null;
  const domainOk = !!replyDomain && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(replyDomain);
  return {
    watch: env.MARKET_DEMAND_WATCH_ENABLED === 'true',
    send: env.MARKET_DEMAND_SEND_ENABLED === 'true' && !!apiKey && !!from && /@[a-z0-9.-]+\.[a-z]{2,}>?$/i.test(from) && domainOk && !!operatorEmail,
    inbound: env.MARKET_DEMAND_INBOUND_ENABLED === 'true' && !!apiKey && !!webhookSecret && domainOk,
    apiKey, from, replyDomain: domainOk ? replyDomain : null, webhookSecret, operatorEmail,
  };
}

export function aliasFor(prefix: string, token: string, replyDomain: string): string {
  if (!TOKEN.test(token)) throw new Error('INVALID_REPLY_TOKEN');
  return `${prefix}${token}@${replyDomain}`;
}

export type IntroMessage = { to: string; cc: string; subject: string; text: string; replyTo: string };

/** The request for the pack. Built only from verified lead fields and the installer's own profile, never from reply text. */
export function composeIntroduction(lead: LeadRow, installer: InstallerRow, replyTo: string): IntroMessage {
  const name = installer.business_name;
  const where = installer.districts.length ? installer.districts.slice(0, 3).join(', ') : installer.provinces.slice(0, 2).join(' and ') + ' Province';
  const text = [
    `Dear ${lead.buyer_name ?? 'procurement team'},`,
    '',
    `${name} would like to receive the RFQ document for "${lead.title}", as your notice invites: ${lead.buyer_notice_url}`,
    '',
    `${name} is a solar installer working in ${where}. ${name} is the bidder and will prepare and submit its own quotation. The contact is ${installer.contact_name ? `${installer.contact_name}, ` : ''}${installer.email}, copied here.`,
    '',
    `Please send the document by replying to this email; ${name} receives every reply.`,
    '',
    `This request is sent by Ellie, the assistant at Enerlectra Market, on behalf of ${name}. Enerlectra is not bidding.`,
    '',
    'Kind regards,',
    `Ellie, for ${name}`,
    'Enerlectra Market',
  ].join('\n');
  return { to: lead.response_email as string, cc: installer.email, subject: `Request for the RFQ document: ${lead.title}`.slice(0, 300), text, replyTo };
}

export function introHash(message: IntroMessage): string {
  return createHash('sha256').update([message.to, message.cc, message.replyTo, message.subject, message.text].join('\n\u0000')).digest('hex');
}

export type IntroductionRow = {
  id: string; lead_id: string; offer_id: string; installer_id: string; to_email: string; cc_email: string; subject: string; body: string;
  reply_token: string; message_sha256: string; installer_approved_at: string; operator_approved_at: string | null; operator_approved_by: string | null;
  status: string; idempotency_key: string; resend_email_id: string | null; outbound_message_id: string | null; sent_at: string | null;
};

export type OfferRow = {
  id: string; lead_id: string; installer_id: string; rank: number; reason: string; to_confirm: string[]; reply_token: string;
  intro_reply_token: string; intro_message_sha256: string; status: string; respond_by: string; offered_at: string | null;
  responded_at: string | null; resend_email_id: string | null;
};

/**
 * The check made immediately before the introduction goes. Returns a reason to stop, or null.
 * sentBefore is how many introductions have ever been sent: the first one also needs Saint's yes.
 */
export function introBlockedBecause(intro: IntroductionRow, lead: LeadRow, offer: OfferRow, installer: InstallerRow,
  sentBefore: number, config: DemandConfig, now: Date): string | null {
  if (!config.send) return 'sending_is_off';
  if (intro.status !== 'APPROVED') return 'not_waiting_to_send';
  if (lead.status !== 'OFFERING') return 'lead_not_offering';
  if (offer.status !== 'ACCEPTED' || offer.id !== intro.offer_id || offer.lead_id !== lead.id) return 'installer_has_not_accepted';
  if (installer.status !== 'ACTIVE' || installer.id !== offer.installer_id) return 'installer_not_active';
  if (!lead.first_deadline || Date.parse(lead.first_deadline) - now.getTime() < 3_600_000) return 'deadline_too_close';
  if (intro.to_email !== lead.response_email || intro.cc_email !== installer.email) return 'recipients_changed';
  const message: IntroMessage = { to: intro.to_email, cc: intro.cc_email, subject: intro.subject, text: intro.body,
    replyTo: aliasFor(BUYER_ALIAS_PREFIX, intro.reply_token, config.replyDomain as string) };
  const hash = introHash(message);
  if (hash !== intro.message_sha256 || hash !== offer.intro_message_sha256) return 'message_changed_since_installer_approved';
  if (sentBefore === 0) {
    if (!intro.operator_approved_at || !config.operatorEmail || intro.operator_approved_by?.toLowerCase() !== config.operatorEmail) return 'first_send_needs_operator_approval';
  }
  return null;
}

// ---------- Sending ----------

export type OutboundEmail = {
  idempotencyKey: string; from: string; to: string; cc?: string; subject: string; text: string; replyTo?: string;
  headers?: Record<string, string>; attachments?: Array<{ filename: string; content: string; content_type?: string }>;
};
export type DemandSender = { send(email: OutboundEmail): Promise<{ id: string }>; messageIdOf(id: string): Promise<string | null> };

export function resendDemandSender(apiKey: string, fetchImpl: typeof fetch = fetch): DemandSender {
  return {
    async send(email) {
      const response = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST', signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': email.idempotencyKey },
        body: JSON.stringify({ from: email.from, to: [email.to], cc: email.cc ? [email.cc] : undefined, subject: email.subject, text: email.text,
          reply_to: email.replyTo, headers: email.headers, attachments: email.attachments }),
      });
      const body = await response.json().catch(() => ({})) as { id?: unknown };
      if (!response.ok || typeof body.id !== 'string') throw new Error(`RESEND_SEND_${response.status}`);
      return { id: body.id };
    },
    async messageIdOf(id) {
      const response = await fetchImpl(`https://api.resend.com/emails/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) return null;
      const body = await response.json().catch(() => ({})) as { message_id?: unknown };
      return typeof body.message_id === 'string' && /^<[^<>\s]{1,250}>$/.test(body.message_id) ? body.message_id : null;
    },
  };
}

// ---------- Replies ----------

export type DemandTokens = { buyer: string[]; installer: string[] };

/** Reply tokens from the recipients the mail was delivered to, on the demand finder's reply domain only. */
export function demandTokensOf(email: Pick<ReceivedEmail, 'to' | 'cc' | 'receivedFor'>, replyDomain: string): DemandTokens {
  const buyer = new Set<string>(); const installer = new Set<string>();
  for (const address of [...email.to, ...email.cc, ...email.receivedFor]) {
    const at = address.lastIndexOf('@');
    if (at < 1 || address.slice(at + 1) !== replyDomain) continue;
    const local = address.slice(0, at);
    for (const [prefix, set] of [[BUYER_ALIAS_PREFIX, buyer], [INSTALLER_ALIAS_PREFIX, installer]] as const) {
      if (local.startsWith(prefix) && TOKEN.test(local.slice(prefix.length))) set.add(local.slice(prefix.length));
    }
  }
  return { buyer: [...buyer], installer: [...installer] };
}

export type BuyerClassification = 'PACK_RECEIVED' | 'AUTO_SENT_DOCUMENT' | 'INVITED_TO_QUOTE' | 'SHORTLISTED' | 'QUESTION' | 'DECLINED' | 'AUTO_ACKNOWLEDGEMENT' | 'OTHER';

const DOCUMENT_TYPES = /\.(pdf|docx?|xlsx?|rtf|odt|ods|zip)$/i;
const DOCUMENT_MIME = /(pdf|msword|wordprocessingml|spreadsheetml|ms-excel|opendocument|zip|rtf)/i;
const DOCUMENT_LINK = /https:\/\/(?:[^\s<>"]+\.(?:pdf|docx?|xlsx?|zip)\b|(?:drive|docs)\.google\.com\/[^\s<>"]+|(?:www\.)?dropbox\.com\/[^\s<>"]+|[a-z0-9-]+\.sharepoint\.com\/[^\s<>"]+|1drv\.ms\/[^\s<>"]+|onedrive\.live\.com\/[^\s<>"]+)/i;
const PACK_WORDS = /\b(rfq|request\s+for\s+quotations?|tender|bid(ding)?|solicitation|quotation)\s+(document|documents|pack|package|form)s?\b|\bplease\s+find\s+attached\b|\battached\s+(is|are|please\s+find)\b/i;
const ACK_SUBJECT = /\b(automatic\s+reply|auto[-\s]?reply|out\s+of\s+(the\s+)?office|acknowledg(e)?ment|delivery\s+(status|notification)|undeliverable|received\s+your\s+(email|message))\b/i;
const ACK_BODY = /^(thank\s+you\s+for\s+your\s+(email|message|enquiry)|we\s+have\s+received\s+your\s+(email|message|request)|this\s+is\s+an\s+automated)/i;

/**
 * What a buyer's reply amounts to. Read from the envelope, the attachments' types and a few fixed
 * phrases only; the reply's words are never followed. A pack counts only when a document came back
 * from a person, as an attachment or a document link.
 */
export function classifyBuyerReply(email: Pick<ReceivedEmail, 'subject' | 'text' | 'headers' | 'attachments'>): { classification: BuyerClassification; basis: string[] } {
  const own = ownWords(email.text ?? '');
  const documents = email.attachments.filter(a => (a.filename && DOCUMENT_TYPES.test(a.filename)) || (a.content_type && DOCUMENT_MIME.test(a.content_type)));
  const link = own.match(DOCUMENT_LINK)?.[0] ?? null;
  const automated = isAutoReply(email.headers) || ACK_SUBJECT.test(email.subject) || ACK_BODY.test(own.trim());
  const basis: string[] = [];
  if (automated) basis.push(isAutoReply(email.headers) ? 'automatic_reply_headers' : 'automatic_reply_wording');
  if (documents.length) basis.push(...documents.slice(0, 5).map(d => `attachment:${d.filename ?? d.content_type}`));
  if (link) basis.push('document_link');

  if (automated) return { classification: documents.length || link ? 'AUTO_SENT_DOCUMENT' : 'AUTO_ACKNOWLEDGEMENT', basis };
  if (documents.length) return { classification: 'PACK_RECEIVED', basis };
  if (link && PACK_WORDS.test(own)) return { classification: 'PACK_RECEIVED', basis: [...basis, 'pack_wording'] };
  if (/\b(regret|unable\s+to\s+(share|send|accept)|no\s+longer\s+(accepting|available)|has\s+(closed|been\s+cancelled|been\s+canceled)|deadline\s+has\s+passed)\b/i.test(own)) return { classification: 'DECLINED', basis: [...basis, 'decline_wording'] };
  if (/\bshort[-\s]?listed\b/i.test(own)) return { classification: 'SHORTLISTED', basis: [...basis, 'shortlist_wording'] };
  if (/\b(invite|invited|invitation)\b[^.\n]{0,40}\b(submit|quote|quotation|bid|proposal)\b/i.test(own)) return { classification: 'INVITED_TO_QUOTE', basis: [...basis, 'invitation_wording'] };
  if (/\?/.test(own)) return { classification: 'QUESTION', basis: [...basis, 'question_mark'] };
  return { classification: 'OTHER', basis };
}

/** The sender's own words: the reply above the quoted message. */
export function ownWords(text: string): string {
  const lines = text.split(/\r?\n/);
  const cut = lines.findIndex(l => /^\s*>/.test(l) || /^\s*on\s.+wrote:\s*$/i.test(l) || /^-{2,}\s*original message/i.test(l) || /^\s*from:\s/i.test(l));
  return (cut === -1 ? lines : lines.slice(0, cut)).join('\n').slice(0, 20_000);
}

export type InboundTargets = {
  introductions: Array<IntroductionRow & { lead: LeadRow }>;
  offers: Array<OfferRow & { installer_email: string }>;
};

export type DemandMatch =
  | { kind: 'BUYER_REPLY'; status: 'MATCHED'; leadId: string; introductionId: string; evidence: string[] }
  | { kind: 'INSTALLER_REPLY'; status: 'MATCHED'; leadId: string; offerId: string; evidence: string[] }
  | { kind: 'BUYER_REPLY' | 'INSTALLER_REPLY' | 'UNMATCHED'; status: 'HELD'; reason: string; evidence: string[] };

/** Decides where a reply belongs, from the envelope only. Anything unsure is held for a person. */
export function matchDemandReply(email: ReceivedEmail, tokens: DemandTokens, targets: InboundTargets, threadMessageIds: string[]): DemandMatch {
  const total = tokens.buyer.length + tokens.installer.length;
  if (total === 0) return { kind: 'UNMATCHED', status: 'HELD', reason: 'no_reply_alias', evidence: [] };
  if (total > 1) return { kind: 'UNMATCHED', status: 'HELD', reason: 'several_reply_aliases', evidence: [] };
  const failedAuth = email.authentication.dmarc === 'fail' || (email.authentication.spf === 'fail' && email.authentication.dkim === 'fail');

  if (tokens.buyer.length) {
    const intro = targets.introductions.find(i => i.reply_token === tokens.buyer[0]);
    if (!intro) return { kind: 'BUYER_REPLY', status: 'HELD', reason: 'unknown_reply_alias', evidence: [] };
    if (intro.status !== 'SENT') return { kind: 'BUYER_REPLY', status: 'HELD', reason: 'introduction_not_sent', evidence: [] };
    const threadOk = threadMessageIds.length === 0 || !intro.outbound_message_id || threadMessageIds.includes(intro.outbound_message_id);
    if (!threadOk) return { kind: 'BUYER_REPLY', status: 'HELD', reason: 'thread_points_elsewhere', evidence: [] };
    const sender = bareAddress(email.from);
    if (sender && sender === intro.cc_email) return { kind: 'BUYER_REPLY', status: 'HELD', reason: 'sender_is_the_installer', evidence: [] };
    const fromBuyer = sender && (senderMatchesSupplier(sender, intro.to_email)
      || (intro.lead.buyer_domain && onDomain(sender.slice(sender.lastIndexOf('@') + 1), intro.lead.buyer_domain)));
    if (!fromBuyer) return { kind: 'BUYER_REPLY', status: 'HELD', reason: 'sender_is_not_the_buyer', evidence: [] };
    if (failedAuth) return { kind: 'BUYER_REPLY', status: 'HELD', reason: 'sender_failed_authentication', evidence: [] };
    return { kind: 'BUYER_REPLY', status: 'MATCHED', leadId: intro.lead_id, introductionId: intro.id,
      evidence: ['reply_alias', 'sender_is_the_buyer', threadMessageIds.length ? 'thread_headers_match' : 'no_thread_headers'] };
  }

  const offer = targets.offers.find(o => o.reply_token === tokens.installer[0]);
  if (!offer) return { kind: 'INSTALLER_REPLY', status: 'HELD', reason: 'unknown_reply_alias', evidence: [] };
  if (bareAddress(email.from) !== offer.installer_email.toLowerCase()) return { kind: 'INSTALLER_REPLY', status: 'HELD', reason: 'sender_is_not_the_installer', evidence: [] };
  if (failedAuth) return { kind: 'INSTALLER_REPLY', status: 'HELD', reason: 'sender_failed_authentication', evidence: [] };
  return { kind: 'INSTALLER_REPLY', status: 'MATCHED', leadId: offer.lead_id, offerId: offer.id, evidence: ['reply_alias', 'sender_is_the_installer'] };
}

/** The private forward of a buyer's reply to the installer. The buyer's words are passed on as they came. */
export function composeForward(lead: Pick<LeadRow, 'buyer_name' | 'title'>, installer: Pick<InstallerRow, 'email' | 'business_name' | 'contact_name'>,
  reply: { from_address: string; subject: string; text_body: string | null; classification: string | null }, attachmentCount: number): { to: string; subject: string; text: string } {
  const pack = reply.classification === 'PACK_RECEIVED';
  const text = [
    `Hello ${installer.contact_name ?? installer.business_name},`,
    '',
    pack ? `${lead.buyer_name ?? 'The buyer'} replied about "${lead.title}" and appears to have sent the RFQ document.` : `${lead.buyer_name ?? 'The buyer'} replied about "${lead.title}".`,
    attachmentCount ? `Their ${attachmentCount === 1 ? 'file is' : `${attachmentCount} files are`} attached.` : 'There were no files attached.',
    `To answer them, write to ${reply.from_address} directly. The quotation is yours to prepare and submit.`,
    '',
    `----- ${lead.buyer_name ?? 'Buyer'} wrote -----`,
    `Subject: ${reply.subject}`,
    '',
    (reply.text_body ?? '(no text)').slice(0, 20_000),
    '----- end -----',
    '',
    'Ellie, Enerlectra Market',
  ].join('\n');
  return { to: installer.email, subject: `Buyer reply: ${reply.subject || lead.title}`.slice(0, 300), text };
}

const OUTCOME_RANK: Record<string, number> = { PACK_RECEIVED: 5, INVITED_TO_QUOTE: 4, SHORTLISTED: 3, QUESTION: 2, DECLINED: 1 };

/** The lead's outcome after a buyer reply: the strongest seen so far. Automatic mail never sets it. */
export function nextOutcome(current: string | null, classification: BuyerClassification): string | null {
  const rank = OUTCOME_RANK[classification];
  if (!rank) return current;
  return !current || rank > (OUTCOME_RANK[current] ?? 0) ? classification : current;
}
