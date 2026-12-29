import type { SupabaseClient } from '@supabase/supabase-js';
import { articleText, publicHttpUrl } from './marketSource.js';
import type { FetchText } from './marketSourcingSearch.js';
import { fetchReceivedEmail, isAutoReply, newReplyToken, receivedEmailId, threadIdsOf, type FetchLike, type ReceivedEmail } from './marketSourcingReplies.js';
import { downloadReplyAttachment } from './marketSourcingQuotes.js';
import { htmlEquipmentRequirements, linkedEquipmentPdf, pdfEquipmentRequirements } from './marketEquipmentRequirements.js';
import { isDemandPdf } from './marketDemandPdf.js';
import { DEMAND_USER_AGENT, findCandidates, verifyLead, verifyDemandPdf, type DemandSource, type LeadRow, type NoticeText, type Verification } from './marketDemandLeads.js';
import { composeOffer, installerAnswer, rankInstallers, respondBy, type InstallerRow } from './marketDemandMatch.js';
import {
  BUYER_ALIAS_PREFIX, INSTALLER_ALIAS_PREFIX, aliasFor, classifyBuyerReply, composeForward, composeIntroduction, demandTokensOf, introBlockedBecause,
  introHash, matchDemandReply, nextOutcome, type DemandConfig, type DemandMatch, type DemandSender, type IntroductionRow, type OfferRow,
} from './marketDemandIntro.js';

// Enerlectra Market demand finder, end to end (migration 267):
//   watch permitted sources -> verify against the buyer's own notice -> offer to the best-fit
//   installer (one at a time) -> installer's YES approves the exact request -> Saint's yes for the
//   first live send only -> send openly on the installer's behalf -> forward every buyer reply ->
//   record the outcome. A pack received is the pass. Nothing is published on Market.

export type InboundRow = {
  id?: string; resend_email_id: string; webhook_message_id: string; from_address: string; to_addresses: string[]; cc_addresses: string[];
  subject: string; message_id: string | null; in_reply_to: string[]; reference_ids: string[]; text_body: string | null;
  attachments: ReceivedEmail['attachments']; authentication: ReceivedEmail['authentication']; auto_reply: boolean;
  kind: 'BUYER_REPLY' | 'INSTALLER_REPLY' | 'UNMATCHED'; match_status: 'MATCHED' | 'HELD'; hold_reason: string | null;
  lead_id: string | null; introduction_id: string | null; offer_id: string | null; classification: string | null; classification_basis: string[];
};

export interface DemandStore {
  sources(): Promise<DemandSource[]>;
  insertFoundLead(lead: { source_id: string; found_url: string; buyer_name: string | null; buyer_domain: string; buyer_notice_url: string }): Promise<boolean>;
  leadsWithStatus(status: string, limit: number): Promise<LeadRow[]>;
  lead(id: string): Promise<LeadRow | null>;
  pendingPdfReviews?(limit: number): Promise<LeadRow[]>;
  dueNoticeReviews?(limit:number,cutoff:string):Promise<LeadRow[]>;
  saveVerification(leadId: string, v: Verification, now: string, previousStatus?: string): Promise<void>;
  setLeadStatus(leadId: string, from: string[], to: string, reasons: string[]): Promise<boolean>;
  setLeadOutcome(leadId: string, outcome: string, inboundId: string, at: string): Promise<void>;
  saveMatchPreview(leadId: string, preview: MatchPreview, at: string): Promise<void>;
  installers(): Promise<InstallerRow[]>;
  installer(id: string): Promise<InstallerRow | null>;
  offersForLead(leadId: string): Promise<OfferRow[]>;
  recentOfferCounts(since: string): Promise<Map<string, number>>;
  /** Inserts a DRAFT offer; returns null when the lead already has a live offer. */
  createOffer(offer: Omit<OfferRow, 'id' | 'status' | 'offered_at' | 'responded_at' | 'resend_email_id'>): Promise<OfferRow | null>;
  markOfferSent(offerId: string, resendEmailId: string, at: string): Promise<void>;
  markOfferSendFailed(offerId: string, error: string): Promise<void>;
  expireOffers(now: string): Promise<number>;
  /** OFFERED -> ACCEPTED or DECLINED, only while still open and before respond_by. Returns true when it changed. */
  answerOffer(offerId: string, answer: 'ACCEPTED' | 'DECLINED', at: string): Promise<boolean>;
  acceptedOffersWithoutIntroduction(limit: number): Promise<OfferRow[]>;
  createIntroduction(intro: Omit<IntroductionRow, 'id' | 'status' | 'operator_approved_at' | 'operator_approved_by' | 'resend_email_id' | 'outbound_message_id' | 'sent_at'>): Promise<void>;
  introductionsToSend(limit: number): Promise<IntroductionRow[]>;
  sentIntroductionCount(): Promise<number>;
  offer(id: string): Promise<OfferRow | null>;
  /** APPROVED -> SENDING. Returns false when another worker has it. */
  claimIntroduction(id: string): Promise<boolean>;
  finishIntroduction(id: string, result: { resendEmailId: string; messageId: string | null; at: string }): Promise<void>;
  releaseIntroduction(id: string, error: string): Promise<void>;
  approveFirstSend(id: string, approverEmail: string, at: string): Promise<boolean>;
  // inbound
  findInbound(resendEmailId: string): Promise<{ id: string } | null>;
  introductionsByTokens(tokens: string[]): Promise<Array<IntroductionRow & { lead: LeadRow }>>;
  offersByTokens(tokens: string[]): Promise<Array<OfferRow & { installer_email: string }>>;
  insertInbound(row: InboundRow): Promise<string | null>;
  buyerRepliesToForward(limit: number): Promise<Array<InboundRow & { id: string }>>;
  markForwarded(inboundId: string, result: { resendEmailId?: string; error?: string; at: string }): Promise<void>;
  introduction(id: string): Promise<IntroductionRow | null>;
}

