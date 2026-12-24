import { PAPERS, lusakaLabel, type LeadRow, type Paper, type Requirement, type WorkKind } from './marketDemandLeads.js';

// Enerlectra Market demand finder, part 2: who fits a verified lead (migration 267).
//
// Ellie offers each lead to one installer at a time: the best fit first, the next qualified one if
// they decline or don't answer, and nobody when nobody fits. She never forces a match. Installers
// keep their certificates; papers they haven't declared are listed for them to confirm, not assumed.

export type InstallerRow = {
  id: string; business_name: string; contact_name: string | null; email: string; provinces: string[]; districts: string[];
  work_kinds: WorkKind[]; experience_summary: string; similar_jobs_count: number; max_job_kva: number | null;
  available_from: string; declared_papers: Paper[]; consent_at: string | null; status: string;
};

export type Ranked = { installer: InstallerRow; score: number; reason: string; toConfirm: Requirement[] };
export type Excluded = { installerId: string; businessName: string; why: string };
export type Ranking = { ranked: Ranked[]; excluded: Excluded[] };

const WORK_LABEL: Record<WorkKind, string> = {
  SMALL_COMMERCIAL: 'small commercial installs', RESIDENTIAL: 'home installs', MAINTENANCE_RETROFIT: 'maintenance and retrofits',
  LARGE_MULTI_SITE: 'larger and multi-site jobs', SOLAR_PUMPING: 'solar pumping',
};

/**
 * Ranks the installers who can take this lead. alreadyOffered holds installers who were offered it
 * before (declined or let it lapse); recentOffers counts each installer's offers in the last 30 days,
 * so one firm doesn't get every lead.
 */
export function rankInstallers(lead: LeadRow, installers: InstallerRow[], alreadyOffered: Set<string>, recentOffers: Map<string, number>): Ranking {
  const ranked: Ranked[] = []; const excluded: Excluded[] = [];
  const out = (i: InstallerRow, why: string) => excluded.push({ installerId: i.id, businessName: i.business_name, why });
  const leadDistricts = new Set(lead.districts.map(norm));
  const deadline = lead.first_deadline ? Date.parse(lead.first_deadline) : NaN;
  for (const i of installers) {
    if (i.status !== 'ACTIVE' || !i.consent_at) { out(i, 'not taking part right now'); continue; }
    if (alreadyOffered.has(i.id)) { out(i, 'already offered this lead'); continue; }
    if (!lead.work_kind || !i.work_kinds.includes(lead.work_kind)) { out(i, `doesn't do ${lead.work_kind ? WORK_LABEL[lead.work_kind] : 'this kind of work'}`); continue; }
    const districtHit = i.districts.find(d => leadDistricts.has(norm(d)));
    const provinceHit = lead.province ? i.provinces.find(p => norm(p) === norm(lead.province as string)) : undefined;
    if (!districtHit && !provinceHit) { out(i, `doesn't serve ${lead.districts[0] ?? lead.province ?? 'the site'}`); continue; }
    if (lead.approx_kva && i.max_job_kva && lead.approx_kva > i.max_job_kva) { out(i, `job is about ${lead.approx_kva} kVA, above their ${i.max_job_kva} kVA`); continue; }
    if (Number.isFinite(deadline) && Date.parse(`${i.available_from}T00:00:00+02:00`) > deadline) { out(i, `not free until ${i.available_from}`); continue; }

    const toConfirm = lead.requirements.filter(r => !(PAPERS as string[]).includes(r) || !i.declared_papers.includes(r as Paper));
    const recent = recentOffers.get(i.id) ?? 0;
    const score = (districtHit ? 3 : 1) + Math.min(i.similar_jobs_count, 5) - toConfirm.filter(r => (PAPERS as string[]).includes(r)).length * 0.5 - recent;
    const where = districtHit ? `serves ${districtHit}` : `serves ${provinceHit} Province`;
    const reason = `${i.business_name} ${where}, does ${WORK_LABEL[lead.work_kind]}, and lists ${i.similar_jobs_count} similar job${i.similar_jobs_count === 1 ? '' : 's'}.`;
    ranked.push({ installer: i, score, reason, toConfirm });
  }
  ranked.sort((a, b) => b.score - a.score || a.installer.business_name.localeCompare(b.installer.business_name));
  return { ranked, excluded };
}

/** When the installer must answer by: 24 hours, but never later than 12 hours before the buyer's first deadline. */
export function respondBy(lead: Pick<LeadRow, 'first_deadline'>, now: Date): Date | null {
  const latest = lead.first_deadline ? Date.parse(lead.first_deadline) - 12 * 3_600_000 : NaN;
  const byDefault = now.getTime() + 24 * 3_600_000;
  const at = Number.isFinite(latest) ? Math.min(byDefault, latest) : byDefault;
  return at - now.getTime() >= 2 * 3_600_000 ? new Date(at) : null; // under two hours to answer is not a fair offer
}

