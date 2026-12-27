import type { SupabaseClient } from '@supabase/supabase-js';
import { messageHash, composeEnquiry, draftEnquiries, runApprovedSends, sourcingSendConfig, resendSender,
  type Approval, type EnquiryDraft, type ResendMessageId, type ResendSend, type SendOutcome, type SendStore } from './marketSourcingSend.js';
import { modelKey, shortlistSuppliers, type ListingRow, type ShortlistExclusion, type ShortlistPick, type SourcingRequest, type SupplierRow } from './marketSourcingSearch.js';
import { answerForRequest, downloadReplyAttachment, quoteFromReply, type Quote, type ReplyAttachment, type RequestAnswer } from './marketSourcingQuotes.js';

// Enerlectra Market sourcing, end to end for one request (migration 265):
//   shortlist (Ellie searches, explains each pick)  ->  buyer approves once  ->  approved sends and
//   follow-ups  ->  replies matched by the reply endpoint (264)  ->  quotes read  ->  the answer.
// The only person in the loop is the buyer, at approval and at the decision. Nothing here orders,
// reserves, pays, or shares one buyer's request with another.

export type ApprovalInput = {
  requestId: string; approverEmail: string; enquiryIds: string[]; followUpMax: number; followUpAfterDays: number; validUntil: string;
};

export type MatchedReply = {
  inboundId: string; resendEmailId: string; requestId: string; enquiryId: string; text: string | null; receivedAt: string;
  attachments: Array<{ id: string; filename: string | null; content_type: string | null }>;
};

export interface SourcingWorkStore extends SendStore {
  request(requestId: string): Promise<(SourcingRequest & { buyer_email: string }) | null>;
  openRequestsWithApproval(): Promise<string[]>;
  suppliers(): Promise<SupplierRow[]>;
  listingsForModels(modelKeys: string[]): Promise<ListingRow[]>;
  enquiries(requestId: string): Promise<EnquiryDraft[]>;
  createEnquiries(drafts: Array<Omit<EnquiryDraft, 'id'>>): Promise<EnquiryDraft[]>;
  latestApproval(requestId: string): Promise<Approval | null>;
  saveApproval(approval: Omit<Approval, 'id' | 'approved_at' | 'revoked_at'>, hashes: Map<string, string>): Promise<Approval>;
  revokeApproval(requestId: string, at: string): Promise<void>;
  matchedRepliesWithoutQuote(limit: number): Promise<MatchedReply[]>;
  saveQuote(reply: MatchedReply, quote: Quote): Promise<void>;
  quotes(requestId: string): Promise<Quote[]>;
  markSupplierOptedOut(enquiryId: string, at: string): Promise<void>;
}

/** Ellie's search for one request. Creates draft enquiries for her picks; sends nothing. */
export async function planShortlist(store: SourcingWorkStore, requestId: string, now: Date, limit = 3):
  Promise<{ picks: ShortlistPick[]; excluded: ShortlistExclusion[]; drafts: EnquiryDraft[] }> {
  const request = await store.request(requestId);
  if (!request || request.status !== 'OPEN' || !request.item_model || !request.quantity || !request.need_by) throw new Error('REQUEST_NOT_READY');
  const keys = [request.item_model, ...request.alternatives].map(modelKey);
  const [suppliers, listings, existing] = await Promise.all([store.suppliers(), store.listingsForModels(keys), store.enquiries(requestId)]);
  const result = shortlistSuppliers(request, suppliers, listings, now, limit);
  if (existing.length) return { ...result, drafts: existing };
  const drafts = await store.createEnquiries(draftEnquiries(request, result.picks, new Map(suppliers.map(s => [s.id, s]))));
  return { ...result, drafts };
}