// ---------- Fetching pages safely ----------

/** A FetchText that only reaches public https addresses, checks every redirect, and caps the size. */
export function safeFetchText(fetchImpl: typeof fetch = fetch): FetchText {
  return async (raw: string) => {
    let current = raw; let origin:string;try{origin=new URL(raw).origin;}catch{return {ok:false,status:0,text:async()=>''};}
    for (let hop = 0; hop < 5; hop++) {
      const url = await publicHttpUrl(current);
      if (!url || url.protocol !== 'https:' || url.origin!==origin) return { ok: false, status: 0, text: async () => '' };
      const response = await fetchImpl(url.href, { redirect: 'manual', headers: { 'User-Agent': DEMAND_USER_AGENT, Accept: 'text/html,text/plain;q=0.9' }, signal: AbortSignal.timeout(15_000) });
      if (response.status >= 300 && response.status < 400 && response.headers.get('location')) { await response.body?.cancel(); current = new URL(response.headers.get('location') as string, url).href; continue; }
      const type = response.headers.get('content-type') ?? '';
      return { ok: response.ok && (!type || /html|text|xml/i.test(type)), status: response.status, text: async () => (await response.text()).slice(0, 3_000_000) };
    }
    return { ok: false, status: 0, text: async () => '' };
  };
}

/** Reads a notice page as text. Null for anything but a readable HTML page (a PDF needs a person). */
export async function readNotice(url: string, fetchText: FetchText): Promise<NoticeText | null> {
  const page = await fetchText(url);
  if (!page.ok) return null;
  const html = await page.text();
  const article = articleText(html);
  const text = article.text.length >= 200 ? article.text : html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ').slice(0, 60_000);
  return text.trim().length >= 80 ? { url, title: article.title, text, equipment:htmlEquipmentRequirements(html,url), linkedEquipmentPdf:linkedEquipmentPdf(html,url) } : null;
}

// ---------- The worker ----------

export type TickDeps = { store: DemandStore; config: DemandConfig; fetchText: FetchText; sender: DemandSender | null; readPdf?: (url: string, sourceUrl: string) => Promise<string[] | null>; fetchImpl?: typeof fetch };
export type TickReport = { found: number; verified: Record<string, number>; previewed: string[]; offered: string[]; noFit: string[]; introductions: string[]; sent: string[]; blocked: Array<{ id: string; why: string }>; forwarded: string[] };

