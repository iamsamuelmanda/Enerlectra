import type { SupabaseClient } from '@supabase/supabase-js';
import { lusakaLabel, type Requirement, type WorkKind } from './marketDemandLeads.js';
import { publicEquipmentRows, type EquipmentRequirement } from './marketEquipmentRequirements.js';
import { requirementLabel } from './marketDemandMatch.js';
import { portalTerms } from './marketPortalNotices.js';

// Enerlectra Market: open opportunities, kept apart from Market news.
//
// An installer reading Market asks one thing: "Is this a job I can take on, and how do I move on it?"
// A news card can't answer that, so it isn't listed here. A job is listed only when Ellie's demand
// finder (migration 267) has fully verified it at the buyer's own notice: the notice read on the
// buyer's site, the deadline still ahead, the submission route named in the notice and on the
// buyer's domain, and every check passed. A lead read only from a PDF, or one found by discovery
// with its route or amendments left for a person to confirm, is not listed. Each listed job says
// who it's for, what the notice asks for, when it closes and the next step, and links the notice.
// Nothing here contacts anyone; the response email in a notice is never published.

export type CheckResult = { code?: unknown; result?: unknown; evidence?: unknown; equipment?:{rows?:unknown} };
export type OpportunityLead = {
  id: string; title: string | null; buyer_name: string | null; buyer_notice_url: string | null; province: string | null;
  districts: string[] | null; work_kind: string | null; approx_kva: number | string | null; requirements: string[] | null;
  first_deadline: string | null; checks: CheckResult[] | null; status: string; verified_at: string | null; updated_at: string | null;
  tender_reference?: string | null; submission_route?: string | null; scope?: string | null;
};
export type Route = 'EMAIL_PACK' | 'EGP' | 'TENDER' | 'EOI' | 'RFQ' | 'DIRECT' | 'NOTICE';
export type Opportunity = {
  id: string; title: string; buyer: string | null; noticeUrl: string; where: string | null;
  forWho: string; requirements: string[]; respondBy: string; respondByLabel: string; nextStep: string; route: Route; checkedAt: string | null; equipment?: EquipmentRequirement[];
  /** Official portal tenders: the reference, the scope and the terms as the notice states them, and what it leaves unknown. */
  reference?: string; scope?: string; submission?: string; terms?: string[]; unknown?: string[];
};

/** Lead states reached only after full verification. REVIEW (discovery, PDF-only, unread notices), FOUND, REJECTED and CLOSED never are. */
export const LISTED_STATUSES = ['VERIFIED', 'LISTED', 'OFFERING', 'NO_FIT', 'INTRODUCED'] as const;
/** Checks that must each have passed: read on the buyer's site, live with time to act, and the submission route named there. */
const REQUIRED_PASSES = ['published_by_buyer', 'live_with_time', 'channel_named'];
/** Checks that mark a lead as discovery or PDF-only: amendments and the submission route were left for a person. */
const UNCONFIRMED = new Set(['discovery_only', 'pdf_reviewed', 'confirm_open_status']);
/** Longest a listing may be cached, in seconds. It never outlives the soonest deadline on the list. */
export const MAX_CACHE_SECONDS = 60;

const WORK: Record<WorkKind, string> = {
  SMALL_COMMERCIAL: 'small commercial solar installs', RESIDENTIAL: 'home solar installs', MAINTENANCE_RETROFIT: 'solar maintenance and retrofits',
  LARGE_MULTI_SITE: 'larger or multi-site solar jobs', SOLAR_PUMPING: 'solar pumping',
};
const REQUIREMENTS = new Set<string>(['ERB_LICENCE', 'EIZ_FIRM', 'EIZ_PRACTISING', 'PACRA', 'ZRA_TAX_CLEARANCE', 'NAPSA_COMPLIANCE', 'WCF_COMPLIANCE',
  'NCC_GRADE', 'SITE_VISIT', 'MIN_TURNOVER', 'CITIZEN_PREFERENCE', 'SIMILAR_EXPERIENCE', 'REFERENCES', 'DOCUMENT_FEE']);

