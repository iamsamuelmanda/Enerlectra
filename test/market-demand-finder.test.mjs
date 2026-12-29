import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { Webhook } from 'svix';
import { candidateLinks, firstDeadline, verifyLead, verifyDemandPdf, requirementsIn, placeOf, workKindOf } from '../server/src/services/marketDemandLeads.ts';
import { rankInstallers, installerAnswer, respondBy } from '../server/src/services/marketDemandMatch.ts';
import { classifyBuyerReply, demandConfig, demandTokensOf, introBlockedBecause, introHash, nextOutcome } from '../server/src/services/marketDemandIntro.ts';
import { pdfEquipmentRequirements,htmlEquipmentRequirements,linkedEquipmentPdf } from '../server/src/services/marketEquipmentRequirements.ts';
import { demandPdfPages, publicDemandPdf } from '../server/src/services/marketDemandPdf.ts';
import { approveFirstSend, demandTick, matchPreview, processDemandEmail } from '../server/src/services/marketDemandWork.ts';
import { createMarketDemandIngressRouter } from '../server/src/routes/marketDemandIngress.ts';
import { processReceivedEmail } from '../server/src/services/marketSourcingReplies.ts';

// Controlled fixtures only: fictional buyers, installers and inboxes. No network, no Resend account.
const NOW = new Date('2027-01-11T08:00:00Z'); // Monday 11 Jan 2027, 10:00 in Lusaka
const DOMAIN = 'replies.example.test';
const SECRET = 'whsec_' + Buffer.from('market-demand-test-secret-0123456789').toString('base64');
const OPERATOR = 'saint@enerlectra.example';
const ENV = {
  MARKET_DEMAND_WATCH_ENABLED: 'true', MARKET_DEMAND_SEND_ENABLED: 'true', MARKET_DEMAND_INBOUND_ENABLED: 'true',
  RESEND_DEMAND_API_KEY: 're_test_demand', RESEND_DEMAND_WEBHOOK_SECRET: SECRET, MARKET_DEMAND_REPLY_DOMAIN: DOMAIN,
  MARKET_DEMAND_FROM: 'Ellie at Enerlectra Market <ellie@send.example.test>', MARKET_DEMAND_OPERATOR_EMAIL: OPERATOR,
};

const NOTICE_HTML = `<html><head><title>RFQ: Supply and installation of a 10 kVA solar backup system, Kafue office</title></head><body><article>
<p>Kafue Community Trust invites quotations from qualified suppliers for the supply, installation and commissioning of a 10 kVA hybrid solar backup system at its Kafue office, Lusaka Province, Zambia.</p>
<p>Interested suppliers should email procurement@kafuetrust.example to request the RFQ document. Requests must reach us not later than 15 January 2027 at 17:00 hours.</p>
<p>Quotations will be due on 29 January 2027. Bidders must hold a valid ERB licence, a PACRA certificate of incorporation and a valid ZRA tax clearance certificate, and show at least two similar contracts with references.</p>
</article></body></html>`;

const LIST_HTML = `<html><body><h1>Procurement notices</h1><ul>
<li><a href="/procurement/rfq-solar-backup-kafue">RFQ: Solar backup system, Kafue office</a></li>
<li><a href="/procurement/rfq-office-chairs">RFQ: Office chairs</a></li>
<li><a href="https://elsewhere.example/solar-tender">Solar tender on another site</a></li>
<li><a href="/private/solar-rfq-draft">Solar RFQ draft</a></li>
</ul></body></html>`;

const ROBOTS = 'User-agent: *\nDisallow: /private/\n';

function fetchTextFor(pages) {
  return async (url) => {
    const body = pages[url];
    return body === undefined ? { ok: false, status: 404, text: async () => '' } : { ok: true, status: 200, text: async () => body };
  };
}

const leadBase = { buyer_domain: 'kafuetrust.example', buyer_domain_basis: 'SOURCE', buyer_notice_url: 'https://www.kafuetrust.example/procurement/rfq-solar-backup-kafue', response_email: null, first_deadline: null };
const noticeOf = (text, title = 'RFQ: Solar backup system, Kafue office') => ({ url: leadBase.buyer_notice_url, title, text });
const plainText = (html) => html.replace(/<title>[\s\S]*?<\/title>/, '').replace(/<[^>]+>/g, '\n').replace(/\n+/g, '\n').trim();

// ---------- finding and verifying ----------

test('Ellie only picks solar RFQ links on the buyer\'s own site that robots.txt allows', () => {
  const links = candidateLinks(LIST_HTML, 'https://www.kafuetrust.example/procurement/', 'kafuetrust.example', ROBOTS);
  assert.deepEqual(links.map(l => l.url), ['https://www.kafuetrust.example/procurement/rfq-solar-backup-kafue']);
});

test('a notice that invites an email request for the pack, with time to act, is verified', () => {
  const v = verifyLead(leadBase, noticeOf(plainText(NOTICE_HTML)), NOW);
  assert.equal(v.status, 'VERIFIED', JSON.stringify(v.checks));
  assert.equal(v.fields.response_email, 'procurement@kafuetrust.example');
  assert.equal(v.fields.first_deadline, '2027-01-15T15:00:00.000Z'); // 17:00 Lusaka, the pack deadline, not the later quotation date
  assert.equal(v.fields.province, 'Lusaka');
  assert.deepEqual(v.fields.districts, ['Kafue']);
  assert.equal(v.fields.work_kind, 'SMALL_COMMERCIAL');
  assert.equal(v.fields.approx_kva, 10);
  for (const r of ['ERB_LICENCE', 'PACRA', 'ZRA_TAX_CLEARANCE', 'SIMILAR_EXPERIENCE', 'REFERENCES']) assert.ok(v.fields.requirements.includes(r), r);
});

test('a repost is never the source: the notice must be on the buyer\'s own domain', () => {
  const v = verifyLead({ ...leadBase, buyer_notice_url: 'https://gozambiajobs.com/jobs/123/apply' }, noticeOf(plainText(NOTICE_HTML)), NOW);
  assert.equal(v.status, 'REJECTED');
  assert.deepEqual(v.reasons, ['published_by_buyer']);
  const other = verifyLead({ ...leadBase, buyer_notice_url: 'https://kafuetrust-procurement.example/rfq' }, noticeOf(plainText(NOTICE_HTML)), NOW);
  assert.equal(other.status, 'REJECTED');
});

test('a forwarded lead waits for a person to confirm the buyer\'s domain', () => {
  const v = verifyLead({ ...leadBase, buyer_domain: null, buyer_domain_basis: null }, noticeOf(plainText(NOTICE_HTML)), NOW);
  assert.equal(v.status, 'REVIEW');
  assert.ok(v.reasons.includes('published_by_buyer'));
});

test('an unreadable notice (a PDF) goes to a person rather than being guessed at', () => {
  assert.equal(verifyLead(leadBase, null, NOW).status, 'REVIEW');
});

test('the repost\'s address must be the one the buyer published', () => {
  const v = verifyLead({ ...leadBase, response_email: 'kafuetrust.procurement@gmail.com' }, noticeOf(plainText(NOTICE_HTML)), NOW);
  assert.equal(v.status, 'REJECTED');
  assert.ok(v.reasons.includes('channel_named'));
});