export async function demandTick(deps: TickDeps, now: Date): Promise<TickReport> {
  const report: TickReport = { found: 0, verified: {}, previewed: [], offered: [], noFit: [], introductions: [], sent: [], blocked: [], forwarded: [] };
  const { store, config } = deps;

  if (config.watch) {
    const all = await store.sources();
    const sources = all.filter(s => s.enabled && s.kind === 'BUYER_PAGE' && s.permission === 'ROBOTS_ALLOWED_PAGES');
    // Official portal tenders are read by portalTick (marketPortalNotices.ts) against their own notice page.
    // The buyer-page checks here would mark them discovery-only, so leave them alone.
    const portal = new Set(all.filter(s => s.kind === 'OFFICIAL_PORTAL').map(s => s.id));
    for (const source of sources) {
      const { candidates } = await findCandidates(source, deps.fetchText).catch(() => ({ candidates: [] }));
      for (const c of candidates) {
        if (await store.insertFoundLead({ source_id: source.id, found_url: c.url, buyer_name: source.buyer_name, buyer_domain: source.buyer_domain as string, buyer_notice_url: c.url })) report.found += 1;
      }
    }
    const found = await store.leadsWithStatus('FOUND', 10);
    const earlier = deps.readPdf ? await store.pendingPdfReviews?.(5) ?? [] : [];
    const due=await store.dueNoticeReviews?.(3,new Date(now.getTime()-24*3600000).toISOString())??[];
    for (const lead of [...found, ...earlier,...due]) {
      if (lead.source_id && portal.has(lead.source_id)) continue;
      if(lead.status==='VERIFIED'&&!sources.some(s=>s.id===lead.source_id&&s.buyer_domain===lead.buyer_domain))continue;
      let verification: Verification;
      if (lead.buyer_notice_url && isDemandPdf(lead.buyer_notice_url)) {
        const source = sources.find(s => s.id === lead.source_id && s.buyer_domain === lead.buyer_domain);
        if (lead.status === 'REVIEW' && !source?.list_url) continue;
        const pages = source?.list_url && deps.readPdf
          ? await deps.readPdf(lead.buyer_notice_url, source.list_url).catch(() => null) : null;
        verification = verifyDemandPdf(lead, pages, now);
      } else {
        const notice = lead.buyer_notice_url && lead.buyer_domain ? await readNotice(lead.buyer_notice_url, deps.fetchText).catch(() => null) : null;
        // A public notice can explicitly link one BOQ/specification document on the same buyer host.
        // Do not follow ambiguous documents or a PDF from an unapproved source, and do not promote
        // the notice's verification status just because a table was found.
        const source=sources.find(s=>s.id===lead.source_id&&s.buyer_domain===lead.buyer_domain);
        if(notice?.linkedEquipmentPdf&&source?.list_url&&deps.readPdf&&notice.equipment?.state!=='PARTIAL'){
          const pages=await deps.readPdf(notice.linkedEquipmentPdf,source.list_url).catch(()=>null);
          if(pages)notice.equipment=pdfEquipmentRequirements(pages,notice.linkedEquipmentPdf);
        }
        verification = verifyLead(lead, notice, now);
      }
      await store.saveVerification(lead.id, verification, now.toISOString(), lead.status);
      report.verified[verification.status] = (report.verified[verification.status] ?? 0) + 1;
    }
  }

  // Sending off: Ellie still matches every verified lead and records her pick and the exact emails. Nobody is contacted.
  if (!config.send || !deps.sender) {
    if (config.watch) {
      const installers = await store.installers();
      const recent = await store.recentOfferCounts(new Date(now.getTime() - 30 * 86_400_000).toISOString());
      for (const lead of await store.leadsWithStatus('VERIFIED', 20)) {
        const offered = new Set((await store.offersForLead(lead.id)).map(o => o.installer_id));
        await store.saveMatchPreview(lead.id, matchPreview(lead, installers, offered, recent, config, now), now.toISOString());
        report.previewed.push(lead.id);
      }
    }
    return report;
  }

  await store.expireOffers(now.toISOString());
  // Offer each verified lead (and each lead whose last offer lapsed or was declined) to the next best fit.
  for (const lead of [...await store.leadsWithStatus('VERIFIED', 10), ...await store.leadsWithStatus('OFFERING', 20)]) {
    const offers = await store.offersForLead(lead.id);
    if (offers.some(o => ['DRAFT', 'OFFERED', 'ACCEPTED'].includes(o.status))) {
      const draft = offers.find(o => o.status === 'DRAFT');
      if (draft) await sendOffer(deps, lead, draft, now, report);
      continue;
    }
    const by = respondBy(lead, now);
    const ranking = rankInstallers(lead, await store.installers(), new Set(offers.map(o => o.installer_id)),
      await store.recentOfferCounts(new Date(now.getTime() - 30 * 86_400_000).toISOString()));
    if (!by || !ranking.ranked.length) {
      const why = !by ? ['too_little_time_to_offer'] : ranking.excluded.map(e => `${e.businessName}: ${e.why}`).slice(0, 10);
      if (await store.setLeadStatus(lead.id, ['VERIFIED', 'OFFERING'], 'NO_FIT', why.length ? why : ['no installers taking part'])) report.noFit.push(lead.id);
      continue;
    }
    const best = ranking.ranked[0];
    const introToken = newReplyToken();
    const intro = composeIntroduction(lead, best.installer, aliasFor(BUYER_ALIAS_PREFIX, introToken, config.replyDomain as string));
    const offer = await store.createOffer({
      lead_id: lead.id, installer_id: best.installer.id, rank: offers.length + 1, reason: best.reason, to_confirm: best.toConfirm,
      reply_token: newReplyToken(), intro_reply_token: introToken, intro_message_sha256: introHash(intro), respond_by: by.toISOString(),
    });
    if (!offer) continue;
    await store.setLeadStatus(lead.id, ['VERIFIED'], 'OFFERING', []);
    await sendOffer(deps, { ...lead, status: 'OFFERING' }, offer, now, report);
  }

  // An accepted offer becomes the introduction the installer approved, word for word.
  for (const offer of await store.acceptedOffersWithoutIntroduction(10)) {
    const [lead, installer] = await Promise.all([store.lead(offer.lead_id), store.installer(offer.installer_id)]);
    if (!lead || !installer) continue;
    const intro = composeIntroduction(lead, installer, aliasFor(BUYER_ALIAS_PREFIX, offer.intro_reply_token, config.replyDomain as string));
    const hash = introHash(intro);
    if (hash !== offer.intro_message_sha256) { report.blocked.push({ id: offer.id, why: 'message_changed_since_installer_approved' }); continue; }
    await store.createIntroduction({ lead_id: lead.id, offer_id: offer.id, installer_id: installer.id, to_email: intro.to, cc_email: intro.cc, subject: intro.subject,
      body: intro.text, reply_token: offer.intro_reply_token, message_sha256: hash, installer_approved_at: offer.responded_at as string,
      idempotency_key: `market-demand-intro-${offer.id}` });
    report.introductions.push(offer.id);
  }

  // Send approved introductions that pass every check again, right before sending.
  const sentBefore = await store.sentIntroductionCount();
  for (const intro of await store.introductionsToSend(10)) {
    const [lead, offer, installer] = await Promise.all([store.lead(intro.lead_id), store.offer(intro.offer_id), store.installer(intro.installer_id)]);
    const blocked = !lead || !offer || !installer ? 'missing_records' : introBlockedBecause(intro, lead, offer, installer, sentBefore + report.sent.length, config, now);
    if (blocked) { report.blocked.push({ id: intro.id, why: blocked }); continue; }
    if (!await store.claimIntroduction(intro.id)) continue;
    try {
      const { id } = await deps.sender.send({ idempotencyKey: intro.idempotency_key, from: config.from as string, to: intro.to_email, cc: intro.cc_email,
        subject: intro.subject, text: intro.body, replyTo: aliasFor(BUYER_ALIAS_PREFIX, intro.reply_token, config.replyDomain as string) });
      const messageId = await deps.sender.messageIdOf(id).catch(() => null);
      await store.finishIntroduction(intro.id, { resendEmailId: id, messageId, at: now.toISOString() });
      await store.setLeadStatus(intro.lead_id, ['OFFERING'], 'INTRODUCED', []);
      report.sent.push(intro.id);
    } catch (error) {
      await store.releaseIntroduction(intro.id, error instanceof Error ? error.message.slice(0, 200) : 'UNKNOWN');
      report.blocked.push({ id: intro.id, why: 'send_failed' });
    }
  }

  // Every buyer reply goes to the installer privately, files included. Automatic acknowledgements are recorded, not forwarded.
  // A failed forward is tried again on the next run; the idempotency key stops a second copy.
  for (const reply of await store.buyerRepliesToForward(20)) {
    if (reply.classification === 'AUTO_ACKNOWLEDGEMENT') continue;
    const intro = reply.introduction_id ? await store.introduction(reply.introduction_id) : null;
    const [lead, installer] = intro ? await Promise.all([store.lead(intro.lead_id), store.installer(intro.installer_id)]) : [null, null];
    if (!intro || !lead || !installer) continue;
    const files: Array<{ filename: string; content: string; content_type?: string }> = [];
    for (const a of reply.attachments.slice(0, 10)) {
      const file = await downloadReplyAttachment(reply.resend_email_id, a.id, config.apiKey as string, deps.fetchImpl).catch(() => null);
      if (file) files.push({ filename: file.filename ?? a.filename ?? 'attachment', content: file.bytes.toString('base64'), content_type: file.contentType ?? undefined });
    }
    const message = composeForward(lead, installer, reply, files.length);
    try {
      const { id } = await deps.sender.send({ idempotencyKey: `market-demand-forward-${reply.id}`, from: config.from as string, to: message.to, subject: message.subject,
        text: files.length < reply.attachments.length ? `${message.text}\n\n(${reply.attachments.length - files.length} file(s) could not be attached; ask Enerlectra for them.)` : message.text,
        attachments: files.length ? files : undefined });
      await store.markForwarded(reply.id, { resendEmailId: id, at: now.toISOString() });
      report.forwarded.push(reply.id);
    } catch (error) {
      await store.markForwarded(reply.id, { error: error instanceof Error ? error.message.slice(0, 200) : 'UNKNOWN', at: now.toISOString() });
    }
  }
  return report;
}