const REQUIREMENT_LABEL: Record<Requirement, string> = {
  ERB_LICENCE: 'ERB licence', EIZ_FIRM: 'EIZ firm registration', EIZ_PRACTISING: 'EIZ practising licence', PACRA: 'PACRA registration',
  ZRA_TAX_CLEARANCE: 'ZRA tax clearance', NAPSA_COMPLIANCE: 'NAPSA compliance certificate', WCF_COMPLIANCE: "Workers' Compensation certificate",
  NCC_GRADE: 'NCC grading', SITE_VISIT: 'a site visit', MIN_TURNOVER: 'a minimum turnover', CITIZEN_PREFERENCE: 'citizen preference (ask if it applies to you)',
  SIMILAR_EXPERIENCE: 'similar past contracts', REFERENCES: 'references', DOCUMENT_FEE: 'a fee for the documents',
};

export function requirementLabel(r: Requirement): string { return REQUIREMENT_LABEL[r] ?? r; }

export type OfferMessage = { to: string; subject: string; text: string; replyTo: string };

/** The offer email to one installer. It carries the exact request Ellie would send, which their YES approves. */
export function composeOffer(lead: LeadRow, ranked: Ranked, intro: { to: string; subject: string; text: string }, offerReplyTo: string, by: Date): OfferMessage {
  const i = ranked.installer;
  const where = lead.districts.length ? lead.districts.slice(0, 4).join(', ') : `${lead.province} Province`;
  const lines = [
    `Hello ${i.contact_name ?? i.business_name},`,
    '',
    `Ellie at Enerlectra Market here. I found a public solar request that looks like a fit for ${i.business_name}, and I'm offering it to you first.`,
    '',
    `- Buyer: ${lead.buyer_name ?? lead.buyer_domain}`,
    `- What: ${lead.title}`,
    `- Where: ${where}`,
    `- Deadline to request the RFQ document: ${lusakaLabel(lead.first_deadline as string)}`,
    `- The buyer's own notice: ${lead.buyer_notice_url}`,
    '',
    `Why you: ${ranked.reason}`,
  ];
  if (lead.requirements.length) {
    lines.push('', 'The notice mentions these. Keep your papers yourself; just check you can provide them if the buyer asks:');
    for (const r of lead.requirements) lines.push(`- ${requirementLabel(r)}${ranked.toConfirm.includes(r) && (PAPERS as string[]).includes(r) ? ' (you haven\'t told us you have this)' : ''}`);
  }
  lines.push(
    '',
    `If you reply YES, I'll send exactly the message below to ${intro.to}, with you copied, and pass every reply from the buyer straight to you. You stay the bidder; Enerlectra isn't bidding.`,
    '',
    '----- message -----',
    `Subject: ${intro.subject}`,
    '',
    intro.text,
    '----- end -----',
    '',
    `Reply YES to send it, or NO to pass. Only a reply from ${i.email} counts. If I don't hear from you by ${lusakaLabel(by.toISOString())}, I'll offer it to another installer.`,
    '',
    'Ellie, Enerlectra Market',
  );
  return { to: i.email, subject: `Solar job for ${i.business_name}: ${lead.title} (reply YES or NO)`.slice(0, 300), text: lines.join('\n'), replyTo: offerReplyTo };
}

/**
 * Reads an installer's answer to an offer. Only the first line of their own words counts, and only
 * a plain yes or no: anything else is UNCLEAR and waits for a person.
 */
export function installerAnswer(text: string | null): 'YES' | 'NO' | 'UNCLEAR' {
  if (!text) return 'UNCLEAR';
  const first = text.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith('>')) ?? '';
  if (/^(on .+ wrote:|-----\s*original message)/i.test(first)) return 'UNCLEAR';
  const words = first.toLowerCase().replace(/[^a-z\s']/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 6) return 'UNCLEAR';
  const yes = ['yes', 'y', 'yeah', 'yep'].includes(words[0]);
  const no = ['no', 'n', 'nope', 'pass'].includes(words[0]);
  const hedged = words.some(w => ['not', "don't", 'dont', 'but', 'maybe', 'if', 'later', 'wait'].includes(w));
  if (yes && !hedged) return 'YES';
  if (no && !words.slice(1).some(w => w === 'yes')) return 'NO';
  return 'UNCLEAR';
}

function norm(value: string): string {
  return value.toLowerCase().replace(/[^a-z]/g, '');
}
