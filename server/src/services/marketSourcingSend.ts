import { createHash } from 'node:crypto';
import { newReplyToken, replyAliasFor } from './marketSourcingReplies.js';
import type { ShortlistPick, SourcingRequest } from './marketSourcingSearch.js';

// Enerlectra Market sourcing: approved enquiries and follow-ups (migration 265).
//
// The buyer approves once: the exact recipients, the exact message to each, how many follow-ups
// and until when. Before every send Ellie checks that approval again (not revoked, not expired,
// message unchanged, supplier not opted out, request still open). Sending is off unless
// MARKET_SOURCING_SEND_ENABLED=true. Each send has a fixed idempotency key, so a retry or a second
// worker cannot send the same message twice.

export type SendConfig = { apiKey: string; from: string; replyDomain: string };

export function sourcingSendConfig(env: NodeJS.ProcessEnv): SendConfig | null {
  if (env.MARKET_SOURCING_SEND_ENABLED !== 'true') return null;
  const apiKey = env.RESEND_SOURCING_API_KEY?.trim();
  const from = env.MARKET_SOURCING_FROM?.trim();
  const replyDomain = env.MARKET_SOURCING_REPLY_DOMAIN?.trim().toLowerCase();
  if (!apiKey || !from || !replyDomain || !/@[a-z0-9.-]+\.[a-z]{2,}>?$/i.test(from)) return null;
  return { apiKey, from, replyDomain };
}

export type EnquiryDraft = {
  id: string; request_id: string; supplier_id: string; supplier_name: string; supplier_email: string;
  reply_token: string; shortlist_reason: string; shortlist_unknowns: string[]; status: string;
  approval_id: string | null; approved_message_sha256: string | null; outbound_message_id: string | null;
  followups_sent: number; last_sent_at: string | null; supplier_opted_out: boolean;
};

export type Approval = {
  id: string; request_id: string; approved_by_email: string; follow_up_max: number; follow_up_after_days: number;
  valid_until: string; approved_at: string; revoked_at: string | null;
};

export type ComposedMessage = { to: string; subject: string; text: string; replyTo: string };

/** The enquiry text comes only from the buyer's request and our template, never from a page or a reply. */
export function composeEnquiry(request: SourcingRequest, enquiry: Pick<EnquiryDraft, 'supplier_name' | 'supplier_email' | 'reply_token'>, replyDomain: string): ComposedMessage {
  const alts = request.alternatives.length ? ` (or ${request.alternatives.join(' / ')})` : '';
  const subject = `Enquiry: ${request.quantity} x ${request.item_model} to ${request.destination_city}, needed by ${request.need_by}`;
  const text = [
    `Hello ${enquiry.supplier_name},`,
    '',
    `I'm Ellie, the AI sourcing assistant for Enerlectra Market. I'm asking on behalf of a solar installer who needs:`,
    `- ${request.quantity} x ${request.item_model}${alts}`,
    `- delivered to ${request.destination_city}, ${request.destination_country} by ${request.need_by}`,
    '',
    'Could you reply to this email with:',
    '1. How many you can sell now, and from which branch',
    '2. The delivered total, including delivery and any taxes or duties',
    `3. The delivery date to ${request.destination_city}`,
    '4. Warranty terms',
    '5. How long the quote is valid',
    // This version is fixed when the shortlist is first saved, preserving old approved message hashes.
    ...(request.search_notes?.commercial_terms_v1 ? [
      'For an exact landed-cost comparison, please state the exact make and part number on a line beginning "Model:".',
      'State the total for the requested quantity and named destination, in one currency. Separately itemise equipment, freight/insurance, clearance, duties, taxes and final delivery where applicable; tell us which are included, and any excluded or uncertain charges.',
      'For cross-border shipments, state the Incoterm and named place, origin, importer of record, estimated arrival (not dispatch), and how local warranty service works.',
      'If all those charges are included, please explicitly confirm that the delivered total includes delivery, insurance, taxes, duties and customs clearing (or explain why a charge is not applicable).',
    ] : []),
    ...(request.search_notes?.commercial_terms_v2?[
      'If quoting goods before delivery, use separate labelled lines: Equipment total: USD [amount and currency]; Incoterm: EXW/FCA/FOB [named place]; Country of origin: [country]; Packing details: [package count, gross weight, dimensions]. Do not include an assumed freight or statutory rate. State validity and warranty.',
    ]:[]),
    '',
    'This is an enquiry, not an order. The installer decides whether to buy.',
    `If you'd rather not get Market enquiries, reply "stop" and we won't write again.`,
    '',
    'Ellie, Enerlectra Market',
  ].join('\n');
  return { to: enquiry.supplier_email, subject, text, replyTo: replyAliasFor(enquiry.reply_token, replyDomain) };
}