export type MatchPreview = {
  outcome: 'WOULD_OFFER' | 'NO_FIT' | 'TOO_LITTLE_TIME';
  installer: { id: string; business_name: string; email: string } | null;
  reason: string | null;
  to_confirm: string[];
  respond_by: string | null;
  runners_up: Array<{ id: string; business_name: string; reason: string }>;
  excluded: Array<{ business_name: string; why: string }>;
  offer_email: { to: string; subject: string; text: string } | null;
  buyer_email: { to: string; cc: string; subject: string; text: string; reply_to: string } | null;
  note: string;
};

const PREVIEW_REPLY_TO = 'a reply address unique to this lead, made when it is sent';

/**
 * What Ellie would do with a verified lead if sending were on: the installer she picks, why, the
 * runners-up, and the exact offer and buyer emails. Pure: it contacts nobody and changes nothing.
 */
export function matchPreview(lead: LeadRow, installers: InstallerRow[], alreadyOffered: Set<string>, recentOffers: Map<string, number>, config: DemandConfig, now: Date): MatchPreview {
  const ranking = rankInstallers(lead, installers, alreadyOffered, recentOffers);
  const excluded = ranking.excluded.map(e => ({ business_name: e.businessName, why: e.why })).slice(0, 20);
  const by = respondBy(lead, now);
  const empty = { installer: null, reason: null, to_confirm: [], respond_by: null, runners_up: [], excluded, offer_email: null, buyer_email: null };
  if (!installers.length) return { ...empty, outcome: 'NO_FIT', note: 'No installers are taking part yet, so there is nobody to match.' };
  if (!ranking.ranked.length) return { ...empty, outcome: 'NO_FIT', note: 'Nobody taking part fits this lead; Ellie would offer it to no one.' };
  if (!by) return { ...empty, outcome: 'TOO_LITTLE_TIME', note: 'Too little time before the buyer\'s deadline to give an installer a fair chance to answer.' };
  const best = ranking.ranked[0];
  const domain = config.replyDomain ?? 'replies.enerlectra.example';
  const intro = composeIntroduction(lead, best.installer, PREVIEW_REPLY_TO);
  const offer = composeOffer(lead, best, intro, `di-…@${domain}`, by);
  return {
    outcome: 'WOULD_OFFER',
    installer: { id: best.installer.id, business_name: best.installer.business_name, email: best.installer.email },
    reason: best.reason, to_confirm: best.toConfirm, respond_by: by.toISOString(),
    runners_up: ranking.ranked.slice(1, 4).map(r => ({ id: r.installer.id, business_name: r.installer.business_name, reason: r.reason })),
    excluded,
    offer_email: { to: offer.to, subject: offer.subject, text: offer.text },
    buyer_email: { to: intro.to, cc: intro.cc, subject: intro.subject, text: intro.text, reply_to: PREVIEW_REPLY_TO },
    note: `Sending is off: nothing was sent. With sending on, ${best.installer.business_name} would get the offer first and Ellie would write to the buyer only after their YES.`,
  };
}