/** The buyer's one approval: these suppliers, these exact messages, this many follow-ups, until then. */
export async function approveEnquiries(store: SourcingWorkStore, input: ApprovalInput, replyDomain: string, now: Date): Promise<Approval> {
  const request = await store.request(input.requestId);
  if (!request || request.status !== 'OPEN') throw new Error('REQUEST_NOT_OPEN');
  if (input.approverEmail.trim().toLowerCase() !== request.buyer_email.toLowerCase()) throw new Error('ONLY_THE_BUYER_APPROVES');
  if (!Number.isInteger(input.followUpMax) || input.followUpMax < 0 || input.followUpMax > 3) throw new Error('FOLLOW_UP_MAX_INVALID');
  if (!Number.isInteger(input.followUpAfterDays) || input.followUpAfterDays < 1 || input.followUpAfterDays > 14) throw new Error('FOLLOW_UP_SPACING_INVALID');
  if (!(Date.parse(input.validUntil) > now.getTime())) throw new Error('VALID_UNTIL_INVALID');
  const enquiries = (await store.enquiries(input.requestId)).filter(e => input.enquiryIds.includes(e.id));
  if (!enquiries.length || enquiries.length !== new Set(input.enquiryIds).size || enquiries.some(e => e.status !== 'DRAFT')) throw new Error('ENQUIRIES_INVALID');
  const hashes = new Map(enquiries.map(e => [e.id, messageHash(composeEnquiry(request, e, replyDomain))]));
  return store.saveApproval({ request_id: request.id, approved_by_email: request.buyer_email, follow_up_max: input.followUpMax,
    follow_up_after_days: input.followUpAfterDays, valid_until: new Date(Math.min(Date.parse(input.validUntil), Date.parse(`${request.need_by}T23:59:59Z`))).toISOString() }, hashes);
}

export type TickDeps = {
  store: SourcingWorkStore; env: NodeJS.ProcessEnv;
  resend?: { send: ResendSend; messageIdOf: ResendMessageId };
  downloadAttachment?: (resendEmailId: string, attachmentId: string) => Promise<ReplyAttachment | null>;
  readPdf?: (bytes: Buffer) => Promise<string>;
};

/**
 * One pass of Ellie's sourcing work. Sends only when sending is switched on; reads quotes from
 * replies the endpoint has already matched. Safe to run again at any time.
 */
export async function sourcingTick(deps: TickDeps, now: Date): Promise<{ sends: Record<string, SendOutcome>; quotesRead: number; sendingOff: boolean }> {
  const config = sourcingSendConfig(deps.env);
  const sends: Record<string, SendOutcome> = {};
  if (config) {
    const resend = deps.resend ?? resendSender(config.apiKey);
    for (const requestId of await deps.store.openRequestsWithApproval()) {
      const request = await deps.store.request(requestId);
      if (!request) continue;
      sends[requestId] = await runApprovedSends({ config, store: deps.store, resend }, request, await deps.store.latestApproval(requestId), await deps.store.enquiries(requestId), now);
    }
  }
  let quotesRead = 0;
  const apiKey = deps.env.RESEND_SOURCING_API_KEY?.trim();
  const download = deps.downloadAttachment ?? (apiKey ? (emailId: string, id: string) => downloadReplyAttachment(emailId, id, apiKey) : async () => null);
  for (const reply of await deps.store.matchedRepliesWithoutQuote(20)) {
    const enquiry = (await deps.store.enquiries(reply.requestId)).find(e => e.id === reply.enquiryId);
    if (!enquiry) continue;
    const attachments: ReplyAttachment[] = [];
    for (const a of reply.attachments.slice(0, 5)) {
      const isPdf = a.content_type === 'application/pdf' || /\.pdf$/i.test(a.filename ?? '');
      if (!isPdf) continue;
      attachments.push((await download(reply.resendEmailId, a.id).catch(() => null)) ?? { filename: a.filename, contentType: a.content_type, bytes: null });
    }
    const quote = await quoteFromReply({ enquiryId: enquiry.id, supplierName: enquiry.supplier_name, text: reply.text, received: new Date(reply.receivedAt), attachments }, { readPdf: deps.readPdf });
    if (quote.facts.optOut) await deps.store.markSupplierOptedOut(enquiry.id, now.toISOString());
    await deps.store.saveQuote(reply, quote);
    quotesRead += 1;
  }
  return { sends, quotesRead, sendingOff: !config };
}

/** What the buyer sees on their private request. */
export async function requestAnswer(store: SourcingWorkStore, requestId: string, now: Date): Promise<RequestAnswer> {
  const request = await store.request(requestId);
  if (!request) throw new Error('REQUEST_NOT_FOUND');
  const [enquiries, approval, quotes] = await Promise.all([store.enquiries(requestId), store.latestApproval(requestId), store.quotes(requestId)]);
  // A sent enquiry is still worth waiting on while the buyer's approval is in force.
  const active = Boolean(approval && !approval.revoked_at && Date.parse(approval.valid_until) > now.getTime());
  return answerForRequest(request, enquiries.map(e => ({ id: e.id, supplierName: e.supplier_name, status: active&&!e.supplier_opted_out?e.status:'REVOKED', stillWaiting: active && !e.supplier_opted_out })), quotes, now);
}

// ---------- Supabase ----------