const checksOf = (lead: Pick<OpportunityLead, 'checks'>) => (Array.isArray(lead.checks) ? lead.checks : [])
  .map(c => ({ code: String(c?.code ?? ''), result: String(c?.result ?? ''), evidence: String(c?.evidence ?? '') }));

function httpsUrl(value: string | null): string | null {
  try { const u = new URL(String(value)); return u.protocol === 'https:' ? u.href : null; } catch { return null; }
}

/**
 * Whether a lead may be listed as an open opportunity: fully verified at the buyer's own notice, its
 * deadline still ahead, every check passed. A PDF-only or discovery lead, one Ellie couldn't read, one
 * whose route isn't on the buyer's domain, or one with a fee or a personal payment in it stays off the page.
 */
export function isOpenOpportunity(lead: OpportunityLead, now: Date): boolean {
  if (!(LISTED_STATUSES as readonly string[]).includes(lead.status)) return false;
  if (!lead.verified_at || !Number.isFinite(Date.parse(lead.verified_at))) return false;
  if (!httpsUrl(lead.buyer_notice_url)) return false;
  const closes = Date.parse(String(lead.first_deadline));
  if (!Number.isFinite(closes) || closes <= now.getTime()) return false;
  const checks = checksOf(lead);
  if (!checks.length || checks.some(c => c.result !== 'PASS' || UNCONFIRMED.has(c.code))) return false;
  return REQUIRED_PASSES.every(code => checks.some(c => c.code === code));
}

/** Seconds a list may be cached: at most MAX_CACHE_SECONDS, and never past its soonest deadline. 0 means don't cache. */
export function cacheSecondsFor(list: Pick<Opportunity, 'respondBy'>[], now: Date): number {
  const soonest = Math.min(...list.map(o => Date.parse(o.respondBy)).filter(Number.isFinite));
  if (!Number.isFinite(soonest)) return MAX_CACHE_SECONDS;
  return Math.max(0, Math.min(MAX_CACHE_SECONDS, Math.floor((soonest - now.getTime()) / 1000)));
}

/** How the notice says to respond, from Ellie's checks. */
export function routeOf(lead: Pick<OpportunityLead, 'checks'>): Route {
  const checks = checksOf(lead);
  if (checks.some(c => c.code === 'invites_pack_request' && c.result === 'PASS')) return 'EMAIL_PACK';
  if (checks.some(c => c.code === 'tender_reference' && c.result === 'PASS') && checks.some(c => c.code === 'channel_named' && /EGP|e-GP/i.test(c.evidence))) return 'EGP';
  const discovery = checks.find(c => c.code === 'discovery_only')?.evidence ?? '';
  if (/^Formal tender/i.test(discovery)) return 'TENDER';
  if (/^Expression of interest/i.test(discovery)) return 'EOI';
  if (/^Request for quotation/i.test(discovery)) return 'RFQ';
  if (/^Direct request/i.test(discovery)) return 'DIRECT';
  return 'NOTICE';
}

const NEXT_STEP: Record<Route, (by: string) => string> = {
  EMAIL_PACK: by => `Ask the buyer for the bid documents by email before ${by}, as the notice says.`,
  EGP: by => `Register as a supplier on ZPPA e-GP, get the bid documents there and submit online before ${by}.`,
  TENDER: by => `Bid through the official process in the notice before ${by}.`,
  EOI: by => `Send an expression of interest by the route in the notice before ${by}.`,
  RFQ: by => `Send a quotation by the route in the notice before ${by}.`,
  DIRECT: by => `Check the buyer still needs this, then reply as the notice says before ${by}.`,
  NOTICE: by => `Follow the steps in the buyer’s notice before ${by}.`,
};