export function composeFollowUp(request: SourcingRequest, enquiry: Pick<EnquiryDraft, 'supplier_name' | 'supplier_email' | 'reply_token'>, replyDomain: string, number: number): ComposedMessage {
  const first = composeEnquiry(request, enquiry, replyDomain);
  const text = [
    `Hello ${enquiry.supplier_name},`,
    '',
    `Following up on my enquiry for ${request.quantity} x ${request.item_model} delivered to ${request.destination_city} by ${request.need_by}.`,
    'If you can supply it, a reply with the quantity, delivered total, delivery date, warranty and how long the price holds would help the installer decide.',
    ...(request.search_notes?.commercial_terms_v1 ? ['Please also confirm the exact model, named delivery destination and which freight, insurance, clearing, duty and tax charges are included or still payable.'] : []),
    `If you can't, a short "no" is just as useful. Reply "stop" if you'd rather not hear from Market again.`,
    '',
    'Ellie, Enerlectra Market',
  ].join('\n');
  return { to: first.to, subject: `Re: ${first.subject}`, text: number > 0 ? text : first.text, replyTo: first.replyTo };
}

export function messageHash(message: ComposedMessage): string {
  return createHash('sha256').update([message.to, message.replyTo, message.subject, message.text].join('\n\u0000')).digest('hex');
}

/** Turns shortlist picks into enquiry drafts. Nothing is sent. */
export function draftEnquiries(request: SourcingRequest, picks: ShortlistPick[], suppliers: Map<string, { sales_email: string | null }>): Array<Omit<EnquiryDraft, 'id'>> {
  return picks.filter(p => suppliers.get(p.supplierId)?.sales_email).map(p => ({
    request_id: request.id, supplier_id: p.supplierId, supplier_name: p.supplierName, supplier_email: suppliers.get(p.supplierId)!.sales_email as string,
    reply_token: newReplyToken(), shortlist_reason: p.reason, shortlist_unknowns: p.unknowns, status: 'DRAFT',
    approval_id: null, approved_message_sha256: null, outbound_message_id: null, followups_sent: 0, last_sent_at: null, supplier_opted_out: false,
  }));
}

export type SendBlock = { enquiryId: string; why: string };

/** The check made immediately before every send. Returns a reason to stop, or null. */
export function sendBlockedBecause(request: SourcingRequest, approval: Approval | null, enquiry: EnquiryDraft, message: ComposedMessage, now: Date): string | null {
  if (request.status !== 'OPEN') return 'request_not_open';
  if (!approval || enquiry.approval_id !== approval.id || approval.request_id !== request.id) return 'not_approved';
  if (approval.revoked_at) return 'approval_revoked';
  if (Date.parse(approval.valid_until) <= now.getTime()) return 'approval_expired';
  if (Date.parse(`${request.need_by}T23:59:59Z`) <= now.getTime()) return 'deadline_passed';
  if (enquiry.supplier_opted_out) return 'supplier_opted_out';
  if (enquiry.status === 'REVOKED' || enquiry.status === 'CLOSED') return 'enquiry_closed';
  if (enquiry.approved_message_sha256 !== messageHash(message)) return 'message_changed_since_approval';
  return null;
}

export type ResendSend = (input: { idempotencyKey: string; from: string; to: string; subject: string; text: string; replyTo: string;
  headers?: Record<string, string> }) => Promise<{ id: string }>;
export type ResendMessageId = (emailId: string) => Promise<string | null>;

