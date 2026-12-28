// Enerlectra Market: what a source must show before a deal card is published (live audit, 28 Dec 2026).
//
// The audit found cards that mentioned Africa without the deal being in Africa (a US battery order
// headlined "enters African market", an oil investment in India by a group with Zambian mines),
// technologies the source never gave the deal (a gas plant tagged solar), an organisation named
// differently from its source ("African Finance Corporation"), and one project published twice.
// These checks are deterministic and run on the model's reading against the text that was read.
// A check that fails for certain skips the story; a check that can't be settled holds it for a person.

/** Well-known institutions written in several ways; the first name is the key. */
export const PARTY_ALIASES: string[][] = [
  ['afdb', 'african development bank', 'african development bank group', 'adb group'],
  ['ebrd', 'european bank for reconstruction and development'], ['eib', 'european investment bank'],
  ['ifc', 'international finance corporation'], ['afc', 'africa finance corporation'],
  ['dfc', 'u.s. international development finance corporation', 'us international development finance corporation', 'development finance corporation'],
  ['eaaif', 'emerging africa & asia infrastructure fund', 'emerging africa and asia infrastructure fund', 'emerging africa infrastructure fund'],
  ['deg', 'deutsche investitions- und entwicklungsgesellschaft'], ['zesco', 'zesco limited'], ['world bank', 'world bank group', 'ida', 'ibrd'],
];

export type Verdict = { outcome: 'PUBLISH' | 'HOLD' | 'SKIP'; reason: string | null };

export const AFRICAN_COUNTRIES = ['algeria','angola','benin','botswana','burkina faso','burundi','cabo verde','cape verde','cameroon','central african republic','chad','comoros',
  'democratic republic of the congo','democratic republic of congo','drc','republic of the congo','congo','djibouti','egypt','equatorial guinea','eritrea','eswatini','swaziland','ethiopia',
  'gabon','gambia','ghana','guinea','guinea-bissau','ivory coast',"côte d'ivoire","cote d'ivoire",'kenya','lesotho','liberia','libya','madagascar','malawi','mali','mauritania',
  'mauritius','morocco','mozambique','namibia','niger','nigeria','rwanda','sao tome and principe','senegal','seychelles','sierra leone','somalia','south africa','south sudan',
  'sudan','tanzania','togo','tunisia','uganda','zambia','zimbabwe'];
const AFRICAN = new Set(AFRICAN_COUNTRIES);
/** Places outside Africa that news about African energy often names. Seeing one beside no African place means the deal may be elsewhere. */
const ELSEWHERE = ['united states','u\\.s\\.','us-based','u\\.s\\.-based','american','america','canada','canadian','india','indian','china','chinese','united kingdom','britain','british',
  'germany','german','france','french','japan','japanese','australia','australian','brazil','brazilian','saudi arabia','saudi','qatar','oman','pakistan','indonesia','vietnam',
  'philippines','mexico','chile','spain','spanish','italy','italian','poland','turkey','türkiye','ukraine','russia','kazakhstan','uzbekistan','bangladesh','sri lanka','europe','asia'];