/** Who the job suits, in the installer's words: the kind of work, its size and where it is. */
export function forWho(lead: Pick<OpportunityLead, 'work_kind' | 'approx_kva'>): string {
  const work = WORK[lead.work_kind as WorkKind] ?? 'solar work';
  const kva = Number(lead.approx_kva);
  return `Installers who take on ${work}${Number.isFinite(kva) && kva > 0 ? `, around ${kva} kVA` : ''}.`;
}

export function placeOf(lead: Pick<OpportunityLead, 'districts' | 'province'>): string | null {
  const districts = (lead.districts ?? []).filter(Boolean).slice(0, 4);
  const province = lead.province ? `${lead.province} Province` : null;
  return [districts.join(', '), province].filter(Boolean).join(', ') || null;
}

/** The public shape of one open opportunity. Never the buyer's email address or Ellie's internal notes. */
export function toOpportunity(lead: OpportunityLead,now=new Date()): Opportunity {
  const route = routeOf(lead);
  const respondBy = new Date(String(lead.first_deadline)).toISOString();
  const label = lusakaLabel(respondBy);
  const source=(lead.checks??[]).find(c=>c.code==='published_by_buyer'&&c.result==='PASS');
  const observed=Date.parse(lead.verified_at??'');
  const fresh=Number.isFinite(observed)&&observed<=now.getTime()&&now.getTime()-observed<=24*3600000;
  const equipment=fresh?publicEquipmentRows(source?.equipment?.rows,lead.buyer_notice_url??''):[];
  return {
    ...(equipment.length?{equipment}:{}),id: lead.id,
    title: (lead.title ?? '').trim() || `Solar work for ${lead.buyer_name ?? 'a Zambian buyer'}`,
    buyer: lead.buyer_name,
    noticeUrl: httpsUrl(lead.buyer_notice_url) as string,
    where: placeOf(lead),
    forWho: forWho(lead),
    requirements: (lead.requirements ?? []).filter(r => REQUIREMENTS.has(r)).map(r => requirementLabel(r as Requirement)),
    respondBy, respondByLabel: label, nextStep: NEXT_STEP[route](label), route,
    checkedAt: lead.verified_at ?? lead.updated_at,
    ...(route === 'EGP' ? {
      ...(lead.tender_reference ? { reference: lead.tender_reference } : {}),
      ...(lead.scope ? { scope: lead.scope } : {}),
      ...(lead.submission_route ? { submission: lead.submission_route } : {}),
      terms: portalTerms(lead.checks ?? []).stated, unknown: portalTerms(lead.checks ?? []).unknown,
    } : {}),
  };
}

const COLUMNS = 'id,title,buyer_name,buyer_notice_url,province,districts,work_kind,approx_kva,requirements,first_deadline,checks,status,verified_at,updated_at,tender_reference,submission_route,scope';

/** Open opportunities, soonest deadline first. */
export async function openOpportunities(db: SupabaseClient, now = new Date(), limit = 30): Promise<Opportunity[]> {
  const { data, error } = await db.from('market_demand_leads').select(COLUMNS)
    .in('status', [...LISTED_STATUSES]).gt('first_deadline', now.toISOString()).not('buyer_notice_url', 'is', null)
    .order('first_deadline', { ascending: true }).limit(100);
  if (error) throw new Error('MARKET_UNAVAILABLE');
  return ((data ?? []) as unknown as OpportunityLead[]).filter(l => isOpenOpportunity(l, now)).slice(0, limit).map(l=>toOpportunity(l,now));
}


/** One public verified opportunity, rechecked at the time a buyer starts sourcing. */
export async function openOpportunity(db: SupabaseClient,id:string,now = new Date()): Promise<Opportunity|null> {
  const {data,error} = await db.from('market_demand_leads').select(COLUMNS).eq('id',id).maybeSingle();
  if(error)throw new Error('MARKET_UNAVAILABLE');
  const lead=data as unknown as OpportunityLead|null;
  return lead&&isOpenOpportunity(lead,now)?toOpportunity(lead,now):null;
}