async function sendOffer(deps: TickDeps, lead: LeadRow, offer: OfferRow, now: Date, report: TickReport) {
  const installer = await deps.store.installer(offer.installer_id);
  if (!installer || !deps.sender) return;
  const intro = composeIntroduction(lead, installer, aliasFor(BUYER_ALIAS_PREFIX, offer.intro_reply_token, deps.config.replyDomain as string));
  if (introHash(intro) !== offer.intro_message_sha256) { report.blocked.push({ id: offer.id, why: 'message_changed_since_offer_was_made' }); return; }
  const ranked = { installer, score: 0, reason: offer.reason, toConfirm: offer.to_confirm as never };
  const message = composeOffer(lead, ranked, intro, aliasFor(INSTALLER_ALIAS_PREFIX, offer.reply_token, deps.config.replyDomain as string), new Date(offer.respond_by));
  try {
    const { id } = await deps.sender.send({ idempotencyKey: `market-demand-offer-${offer.id}`, from: deps.config.from as string, to: message.to,
      subject: message.subject, text: message.text, replyTo: message.replyTo });
    await deps.store.markOfferSent(offer.id, id, now.toISOString());
    report.offered.push(offer.id);
  } catch (error) {
    await deps.store.markOfferSendFailed(offer.id, error instanceof Error ? error.message.slice(0, 200) : 'UNKNOWN');
  }
}

// ---------- One inbound email ----------

export type InboundOutcome = { kind: 'IGNORED' } | { kind: 'DUPLICATE' } | { kind: 'SAVED'; match: DemandMatch; classification: string | null };

/** Called only after the webhook signature is verified. Throws on Resend or storage failure so Resend retries. */
export async function processDemandEmail(deps: { store: DemandStore; config: DemandConfig; fetchImpl?: FetchLike }, event: unknown, webhookMessageId: string, now: Date): Promise<InboundOutcome> {
  const emailId = receivedEmailId(event);
  if (!emailId || !deps.config.replyDomain || !deps.config.apiKey) return { kind: 'IGNORED' };
  // Only mail addressed to the demand finder's own aliases. The event says who it was for, so other mail is left alone.
  const data = (event as { data?: { to?: unknown; cc?: unknown; received_for?: unknown } }).data ?? {};
  const listed = [data.to, data.cc, data.received_for].flatMap(v => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : [])).filter((v): v is string => typeof v === 'string');
  const envelopeTokens = demandTokensOf({ to: listed.map(a => a.toLowerCase().replace(/.*<([^>]+)>.*/, '$1')), cc: [], receivedFor: [] }, deps.config.replyDomain);
  if (!envelopeTokens.buyer.length && !envelopeTokens.installer.length) return { kind: 'IGNORED' };
  if (await deps.store.findInbound(emailId)) return { kind: 'DUPLICATE' };

  const email = await fetchReceivedEmail(emailId, deps.config.apiKey, deps.fetchImpl);
  const tokens = demandTokensOf(email, deps.config.replyDomain);
  const [introductions, offers] = await Promise.all([deps.store.introductionsByTokens(tokens.buyer), deps.store.offersByTokens(tokens.installer)]);
  const match = matchDemandReply(email, tokens, { introductions, offers }, threadIdsOf(email));

  let classification: string | null = null; let basis: string[] = [];
  if (match.status === 'MATCHED' && match.kind === 'BUYER_REPLY') ({ classification, basis } = classifyBuyerReply(email));
  if (match.status === 'MATCHED' && match.kind === 'INSTALLER_REPLY') {
    const answer = isAutoReply(email.headers) ? 'UNCLEAR' : installerAnswer(email.text);
    classification = `INSTALLER_${answer}`; basis = [isAutoReply(email.headers) ? 'automatic_reply' : 'first_line'];
  }

  const inboundId = await deps.store.insertInbound({
    resend_email_id: email.id, webhook_message_id: webhookMessageId.slice(0, 200), from_address: email.from, to_addresses: email.to, cc_addresses: email.cc,
    subject: email.subject, message_id: email.messageId, in_reply_to: email.inReplyTo, reference_ids: email.references, text_body: email.text,
    attachments: email.attachments, authentication: email.authentication, auto_reply: isAutoReply(email.headers),
    kind: match.kind, match_status: match.status, hold_reason: match.status === 'HELD' ? match.reason : null,
    lead_id: match.status === 'MATCHED' ? match.leadId : null,
    introduction_id: match.status === 'MATCHED' && match.kind === 'BUYER_REPLY' ? match.introductionId : null,
    offer_id: match.status === 'MATCHED' && match.kind === 'INSTALLER_REPLY' ? match.offerId : null,
    classification, classification_basis: basis,
  });
  if (!inboundId) return { kind: 'DUPLICATE' };

  if (match.status === 'MATCHED' && match.kind === 'INSTALLER_REPLY' && (classification === 'INSTALLER_YES' || classification === 'INSTALLER_NO')) {
    await deps.store.answerOffer(match.offerId, classification === 'INSTALLER_YES' ? 'ACCEPTED' : 'DECLINED', now.toISOString());
  }
  if (match.status === 'MATCHED' && match.kind === 'BUYER_REPLY' && classification) {
    const lead = await deps.store.lead(match.leadId);
    const outcome = nextOutcome(lead?.outcome ?? null, classification as never);
    if (lead && outcome && outcome !== lead.outcome) await deps.store.setLeadOutcome(lead.id, outcome, inboundId, now.toISOString());
  }
  return { kind: 'SAVED', match, classification };
}