export const norm = (text: string) => text.normalize('NFKC').replace(/[’‘`]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑‒–—]/g, '-')
  .replace(/\s+/g, ' ').trim().toLowerCase();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (term: string) => new RegExp('(^|[^a-z0-9])' + term + '($|[^a-z0-9])', 'i');

/** Cities that stand for their country in deal news ("a data centre in Johannesburg", "a plant near Lusaka"). */
const AFRICAN_CITIES = ['lusaka','ndola','kitwe','kabwe','livingstone','chingola','solwezi','chipata','kasama','mongu','choma','mazabuka','johannesburg','cape town','durban',
  'pretoria','nairobi','mombasa','lagos','abuja','accra','kumasi','cairo','alexandria','addis ababa','dar es salaam','kampala','harare','bulawayo','lilongwe','blantyre',
  'maputo','windhoek','gaborone','kinshasa','lubumbashi','dakar','abidjan','casablanca','rabat','tunis','algiers','kigali','luanda','antananarivo','douala','yaounde'];
export function namesAfricanPlace(text: string): boolean {
  const t = norm(text);
  return AFRICAN_COUNTRIES.some(c => word(esc(c) + "(n|an|ian|ns|ans|ians|'s)?").test(t)) || AFRICAN_CITIES.some(c => word(esc(c)).test(t))
    || /\b(sub-saharan|east african community|sadc|ecowas|comesa)\b/.test(t);
}
export function namesPlaceElsewhere(text: string): boolean {
  const t = norm(text);
  return ELSEWHERE.some(p => word(p + "('s)?").test(t));
}
export const isAfricanCountry = (name: string) => AFRICAN.has(norm(name));

/** The deal language a quoted sentence must use, per type. Projects, policies and partnerships use any of these. */
const DEAL_VERBS = /\b(loans?|lends?|lent|debt|(co-?)?financ\w*|facilit(y|ies)|bonds?|credit|guarantees?|rais(e|es|ed|ing)|fund(s|ed|ing)?|invest\w*|equity|stakes?|acquir\w*|acquisitions?|buys?|bought|purchas\w*|sells?|sold|sale|mergers?|power purchase|ppas?|offtake|supply agreements?|agreements?|signs?|signed|tenders?|bids?|rfps?|rfqs?|expressions? of interest|grants?|awards?|awarded|approv\w*|commission\w*|construction|builds?|building|built|breaks? ground|financial close|licen[cs]es?|permits?|shortlist\w*|order|contracts?)\b/i;
/** An energy asset or operation, as opposed to a company that only has "energy" in its name or mines that use power. */
/** Assets that use power without being energy businesses: a data centre with a renewable PPA is still a data centre. */
const OTHER_ASSET = /\b(data cent(re|er)s?|hyperscale|copper mines?|mines?|mining|hotels?|real estate|telecoms?|towers?|fibre|cement|refiner(y|ies)|crude|petroleum|fuel distribution|oil (supply|trading|products))\b/i;
const GENERATION = /\b(solar|photovoltaic|pv|wind|hydro\w*|geothermal|batter(y|ies)|bess|mini-?grids?|off-?grid|power (plants?|stations?)|independent power|ipps?|transmission|substations?)\b/i;
/** A loan that funds a government's budget or a reform programme is not an energy deal, even when energy is one target. */
const BUDGET_SUPPORT = /\b((general |direct )?budget support|development policy (loans?|financing|operations?)|policy-based (loans?|operations?|financing))\b/i;
const ENERGY_OPERATION = /\b(solar|photovoltaic|pv|wind|hydro\w*|geothermal|batter(y|ies)|bess|energy storage|storage system|mini-?grids?|off-?grid|transmission|substations?|distribution network|electricity|power (plants?|stations?|projects?|generation|supply|purchase|sector|capacity|infrastructure|lines?|systems?|producers?|networks?)|gas-to-power|gas-fired|turbines?|megawatts?|gigawatts?|\d+(\.\d+)?\s?(mw|mwp|gw|gwh|mwh|kw|kwp)\b|clean cooking|electrification|grid|utility-scale|independent power|ipps?|renewable (energy|power)|renewables)\b/i;

export type TechTerm = 'solar' | 'mini-grid' | 'off-grid solar' | 'storage' | 'wind' | 'hydro' | 'geothermal' | 'grid' | 'clean cooking' | 'e-mobility' | 'hydrogen' | 'gas' | 'coal';
const TECH: Array<[TechTerm, RegExp, string[]]> = [
  ['solar', /\b(solar|photovoltaic|pv)\b/i, ['solar', 'solar pv', 'pv', 'photovoltaic']],
  ['mini-grid', /\bmini-?grids?\b/i, ['mini-grid', 'mini-grids', 'minigrid']],
  ['off-grid solar', /\boff-?grid\b/i, ['off-grid solar', 'off-grid', 'solar home systems']],
  ['storage', /\b(storage|batter(y|ies)|bess)\b/i, ['storage', 'battery storage', 'battery', 'batteries', 'energy storage', 'bess']],
  ['wind', /\bwind\b/i, ['wind']],
  ['hydro', /\bhydro\w*/i, ['hydro', 'hydropower', 'hydroelectric']],
  ['geothermal', /\bgeothermal\b/i, ['geothermal']],
  ['grid', /\b(grid|transmission|substations?|distribution network|power lines?)\b/i, ['grid', 'transmission', 'electricity network']],
  ['clean cooking', /\bclean cooking\b/i, ['clean cooking']],
  ['e-mobility', /\b(electric (vehicles?|motor|buses|motorcycles)|e-mobility|ev charg\w*|chargers?)\b/i, ['e-mobility', 'electric vehicles', 'ev']],
  ['hydrogen', /\bhydrogen\b/i, ['hydrogen', 'green hydrogen']],
  ['gas', /\b(gas|lng)\b/i, ['gas', 'natural gas', 'lng']],
  ['coal', /\bcoal\b/i, ['coal']],
];

/** Technologies the model gave that are in Market's list and that the deal's own words support. Others are dropped. */
export function groundedTechnologies(claimed: string[], dealText: string): TechTerm[] {
  const out = new Set<TechTerm>();
  for (const raw of claimed) {
    const name = norm(raw);
    const entry = TECH.find(([, , names]) => names.includes(name));
    if (entry && entry[1].test(dealText)) out.add(entry[0]);
  }
  return Array.from(out);
}

/** The sentence the model quoted as stating the deal, if it really is in the source. */
export function quotedInSource(quote: string, source: string): string | null {
  const q = norm(quote).replace(/^["']|["']$/g, '').replace(/\.$/, '');
  if (q.length < 30 || q.length > 600) return null;
  return norm(source).includes(q) ? q : null;
}

/** Organisation names in a summary that the source never uses ("African Finance Corporation" for "Africa Finance Corporation"). */
const ORG_TAIL = '(Bank|Banks|Corporation|Corp|Fund|Group|Company|Limited|Ltd|Agency|Authority|Board|Energy|Power|Holdings|Capital|Partners|Investments?|Development|Finance|Infrastructure|Utility|Commission|Ministry|Council|Institute|Trust)';
const ORG = new RegExp('\\b((?:[A-Z][A-Za-z&\'’.-]+\\s+){1,5}' + ORG_TAIL + ')\\b', 'g');
export function unsourcedOrganisations(text: string, source: string): string[] {
  const s = norm(source);
  const out: string[] = [];
  for (const m of text.matchAll(ORG)) {
    let name = m[1].replace(/^(The|A|An|This|That|Its|Their)\s+/, '');
    if (name.split(/\s+/).length < 2) continue;
    if (!s.includes(norm(name))) out.push(name);
  }
  return Array.from(new Set(out));
}

/** Capacities stated in a reading ("59 MWp", "470MW") that the source does not state. */
export function unsourcedCapacities(text: string, source: string): string[] {
  const caps = (t: string) => (norm(t).replace(/,/g, '').match(/\d+(\.\d+)?\s?(gwh|mwh|kwh|gwp|mwp|kwp|gw|mw|kw)\b/g) ?? []).map(c => c.replace(/\s/g, ''));
  const have = new Set(caps(source));
  return caps(text).filter(c => !have.has(c));
}

/** A party counts only when the source names it (its full name, a known short form, or without a legal suffix). */
export function partyInSource(party: string, source: string, otherNames: string[] = []): boolean {
  const s = norm(source);
  const base = norm(party).replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const bare = base.replace(/\s(ltd|limited|plc|inc|llc|pty|sa|corp|corporation|group)\.?$/i, '').trim();
  return [base, bare, ...otherNames.map(norm)].filter(n => n.length >= 2).some(n => word(esc(n)).test(s));
}

export type EvidenceInput = {
  dealType: string | null; evidence: string; locations: string[]; primarilyEnergy: unknown;
  summary: string; headline: string; source: string; sourceTitle: string;
};
/**
 * The transaction must concern an energy asset or operation in Africa, shown in one sentence of the source.
 * Uncertain cases are held for a person; clear non-African or non-energy deals are skipped.
 */
export function transactionEvidence(input: EvidenceInput): Verdict & { quote: string | null; africanLocations: string[] } {
  const quote = input.evidence ? quotedInSource(input.evidence, input.source) : null;
  const locations = input.locations.filter(Boolean);
  const african = locations.filter(isAfricanCountry);
  const continent = locations.some(l => /^(africa|sub-saharan africa|west africa|east africa|southern africa|north africa|central africa)$/i.test(l.trim()));
  if (locations.length && !african.length && !continent)
    return { outcome: 'SKIP', reason: 'The deal is outside Africa', quote, africanLocations: [] };
  if (!quote) return { outcome: 'HOLD', reason: 'No sentence in the source states the deal', quote: null, africanLocations: african };
  if (!DEAL_VERBS.test(quote)) return { outcome: 'HOLD', reason: 'The quoted sentence does not state a transaction', quote, africanLocations: african };
  if (!ENERGY_OPERATION.test(quote)) return { outcome: 'HOLD', reason: 'The quoted sentence does not concern an energy asset or operation', quote, africanLocations: african };
  if (OTHER_ASSET.test(quote) && !GENERATION.test(quote)) return { outcome: 'HOLD', reason: 'The deal is for an asset that is not an energy business', quote, africanLocations: african };
  if (input.primarilyEnergy === false || BUDGET_SUPPORT.test(input.source)) return { outcome: 'HOLD', reason: 'Energy is only part of this deal', quote, africanLocations: african };
  const quoteAfrican = namesAfricanPlace(quote) || african.some(c => word(esc(norm(c))).test(quote));
  if (!quoteAfrican) {
    if (namesPlaceElsewhere(quote)) return { outcome: 'HOLD', reason: 'The quoted sentence places the deal outside Africa', quote, africanLocations: african };
    // "Africa" alone is not a place for a deal; the sentence or its title must name the country.
    if (!(continent && /\bafrica(n)?\b/i.test(quote))) return { outcome: 'HOLD', reason: 'The quoted sentence does not say where in Africa', quote, africanLocations: african };
  }
  if (!african.length && !continent) return { outcome: 'HOLD', reason: 'Ellie did not say where the deal is', quote, africanLocations: [] };
  return { outcome: 'PUBLISH', reason: null, quote, africanLocations: african };
}

// --- Project identity: one project, many reports and milestones. ---
export type Milestone = 'TENDER_OPEN' | 'AWARDED' | 'APPROVED' | 'PPA_SIGNED' | 'FINANCIAL_CLOSE' | 'FUNDING' | 'ACQUIRED' | 'INVESTED' | 'CONSTRUCTION' | 'COMMISSIONED' | 'POLICY' | 'PARTNERSHIP' | 'OTHER';
/** The stage a report describes. Two reports of one project at the same stage are one deal; a new stage is news. */
export function milestoneOf(dealType: string | null, text: string): Milestone {
  const t = norm(text);
  if (dealType === 'TENDER') return 'TENDER_OPEN';
  if (/\b(commissioned|commissions|commissioning|inaugurat\w*|switched on|began commercial operation|entered commercial operation|comes online)\b/.test(t)) return 'COMMISSIONED';
  if (/\b(financial close|closes? (its )?financing|closed (its )?financing|reach(ed|es) financial close)\b/.test(t)) return 'FINANCIAL_CLOSE';
  if (/\b(break(s)? ground|broke ground|groundbreaking|begins? construction|began construction|starts? construction|construction (has )?(begun|started))\b/.test(t)) return 'CONSTRUCTION';
  if (/\b(awarded|preferred bidder|shortlist\w*|selected bidders?)\b/.test(t)) return 'AWARDED';
  if (dealType === 'PPA') return 'PPA_SIGNED';
  if (dealType === 'ACQUISITION') return 'ACQUIRED';
  if (dealType === 'INVESTMENT') return 'INVESTED';
  if (dealType === 'FINANCING' || dealType === 'GRANT') return /\b(approv\w*)\b/.test(t) ? 'APPROVED' : 'FUNDING';
  if (dealType === 'POLICY') return 'POLICY';
  if (dealType === 'PARTNERSHIP') return 'PARTNERSHIP';
  if (/\b(approv\w*|licen[cs]ed|permits?)\b/.test(t)) return 'APPROVED';
  return 'OTHER';
}

const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, i: 1, ii: 2, iii: 3, iv: 4, v: 5 };
const slug = (s: string) => norm(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/**
 * A stable key for the project a report is about: its country, its name as the source writes it, and its phase.
 * "Mailo 3" and "the third phase of Zambia's Mailo solar plant" are both zambia:mailo:3.
 * Null when the model gave no name, or a name the source doesn't use.
 */
export function projectKey(project: unknown, country: string | null, source: string): string | null {
  if (!project || typeof project !== 'object' || !country) return null;
  const p = project as { name?: unknown; phase?: unknown };
  let name = typeof p.name === 'string' ? p.name.trim() : '';
  let phase: number | null = null;
  const trailing = name.match(/^(.*?)\s+(\d{1,2}|i{1,3}|iv|v)$/i);
  if (trailing) { name = trailing[1]; phase = /^\d+$/.test(trailing[2]) ? Number(trailing[2]) : ORDINALS[trailing[2].toLowerCase()] ?? null; }
  name = name.replace(/\b(solar|pv|wind|hydro(power)?|power|plant|project|park|farm|station|phase|mini-?grids?|battery|storage|bess)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  if (name.length < 3 || !word(esc(norm(name))).test(norm(source))) return null;
  if (phase == null && p.phase != null) {
    const raw = String(p.phase).trim().toLowerCase().replace(/^phase\s+/, '');
    phase = /^\d{1,2}$/.test(raw) ? Number(raw) : ORDINALS[raw] ?? null;
  }
  return [slug(country), slug(name), phase ? String(phase) : null].filter(Boolean).join(':').slice(0, 120);
}