test('a free-mail address in the buyer\'s own notice is held for a person, not trusted', () => {
  const text = plainText(NOTICE_HTML).replace('procurement@kafuetrust.example', 'kafuetrust.procurement@gmail.com');
  const v = verifyLead(leadBase, noticeOf(text), NOW);
  assert.equal(v.status, 'REVIEW');
  assert.deepEqual(v.reasons, ['channel_named']);
});

test('under 48 hours to the pack deadline rejects the lead', () => {
  const v = verifyLead(leadBase, noticeOf(plainText(NOTICE_HTML).replace('15 January 2027', '12 January 2027')), NOW);
  assert.equal(v.status, 'REJECTED');
  assert.ok(v.reasons.includes('live_with_time'));
});

test('a sealed-bid tender is reviewed privately, outside the email workflow', () => {
  const text = 'Kafue Community Trust invites sealed bids for a 10 kVA solar backup system in Kafue, Zambia.\nBids must be delivered to our tender box not later than 15 January 2027 at 10:00 hours. Contact procurement@kafuetrust.example for queries.';
  const v = verifyLead(leadBase, noticeOf(text, 'Solar works tender'), NOW);
  assert.equal(v.status, 'REVIEW');
  assert.ok(v.reasons.includes('discovery_only'));
  assert.equal(v.fields.response_email, null);
});

test('broader notices are found without naming a buyer or picking a target', () => {
  const html = '<a href="/work/1">Solar expression of interest</a><a href="/jobs/2">Seeking a contractor for a solar retrofit</a>';
  assert.equal(candidateLinks(html, leadBase.buyer_notice_url, leadBase.buyer_domain, ROBOTS).length, 2);
  const direct = verifyLead(leadBase, noticeOf('We are seeking an installer for a solar retrofit in Kafue, Zambia.', 'Seeking an installer for solar work'), NOW);
  assert.equal(direct.status, 'REVIEW');
  assert.ok(direct.reasons.includes('confirm_open_status'));
  assert.equal(direct.fields.response_email, null);
  const plan = verifyLead(leadBase, noticeOf('Solar project in Kafue. Closing date: 20 January 2027.', 'Annual procurement plan for solar'), NOW);
  assert.equal(plan.status, 'REJECTED');
});

test('official multiline submission timestamp cannot be confused with opening or delivery', () => {
  const deadline = 'Expected delivery: 03/01/2027\nIndicative Tender submission deadline:\nDate: 15/01/2027 (dd/mm/yyyy) Time: 10:00\nIndicative Tender opening date:\nDate: 15/01/2027 Time: 10:30';
  assert.equal(firstDeadline(deadline)?.at.toISOString(), '2027-01-15T08:00:00.000Z');
  const eoi = verifyLead(leadBase, noticeOf('Solar backup in Kafue, Zambia.\n' + deadline, 'Expression of interest in solar works'), NOW);
  assert.equal(eoi.status, 'REVIEW');
  const expired = verifyLead(leadBase, noticeOf('Solar backup in Kafue, Zambia.\n' + deadline, 'Expression of interest in solar works'), new Date('2027-01-16'));
  assert.ok(expired.reasons.includes('closed_deadline'));
  assert.equal(expired.status, 'REJECTED');
});

test('a formal bid remains out of the sending queue even if the notice also names email for the pack', async () => {
  const url = 'https://www.kafuetrust.example/procurement/rfq-solar-backup-kafue';
  const base = 'https://www.kafuetrust.example';
  const store = memoryStore();
  const sender = fakeSender();
  const config = demandConfig(ENV);
  const notice = NOTICE_HTML.replace('RFQ: Supply', 'Formal Tender: Supply').replace('Kafue Community Trust invites quotations', 'Open bidding: Kafue Community Trust invites sealed bids');
  const result = await demandTick({store, sender, config, fetchText: fetchTextFor({
    [base + '/robots.txt']: ROBOTS, [base + '/procurement/']: LIST_HTML, [url]: notice,
  })}, NOW);
  assert.equal(result.verified.REVIEW, 1);
  assert.deepEqual(result.offered, []);
  assert.deepEqual(sender.sent, []);
});

test('a document fee paid by mobile money is held for a person', () => {
  const text = plainText(NOTICE_HTML) + '\nA non-refundable fee of K500 is payable by Airtel Money before the document is sent.';
  const v = verifyLead(leadBase, noticeOf(text), NOW);
  assert.equal(v.status, 'REVIEW');
  assert.deepEqual(v.reasons, ['no_warning_signs']);
});

test('deadlines: day-first numbers, month names, pm times, and an issue date that is not the deadline', () => {
  assert.equal(firstDeadline('Closing date: 15/01/2027 at 5:00 PM.').at.toISOString(), '2027-01-15T15:00:00.000Z');
  assert.equal(firstDeadline('Submit on or before January 14th, 2027.').at.toISOString(), '2027-01-14T21:59:00.000Z');
  assert.equal(firstDeadline('Issued on 2 January 2027 with a deadline of 16 January 2027 at 12:00.').at.toISOString(), '2027-01-16T10:00:00.000Z');
  assert.equal(firstDeadline('This notice was published on 2 January 2027.'), null);
});

test('location, work type and requirements are read conservatively', () => {
  assert.equal(placeOf('Works at health posts in Mansa and Samfya, Luapula Province').province, 'Luapula');
  assert.equal(workKindOf('Solarisation of 24 schools in Chibombo'), 'LARGE_MULTI_SITE');
  assert.equal(workKindOf('Service of the photovoltaic system and battery replacement'), 'MAINTENANCE_RETROFIT');
  assert.equal(workKindOf('Solar borehole pump for the clinic'), 'SOLAR_PUMPING');
  assert.deepEqual(requirementsIn('Valid EIZ practising licence for 2027 and NAPSA compliance certificate'), ['EIZ_PRACTISING', 'NAPSA_COMPLIANCE']);
});

// ---------- matching ----------

const installers = [
  { id: 'i-small', business_name: 'Chilanga Solar Works', contact_name: 'Mutale', email: 'mutale@chilangasolar.example', provinces: ['Lusaka'], districts: ['Lusaka', 'Chilanga', 'Kafue'],
    work_kinds: ['SMALL_COMMERCIAL', 'RESIDENTIAL'], experience_summary: 'Shops and offices up to 30 kVA', similar_jobs_count: 4, max_job_kva: 30, available_from: '2027-01-04',
    declared_papers: ['ERB_LICENCE', 'PACRA'], consent_at: '2027-01-05T10:00:00Z', status: 'ACTIVE' },
  { id: 'i-maint', business_name: 'Copperbelt Solar Care', contact_name: null, email: 'jobs@cbsolarcare.example', provinces: ['Copperbelt'], districts: ['Kitwe', 'Ndola'],
    work_kinds: ['MAINTENANCE_RETROFIT'], experience_summary: 'Battery replacements and retrofits', similar_jobs_count: 9, max_job_kva: 50, available_from: '2027-01-04',
    declared_papers: ['ERB_LICENCE'], consent_at: '2027-01-05T10:00:00Z', status: 'ACTIVE' },
  { id: 'i-large', business_name: 'Zambezi Multi-site Energy', contact_name: 'Bwalya', email: 'bwalya@zmse.example', provinces: ['Lusaka', 'Central', 'Copperbelt', 'Southern'], districts: [],
    work_kinds: ['LARGE_MULTI_SITE', 'SMALL_COMMERCIAL'], experience_summary: 'Schools and clinics, 20+ sites', similar_jobs_count: 2, max_job_kva: 500, available_from: '2027-01-04',
    declared_papers: ['ERB_LICENCE', 'EIZ_FIRM', 'PACRA', 'ZRA_TAX_CLEARANCE'], consent_at: '2027-01-05T10:00:00Z', status: 'ACTIVE' },
];
const verifiedLead = (over = {}) => ({ id: 'lead-1', source_id: 's-1', found_url: leadBase.buyer_notice_url, buyer_name: 'Kafue Community Trust', buyer_domain: 'kafuetrust.example',
  buyer_domain_basis: 'SOURCE', buyer_notice_url: leadBase.buyer_notice_url, title: 'RFQ: Solar backup system, Kafue office', province: 'Lusaka', districts: ['Kafue'],
  work_kind: 'SMALL_COMMERCIAL', approx_kva: 10, response_email: 'procurement@kafuetrust.example', first_deadline: '2027-01-15T15:00:00.000Z',
  requirements: ['ERB_LICENCE', 'PACRA', 'ZRA_TAX_CLEARANCE'], status: 'VERIFIED', status_reasons: [], outcome: null, ...over });