/** Saint's yes for the first live send. Only the configured operator address counts. */
export async function approveFirstSend(store: DemandStore, config: DemandConfig, introductionId: string, approverEmail: string, now: Date): Promise<void> {
  if (!config.operatorEmail || approverEmail.trim().toLowerCase() !== config.operatorEmail) throw new Error('ONLY_THE_OPERATOR_APPROVES');
  if (!await store.approveFirstSend(introductionId, config.operatorEmail, now.toISOString())) throw new Error('INTRODUCTION_NOT_WAITING');
}

export function startMarketDemandWorker(run: () => Promise<unknown>, env: NodeJS.ProcessEnv, onError: (error: unknown) => void, everyMs = 10 * 60_000): (() => void) | null {
  if (env.MARKET_DEMAND_WORKER_ENABLED !== 'true') return null;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return; busy = true;
    run().catch(onError).finally(() => { busy = false; });
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

// ---------- Supabase ----------

const LEAD_COLUMNS = 'id,source_id,found_url,buyer_name,buyer_domain,buyer_domain_basis,buyer_notice_url,title,province,districts,work_kind,approx_kva,response_email,first_deadline,requirements,status,status_reasons,outcome';
const OFFER_COLUMNS = 'id,lead_id,installer_id,rank,reason,to_confirm,reply_token,intro_reply_token,intro_message_sha256,status,respond_by,offered_at,responded_at,resend_email_id';
const INTRO_COLUMNS = 'id,lead_id,offer_id,installer_id,to_email,cc_email,subject,body,reply_token,message_sha256,installer_approved_at,operator_approved_at,operator_approved_by,status,idempotency_key,resend_email_id,outbound_message_id,sent_at';
const INSTALLER_COLUMNS = 'id,business_name,contact_name,email,provinces,districts,work_kinds,experience_summary,similar_jobs_count,max_job_kva,available_from,declared_papers,consent_at,status';

export function supabaseDemandStore(db: SupabaseClient): DemandStore {
  const fail = (what: string, error: { message: string } | null) => { if (error) throw new Error(`DEMAND_STORE_${what}: ${error.message}`); };
  const lead = (r: Record<string, unknown>): LeadRow => ({ ...(r as unknown as LeadRow), approx_kva: r.approx_kva === null ? null : Number(r.approx_kva) });
  const installer = (r: Record<string, unknown>): InstallerRow => ({ ...(r as unknown as InstallerRow), max_job_kva: r.max_job_kva === null ? null : Number(r.max_job_kva) });
  return {
    async sources() {
      const { data, error } = await db.from('market_demand_sources').select('id,name,kind,buyer_name,buyer_domain,list_url,permission,enabled').eq('enabled', true);
      fail('READ', error); return (data ?? []) as DemandSource[];
    },
    async insertFoundLead(l) {
      const { data, error } = await db.from('market_demand_leads').upsert({ ...l, buyer_domain_basis: 'SOURCE' }, { onConflict: 'found_url', ignoreDuplicates: true }).select('id');
      if (error && /market_demand_leads_notice/.test(error.message)) return false;
      fail('WRITE', error); return Array.isArray(data) && data.length > 0;
    },
    async leadsWithStatus(status, limit) {
      const { data, error } = await db.from('market_demand_leads').select(LEAD_COLUMNS).eq('status', status).order('created_at').limit(limit);
      fail('READ', error); return (data ?? []).map(r => lead(r as Record<string, unknown>));
    },
    async lead(id) {
      const { data, error } = await db.from('market_demand_leads').select(LEAD_COLUMNS).eq('id', id).maybeSingle();
      fail('READ', error); return data ? lead(data as Record<string, unknown>) : null;
    },
    async pendingPdfReviews(limit) {
      const { data, error } = await db.from('market_demand_leads').select(LEAD_COLUMNS)
        .eq('status', 'REVIEW').eq('buyer_domain_basis', 'SOURCE')
        .eq('status_reasons', '{"published_by_buyer"}').ilike('buyer_notice_url', '%.pdf')
        .order('created_at').limit(limit);
      fail('READ_PDF_REVIEWS', error);
      return (data ?? []).map(r => lead(r as Record<string, unknown>));
    },
    async dueNoticeReviews(limit,cutoff){
      const {data,error}=await db.from('market_demand_leads').select(LEAD_COLUMNS+',market_demand_sources!inner(enabled,kind,permission)')
        .eq('status','VERIFIED').eq('buyer_domain_basis','SOURCE').eq('market_demand_sources.enabled',true).eq('market_demand_sources.kind','BUYER_PAGE')
        .eq('market_demand_sources.permission','ROBOTS_ALLOWED_PAGES').lt('verified_at',cutoff).order('verified_at').limit(limit);
      fail('READ_NOTICE_REVIEWS',error);return (data??[]).map(r=>lead(r as unknown as Record<string,unknown>));
    },
    async saveVerification(leadId, v, now, previousStatus = 'FOUND') {
      let write = db.from('market_demand_leads').update({
        status: v.status, status_reasons: v.reasons, checks: v.checks, verified_at: v.status === 'VERIFIED' ? now : null, updated_at: now,
        title: v.fields.title, response_email: v.fields.response_email, first_deadline: v.fields.first_deadline, province: v.fields.province,
        districts: v.fields.districts, work_kind: v.fields.work_kind, approx_kva: v.fields.approx_kva, requirements: v.fields.requirements,
      }).eq('id', leadId).eq('status', previousStatus);
      if (previousStatus === 'REVIEW') write = write.eq('status_reasons', '{"published_by_buyer"}');
      const { error } = await write;
      fail('WRITE', error);
    },
    async setLeadStatus(leadId, from, to, reasons) {
      const { data, error } = await db.from('market_demand_leads').update({ status: to, status_reasons: reasons, updated_at: new Date().toISOString() }).eq('id', leadId).in('status', from).select('id');
      fail('WRITE', error); return Array.isArray(data) && data.length > 0;
    },
    async setLeadOutcome(leadId, outcome, inboundId, at) {
      const { error } = await db.from('market_demand_leads').update({ outcome, outcome_inbound_id: inboundId, outcome_at: at, updated_at: at }).eq('id', leadId);
      fail('WRITE', error);
    },
    async saveMatchPreview(leadId, preview, at) {
      const { error } = await db.from('market_demand_leads').update({ match_preview: preview, match_previewed_at: at }).eq('id', leadId).eq('status', 'VERIFIED');
      fail('WRITE', error);
    },
    async installers() {
      const { data, error } = await db.from('market_demand_installers').select(INSTALLER_COLUMNS).eq('status', 'ACTIVE');
      fail('READ', error); return (data ?? []).map(r => installer(r as Record<string, unknown>));
    },
    async installer(id) {
      const { data, error } = await db.from('market_demand_installers').select(INSTALLER_COLUMNS).eq('id', id).maybeSingle();
      fail('READ', error); return data ? installer(data as Record<string, unknown>) : null;
    },
    async offersForLead(leadId) {
      const { data, error } = await db.from('market_demand_offers').select(OFFER_COLUMNS).eq('lead_id', leadId).order('rank');
      fail('READ', error); return (data ?? []) as OfferRow[];
    },
    async recentOfferCounts(since) {
      const { data, error } = await db.from('market_demand_offers').select('installer_id').gte('created_at', since);
      fail('READ', error);
      const counts = new Map<string, number>();
      for (const r of (data ?? []) as Array<{ installer_id: string }>) counts.set(r.installer_id, (counts.get(r.installer_id) ?? 0) + 1);
      return counts;
    },
    async createOffer(offer) {
      const { data, error } = await db.from('market_demand_offers').insert({ ...offer, status: 'DRAFT' }).select(OFFER_COLUMNS).maybeSingle();
      if (error && /market_demand_one_live_offer|duplicate key/.test(error.message)) return null;
      fail('WRITE', error); return (data as OfferRow) ?? null;
    },
    async markOfferSent(offerId, resendEmailId, at) {
      const { error } = await db.from('market_demand_offers').update({ status: 'OFFERED', resend_email_id: resendEmailId, offered_at: at, send_error: null }).eq('id', offerId).eq('status', 'DRAFT');
      fail('WRITE', error);
    },
    async markOfferSendFailed(offerId, message) {
      const { error } = await db.from('market_demand_offers').update({ send_error: message }).eq('id', offerId);
      fail('WRITE', error);
    },
    async expireOffers(now) {
      const { data, error } = await db.from('market_demand_offers').update({ status: 'EXPIRED' }).eq('status', 'OFFERED').lt('respond_by', now).select('id');
      fail('WRITE', error); return (data ?? []).length;
    },
    async answerOffer(offerId, answer, at) {
      const { data, error } = await db.from('market_demand_offers').update({ status: answer, responded_at: at })
        .eq('id', offerId).eq('status', 'OFFERED').gt('respond_by', at).select('id');
      fail('WRITE', error); return Array.isArray(data) && data.length > 0;
    },
    async acceptedOffersWithoutIntroduction(limit) {
      const { data, error } = await db.from('market_demand_offers').select(`${OFFER_COLUMNS},market_demand_introductions!left(id)`).eq('status', 'ACCEPTED').limit(limit * 3);
      fail('READ', error);
      return ((data ?? []) as Array<OfferRow & { market_demand_introductions?: unknown }>)
        .filter(o => !(Array.isArray(o.market_demand_introductions) ? o.market_demand_introductions.length : o.market_demand_introductions))
        .slice(0, limit).map(({ market_demand_introductions: _ignored, ...o }) => o as OfferRow);
    },
    async createIntroduction(intro) {
      const { error } = await db.from('market_demand_introductions').upsert({ ...intro, status: 'APPROVED' }, { onConflict: 'offer_id', ignoreDuplicates: true });
      fail('WRITE', error);
    },
    async introductionsToSend(limit) {
      const { data, error } = await db.from('market_demand_introductions').select(INTRO_COLUMNS).eq('status', 'APPROVED').order('created_at').limit(limit);
      fail('READ', error); return (data ?? []) as IntroductionRow[];
    },
    async sentIntroductionCount() {
      const { count, error } = await db.from('market_demand_introductions').select('id', { count: 'exact', head: true }).eq('status', 'SENT');
      fail('READ', error); return count ?? 0;
    },
    async offer(id) {
      const { data, error } = await db.from('market_demand_offers').select(OFFER_COLUMNS).eq('id', id).maybeSingle();
      fail('READ', error); return (data as OfferRow) ?? null;
    },
    async claimIntroduction(id) {
      const { data, error } = await db.from('market_demand_introductions').update({ status: 'SENDING' }).eq('id', id).eq('status', 'APPROVED').select('id');
      fail('WRITE', error); return Array.isArray(data) && data.length > 0;
    },
    async finishIntroduction(id, result) {
      const { error } = await db.from('market_demand_introductions').update({ status: 'SENT', resend_email_id: result.resendEmailId, outbound_message_id: result.messageId, sent_at: result.at, send_error: null }).eq('id', id);
      fail('WRITE', error);
    },
    async releaseIntroduction(id, message) {
      const { error } = await db.from('market_demand_introductions').update({ status: 'APPROVED', send_error: message }).eq('id', id).eq('status', 'SENDING');
      fail('WRITE', error);
    },
    async approveFirstSend(id, approverEmail, at) {
      const { data, error } = await db.from('market_demand_introductions').update({ operator_approved_at: at, operator_approved_by: approverEmail }).eq('id', id).eq('status', 'APPROVED').select('id');
      fail('WRITE', error); return Array.isArray(data) && data.length > 0;
    },
    async findInbound(resendEmailId) {
      const { data, error } = await db.from('market_demand_inbound_emails').select('id').eq('resend_email_id', resendEmailId).maybeSingle();
      fail('READ', error); return (data as { id: string } | null) ?? null;
    },
    async introductionsByTokens(tokens) {
      if (!tokens.length) return [];
      const { data, error } = await db.from('market_demand_introductions').select(`${INTRO_COLUMNS},market_demand_leads!inner(${LEAD_COLUMNS})`).in('reply_token', tokens);
      fail('READ', error);
      return ((data ?? []) as Array<Record<string, unknown>>).map(r => {
        const l = r.market_demand_leads as Record<string, unknown> | Array<Record<string, unknown>>;
        const { market_demand_leads: _ignored, ...intro } = r;
        return { ...(intro as unknown as IntroductionRow), lead: lead(Array.isArray(l) ? l[0] : l) };
      });
    },
    async offersByTokens(tokens) {
      if (!tokens.length) return [];
      const { data, error } = await db.from('market_demand_offers').select(`${OFFER_COLUMNS},market_demand_installers!inner(email)`).in('reply_token', tokens);
      fail('READ', error);
      return ((data ?? []) as Array<Record<string, unknown>>).map(r => {
        const i = r.market_demand_installers as { email: string } | Array<{ email: string }>;
        const { market_demand_installers: _ignored, ...offer } = r;
        return { ...(offer as unknown as OfferRow), installer_email: (Array.isArray(i) ? i[0]?.email : i?.email) ?? '' };
      });
    },
    async insertInbound(row) {
      const { data, error } = await db.from('market_demand_inbound_emails').upsert(row, { onConflict: 'resend_email_id', ignoreDuplicates: true }).select('id');
      fail('WRITE', error); return Array.isArray(data) && data[0] ? String((data[0] as { id: string }).id) : null;
    },
    async buyerRepliesToForward(limit) {
      const { data, error } = await db.from('market_demand_inbound_emails').select('*').eq('match_status', 'MATCHED').eq('kind', 'BUYER_REPLY')
        .is('forwarded_at', null).neq('classification', 'AUTO_ACKNOWLEDGEMENT').order('received_at').limit(limit);
      fail('READ', error); return (data ?? []) as Array<InboundRow & { id: string }>;
    },
    async markForwarded(inboundId, result) {
      const { error } = await db.from('market_demand_inbound_emails').update(result.resendEmailId
        ? { forwarded_at: result.at, forward_resend_id: result.resendEmailId, forward_error: null }
        : { forward_error: result.error ?? 'UNKNOWN' }).eq('id', inboundId);
      fail('WRITE', error);
    },
    async introduction(id) {
      const { data, error } = await db.from('market_demand_introductions').select(INTRO_COLUMNS).eq('id', id).maybeSingle();
      fail('READ', error); return (data as IntroductionRow) ?? null;
    },
  };
}