export function resendSender(apiKey: string, fetchImpl: typeof fetch = fetch): { send: ResendSend; messageIdOf: ResendMessageId } {
  return {
    async send(input) {
      const response = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST', signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': input.idempotencyKey },
        body: JSON.stringify({ from: input.from, to: [input.to], subject: input.subject, text: input.text, reply_to: input.replyTo, headers: input.headers }),
      });
      const body = await response.json().catch(() => ({})) as { id?: unknown };
      if (!response.ok || typeof body.id !== 'string') throw new Error(`RESEND_SEND_${response.status}`);
      return { id: body.id };
    },
    async messageIdOf(emailId) {
      const response = await fetchImpl(`https://api.resend.com/emails/${encodeURIComponent(emailId)}`, {
        headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) return null;
      const body = await response.json().catch(() => ({})) as { message_id?: unknown };
      return typeof body.message_id === 'string' && /^<[^<>\s]{1,250}>$/.test(body.message_id) ? body.message_id : null;
    },
  };
}

export interface SendStore {
  /** Claims a send slot once per (enquiry, sequence). Returns false if it was already claimed and finished. */
  claimSend(enquiryId: string, sequence: number, idempotencyKey: string): Promise<'NEW' | 'PENDING' | 'SENT'>;
  finishSend(enquiryId: string, sequence: number, result: { resendEmailId: string; messageId: string | null; at: string }): Promise<void>;
  failSend(enquiryId: string, sequence: number, error: string): Promise<void>;
  hasMatchedReply(enquiryId: string): Promise<boolean>;
}

export type SendOutcome = { sent: string[]; followedUp: string[]; blocked: SendBlock[]; failed: SendBlock[] };

/**
 * Sends approved first enquiries that have not gone yet, and follow-ups that are due under the
 * approval. Safe to run repeatedly: a claimed slot is never sent twice.
 */
export async function runApprovedSends(
  deps: { config: SendConfig; store: SendStore; resend: { send: ResendSend; messageIdOf: ResendMessageId } },
  request: SourcingRequest, approval: Approval | null, enquiries: EnquiryDraft[], now: Date,
): Promise<SendOutcome> {
  const out: SendOutcome = { sent: [], followedUp: [], blocked: [], failed: [] };
  for (const enquiry of enquiries) {
    let sequence: number;
    if (enquiry.status === 'DRAFT') sequence = 0;
    else if (enquiry.status === 'SENT') {
      if (!approval || enquiry.followups_sent >= approval.follow_up_max || !enquiry.last_sent_at) continue;
      if (now.getTime() - Date.parse(enquiry.last_sent_at) < approval.follow_up_after_days * 86_400_000) continue;
      if (await deps.store.hasMatchedReply(enquiry.id)) continue;
      sequence = enquiry.followups_sent + 1;
    } else continue;

    const first = composeEnquiry(request, enquiry, deps.config.replyDomain);
    const blocked = sendBlockedBecause(request, approval, enquiry, first, now);
    if (blocked) { out.blocked.push({ enquiryId: enquiry.id, why: blocked }); continue; }
    const message = sequence === 0 ? first : composeFollowUp(request, enquiry, deps.config.replyDomain, sequence);
    const key = `market-sourcing-${enquiry.id}-${sequence}`;
    const claim = await deps.store.claimSend(enquiry.id, sequence, key);
    if (claim === 'SENT') continue;
    try {
      const headers = sequence > 0 && enquiry.outbound_message_id ? { 'In-Reply-To': enquiry.outbound_message_id, References: enquiry.outbound_message_id } : undefined;
      const { id } = await deps.resend.send({ idempotencyKey: key, from: deps.config.from, to: message.to, subject: message.subject, text: message.text, replyTo: message.replyTo, headers });
      const messageId = sequence === 0 ? await deps.resend.messageIdOf(id).catch(() => null) : null;
      await deps.store.finishSend(enquiry.id, sequence, { resendEmailId: id, messageId, at: now.toISOString() });
      (sequence === 0 ? out.sent : out.followedUp).push(enquiry.id);
    } catch (error) {
      const why = error instanceof Error ? error.message.slice(0, 120) : 'UNKNOWN';
      await deps.store.failSend(enquiry.id, sequence, why);
      out.failed.push({ enquiryId: enquiry.id, why });
    }
  }
  return out;
}