test('the best fit comes first, with a plain reason and the papers to confirm', () => {
  const { ranked, excluded } = rankInstallers(verifiedLead(), installers, new Set(), new Map());
  assert.deepEqual(ranked.map(r => r.installer.id), ['i-small', 'i-large']);
  assert.match(ranked[0].reason, /serves Kafue/);
  assert.deepEqual(ranked[0].toConfirm, ['ZRA_TAX_CLEARANCE']);
  assert.match(excluded.find(e => e.installerId === 'i-maint').why, /doesn't do small commercial/);
});

test('after a decline the next qualified installer is offered; when nobody fits, nobody is forced', () => {
  const second = rankInstallers(verifiedLead(), installers, new Set(['i-small']), new Map());
  assert.equal(second.ranked[0].installer.id, 'i-large');
  const none = rankInstallers(verifiedLead({ districts: ['Mongu'], province: 'Western' }), installers, new Set(), new Map());
  assert.equal(none.ranked.length, 0);
  const tooBig = rankInstallers(verifiedLead({ approx_kva: 200 }), installers, new Set(['i-large']), new Map());
  assert.equal(tooBig.ranked.length, 0);
});

test('installers must answer with time to spare before the buyer\'s deadline', () => {
  assert.equal(respondBy(verifiedLead(), NOW).toISOString(), '2027-01-12T08:00:00.000Z');
  assert.equal(respondBy(verifiedLead({ first_deadline: '2027-01-11T21:00:00Z' }), NOW), null);
});

test('only a plain yes or no from the installer counts', () => {
  assert.equal(installerAnswer('YES\n\nOn Mon, Ellie wrote:\n> Reply YES'), 'YES');
  assert.equal(installerAnswer('Yes please, go ahead'), 'YES');
  assert.equal(installerAnswer('No thanks, we are full'), 'NO');
  assert.equal(installerAnswer('Yes but change the wording first'), 'UNCLEAR');
  assert.equal(installerAnswer('Maybe next week'), 'UNCLEAR');
  assert.equal(installerAnswer('> YES'), 'UNCLEAR');
});

// ---------- buyer replies ----------

test('a pack is counted only when a person sends a document back', () => {
  const base = { subject: 'Re: Request for the RFQ document', headers: {}, attachments: [] };
  assert.equal(classifyBuyerReply({ ...base, text: 'Dear Ellie,\nPlease find attached the RFQ.', attachments: [{ id: 'a', filename: 'RFQ-KCT-07.pdf', content_type: 'application/pdf', size: 1 }] }).classification, 'PACK_RECEIVED');
  assert.equal(classifyBuyerReply({ ...base, text: 'The RFQ document is here: https://drive.google.com/file/d/abc/view' }).classification, 'PACK_RECEIVED');
  assert.equal(classifyBuyerReply({ ...base, subject: 'Automatic reply: Request for the RFQ document', text: 'I am out of the office until Monday.' }).classification, 'AUTO_ACKNOWLEDGEMENT');
  assert.equal(classifyBuyerReply({ ...base, headers: { 'auto-submitted': 'auto-replied' }, text: 'Thank you for your email. We have received your request.' }).classification, 'AUTO_ACKNOWLEDGEMENT');
  assert.equal(classifyBuyerReply({ ...base, headers: { 'auto-submitted': 'auto-replied' }, text: 'RFQ attached.', attachments: [{ id: 'a', filename: 'rfq.pdf', content_type: 'application/pdf', size: 1 }] }).classification, 'AUTO_SENT_DOCUMENT');
  assert.equal(classifyBuyerReply({ ...base, text: 'Which company is the bidder?' }).classification, 'QUESTION');
  assert.equal(classifyBuyerReply({ ...base, text: 'We regret that this RFQ has closed.' }).classification, 'DECLINED');
  assert.equal(classifyBuyerReply({ ...base, text: 'Thanks, noted.\n\n> Please find attached https://example.test/rfq.pdf RFQ document' }).classification, 'OTHER');
});

test('automatic mail never sets the outcome, and a later reply never lowers it', () => {
  assert.equal(nextOutcome(null, 'AUTO_ACKNOWLEDGEMENT'), null);
  assert.equal(nextOutcome(null, 'AUTO_SENT_DOCUMENT'), null);
  assert.equal(nextOutcome(null, 'PACK_RECEIVED'), 'PACK_RECEIVED');
  assert.equal(nextOutcome('PACK_RECEIVED', 'DECLINED'), 'PACK_RECEIVED');
});

test('every switch is off unless set', () => {
  const off = demandConfig({});
  assert.deepEqual([off.watch, off.send, off.inbound], [false, false, false]);
  const noOperator = demandConfig({ ...ENV, MARKET_DEMAND_OPERATOR_EMAIL: '' });
  assert.equal(noOperator.send, false);
});

// ---------- end to end with an in-memory store ----------

function memoryStore() {
  const db = { sources: [{ id: 's-1', name: 'Kafue Community Trust procurement', kind: 'BUYER_PAGE', buyer_name: 'Kafue Community Trust', buyer_domain: 'kafuetrust.example',
    list_url: 'https://www.kafuetrust.example/procurement/', permission: 'ROBOTS_ALLOWED_PAGES', enabled: true }],
    leads: [], installers: structuredClone(installers), offers: [], intros: [], inbound: [] };
  let n = 0; const id = (p) => `${p}-${++n}`;
  const store = {
    db,
    async sources() { return db.sources.filter(s => s.enabled); },
    async insertFoundLead(l) {
      if (db.leads.some(x => x.found_url === l.found_url || x.buyer_notice_url === l.buyer_notice_url)) return false;
      db.leads.push({ id: id('lead'), ...l, buyer_domain_basis: 'SOURCE', title: null, province: null, districts: [], work_kind: null, approx_kva: null, response_email: null,
        first_deadline: null, requirements: [], status: 'FOUND', status_reasons: [], outcome: null }); return true;
    },
    async leadsWithStatus(status) { return db.leads.filter(l => l.status === status).map(l => ({ ...l })); },
    async lead(lid) { const l = db.leads.find(x => x.id === lid); return l ? { ...l } : null; },
    async saveVerification(lid, v) { const l = db.leads.find(x => x.id === lid); Object.assign(l, v.fields, { status: v.status, status_reasons: v.reasons, checks: v.checks }); },
    async setLeadStatus(lid, from, to, reasons) { const l = db.leads.find(x => x.id === lid); if (!from.includes(l.status)) return false; l.status = to; l.status_reasons = reasons; return true; },
    async saveMatchPreview(lid, preview, at) { const l = db.leads.find(x => x.id === lid); if (l.status === 'VERIFIED') Object.assign(l, { match_preview: preview, match_previewed_at: at }); },
    async setLeadOutcome(lid, outcome, inboundId) { Object.assign(db.leads.find(x => x.id === lid), { outcome, outcome_inbound_id: inboundId }); },
    async installers() { return db.installers.filter(i => i.status === 'ACTIVE'); },
    async installer(iid) { return db.installers.find(i => i.id === iid) ?? null; },
    async offersForLead(lid) { return db.offers.filter(o => o.lead_id === lid).map(o => ({ ...o })); },
    async recentOfferCounts() { const m = new Map(); for (const o of db.offers) m.set(o.installer_id, (m.get(o.installer_id) ?? 0) + 1); return m; },
    async createOffer(o) {
      if (db.offers.some(x => x.lead_id === o.lead_id && ['DRAFT', 'OFFERED', 'ACCEPTED'].includes(x.status))) return null;
      const row = { id: id('offer'), ...o, status: 'DRAFT', offered_at: null, responded_at: null, resend_email_id: null }; db.offers.push(row); return { ...row };
    },
    async markOfferSent(oid, rid, at) { Object.assign(db.offers.find(o => o.id === oid), { status: 'OFFERED', resend_email_id: rid, offered_at: at }); },
    async markOfferSendFailed() {},
    async expireOffers(now) { let c = 0; for (const o of db.offers) if (o.status === 'OFFERED' && o.respond_by < now) { o.status = 'EXPIRED'; c++; } return c; },
    async answerOffer(oid, answer, at) { const o = db.offers.find(x => x.id === oid); if (o.status !== 'OFFERED' || o.respond_by <= at) return false; o.status = answer; o.responded_at = at; return true; },
    async acceptedOffersWithoutIntroduction() { return db.offers.filter(o => o.status === 'ACCEPTED' && !db.intros.some(i => i.offer_id === o.id)).map(o => ({ ...o })); },
    async createIntroduction(i) { if (!db.intros.some(x => x.offer_id === i.offer_id)) db.intros.push({ id: id('intro'), ...i, status: 'APPROVED', operator_approved_at: null, operator_approved_by: null, resend_email_id: null, outbound_message_id: null, sent_at: null }); },
    async introductionsToSend() { return db.intros.filter(i => i.status === 'APPROVED').map(i => ({ ...i })); },
    async sentIntroductionCount() { return db.intros.filter(i => i.status === 'SENT').length; },
    async offer(oid) { const o = db.offers.find(x => x.id === oid); return o ? { ...o } : null; },
    async claimIntroduction(iid) { const i = db.intros.find(x => x.id === iid); if (i.status !== 'APPROVED') return false; i.status = 'SENDING'; return true; },
    async finishIntroduction(iid, r) { Object.assign(db.intros.find(x => x.id === iid), { status: 'SENT', resend_email_id: r.resendEmailId, outbound_message_id: r.messageId, sent_at: r.at }); },
    async releaseIntroduction(iid, e) { Object.assign(db.intros.find(x => x.id === iid), { status: 'APPROVED', send_error: e }); },
    async approveFirstSend(iid, by, at) { const i = db.intros.find(x => x.id === iid); if (!i || i.status !== 'APPROVED') return false; Object.assign(i, { operator_approved_at: at, operator_approved_by: by }); return true; },
    async findInbound(rid) { return db.inbound.find(r => r.resend_email_id === rid) ?? null; },
    async introductionsByTokens(tokens) { return db.intros.filter(i => tokens.includes(i.reply_token)).map(i => ({ ...i, lead: { ...db.leads.find(l => l.id === i.lead_id) } })); },
    async offersByTokens(tokens) { return db.offers.filter(o => tokens.includes(o.reply_token)).map(o => ({ ...o, installer_email: db.installers.find(i => i.id === o.installer_id).email })); },
    async insertInbound(row) { if (db.inbound.some(r => r.resend_email_id === row.resend_email_id)) return null; const r = { id: id('in'), ...row, forwarded_at: null }; db.inbound.push(r); return r.id; },
    async buyerRepliesToForward() { return db.inbound.filter(r => r.match_status === 'MATCHED' && r.kind === 'BUYER_REPLY' && !r.forwarded_at && r.classification !== 'AUTO_ACKNOWLEDGEMENT').map(r => ({ ...r })); },
    async markForwarded(iid, r) { const row = db.inbound.find(x => x.id === iid); if (r.resendEmailId) Object.assign(row, { forwarded_at: r.at, forward_resend_id: r.resendEmailId }); else row.forward_error = r.error; },
    async introduction(iid) { const i = db.intros.find(x => x.id === iid); return i ? { ...i } : null; },
  };
  return store;
}

function fakeSender() {
  const sent = [];
  return { sent, async send(email) { if (sent.some(s => s.idempotencyKey === email.idempotencyKey)) return { id: sent.find(s => s.idempotencyKey === email.idempotencyKey).id }; const id = `sent-${sent.length + 1}`; sent.push({ id, ...email }); return { id }; },
    async messageIdOf(rid) { return `<${rid}@send.example.test>`; } };
}

// A fake Resend: the Receiving API for inbound mail, and attachment downloads.
function fakeResend(emails) {
  return async (url) => {
    const json = (status, body) => ({ ok: status < 300, status, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
    let m = url.match(/\/emails\/receiving\/([^/]+)\/attachments\/([^/]+)$/);
    if (m) return json(200, { download_url: `https://inbound-cdn.resend.com/${m[2]}`, filename: 'RFQ-KCT-07.pdf', content_type: 'application/pdf', size: 12 });
    if (url.startsWith('https://inbound-cdn.resend.com/')) return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('%PDF-1.4 rfq').buffer };
    m = url.match(/\/emails\/receiving\/([^/]+)$/);
    if (m && emails[m[1]]) return json(200, emails[m[1]]);
    return json(404, {});
  };
}

function signedEvent(app, emailId, to) {
  const payload = JSON.stringify({ type: 'email.received', created_at: NOW.toISOString(), data: { email_id: emailId, to, from: 'x@y.example', subject: 's' } });
  const msgId = `msg_${emailId.slice(0, 8)}`;
  const signedAt = new Date();
  const signature = new Webhook(SECRET).sign(msgId, signedAt, payload);
  return fetchApp(app, payload, { 'svix-id': msgId, 'svix-timestamp': String(Math.floor(signedAt.getTime() / 1000)), 'svix-signature': signature });
}

async function fetchApp(app, body, headers) {
  const server = app.listen(0); await new Promise(r => server.once('listening', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/integrations/resend/market-demand`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });
    return { status: res.status, body: await res.json().catch(() => null) };
  } finally { server.close(); }
}

function appWith(options) {
  const app = express();
  app.use(express.json({ verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); } }));
  app.use('/api/integrations', createMarketDemandIngressRouter(null, options));
  return app;
}

const uuid = (k) => `${String(k).padStart(8, '0')}-0000-4000-8000-000000000000`;

test('end to end: find, verify, offer, YES, Saint\'s first-send approval, send, auto-ack ignored, pack received and forwarded', async () => {
  const store = memoryStore(); const sender = fakeSender(); const config = demandConfig(ENV);
  const pages = {
    'https://www.kafuetrust.example/robots.txt': ROBOTS,
    'https://www.kafuetrust.example/procurement/': LIST_HTML,
    'https://www.kafuetrust.example/procurement/rfq-solar-backup-kafue': NOTICE_HTML,
  };
  const emails = {};
  const fetchImpl = fakeResend(emails);
  const deps = { store, config, fetchText: fetchTextFor(pages), sender, fetchImpl };

  // 1. Ellie finds and verifies the RFQ, then offers it to the best fit only.
  let report = await demandTick(deps, NOW);
  assert.equal(report.found, 1);
  assert.equal(report.verified.VERIFIED, 1);
  assert.equal(report.offered.length, 1);
  const offer = store.db.offers[0];
  assert.equal(offer.installer_id, 'i-small');
  assert.equal(sender.sent.length, 1);
  const offerMail = sender.sent[0];
  assert.equal(offerMail.to, 'mutale@chilangasolar.example');
  assert.equal(offerMail.replyTo, `di-${offer.reply_token}@${DOMAIN}`);
  assert.match(offerMail.text, /Reply YES to send it, or NO to pass/);
  assert.match(offerMail.text, /Kafue Community Trust would like|Chilanga Solar Works would like to receive the RFQ document/);
  assert.match(offerMail.text, /ZRA tax clearance \(you haven't told us you have this\)/);

  // A second run sends nothing new: one installer at a time.
  report = await demandTick(deps, new Date(NOW.getTime() + 60_000));
  assert.equal(sender.sent.length, 1);

  // 2. The installer replies YES through the webhook.
  const app = appWith({ env: ENV, store, fetchImpl, now: () => new Date(NOW.getTime() + 3_600_000) });
  emails[uuid(1)] = { id: uuid(1), from: 'Mutale <mutale@chilangasolar.example>', to: [`di-${offer.reply_token}@${DOMAIN}`], subject: 'Re: Solar job', text: 'Yes\n\nOn Mon, Ellie wrote:\n> Reply YES',
    headers: {}, attachments: [], authentication: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } };
  let res = await signedEvent(app, uuid(1), [`di-${offer.reply_token}@${DOMAIN}`]);
  assert.equal(res.status, 200); assert.equal(res.body.status, 'MATCHED');
  assert.equal(store.db.offers[0].status, 'ACCEPTED');

  // 3. The first live send waits for Saint.
  const later = new Date(NOW.getTime() + 2 * 3_600_000);
  report = await demandTick(deps, later);
  assert.equal(store.db.intros.length, 1);
  assert.deepEqual(report.blocked.map(b => b.why), ['first_send_needs_operator_approval']);
  assert.equal(sender.sent.length, 1);
  await assert.rejects(approveFirstSend(store, config, store.db.intros[0].id, 'someone@else.example', later), /ONLY_THE_OPERATOR_APPROVES/);
  await approveFirstSend(store, config, store.db.intros[0].id, 'Saint@Enerlectra.example', later);

  report = await demandTick(deps, later);
  assert.equal(report.sent.length, 1);
  const intro = sender.sent[1];
  assert.equal(intro.to, 'procurement@kafuetrust.example');
  assert.equal(intro.cc, 'mutale@chilangasolar.example');
  assert.equal(intro.replyTo, `df-${store.db.intros[0].reply_token}@${DOMAIN}`);
  assert.match(intro.text, /sent by Ellie, the assistant at Enerlectra Market, on behalf of Chilanga Solar Works/);
  assert.match(intro.text, /Chilanga Solar Works is the bidder/);
  assert.ok(offerMail.text.includes(intro.text), 'the installer approved exactly this text');
  assert.equal(store.db.leads[0].status, 'INTRODUCED');

  // 4. An automatic acknowledgement is recorded but never counts and isn't forwarded.
  const alias = `df-${store.db.intros[0].reply_token}@${DOMAIN}`;
  emails[uuid(2)] = { id: uuid(2), from: 'procurement@kafuetrust.example', to: [alias], subject: 'Automatic reply: Request for the RFQ document', text: 'Thank you for your email. We have received your request.',
    headers: { 'auto-submitted': 'auto-replied' }, attachments: [], authentication: { dmarc: 'pass' } };
  res = await signedEvent(app, uuid(2), [alias]);
  assert.equal(res.body.status, 'MATCHED');
  assert.equal(store.db.inbound.at(-1).classification, 'AUTO_ACKNOWLEDGEMENT');
  assert.equal(store.db.leads[0].outcome, null);

  // 5. A reply from someone outside the buyer's domain is held.
  emails[uuid(3)] = { id: uuid(3), from: 'someone@elsewhere.example', to: [alias], subject: 'Re: RFQ', text: 'here', headers: {}, attachments: [], authentication: {} };
  res = await signedEvent(app, uuid(3), [alias]);
  assert.equal(res.body.status, 'HELD');
  assert.equal(store.db.inbound.at(-1).hold_reason, 'sender_is_not_the_buyer');

  // 6. A colleague at the buyer sends the pack: the pass, then a private forward to the installer with the file.
  emails[uuid(4)] = { id: uuid(4), from: 'Chanda <chanda@kafuetrust.example>', to: [alias], cc: ['mutale@chilangasolar.example'], subject: 'Re: Request for the RFQ document',
    text: 'Dear Ellie,\nPlease find attached the RFQ document.\nRegards, Chanda', headers: { 'in-reply-to': `<${intro.id}@send.example.test>` },
    attachments: [{ id: uuid(9), filename: 'RFQ-KCT-07.pdf', content_type: 'application/pdf', size: 12 }], authentication: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } };
  res = await signedEvent(app, uuid(4), [alias]);
  assert.equal(res.body.status, 'MATCHED');
  assert.equal(store.db.leads[0].outcome, 'PACK_RECEIVED');

  // The same event again is saved once.
  res = await signedEvent(app, uuid(4), [alias]);
  assert.equal(res.body.duplicate, true);

  report = await demandTick(deps, new Date(later.getTime() + 600_000));
  assert.equal(report.forwarded.length, 1);
  const forward = sender.sent.at(-1);
  assert.equal(forward.to, 'mutale@chilangasolar.example');
  assert.match(forward.text, /appears to have sent the RFQ document/);
  assert.equal(forward.attachments.length, 1);
  assert.equal(forward.attachments[0].filename, 'RFQ-KCT-07.pdf');
  assert.equal(Buffer.from(forward.attachments[0].content, 'base64').toString(), '%PDF-1.4 rfq');
  assert.equal(sender.sent.filter(s => s.to === 'mutale@chilangasolar.example' && /Automatic reply/.test(s.subject)).length, 0);
  // Running again forwards nothing twice.
  report = await demandTick(deps, new Date(later.getTime() + 1_200_000));
  assert.equal(report.forwarded.length, 0);
});

test('a decline moves the lead to the next qualified installer; a lapse does too; then no fit', async () => {
  const store = memoryStore(); const sender = fakeSender(); const config = demandConfig(ENV);
  store.db.leads.push({ ...verifiedLead(), id: 'lead-x', status: 'VERIFIED' });
  const deps = { store, config, fetchText: fetchTextFor({}), sender };
  await demandTick(deps, NOW);
  assert.equal(store.db.offers[0].installer_id, 'i-small');
  await processDemandEmail({ store, config, fetchImpl: fakeResend({ [uuid(5)]: { id: uuid(5), from: 'mutale@chilangasolar.example', to: [`di-${store.db.offers[0].reply_token}@${DOMAIN}`], subject: 'Re', text: 'No thanks', headers: {}, attachments: [], authentication: {} } }) },
    { type: 'email.received', data: { email_id: uuid(5), to: [`di-${store.db.offers[0].reply_token}@${DOMAIN}`] } }, 'm5', new Date(NOW.getTime() + 60_000));
  assert.equal(store.db.offers[0].status, 'DECLINED');
  await demandTick(deps, new Date(NOW.getTime() + 120_000));
  assert.equal(store.db.offers[1].installer_id, 'i-large');
  // Zambezi Multi-site lets it lapse; nobody else fits.
  await demandTick(deps, new Date(store.db.offers[1].respond_by).getTime() ? new Date(Date.parse(store.db.offers[1].respond_by) + 60_000) : NOW);
  assert.equal(store.db.offers[1].status, 'EXPIRED');
  assert.equal(store.db.leads[0].status, 'NO_FIT');
});

test('the send gate: message unchanged, recipients unchanged, deadline not too close', () => {
  const config = demandConfig(ENV);
  const lead = verifiedLead({ status: 'OFFERING' });
  const installer = installers[0];
  const token = 'a'.repeat(32);
  const message = { to: lead.response_email, cc: installer.email, subject: 'Request for the RFQ document: x', text: 'body', replyTo: `df-${token}@${DOMAIN}` };
  const hash = introHash(message);
  const offer = { id: 'o1', lead_id: lead.id, installer_id: installer.id, status: 'ACCEPTED', intro_message_sha256: hash };
  const intro = { id: 'n1', lead_id: lead.id, offer_id: 'o1', installer_id: installer.id, to_email: message.to, cc_email: message.cc, subject: message.subject, body: message.text,
    reply_token: token, message_sha256: hash, status: 'APPROVED', operator_approved_at: null, operator_approved_by: null };
  assert.equal(introBlockedBecause(intro, lead, offer, installer, 1, config, NOW), null, 'after the first send the installer\'s approval is enough');
  assert.equal(introBlockedBecause(intro, lead, offer, installer, 0, config, NOW), 'first_send_needs_operator_approval');
  assert.equal(introBlockedBecause({ ...intro, body: 'edited' }, lead, offer, installer, 1, config, NOW), 'message_changed_since_installer_approved');
  assert.equal(introBlockedBecause({ ...intro, to_email: 'other@kafuetrust.example' }, lead, offer, installer, 1, config, NOW), 'recipients_changed');
  assert.equal(introBlockedBecause(intro, { ...lead, first_deadline: new Date(NOW.getTime() + 1_800_000).toISOString() }, offer, installer, 1, config, NOW), 'deadline_too_close');
  assert.equal(introBlockedBecause(intro, lead, offer, installer, 1, demandConfig({ ...ENV, MARKET_DEMAND_SEND_ENABLED: 'false' }), NOW), 'sending_is_off');
});

test('the webhook is closed until switched on, and rejects a bad signature', async () => {
  let res = await fetchApp(appWith({ env: {} }), '{}', {});
  assert.equal(res.status, 404);
  res = await fetchApp(appWith({ env: ENV, store: memoryStore() }), JSON.stringify({ type: 'email.received', data: { email_id: uuid(1) } }), { 'svix-id': 'm', 'svix-timestamp': String(Math.floor(Date.now() / 1000)), 'svix-signature': 'v1,bad' });
  assert.equal(res.status, 401);
});

test('mail for other aliases is left alone by the demand finder, and demand mail by sourcing', async () => {
  const outcome = await processDemandEmail({ store: memoryStore(), config: demandConfig(ENV) }, { type: 'email.received', data: { email_id: uuid(7), to: [`sr-${'a'.repeat(32)}@${DOMAIN}`] } }, 'm7', NOW);
  assert.equal(outcome.kind, 'IGNORED');
  const sourcingStore = { findInbound: async () => null, enquiriesByTokens: async () => [], enquiriesByMessageIds: async () => [], insertInbound: async () => { throw new Error('should not save'); } };
  const email = { id: uuid(8), from: 'procurement@kafuetrust.example', to: [`df-${'b'.repeat(32)}@${DOMAIN}`], subject: 'Re', text: 'x', headers: {}, attachments: [], authentication: {} };
  const result = await processReceivedEmail({ store: sourcingStore, config: { webhookSecret: SECRET, apiKey: 'k', replyDomain: DOMAIN }, fetchImpl: fakeResend({ [uuid(8)]: email }) },
    { type: 'email.received', data: { email_id: uuid(8) } }, 'm8');
  assert.equal(result.kind, 'IGNORED');
});

test('reply tokens are read only from the demand finder\'s own domain', () => {
  const t = demandTokensOf({ to: [`df-${'c'.repeat(32)}@${DOMAIN}`, `di-${'d'.repeat(32)}@other.example`], cc: [], receivedFor: [] }, DOMAIN);
  assert.deepEqual(t, { buyer: ['c'.repeat(32)], installer: [] });
});

test('with sending off, Ellie still picks: the installer, why, and the exact emails, and contacts no one', async () => {
  const store = memoryStore(); const sender = fakeSender();
  const config = demandConfig({ ...ENV, MARKET_DEMAND_SEND_ENABLED: 'false' });
  const pages = {
    'https://www.kafuetrust.example/robots.txt': ROBOTS,
    'https://www.kafuetrust.example/procurement/': LIST_HTML,
    'https://www.kafuetrust.example/procurement/rfq-solar-backup-kafue': NOTICE_HTML,
  };
  const deps = { store, config, fetchText: fetchTextFor(pages), sender: null };
  let report = await demandTick(deps, NOW);
  assert.equal(report.verified.VERIFIED, 1);
  assert.equal(report.previewed.length, 1);
  assert.equal(store.db.offers.length, 0, 'no offer is made');
  assert.equal(sender.sent.length, 0, 'nobody is contacted');
  const lead = store.db.leads[0];
  assert.equal(lead.status, 'VERIFIED');
  const p = lead.match_preview;
  assert.equal(p.outcome, 'WOULD_OFFER');
  assert.equal(p.installer.business_name, 'Chilanga Solar Works');
  assert.match(p.reason, /serves Kafue/);
  assert.deepEqual(p.runners_up.map(r => r.business_name), ['Zambezi Multi-site Energy']);
  assert.match(p.excluded.find(e => e.business_name === 'Copperbelt Solar Care').why, /doesn't do small commercial/);
  assert.equal(p.buyer_email.to, 'procurement@kafuetrust.example');
  assert.equal(p.buyer_email.cc, 'mutale@chilangasolar.example');
  assert.match(p.buyer_email.text, /Chilanga Solar Works is the bidder/);
  assert.ok(p.offer_email.text.includes(p.buyer_email.text), 'the offer shows the installer the exact buyer email');
  assert.match(p.note, /nothing was sent/);

  // Turning sending on later sends the installer the same buyer email the preview showed.
  const live = { store, config: demandConfig(ENV), fetchText: fetchTextFor(pages), sender };
  report = await demandTick(live, new Date(NOW.getTime() + 60_000));
  assert.equal(report.offered.length, 1);
  assert.equal(sender.sent[0].to, 'mutale@chilangasolar.example');
  assert.ok(sender.sent[0].text.includes(p.buyer_email.text));
});

test('the preview says so plainly when nobody is enrolled or nobody fits', () => {
  const config = demandConfig({ ...ENV, MARKET_DEMAND_SEND_ENABLED: 'false' });
  const empty = matchPreview(verifiedLead(), [], new Set(), new Map(), config, NOW);
  assert.equal(empty.outcome, 'NO_FIT');
  assert.match(empty.note, /No installers are taking part yet/);
  assert.equal(empty.offer_email, null);
  const west = matchPreview(verifiedLead({ districts: ['Mongu'], province: 'Western' }), installers, new Set(), new Map(), config, NOW);
  assert.equal(west.outcome, 'NO_FIT');
  assert.equal(west.excluded.length, 3);
  const late = matchPreview(verifiedLead({ first_deadline: '2027-01-11T21:00:00Z' }), installers, new Set(), new Map(), config, NOW);
  assert.equal(late.outcome, 'TOO_LITTLE_TIME');
});

function textPdf(lines) {
  const contents = 'BT /F1 12 Tf 40 740 Td 14 TL ' + lines.map((line, i) =>
    (i ? 'T* ' : '') + '(' + line.replace(/[()\\]/g, '\\$&') + ') Tj').join('\n') + '\nET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + Buffer.byteLength(contents) + ' >>\nstream\n' + contents + 'endstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((obj, i) => { const n = pdf.length; pdf += (i + 1) + ' 0 obj\n' + obj + '\nendobj\n'; return n; });
  const start = pdf.length;
  return Buffer.from(pdf + 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')
    + 'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n' + start + '\n%%EOF\n');
}

test('PDF review preserves real expiry, ignores opening and delivery dates, and does not guess', async () => {
  const pages = await demandPdfPages(textPdf([
    'Solar tender for Kafue, Zambia',
    'Site visit: 7 January 2027 at 10:00.',
    'Tender submission deadline:',
    'Date: 15/01/2027', 'Time: 17:00',
    'Bid opening date: 15 January 2027 at 18:00.',
    'Delivery deadline: 28 January 2027 at 10:00.',
  ]));
  assert.equal(pages.length, 1);
  const open = verifyDemandPdf(leadBase, pages, NOW);
  assert.equal(open.status, 'REVIEW');
  assert.equal(open.fields.first_deadline, '2027-01-15T15:00:00.000Z');
  assert.match(open.checks.at(-1).evidence, /PDF page 1/);
  const late = verifyDemandPdf(leadBase, pages, new Date('2027-01-15T15:00:00Z'));
  assert.equal(late.status, 'REJECTED');
  assert.ok(late.reasons.includes('closed_deadline'));
  assert.equal(verifyDemandPdf(leadBase, ['Closing date: 11 January 2027'], NOW).fields.first_deadline, null);
  assert.equal(verifyDemandPdf(leadBase, ['Closing date: 10 January 2027'], NOW).status, 'REJECTED');
  const conflicting = verifyDemandPdf(leadBase, ['Closing date: 15 January 2027 at 17:00\nClosing date: 16 January 2027 at 10:00'], NOW);
  assert.equal(conflicting.fields.first_deadline, null);
  assert.match(conflicting.checks.at(-1).evidence, /conflicting/);
  assert.equal(verifyDemandPdf(leadBase, ['Bid opening date: 7 January 2027\nDelivery deadline: 8 January 2027'], NOW).status, 'REVIEW');
  assert.equal(verifyDemandPdf(leadBase, await demandPdfPages(textPdf([])), NOW).status, 'REVIEW');
  assert.equal(await demandPdfPages(Buffer.from('this is not PDF')), null);
});

test('PDF fetching respects robots and refuses off-site redirects, oversize bodies and non-PDF responses', async () => {
  const source = 'https://www.kafuetrust.example/procurement/';
  const served = new Set();
  const get = publicDemandPdf(async (url) => {
    const { pathname } = new URL(url);
    served.add(pathname);
    if (pathname === '/robots.txt') return new Response(ROBOTS);
    if (pathname === '/redirect.pdf') return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/escaped.pdf' } });
    if (pathname === '/huge.pdf') return new Response(new Uint8Array(6 * 1024 * 1024 + 1), { headers: { 'content-type': 'application/pdf' } });
    if (pathname === '/fake.pdf') return new Response('<html>hello</html>', { headers: { 'content-type': 'text/html' } });
    return new Response(textPdf(['Closing date: 15 January 2027 at 17:00']), { headers: { 'content-type': 'application/pdf' } });
  }, async raw => new URL(raw));
  for (const path of ['/redirect.pdf', '/huge.pdf', '/fake.pdf', '/private/notice.pdf']) assert.equal(await get(new URL(path, source).href, source), null);
  assert.ok(!served.has('/escaped.pdf'));
  assert.ok(!served.has('/private/notice.pdf'));
  assert.match((await get(new URL('/good.pdf', source).href, source))[0], /Closing date/);
});

test('worker reads new PDFs and revisits an earlier unread notice but never offers or sends', async () => {
  const store = memoryStore();
  const source = store.db.sources[0];
  const pdf = new URL('/procurement/solar-tender.pdf', source.list_url).href;
  const old = new URL('/procurement/solar-eoi.pdf', source.list_url).href;
  await store.insertFoundLead({ source_id: source.id, found_url: old, buyer_name: source.buyer_name, buyer_domain: source.buyer_domain, buyer_notice_url: old });
  await store.setLeadStatus(store.db.leads[0].id, ['FOUND'], 'REVIEW', ['published_by_buyer']);
  store.pendingPdfReviews = async () => store.db.leads.filter(l => l.status === 'REVIEW' && l.status_reasons.join() === 'published_by_buyer');
  const sender = fakeSender();
  const read = [];
  const deps = {
    store, config: demandConfig(ENV), sender,
    fetchText: fetchTextFor({ [new URL('/robots.txt', source.list_url).href]: ROBOTS, [source.list_url]: '<a href="' + pdf + '">Solar tender</a>' }),
    readPdf: async (url, from) => {
      assert.equal(from, source.list_url);
      read.push(url);
      return demandPdfPages(textPdf([url === old ? 'Expressions of Interest must be submitted by 30 November 2026 at 15:00' : 'Submission deadline: 15 January 2027 at 10:00']));
    },
  };
  const report = await demandTick(deps, NOW);
  assert.deepEqual(report.verified, { REVIEW: 1, REJECTED: 1 });
  assert.equal(store.db.leads.find(l => l.found_url === pdf).first_deadline, '2027-01-15T08:00:00.000Z');
  assert.equal(store.db.leads.find(l => l.found_url === old).status, 'REJECTED');
  assert.equal(sender.sent.length, 0);
  assert.equal(store.db.offers.length, 0);
  await demandTick(deps, NOW);
  assert.equal(read.length, 2);
});


test('published equipment tables preserve exact quantity, model and PDF page without turning kWp into a panel count',async()=>{
 const source='https://www.kafuetrust.example/procurement/specification.pdf';
 const bytes=textPdf(['Bill of quantities summary (guideline)','Item Description | Qty','550W PV panels | 27','Hybrid inverter 15kW | 1','48V lithium battery 5.3kWh | 5','Solar cable 6mm | 300','Battery DC breaker | 5','Total project 122kWp','Evaluation criteria  40']);
 const pages=await demandPdfPages(bytes);
 const read=pdfEquipmentRequirements(pages,source);
 assert.equal(read.state,'PARTIAL');
 assert.deepEqual(read.rows.map(r=>[r.quantity,r.model,r.page,r.guideline]),[[27,null,1,true],[1,null,1,true],[5,null,1,true]]);
 assert.equal(pdfEquipmentRequirements(['122 kWp solar installation. Technical quantities are in Volume II.'],source).state,'MISSING');
 assert.equal(pdfEquipmentRequirements([['Description  Quantity  Unit','PV panels  40-60  each','Inverter  2  lot','Lithium battery  0  each'].join('\n')],source).rows.length,0);
 const exact=pdfEquipmentRequirements([['Schedule of requirements','Description | Model | Unit | Quantity | Unit rate | Amount','Hybrid inverter | PMP482505012 | each | 2'].join('\n')],source);
 assert.deepEqual(exact.rows.map(r=>[r.model,r.quantity,r.unit]),[['PMP482505012',2,'EACH']]);
 const duplicate=pdfEquipmentRequirements([['Description | Quantity | Qty','PV panels | 20 | 30'].join('\n')],source);
 assert.equal(duplicate.rows.length,0);
});

test('HTML quantities require a table with a single exact quantity column; buyer link must be unique and on-site',()=>{
 const url='https://www.kafuetrust.example/notice';
 const html='<table><caption>Equipment supply schedule</caption><tr><th>Description</th><th>Model</th><th>Unit</th><th>Qty</th></tr><tr><td>Hybrid inverter, 48V</td><td>PMP482505012</td><td>Each</td><td>3</td></tr><tr><td>Solar panel 550W</td><td>or equivalent</td><td>Each</td><td>24</td></tr><tr hidden><td>Solar panel</td><td>HIDDEN</td><td>Each</td><td>99</td></tr><tr><td>Battery cabinet</td><td>FIX1</td><td>Each</td><td>8</td></tr></table>';
 const rows=htmlEquipmentRequirements(html,url).rows;
 assert.deepEqual(rows.map(r=>[r.model,r.quantity]),[['PMP482505012',3],[null,24]]);
 assert.equal(htmlEquipmentRequirements('<p>We want a 122 kWp solar system.</p>',url).rows.length,0);
 assert.equal(linkedEquipmentPdf('<a href="/private/docs.pdf">Bill of quantities</a>',url), 'https://www.kafuetrust.example/private/docs.pdf'); // reader separately checks robots
 assert.equal(linkedEquipmentPdf('<a href="https://elsewhere.example/x.pdf">Bill of quantities</a>',url),null);
 assert.equal(linkedEquipmentPdf('<a href="/a.pdf">BOQ</a><a href="/b.pdf">Technical specifications</a>',url),null);
});

test('background demand tick reads a single explicit same-buyer equipment PDF and stores evidence in verification without changing procurement gates',async()=>{
 const store=memoryStore(); const source=store.db.sources[0];const notice=new URL('/procurement/rfq-solar-backup-kafue',source.list_url).href;
 const doc=new URL('/procurement/spec.pdf',source.list_url).href;
 const sender=fakeSender();const called=[];
 const config={...demandConfig(ENV),send:false};
 const deps={store,config,sender,fetchText:fetchTextFor({[new URL('/robots.txt',source.list_url).href]:ROBOTS,[source.list_url]:LIST_HTML,[notice]:NOTICE_HTML.replace('</article>','<a href="'+doc+'">Bill of quantities</a></article>')}),readPdf:async(url,from)=>{called.push([url,from]);return [['Bill of quantities','Description | Model | Unit | Quantity','Hybrid inverter | PMP482505012 | Each | 2'].join('\n')];}};
 const report=await demandTick(deps,NOW);
 const l=store.db.leads.find(x=>x.buyer_notice_url===notice);
 assert.equal(l.status,'VERIFIED');assert.deepEqual(called,[[doc,source.list_url]]);
 const evidence=l.checks.find(c=>c.code==='published_by_buyer').equipment;
 assert.deepEqual(evidence.rows.map(r=>[r.model,r.quantity,r.page,r.sourceUrl]),[['PMP482505012',2,1,doc]]);
 assert.equal(sender.sent.length,0);assert.equal(report.verified.VERIFIED,1);
 // Existing verified notices may be revisited with the same documented path. A changed BOQ gets a distinct source line.
 const before=evidence.rows[0].id;
 store.dueNoticeReviews=async()=>[l];
 await demandTick({...deps,readPdf:async()=>['Description | Model | Unit | Quantity\nHybrid inverter | PMP482505012 | Each | 4']},NOW);
 const reread=store.db.leads.find(x=>x.buyer_notice_url===notice).checks.find(c=>c.code==='published_by_buyer').equipment;
 assert.equal(reread.rows[0].quantity,4);assert.notEqual(reread.rows[0].id,before);assert.equal(sender.sent.length,0);
 const pdf=verifyDemandPdf({...leadBase,buyer_notice_url:doc},[['Bill of quantities','Description | Model | Unit | Quantity','Hybrid inverter | PMP482505012 | Each | 2','Closing date: 15 January 2027 at 10:00'].join('\n')],NOW);
 assert.equal(pdf.status,'REVIEW');assert.equal(pdf.checks.find(c=>c.code==='published_by_buyer').equipment.rows.length,1);
});

// 28 Dec 2026: a ZPPA e-GP notice added by a person was picked up by this buyer-page check and marked
// discovery-only. Portal notices are read against their own page by portalTick; this path leaves them alone.
test('a lead from an official portal source is left for the portal reader', async () => {
  const store = memoryStore();
  store.db.sources.push({ id: 's-zppa', name: 'ZPPA e-GP latest tenders', kind: 'OFFICIAL_PORTAL', buyer_name: 'ZPPA', buyer_domain: 'eprocure.zppa.org.zm',
    list_url: 'https://eprocure.zppa.org.zm/epps/home.do', permission: 'PUBLIC_NOTICE_PAGES', enabled: true });
  const notice = 'https://eprocure.zppa.org.zm/epps/cft/prepareViewCfTWS.do?resourceId=33463076';
  store.db.leads.push({ id: 'lead-zppa', source_id: 's-zppa', found_url: notice, buyer_notice_url: notice, buyer_domain: 'eprocure.zppa.org.zm', buyer_domain_basis: 'SOURCE',
    title: null, province: null, districts: [], work_kind: null, approx_kva: null, response_email: null, first_deadline: null, requirements: [], status: 'FOUND', status_reasons: [], outcome: null });
  const fetched = [];
  const result = await demandTick({ store, sender: fakeSender(), config: demandConfig(ENV), fetchText: async url => { fetched.push(url); return { ok: false, status: 404, text: async () => '' }; } }, NOW);
  assert.equal(store.db.leads.find(l => l.id === 'lead-zppa').status, 'FOUND', 'Untouched, for the portal reader');
  assert.equal(result.verified.REVIEW ?? 0, 0);
  assert.ok(!fetched.includes(notice));
});
