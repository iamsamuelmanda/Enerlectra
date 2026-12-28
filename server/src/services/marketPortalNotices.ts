import type { SupabaseClient } from '@supabase/supabase-js';
import { parse } from 'parse5';
import type { FetchText } from './marketSourcingSearch.js';

// Enerlectra Market: open tenders from an official procurement portal (migration 285).
//
// The first portal is ZPPA's e-GP (eprocure.zppa.org.zm), where Zambian public bodies publish their
// tenders. Ellie reads only public pages: the "Latest Tenders" list on the portal's home page and each
// tender's own details page. The full tender list sits behind a CAPTCHA and is never read. A person can
// also add one notice by its address (a lead with status FOUND); Ellie reads it the same way.
//
// A tender is listed as open only when its own e-GP page names the procuring entity, the tender
// reference, what is being bought, how bids are submitted and a deadline at least 48 hours away. Every
// stated term (participation fee, bid security, lots) is shown as stated; anything the page doesn't say
// (system size, bid document contents) is shown as unknown. Ellie re-reads a listed tender at least
// once a day and records each change to its deadline. Nothing here contacts anyone: portal tenders
// are bid on the portal by the supplier, so they never enter the email introduction path.

export const ZPPA_HOST = 'eprocure.zppa.org.zm';
const NOTICE_PATH = '/epps/cft/prepareViewCfTWS.do';
const MIN_HOURS_TO_ACT = 48;
const RECHECK_HOURS = 20;

/** Energy work a solar or storage business could bid on. Vehicle chargers, generators for hire and fuel are not. */
const ENERGY_WORK = /\b(solar|photo[-\s]?voltaic|pv\s+(?:solar|system|plant|power|installation|panels?)|mini[-\s]?grids?|off[-\s]?grid|battery\s+(?:energy\s+)?storage|bess\b|inverters?|hybrid\s+power|renewable\s+energy|rural\s+electrification|solar\s+(?:water\s+)?pump)/i;

export type PortalListing = { url: string; resourceId: string; title: string };

/** The canonical address of one e-GP tender page, or null for anything else. */
export function zppaNoticeUrl(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw, `https://${ZPPA_HOST}/epps/home.do`); } catch { return null; }
  const id = url.searchParams.get('resourceId') ?? '';
  if (url.protocol !== 'https:' || url.hostname !== ZPPA_HOST || url.pathname !== NOTICE_PATH || !/^[1-9]\d{0,14}$/.test(id)
    || [...url.searchParams].length !== 1 || url.username || url.password || url.port) return null;
  return `https://${ZPPA_HOST}${NOTICE_PATH}?resourceId=${id}`;
}

export const isEnergyTender = (text: string) => ENERGY_WORK.test(text);