export function supabaseSourcingWorkStore(db: SupabaseClient): SourcingWorkStore {
  const must = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
    if (r.error) throw new Error(`SOURCING_STORE_${what}: ${r.error.message}`);
    return r.data as T;
  };
  const enquiryColumns = 'id,request_id,supplier_id,supplier_name,supplier_email,reply_token,shortlist_reason,shortlist_unknowns,status,approval_id,approved_message_sha256,outbound_message_id,followups_sent,last_sent_at,market_suppliers(opted_out_at)';
  const toEnquiry = (r: Record<string, unknown>): EnquiryDraft => {
    const supplier = r.market_suppliers as { opted_out_at?: string | null } | null;
    return { ...(r as unknown as EnquiryDraft), shortlist_unknowns: (r.shortlist_unknowns as string[]) ?? [], supplier_opted_out: Boolean(supplier?.opted_out_at) };
  };
  return {
    async request(id) {
      const row = must(await db.from('market_sourcing_requests').select('id,buyer_email,status,item_model,alternatives,quantity,destination_city,destination_country,need_by,search_notes').eq('id', id).maybeSingle(), 'READ');
      return row as (SourcingRequest & { buyer_email: string }) | null;
    },
    async openRequestsWithApproval() {
      const rows = must(await db.from('market_sourcing_approvals').select('request_id,market_sourcing_requests!inner(status)').is('revoked_at', null)
        .gt('valid_until', new Date().toISOString()).eq('market_sourcing_requests.status', 'OPEN'), 'READ') as Array<{ request_id: string }>;
      return [...new Set(rows.map(r => r.request_id))];
    },
    async suppliers() {
      return must(await db.from('market_suppliers').select('id,name,sales_email,city,country,serves_countries,opted_out_at'), 'READ') as SupplierRow[];
    },
    async listingsForModels(keys) {
      return must(await db.from('market_supply_listings').select('id,supplier_id,source_id,model,model_key,price_amount,currency,stock_label,quantity_available,listing_url,seen_at,market_supply_sources!inner(enabled)')
        .in('model_key', keys).eq('market_supply_sources.enabled', true), 'READ') as ListingRow[];
    },
    async enquiries(requestId) {
      const rows = must(await db.from('market_sourcing_enquiries').select(enquiryColumns).eq('request_id', requestId), 'READ') as Array<Record<string, unknown>>;
      return rows.map(toEnquiry);
    },
    async createEnquiries(drafts) {
      if (!drafts.length) return [];
      const rows = drafts.map(({ approval_id: _a, approved_message_sha256: _h, outbound_message_id: _o, followups_sent: _f, last_sent_at: _l, supplier_opted_out: _s, ...d }) => d);
      return (must(await db.from('market_sourcing_enquiries').insert(rows).select(enquiryColumns), 'WRITE') as Array<Record<string, unknown>>).map(toEnquiry);
    },
    async latestApproval(requestId) {
      return must(await db.from('market_sourcing_approvals').select('*').eq('request_id', requestId).order('approved_at', { ascending: false }).limit(1).maybeSingle(), 'READ') as Approval | null;
    },
    async saveApproval(approval, hashes) {
      const saved = must(await db.from('market_sourcing_approvals').insert(approval).select('*').single(), 'WRITE') as Approval;
      for (const [enquiryId, hash] of hashes) {
        must(await db.from('market_sourcing_enquiries').update({ approval_id: saved.id, approved_message_sha256: hash }).eq('id', enquiryId).eq('request_id', approval.request_id).eq('status', 'DRAFT'), 'WRITE');
      }
      return saved;
    },
    async revokeApproval(requestId, at) {
      must(await db.from('market_sourcing_approvals').update({ revoked_at: at }).eq('request_id', requestId).is('revoked_at', null), 'WRITE');
    },
    async claimSend(enquiryId, sequence, idempotencyKey) {
      const inserted = must(await db.from('market_sourcing_sends').upsert({ enquiry_id: enquiryId, sequence, idempotency_key: idempotencyKey },
        { onConflict: 'enquiry_id,sequence', ignoreDuplicates: true }).select('id'), 'WRITE') as unknown[];
      if (inserted.length) return 'NEW';
      const row = must(await db.from('market_sourcing_sends').select('status').eq('enquiry_id', enquiryId).eq('sequence', sequence).single(), 'READ') as { status: string };
      return row.status === 'SENT' ? 'SENT' : 'PENDING';
    },
    async finishSend(enquiryId, sequence, result) {
      must(await db.from('market_sourcing_sends').update({ status: 'SENT', resend_email_id: result.resendEmailId, message_id: result.messageId, sent_at: result.at, error: null })
        .eq('enquiry_id', enquiryId).eq('sequence', sequence), 'WRITE');
      const patch: Record<string, unknown> = { last_sent_at: result.at };
      if (sequence === 0) Object.assign(patch, { status: 'SENT', sent_at: result.at, ...(result.messageId ? { outbound_message_id: result.messageId } : {}) });
      else patch.followups_sent = sequence;
      must(await db.from('market_sourcing_enquiries').update(patch).eq('id', enquiryId), 'WRITE');
    },
    async failSend(enquiryId, sequence, error) {
      must(await db.from('market_sourcing_sends').update({ status: 'FAILED', error }).eq('enquiry_id', enquiryId).eq('sequence', sequence).neq('status', 'SENT'), 'WRITE');
    },
    async hasMatchedReply(enquiryId) {
      const { count, error } = await db.from('market_sourcing_inbound_emails').select('id', { count: 'exact', head: true }).eq('enquiry_id', enquiryId).eq('match_status', 'MATCHED');
      if (error) throw new Error(`SOURCING_STORE_READ: ${error.message}`);
      return (count ?? 0) > 0;
    },
    async matchedRepliesWithoutQuote(limit) {
      const rows = must(await db.rpc('market_sourcing_replies_to_read', { p_limit: limit }), 'READ') as Array<Record<string, unknown>>;
      return rows.map(r => ({ inboundId: String(r.id), resendEmailId: String(r.resend_email_id), requestId: String(r.request_id), enquiryId: String(r.enquiry_id),
        text: (r.text_body as string | null) ?? null, receivedAt: String(r.received_at), attachments: (r.attachments as MatchedReply['attachments']) ?? [] }));
    },
    async saveQuote(reply, quote) {
      must(await db.from('market_sourcing_quotes').upsert({ request_id: reply.requestId, enquiry_id: reply.enquiryId, inbound_email_id: reply.inboundId, status: quote.status,
        facts: quote.facts, unconfirmed_because: quote.unconfirmedBecause }, { onConflict: 'inbound_email_id', ignoreDuplicates: true }), 'WRITE');
    },
    async quotes(requestId) {
      const rows = must(await db.from('market_sourcing_quotes').select('id,enquiry_id,status,facts,unconfirmed_because,checked_by_person,market_sourcing_enquiries(supplier_name),market_sourcing_inbound_emails(id,received_at)')
        .eq('request_id', requestId).order('created_at', { ascending: false }), 'READ') as Array<Record<string, unknown>>;
      const latest = new Map<string, Quote>();
      // A newer matched human reply may amend or withdraw the quote before the worker projects it.
      const replies = must(await db.from('market_sourcing_inbound_emails').select('id,enquiry_id,received_at').eq('request_id',requestId).eq('match_status','MATCHED').eq('auto_reply',false).order('received_at',{ascending:false}).order('id',{ascending:false}), 'READ') as Array<{id:string;enquiry_id:string;received_at:string}>;
      const newest = new Map<string,string>();
      for (const reply of replies) if (!newest.has(reply.enquiry_id)) newest.set(reply.enquiry_id,reply.id);
      const inbound=(row:Record<string,unknown>)=>row.market_sourcing_inbound_emails as {id?:string;received_at?:string}|null;
      rows.sort((a,b)=>String(inbound(b)?.received_at??'').localeCompare(String(inbound(a)?.received_at??''))||String(inbound(b)?.id??'').localeCompare(String(inbound(a)?.id??'')));
      for (const r of rows) {
        const enquiryId = String(r.enquiry_id);
        if (latest.has(enquiryId)) continue; // the newest reply from a supplier stands
        const e = r.market_sourcing_enquiries as { supplier_name?: string } | null;
        const pending = newest.get(enquiryId) !== inbound(r)?.id;
        latest.set(enquiryId, { enquiryId, quoteId:String(r.id), supplierName: e?.supplier_name ?? '', status: pending?'UNCONFIRMED':r.status as Quote['status'], facts: r.facts as Quote['facts'],
          unconfirmedBecause: pending?['a newer supplier reply has not been checked']:((r.unconfirmed_because as string[]) ?? []), checkedByPerson: !pending&&Boolean(r.checked_by_person) });
      }
      return [...latest.values()];
    },
    async markSupplierOptedOut(enquiryId, at) {
      const row = must(await db.from('market_sourcing_enquiries').select('supplier_id').eq('id', enquiryId).maybeSingle(), 'READ') as { supplier_id: string | null } | null;
      if (row?.supplier_id) must(await db.from('market_suppliers').update({ opted_out_at: at }).eq('id', row.supplier_id).is('opted_out_at', null), 'WRITE');
    },
  };
}
