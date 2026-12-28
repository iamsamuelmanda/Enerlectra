import type { SupabaseClient } from '@supabase/supabase-js';
import { PARTY_ALIASES } from './marketDealChecks.js';

// Enerlectra Market companies (migration 261): turning the parties Ellie wrote on deal cards into companies.
// The rule is to link only what is certainly the same company, and leave every new name to a person.
// "Absa Group" and "Absa Bank Zambia" stay apart, as do "Stanbic Bank" and "Stanbic Bank Zambia": a parent
// and a country company are different firms, and a page about the wrong one misleads readers.

const LEGAL_SUFFIX = /\s(ltd|limited|plc|inc|incorporated|llc|pty|sa|sas|gmbh|ag|nv|bv|srl|spa)$/;

/** A strict key for a company name: case, accents, punctuation and a trailing legal form are ignored.
 * Words such as Bank, Group or Energy are kept, because they often tell two firms apart. */
export function companyNameKey(name: string): string {
  let key = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\([^)]*\)/g, ' ').replace(/[’'`.]/g, '').replace(/[^a-z0-9&]+/g, ' ').replace(/\s+/g, ' ').trim();
  key = key.replace(/^the\s/, '');
  while (LEGAL_SUFFIX.test(key)) key = key.replace(LEGAL_SUFFIX, '').trim();
  return key.slice(0, 120);
}

/** Well-known institutions written in several ways (AfDB, African Development Bank Group...). */
const KNOWN_NAMES: Map<string, string> = (() => {
  const map = new Map<string, string>();
  for (const names of PARTY_ALIASES) {
    const canonical = companyNameKey(names[0]);
    for (const name of names) map.set(companyNameKey(name), canonical);
  }
  return map;
})();

/** The key a party links by, and whether it came through a known other name. */
export function partyCompanyKey(party: string): { key: string; viaKnownName: boolean } {
  const key = companyNameKey(party);
  const known = KNOWN_NAMES.get(key);
  return known && known !== key ? { key: known, viaKnownName: true } : { key: known ?? key, viaKnownName: false };
}

const GENERIC = /(^|\s)(smes|businesses|investors|lenders|banks|companies|firms|developers|partners|stakeholders|governments?|ministry|ministries|households|consumers|startups|utilities|operators)$/;
/** Parties that are a group of firms or a description, never one company. */
export function notOneCompany(party: string): string | null {
  const key = companyNameKey(party);
  if (key.length < 2) return 'Too short to be a name';
  if (GENERIC.test(key)) return 'Describes a group, not one company';
  return null;
}

export function companySlug(name: string): string {
  const slug = companyNameKey(name).replace(/&/g, ' and ').trim().replace(/\s+/g, '-').slice(0, 80).replace(/-+$/, '');
  return slug.length >= 2 ? slug : 'company';
}

export type KnownCompanyName = { key: string; companyId: string; slug: string; status: string };
export type PlannedLink = { dealId: string; key: string; party: string; matchedBy: 'SAME_NAME' | 'KNOWN_NAME'; companyId: string | null };
export type ProposedCompany = { key: string; name: string; slug: string; writtenAs: string[]; dealIds: string[] };
export type SkippedParty = { dealId: string; party: string; reason: string };

/** Works out, without writing anything, how each published deal's parties map to companies:
 * links to companies that already exist (by an exact key), new companies to propose, and names left out. */
export function planCompanyLinks(deals: Array<{ id: string; parties: string[] | null }>, known: KnownCompanyName[]) {
  const byKey = new Map(known.map(k => [k.key, k]));
  const takenSlugs = new Set(known.map(k => k.slug));
  const links: PlannedLink[] = [];
  const skipped: SkippedParty[] = [];
  const proposals = new Map<string, { forms: Map<string, number>; dealIds: Set<string> }>();
  for (const deal of deals) {
    const seen = new Set<string>();
    for (const raw of deal.parties ?? []) {
      const party = raw.trim();
      const reason = notOneCompany(party);
      if (reason) { skipped.push({ dealId: deal.id, party, reason }); continue; }
      const { key, viaKnownName } = partyCompanyKey(party);
      if (seen.has(key)) continue;
      seen.add(key);
      const existing = byKey.get(key);
      if (existing?.status === 'NOT_A_COMPANY') { skipped.push({ dealId: deal.id, party, reason: 'Marked as not a company' }); continue; }
      links.push({ dealId: deal.id, key, party, matchedBy: viaKnownName ? 'KNOWN_NAME' : 'SAME_NAME', companyId: existing?.companyId ?? null });
      if (existing) continue;
      const proposal = proposals.get(key) ?? { forms: new Map(), dealIds: new Set() };
      proposal.forms.set(party, (proposal.forms.get(party) ?? 0) + 1);
      proposal.dealIds.add(deal.id);
      proposals.set(key, proposal);
    }
  }
  const proposed: ProposedCompany[] = [];
  for (const [key, { forms, dealIds }] of Array.from(proposals).sort(([a], [b]) => a.localeCompare(b))) {
    // The name as the deals most often write it; between equals, the shorter one.
    const name = Array.from(forms).sort(([a, n], [b, m]) => m - n || a.length - b.length || a.localeCompare(b))[0][0];
    let slug = companySlug(name), n = 2;
    while (takenSlugs.has(slug)) slug = companySlug(name) + '-' + n++;
    takenSlugs.add(slug);
    proposed.push({ key, name, slug, writtenAs: Array.from(forms.keys()), dealIds: Array.from(dealIds) });
  }
  return { links, proposed, skipped };
}

/** A profile is offered to search engines once it has two deals or the company has claimed it,
 * so one-line pages don't read as thin. Until then it is reachable and followed, not indexed. */
export const profileIndexable = (company: { deals: unknown[]; claimed: boolean }) => company.claimed || company.deals.length >= 2;

/**
 * Links one newly published deal to its companies, as part of publishing (live audit 28 Dec 2026: linking had
 * only ever run by hand, so no deal published after 17 Dec linked to a company).
 * A party links on its own only by an exact name key that is already known. A new name becomes a PROPOSED
 * company, which stays private until a person publishes it. Group descriptions and names marked as not a
 * company are left out. Re-running is safe.
 */
export async function linkDealCompanies(db: SupabaseClient, dealId: string, parties: string[]) {
  const wanted = parties.map(p => p.trim()).filter(p => p && !notOneCompany(p));
  if (!wanted.length) return { linked: 0, proposed: 0 };
  const keys = Array.from(new Set(wanted.map(p => partyCompanyKey(p).key)));
  const { data: names, error } = await db.from('market_company_names').select('name_key,company_id,market_companies(slug,status)').in('name_key', keys);
  if (error) throw new Error('MARKET_COMPANIES_UNAVAILABLE');
  const known: KnownCompanyName[] = ((names ?? []) as unknown as Array<{ name_key: string; company_id: string; market_companies: { slug: string; status: string } | null }>)
    .filter(n => n.market_companies).map(n => ({ key: n.name_key, companyId: n.company_id, slug: n.market_companies!.slug, status: n.market_companies!.status }));
  const { links, proposed } = planCompanyLinks([{ id: dealId, parties: wanted }], known);
  const ids = new Map(known.map(k => [k.key, k.companyId]));
  for (const p of proposed) {
    let companyId: string | null = null;
    for (let n = 1; n <= 5 && !companyId; n++) {
      const slug = n === 1 ? p.slug : `${p.slug}-${n}`;
      const { data, error: insertError } = await db.from('market_companies').insert({ slug, name: p.name, status: 'PROPOSED' }).select('id').single();
      if (!insertError && data) companyId = (data as { id: string }).id;
    }
    if (!companyId) continue;
    const { error: nameError } = await db.from('market_company_names').insert({ name_key: p.key, company_id: companyId, written_as: p.name });
    if (nameError) {
      // Another run saved this name first: use its company and leave the spare proposal unused.
      const { data: existing } = await db.from('market_company_names').select('company_id').eq('name_key', p.key).maybeSingle();
      await db.from('market_companies').update({ status: 'HIDDEN' }).eq('id', companyId).eq('status', 'PROPOSED');
      companyId = (existing as { company_id?: string } | null)?.company_id ?? null;
    }
    if (companyId) ids.set(p.key, companyId);
  }
  const rows = links.filter(l => ids.get(l.key)).map(l => ({ deal_id: dealId, company_id: ids.get(l.key) as string, party_text: l.party.slice(0, 120), matched_by: l.matchedBy }));
  if (rows.length) {
    const { error: linkError } = await db.from('market_deal_companies').upsert(rows, { onConflict: 'deal_id,company_id', ignoreDuplicates: true });
    if (linkError) throw new Error('MARKET_COMPANIES_UNAVAILABLE');
  }
  return { linked: rows.length, proposed: proposed.length };
}