/** Tender links in the home page's "Latest Tenders" list. */
export function latestZppaTenders(html: string): PortalListing[] {
  const out = new Map<string, PortalListing>();
  for (const m of html.slice(0, 2_000_000).matchAll(/<a\b[^>]*href\s*=\s*["']([^"']*prepareViewCfTWS\.do[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = zppaNoticeUrl(m[1].replace(/&amp;/g, '&'));
    if (!url) continue;
    // The link text starts with the publication date ("27 Dec 26"); the title follows.
    const title = clean(m[2].replace(/<[^>]+>/g, ' ')).replace(/^\d{1,2}\s+[A-Za-z]{3}\s+\d{2}\s+/, '');
    if (title) out.set(url, { url, resourceId: new URL(url).searchParams.get('resourceId') as string, title: title.slice(0, 300) });
  }
  return [...out.values()];
}

export type PortalNotice = {
  url: string; reference: string; title: string; buyer: string; description: string | null; appReference: string | null;
  submission: string | null; procurementType: string | null; procedure: string | null; fee: string | null; bidSecurity: string | null;
  lots: string[]; publishedAt: string; deadline: string; clarificationEnds: string | null; bidOpening: string | null;
};

const LABELS = {
  reference: 'Tender Unique ID:', title: 'Title:', buyer: 'Name of Procuring Entity:', description: 'Description:',
  appReference: 'APP Reference Number:', submission: 'Submission Method Details:', procurementType: 'Procurement Type:',
  procedure: 'Procedure:', fee: 'Payment Type:', bidSecurity: 'Bid Security Type:', publishedAt: 'Date of Publication/Invitation:',
  deadline: 'Deadline for Bid Submission:', clarificationEnds: 'End of Clarification Period:', bidOpening: 'Bid Opening Date:',
} as const;
const REQUIRED = new Set(['reference', 'title', 'buyer', 'publishedAt', 'deadline']);

type Node = { nodeName: string; tagName?: string; value?: string; attrs?: Array<{ name: string; value: string }>; childNodes?: Node[] };
const IGNORED = new Set(['script', 'style', 'template', 'noscript']);
const hidden = (n: Node) => IGNORED.has(n.tagName ?? '') || !!n.attrs?.some(a => a.name === 'hidden' || (a.name === 'aria-hidden' && a.value === 'true'));
function textOf(root: Node): string {
  const parts: string[] = []; const stack = [root];
  while (stack.length) {
    const n = stack.pop() as Node;
    if (hidden(n)) continue;
    if (n.nodeName === '#text') parts.push(n.value ?? '');
    const kids = n.childNodes ?? [];
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
  return clean(parts.join(''));
}
function clean(s: string) { return s.replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim(); }

/** Zambia local time on the page (UTC+2 all year) to an ISO instant. Invalid calendar dates throw. */
export function zambiaTime(value: string): string {
  const p = /^(\d{2})\/(\d{2})\/(20\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!p) throw new Error('ZPPA_DATE_INVALID');
  const wall = `${p[3]}-${p[2]}-${p[1]}T${p[4]}:${p[5]}:${p[6]}`;
  const ms = Date.parse(`${wall}+02:00`);
  if (!Number.isFinite(ms) || new Date(ms + 7_200_000).toISOString().slice(0, 19) !== wall) throw new Error('ZPPA_DATE_INVALID');
  return new Date(ms).toISOString();
}

/** Reads one e-GP tender page. Throws when the page is not a tender page (a CAPTCHA, an error, a changed layout). */
export function readPortalNotice(html: string, url: string): PortalNotice {
  const canonical = zppaNoticeUrl(url);
  if (!canonical || canonical !== url) throw new Error('ZPPA_NOTICE_URL_INVALID');
  const lists: Node[] = []; const stack: Node[] = [parse(html.slice(0, 1_000_000)) as unknown as Node];
  while (stack.length) {
    const n = stack.pop() as Node;
    if (hidden(n)) continue;
    if (n.tagName === 'dl') lists.push(n);
    for (const c of n.childNodes ?? []) stack.push(c);
  }
  const dl = lists.filter(l => (l.childNodes ?? []).some(n => n.tagName === 'dt' && textOf(n) === LABELS.reference));
  if (dl.length !== 1) throw new Error('ZPPA_TENDER_LAYOUT_UNRECOGNIZED');
  const nodes = (dl[0].childNodes ?? []).filter(n => n.tagName && !hidden(n));
  const valueOf = (label: string): string | null => {
    const at = nodes.flatMap((n, i) => n.tagName === 'dt' && textOf(n) === label ? [i] : []);
    if (at.length > 1) throw new Error('ZPPA_TENDER_FIELD_INVALID');
    const dd = at.length ? nodes[at[0] + 1] : undefined;
    const v = dd?.tagName === 'dd' ? textOf(dd) : '';
    if (v.length > 1200) throw new Error('ZPPA_TENDER_FIELD_INVALID');
    return v || null;
  };
  const f = Object.fromEntries(Object.entries(LABELS).map(([k, label]) => [k, valueOf(label)])) as Record<keyof typeof LABELS, string | null>;
  for (const k of REQUIRED) if (!f[k as keyof typeof LABELS]) throw new Error('ZPPA_TENDER_FIELD_INVALID');
  if (!/^\d+(?:\/\d+){3}$/.test(f.reference as string)) throw new Error('ZPPA_TENDER_ID_INVALID');
  const lots = nodes.flatMap((n, i) => n.tagName === 'dt' && /^Lot Name \(\d+\):$/.test(textOf(n)) && nodes[i + 1]?.tagName === 'dd' ? [textOf(nodes[i + 1]).slice(0, 300)] : [])
    .filter(Boolean).slice(0, 20);
  const publishedAt = zambiaTime(f.publishedAt as string), deadline = zambiaTime(f.deadline as string);
  const clarificationEnds = f.clarificationEnds ? zambiaTime(f.clarificationEnds) : null;
  const bidOpening = f.bidOpening ? zambiaTime(f.bidOpening) : null;
  if (deadline < publishedAt || (clarificationEnds && (clarificationEnds < publishedAt || clarificationEnds > deadline)))
    throw new Error('ZPPA_TENDER_TIMELINE_INVALID');
  return {
    url, reference: f.reference as string, title: (f.title as string).slice(0, 300), buyer: (f.buyer as string).slice(0, 200),
    description: f.description, appReference: f.appReference, submission: f.submission, procurementType: f.procurementType,
    procedure: f.procedure, fee: f.fee, bidSecurity: f.bidSecurity, lots, publishedAt, deadline, clarificationEnds, bidOpening,
  };
}

export type PortalCheck = { code: string; result: 'PASS' | 'FAIL' | 'REVIEW'; evidence: string };
export type DeadlineChange = { from: string | null; to: string; seen_at: string };
export type PortalLeadWrite = {
  status: 'LISTED' | 'REVIEW' | 'REJECTED' | 'CLOSED'; status_reasons: string[]; checks: PortalCheck[]; verified_at: string | null;
  title: string; buyer_name: string; first_deadline: string; tender_reference: string; submission_route: string | null;
  scope: string | null; requirements: string[]; deadline_history: DeadlineChange[];
};
export type PortalLead = {
  id: string; source_id: string | null; buyer_notice_url: string | null; status: string; first_deadline: string | null;
  deadline_history: DeadlineChange[] | null; tender_reference: string | null;
};

/**
 * Checks one read notice. LISTED only when every check passes; a notice that has closed is CLOSED;
 * one that isn't energy work is REJECTED; anything else waits for a person (REVIEW).
 */
export function verifyPortalNotice(notice: PortalNotice, previous: Pick<PortalLead, 'first_deadline' | 'deadline_history' | 'tender_reference'> | null, now: Date): PortalLeadWrite {
  const checks: PortalCheck[] = [];
  const scopeText = [notice.title, notice.description, ...notice.lots].filter(Boolean).join(' ');
  checks.push({ code: 'published_by_buyer', result: 'PASS', evidence: `${notice.buyer} published this tender on the ZPPA e-GP portal (${ZPPA_HOST}), read ${now.toISOString().slice(0, 16)}Z` });
  checks.push({ code: 'tender_reference', result: 'PASS', evidence: `Tender Unique ID ${notice.reference}${notice.appReference ? `, APP reference ${notice.appReference}` : ''}` });
  checks.push(isEnergyTender(scopeText)
    ? { code: 'energy_scope', result: 'PASS', evidence: (notice.description ?? notice.title).slice(0, 200) }
    : { code: 'energy_scope', result: 'FAIL', evidence: 'the title, description and lots name no solar, storage or mini-grid work' });
  checks.push(notice.submission
    ? { code: 'channel_named', result: 'PASS', evidence: `Submission method on the notice: ${notice.submission}` }
    : { code: 'channel_named', result: 'REVIEW', evidence: 'the notice does not state how bids are submitted' });
  const hours = (Date.parse(notice.deadline) - now.getTime()) / 3_600_000;
  checks.push(hours >= MIN_HOURS_TO_ACT
    ? { code: 'live_with_time', result: 'PASS', evidence: `bids close ${notice.deadline} (${Math.floor(hours)} hours away)` }
    : { code: 'live_with_time', result: 'FAIL', evidence: hours <= 0 ? `bids closed ${notice.deadline}` : `bids close in ${Math.floor(hours)} hours, under ${MIN_HOURS_TO_ACT}` });
  if (previous?.tender_reference && previous.tender_reference !== notice.reference)
    checks.push({ code: 'same_tender', result: 'REVIEW', evidence: `the reference changed from ${previous.tender_reference} to ${notice.reference}` });

  const history = [...(previous?.deadline_history ?? [])];
  const before = previous?.first_deadline ? new Date(previous.first_deadline).toISOString() : null;
  if (before !== notice.deadline) history.push({ from: before, to: notice.deadline, seen_at: now.toISOString() });

  const failed = checks.filter(c => c.result !== 'PASS');
  const status: PortalLeadWrite['status'] = hours <= 0 ? 'CLOSED'
    : checks.some(c => c.code === 'energy_scope' && c.result === 'FAIL') ? 'REJECTED'
    : failed.length ? 'REVIEW' : 'LISTED';
  const scope = [notice.description, ...notice.lots.map((l, i) => `Lot ${i + 1}: ${l}`)].filter(Boolean).join('\n').slice(0, 1200) || null;
  const requirements = notice.fee && !/^no\b/i.test(notice.fee) ? ['DOCUMENT_FEE'] : [];
  return {
    status, status_reasons: failed.map(c => c.code), checks, verified_at: status === 'LISTED' ? now.toISOString() : null,
    title: notice.title, buyer_name: notice.buyer, first_deadline: notice.deadline, tender_reference: notice.reference,
    submission_route: notice.submission ? `ZPPA e-GP: ${notice.submission}`.slice(0, 200) : null, scope, requirements, deadline_history: history.slice(-20),
  };
}

/** What the notice states about taking part, and what it leaves unknown. Shown on the opportunity as is. */
export function portalTerms(checks: Array<{ code?: unknown; evidence?: unknown }>): { stated: string[]; unknown: string[] } {
  const terms = checks.find(c => c.code === 'terms_stated');
  const stated = typeof terms?.evidence === 'string' && terms.evidence ? terms.evidence.split(' | ').filter(Boolean).slice(0, 6) : [];
  return { stated, unknown: ['System size and equipment list: not on the public notice', 'Budget or contract value: not on the public notice'] };
}

/** Adds the terms the notice states (fee, bid security, procedure, lots, bid opening) as one check that always passes. */
export function withTerms(write: PortalLeadWrite, notice: PortalNotice): PortalLeadWrite {
  const stated = [
    notice.procurementType && notice.procedure ? `${notice.procurementType}, ${notice.procedure}` : notice.procurementType ?? notice.procedure,
    notice.fee, notice.bidSecurity,
    notice.lots.length ? `${notice.lots.length} lot${notice.lots.length === 1 ? '' : 's'}` : null,
    notice.clarificationEnds ? `Questions closed ${notice.clarificationEnds}` : null,
    notice.bidOpening ? `Bids opened ${notice.bidOpening}` : null,
  ].filter((t): t is string => !!t).map(t => t.replace(/\|/g, '/').slice(0, 120));
  return stated.length ? { ...write, checks: [...write.checks, { code: 'terms_stated', result: 'PASS', evidence: stated.join(' | ') }] } : write;
}

export interface PortalStore {
  portalSources(): Promise<Array<{ id: string; list_url: string | null; buyer_domain: string | null }>>;
  /** Leads on portal notices that are FOUND (added by a person or the list), or LISTED/REVIEW and not read since `cutoff`. */
  portalLeadsToRead(limit: number, cutoff: string): Promise<PortalLead[]>;
  /** Adds a FOUND lead for a notice address; false when one exists. */
  addPortalLead(sourceId: string, noticeUrl: string, title: string): Promise<boolean>;
  savePortalLead(id: string, write: PortalLeadWrite, at: string): Promise<void>;
}

export type PortalReport = { listed: number; added: number; read: number; statuses: Record<string, number>; errors: Array<{ url: string; why: string }> };

/** One pass: read the portal's latest list, add energy tenders, then read due notices. */
export async function portalTick(store: PortalStore, fetchText: FetchText, now: Date): Promise<PortalReport> {
  const report: PortalReport = { listed: 0, added: 0, read: 0, statuses: {}, errors: [] };
  for (const source of await store.portalSources()) {
    if (source.buyer_domain !== ZPPA_HOST || source.list_url !== `https://${ZPPA_HOST}/epps/home.do`) continue;
    const page = await fetchText(source.list_url).catch(() => null);
    if (!page?.ok) { report.errors.push({ url: source.list_url, why: `list unreadable (${page?.status ?? 0})` }); continue; }
    const listings = latestZppaTenders(await page.text());
    report.listed += listings.length;
    for (const l of listings.filter(l => isEnergyTender(l.title))) if (await store.addPortalLead(source.id, l.url, l.title)) report.added += 1;
  }
  const cutoff = new Date(now.getTime() - RECHECK_HOURS * 3_600_000).toISOString();
  for (const lead of await store.portalLeadsToRead(10, cutoff)) {
    const url = zppaNoticeUrl(lead.buyer_notice_url ?? '');
    if (!url) continue;
    const page = await fetchText(url).catch(() => null);
    if (!page?.ok) { report.errors.push({ url, why: `notice unreadable (${page?.status ?? 0})` }); continue; }
    let notice: PortalNotice;
    try { notice = readPortalNotice(await page.text(), url); }
    catch (error) { report.errors.push({ url, why: error instanceof Error ? error.message : 'UNREADABLE' }); continue; }
    const write = withTerms(verifyPortalNotice(notice, lead, now), notice);
    await store.savePortalLead(lead.id, write, now.toISOString());
    report.read += 1;
    report.statuses[write.status] = (report.statuses[write.status] ?? 0) + 1;
  }
  return report;
}

const PORTAL_COLUMNS = 'id,source_id,buyer_notice_url,status,first_deadline,deadline_history,tender_reference';

export function supabasePortalStore(db: SupabaseClient): PortalStore {
  const fail = (what: string, error: { message: string } | null) => { if (error) throw new Error(`PORTAL_STORE_${what}: ${error.message}`); };
  return {
    async portalSources() {
      const { data, error } = await db.from('market_demand_sources').select('id,list_url,buyer_domain')
        .eq('enabled', true).eq('kind', 'OFFICIAL_PORTAL').eq('permission', 'PUBLIC_NOTICE_PAGES');
      fail('READ', error); return (data ?? []) as Array<{ id: string; list_url: string | null; buyer_domain: string | null }>;
    },
    async portalLeadsToRead(limit, cutoff) {
      const base = () => db.from('market_demand_leads').select(PORTAL_COLUMNS + ',market_demand_sources!inner(kind,enabled)')
        .eq('market_demand_sources.kind', 'OFFICIAL_PORTAL').eq('market_demand_sources.enabled', true);
      const fresh = await base().eq('status', 'FOUND').order('created_at').limit(limit);
      fail('READ', fresh.error);
      const due = await base().in('status', ['LISTED', 'REVIEW']).lt('updated_at', cutoff).order('updated_at').limit(limit);
      fail('READ', due.error);
      return [...(fresh.data ?? []), ...(due.data ?? [])].slice(0, limit) as unknown as PortalLead[];
    },
    async addPortalLead(sourceId, noticeUrl, title) {
      const { data, error } = await db.from('market_demand_leads').upsert({ source_id: sourceId, found_url: noticeUrl, buyer_notice_url: noticeUrl,
        buyer_domain: ZPPA_HOST, buyer_domain_basis: 'SOURCE', title: title.slice(0, 300) }, { onConflict: 'found_url', ignoreDuplicates: true }).select('id');
      if (error && /market_demand_leads_notice/.test(error.message)) return false;
      fail('WRITE', error); return Array.isArray(data) && data.length > 0;
    },
    async savePortalLead(id, w, at) {
      const { error } = await db.from('market_demand_leads').update({ ...w, updated_at: at }).eq('id', id).in('status', ['FOUND', 'LISTED', 'REVIEW']);
      fail('WRITE', error);
    },
  };
}
