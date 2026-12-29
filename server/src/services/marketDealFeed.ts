import { onWorkSignal } from './workSignal.js';
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createInferenceAdapter, type InferenceAdapter } from 'enerlectra-core/ai/inference-adapter.js';
import { inferenceEnvFor } from './ellieModelSetting.js';
import { originalSourceUrl, publicHttpUrl, readArticle, type ArticleText, type SourceOptions } from './marketSource.js';
import { groundedTechnologies, isAfricanCountry, milestoneOf, partyInSource, projectKey, transactionEvidence, unsourcedCapacities,
  unsourcedOrganisations, type Milestone } from './marketDealChecks.js';
import { linkDealCompanies } from './marketCompanies.js';

// Enerlectra Market's live deal feed on enerlectra.com/market (migration 251).
// 1. collect: read each enabled public news feed, keep new stories once.
// 2. submit: anyone submits a deal for review (a link to its public source + text).
//    It waits until the source page itself has been read and shows the deal.
// 3. review: Ellie reads the original announcement (never just a headline) and
//    writes a deal record, or skips it. Type, amount, deadline and countries are
//    kept only when the source states them. One card per deal. Nothing is hand-written.
// Published deals are read publicly through market_deal_feed().

export const DEFAULT_MARKET_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';
const FEED_BYTES = 1_500_000;
const DEAL_TYPES = ['FINANCING','INVESTMENT','ACQUISITION','PPA','TENDER','GRANT','PROJECT','POLICY','PARTNERSHIP','PRICE'] as const;
export type DealType = typeof DEAL_TYPES[number];
export type FeedStory = { url: string; title: string; excerpt: string; publisher: string | null; publishedAt: string | null };
type Fetch = typeof fetch;
type Source = { id: string; feed_url: string; etag: string | null; last_modified: string | null };

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function plainText(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code: string) => {
      if (code[0] === '#') {
        const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
      }
      return entities[code.toLowerCase()] ?? match;
    })
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function tag(block: string, name: string): string | null {
  const match = block.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i'));
  return match ? match[1] : null;
}
function safeUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(plainText(value));
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && url.href.length <= 2000 ? url.href : null;
  } catch { return null; }
}
function isoDate(value: string | null): string | null {
  if (!value) return null;
  const time = Date.parse(plainText(value));
  return Number.isFinite(time) && time < Date.now() + 864e5 ? new Date(time).toISOString() : null;
}

/** RSS 2.0 and Atom, the subset news feeds use. Never executes or follows anything. */
export function parseFeed(xml: string): FeedStory[] {
  const stories: FeedStory[] = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
  for (const block of blocks.slice(0, 100)) {
    const atomLink = block.match(/<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i)?.[1]
      ?? block.match(/<link\b[^>]*href=["']([^"']+)["']/i)?.[1];
    const url = safeUrl(tag(block, 'link') || atomLink || tag(block, 'guid'));
    let title = plainText(tag(block, 'title') ?? '');
    const publisher = plainText(tag(block, 'source') ?? '') || null;
    if (publisher && title.endsWith(' - ' + publisher)) title = title.slice(0, -(publisher.length + 3)).trim();
    if (!url || !title) continue;
    const excerpt = plainText(tag(block, 'description') ?? tag(block, 'summary') ?? tag(block, 'content') ?? '').slice(0, 2000);
    stories.push({
      url, title: title.slice(0, 500),
      excerpt: excerpt === title || (publisher && excerpt === title + ' ' + publisher) ? '' : excerpt,
      publisher: publisher?.slice(0, 200) ?? null,
      publishedAt: isoDate(tag(block, 'pubDate') ?? tag(block, 'published') ?? tag(block, 'updated') ?? tag(block, 'dc:date')),
    });
  }
  return stories;
}

export const normalizedTitle = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Cheap first screen: only stories that read like energy deals reach the model. */
export function looksLikeDeal(story: Pick<FeedStory, 'title' | 'excerpt'>): boolean {
  const text = (story.title + ' ' + story.excerpt).toLowerCase();
  const energy = /\b(solar|pv|photovoltaic|mini-?grids?|off-?grid|renewable|energy|power|electricity|hydro|wind|geothermal|battery|batteries|storage|inverter|grid|utility|megawatts?|mw|gwh?|kwh?|zesco|ipp|clean cooking)\b/.test(text);
  const deal = /\b(financ\w*|fund\w*|invest\w*|raises?d?|loans?|debt|equity|grants?|acquir\w*|acquisition|merger|buys?|stake|ppa|power purchase|offtake|tender\w*|bids?|auction|rfp|awarded?|contracts?|signs?|signed|agreement|deal|financial close|commission\w*|launch\w*|breaks? ground|tariffs?|price\w*|bonds?|guarantee|facility|\$|usd|us\$|€|eur|zmw|kwacha|million|billion|bn)\b|\$\s?\d/.test(text);
  return energy && deal;
}

export async function collectMarketSources(db: SupabaseClient, options: { fetcher?: Fetch; now?: () => Date } = {}) {
  const fetcher = options.fetcher ?? fetch;
  const { data: sources, error } = await db.from('market_sources').select('id,feed_url,etag,last_modified').eq('enabled', true).eq('kind', 'FEED');
  if (error) throw new Error('MARKET_SOURCES_UNAVAILABLE');
  const results: Array<{ source: string; status: string; added: number }> = [];
  for (const source of (sources ?? []) as Source[]) {
    let status = 'OK', added = 0;
    const headers: Record<string, string> = { Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8', 'User-Agent': 'EnerlectraMarket/1.0 (+https://enerlectra.com/market/)' };
    if (source.etag) headers['If-None-Match'] = source.etag;
    if (source.last_modified) headers['If-Modified-Since'] = source.last_modified;
    let etag = source.etag, modified = source.last_modified;
    try {
      const response = await fetcher(source.feed_url, { headers, redirect: 'follow', signal: AbortSignal.timeout(12_000) });
      if (response.status === 304) status = 'NOT_MODIFIED';
      else if (!response.ok) status = 'HTTP_' + response.status;
      else {
        const body = (await response.text()).slice(0, FEED_BYTES);
        etag = response.headers.get('etag')?.slice(0, 200) ?? null;
        modified = response.headers.get('last-modified')?.slice(0, 100) ?? null;
        const stories = parseFeed(body);
        if (!stories.length) status = 'EMPTY';
        const rows = stories.map(story => ({
          source_id: source.id, url: story.url, url_hash: sha(story.url), title_hash: sha(normalizedTitle(story.title)),
          source_title: story.title, source_excerpt: story.excerpt || null, publisher: story.publisher, published_at: story.publishedAt,
          status: looksLikeDeal(story) ? 'NEW' : 'SKIPPED', skip_reason: looksLikeDeal(story) ? null : 'Not a deal headline',
        }));
        if (rows.length) {
          // The same story syndicated under several links is kept once.
          const { data: seen } = await db.from('market_items').select('title_hash').in('title_hash', rows.map(r => r.title_hash));
          const known = new Set((seen ?? []).map(r => r.title_hash as string));
          const fresh = rows.filter((row, i) => !known.has(row.title_hash) && rows.findIndex(r => r.title_hash === row.title_hash) === i);
          if (fresh.length) {
            const { data: inserted, error: insertError } = await db.from('market_items')
              .upsert(fresh, { onConflict: 'url_hash', ignoreDuplicates: true }).select('id');
            if (insertError) status = 'STORE_FAILED';
            else added = inserted?.length ?? 0;
          }
        }
      }
    } catch { status = 'UNREACHABLE'; }
    await db.from('market_sources').update({ last_fetched_at: (options.now?.() ?? new Date()).toISOString(), last_status: status,
      last_new_items: added, etag, last_modified: modified }).eq('id', source.id);
    results.push({ source: source.id, status, added });
  }
  await db.rpc('market_prune');
  return results;
}

/** A link someone submits as the source of a deal: a public https page (an official announcement,
 * a tender notice, a company's own post). LinkedIn post links are normalised to their canonical form. */
export function submittedSourceUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 600) return null;
  const linkedIn = linkedInPostUrl(value);
  if (linkedIn) return linkedIn;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return null;
    if (/(^|\.)linkedin\.com$/i.test(url.hostname) || url.hostname === 'news.google.com' || !url.hostname.includes('.')) return null;
    url.hash = '';
    return url.href.length <= 2000 ? url.href : null;
  } catch { return null; }
}

const LINKEDIN_POST = /^https:\/\/(?:[a-z]{2,3}\.)?(?:www\.)?linkedin\.com\/(?:posts\/[A-Za-z0-9_%.-]{3,300}|feed\/update\/urn:li:(?:activity|share|ugcPost):\d{8,25})\/?$/;
/** A LinkedIn post link, normalised to the canonical public URL; null if it is not a post. */
export function linkedInPostUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 600) return null;
  try {
    const url = new URL(value.trim());
    if (url.username || url.password) return null;
    const clean = 'https://www.linkedin.com' + url.pathname.replace(/\/+$/, '');
    return url.hostname.endsWith('linkedin.com') && LINKEDIN_POST.test(clean) ? clean : null;
  } catch { return null; }
}

/** Someone submits a deal for review. Nothing goes live from what they paste: the submission waits
 * until the source page itself has been read and shows the same deal (see verifySubmissions). */
export async function submitDealForReview(db: SupabaseClient, input: { url: unknown; text: unknown; sharedBy: unknown }) {
  const url = submittedSourceUrl(input.url);
  const text = typeof input.text === 'string' ? plainText(input.text).slice(0, 2000) : '';
  const sharedBy = typeof input.sharedBy === 'string' ? plainText(input.sharedBy).slice(0, 120) : '';
  if (!url) throw new Error('MARKET_POST_LINK_INVALID');
  if (text.length < 40) throw new Error('MARKET_POST_TEXT_TOO_SHORT');
  if (sharedBy.length < 2) throw new Error('MARKET_POST_COMPANY_REQUIRED');
  const title = (text.split(/(?<=[.!?])\s/)[0] || text).slice(0, 300);
  const { data, error } = await db.from('market_items').upsert({
    source_id: 'submitted', url, url_hash: sha(url), title_hash: sha(normalizedTitle(text)), source_title: title,
    source_excerpt: text, publisher: null, shared_by: sharedBy, published_at: null, status: 'SUBMITTED',
  }, { onConflict: 'url_hash', ignoreDuplicates: true }).select('id');
  if (error) throw new Error('MARKET_UNAVAILABLE');
  return { received: true, duplicate: !data?.length };
}

const distinctive = (text: string) => new Set((text.toLowerCase().match(/[a-z][a-z0-9-]{4,}/g) ?? []).filter(w => !STOP.has(w)));
/** True when the page states what the submitter pasted: most of its distinctive words, and every figure. */
export function pageMatchesClaim(claim: string, page: string): boolean {
  const pageText = page.toLowerCase();
  const claimWords = Array.from(distinctive(claim.slice(0, 600)));
  if (claimWords.length < 4) return false;
  const found = claimWords.filter(w => pageText.includes(w)).length / claimWords.length;
  const figures = claim.match(/\d[\d,.]*\d|\d/g) ?? [];
  const compactPage = pageText.replace(/,/g, '');
  return found >= 0.6 && figures.every(f => compactPage.includes(f.replace(/,/g, '')));
}

/** Reads each submitted source. A readable page that shows the deal goes to Ellie with the page as her
 * only source; anything else is held for a person. The submitter's text never reaches the feed. */
export async function verifySubmissions(db: SupabaseClient, options: {
  source?: SourceOptions; batch?: number; readPage?: (url: string) => Promise<ArticleText | null>;
} = {}) {
  const readPage = options.readPage ?? ((url: string) => readArticle(url, options.source));
  const { data: items, error } = await db.from('market_items').select('id,url,source_excerpt,shared_by,attempts')
    .eq('status', 'SUBMITTED').limit(options.batch ?? 5);
  if (error) throw new Error('MARKET_ITEMS_UNAVAILABLE');
  let accepted = 0, held = 0;
  for (const item of items ?? []) {
    const page = await readPage(item.url as string);
    const matches = page && pageMatchesClaim((item.source_excerpt as string) ?? '', [page.title, page.description, page.text].join(' '));
    if (page && matches) {
      accepted++;
      await db.from('market_items').update({ status: 'NEW', original_url: page.url, source_title: (page.title || item.source_excerpt as string).slice(0, 500),
        source_excerpt: page.description.slice(0, 2000) || null, source_text: page.text, publisher: new URL(page.url).hostname.replace(/^www\./, '') })
        .eq('id', item.id).eq('status', 'SUBMITTED');
    } else {
      held++;
      await db.from('market_items').update({ status: 'HELD', skip_reason: page ? 'The source page does not show this deal' : 'The source page could not be read' })
        .eq('id', item.id).eq('status', 'SUBMITTED');
    }
  }
  return { accepted, held };
}

const SYSTEM = `You are Ellie, the market editor for Enerlectra Market, a public feed for solar installers, mini-grid operators and pay-as-you-go energy businesses in Zambia and Africa.
You are given one original announcement or news article. Decide whether it reports a concrete energy deal or market event in Africa, and if so describe it using only what the article states.
Reply with JSON only, no prose:
{"publish":true|false,"skipReason":string|null,"dealType":"FINANCING"|"INVESTMENT"|"ACQUISITION"|"PPA"|"TENDER"|"GRANT"|"PROJECT"|"POLICY"|"PARTNERSHIP"|"PRICE"|null,
"headline":string,"summary":string,"whyItMatters":string|null,"amountText":string|null,"amountUsd":number|null,"tenderDeadline":string|null,
"evidence":string,"locations":[string],"primarilyEnergy":true|false,"project":{"name":string,"phase":string|null}|null,
"countries":[string],"technologies":[string],"parties":[string],"relevance":0-100}
Rules:
- Use only facts the article states. If the article does not establish the deal type, stage or amount, do not guess: leave it null, or set publish false.
- dealType: FINANCING for a loan, debt, credit line, bond, guarantee or financing facility, including a development bank approving financing. GRANT only when the article itself calls the money a grant. INVESTMENT for equity or an investment commitment. ACQUISITION for a purchase of a company, stake or asset. PPA for a power purchase, supply or offtake agreement. TENDER only for an open call for bids, proposals or expressions of interest whose submission deadline the article states; put that deadline in tenderDeadline exactly as written. A shortlist, award, preferred bidder, signing, financial close, construction start or commissioning is PROJECT, not TENDER. POLICY for a law, regulation, tariff or government programme. PARTNERSHIP for a framework, memorandum or partnership without a specific financed deal. PRICE for an equipment or energy price move.
- headline: under 110 characters, plain and specific, who did what.
- summary: one or two sentences. Name organisations as the article names them; never spell out an abbreviation the article does not spell out.
- whyItMatters: one plain sentence on what this changes for an African solar, PAYGo or mini-grid business, only when the article supports it. Use "could" where the effect is not certain. Never mention Enerlectra, never call anyone a competitor unless the article does. Null when the article gives nothing to go on.
- amountText exactly as written in the article, with its currency (for example "$25 million"), else null. Capacities like "59 MW" or terms like "20-year" are not amounts. amountUsd only for a US dollar figure.
- countries: full English names, only countries the article names. technologies from: solar, mini-grid, off-grid solar, storage, wind, hydro, geothermal, grid, clean cooking, e-mobility, hydrogen, gas, coal.
- relevance: how useful this is to an African distributed-energy business (Zambia highest).
- evidence: copy, word for word, the one sentence of the article that states the deal itself: who, what, and where the energy asset or operation is.
- locations: the countries where the energy asset or operation the deal pays for, buys or builds is located. Not where the companies are based, and not countries mentioned for other reasons.
- primarilyEnergy: false when energy is only one part of a wider deal (budget support, a mining or data-centre purchase, a company that also does energy).
- project: the named project and its phase exactly as the article writes them (for example {"name":"Mailo","phase":"3"}), or null when no project is named.
- parties: organisations named exactly as the article writes them.
- publish false for opinion, events, awards, general news, stock-market chatter, plans or requests that are not yet a deal, anything without a concrete deal, and deals outside Africa. A deal outside Africa stays outside Africa even when the article mentions Africa.`;

const ALIASES: Record<string, string[]> = { 'democratic republic of the congo': ['drc', 'congo'], 'united states': ['us', 'u.s.', 'usa', 'america'],
  'united kingdom': ['uk', 'u.k.', 'britain'], "côte d'ivoire": ['ivory coast', "cote d'ivoire", 'côte d’ivoire'], eswatini: ['swaziland'] };
/** True when the story itself names the country (or a common short form of it). */
function namedIn(source: string, country: string): boolean {
  const names = [country, ...(ALIASES[country.toLowerCase()] ?? [])];
  return names.some(name => new RegExp('(^|[^a-z])' + name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(n|an|ian|ns|ans|ians)?($|[^a-z])', 'i').test(source));
}

// --- What a source must say before Ellie may call a deal a given type. ---
// Money and contract types are claims readers act on, so the source must use their language.
// Projects, policies, partnerships and price moves are described by the summary itself.
const TYPE_EVIDENCE: Partial<Record<DealType, RegExp>> = {
  FINANCING: /\b(loans?|lends?|lent|lending|debt|(co-?)?financ\w*|facilit(y|ies)|bonds?|credit|guarantees?|notes|rais(e|es|ed|ing)|fund(s|ed|ing)?)\b/i,
  INVESTMENT: /\b(invest\w*|equity|stakes?|rais(e|es|ed|ing)|fund(s|ed|ing)?|series [a-e])\b/i,
  ACQUISITION: /\b(acquir\w*|acquisitions?|buys?|bought|purchas\w*|takeover|mergers?|stakes?)\b/i,
  PPA: /\b(power purchase|ppas?|offtake|off-take|supply agreements?|tolls?|tolling)\b/i,
  TENDER: /\b(tenders?|rfps?|rfqs?|requests? for (proposals?|qualifications?|quotations?)|calls? for (bids|proposals|applications)|invitations? to (bid|tender)|bids? (are|is) invited|invit\w* (sealed |competitive )?(bids|bidders|tenders|proposals)|expressions? of interest)\b/i,
  GRANT: /\b(grants?|non-repayable)\b/i,
};
const CURRENCY = /(\$|€|£|₦|₹|\b(usd|eur|gbp|zmw|zar|kes|ngn|kwacha|naira|rand|shillings?|sh|ksh|dollars?|euros?|pounds?|rs\.?|crore|lakh|cfa|fcfa|xof|xaf|egp|mad|ghs|cedis?)\b|\bk\s?\d)/i;
const MONTHS = /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/i;

/** The US dollar value an amount states, or null when it is not in US dollars or cannot be read. */
export function usdFromText(amount: string): number | null {
  const usd = /(^|[^a-z])(us\s?\$|usd|us dollars?)/i.test(amount) || (/\$/.test(amount) && !/[a-z]\$/i.test(amount)) || /\bdollars?\b/i.test(amount);
  if (!usd) return null;
  const match = amount.replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*(billion|bn|b|million|mn|mln|m|thousand|k)?\b/i);
  if (!match) return null;
  const unit = (match[2] ?? '').toLowerCase();
  const scale = unit.startsWith('b') ? 1e9 : unit.startsWith('m') ? 1e6 : unit === 'thousand' || unit === 'k' ? 1e3 : 1;
  const value = Number(match[1]) * scale;
  return Number.isFinite(value) && value > 0 && value < 1e13 ? Math.round(value * 100) / 100 : null;
}

/** Undo any abbreviation the model spelled out that the source never spells out, e.g.
 * "European Association of Development Finance Institutions (EAAIF)" becomes "EAAIF". */
export function keepSourceAbbreviations(text: string, source: string): string {
  const lower = source.toLowerCase();
  return text
    .replace(/((?:[A-Z][\w'’.&-]*)(?:\s+(?:of|for|and|the|de|du|des|la|&|[A-Z][\w'’.&-]*))+)\s*\(([A-Z][A-Za-z&]{1,9})\)/g,
      (match, full: string, short: string) => lower.includes(full.toLowerCase()) ? match : (full.match(/^(The|An?)\s/)?.[0] ?? '') + short)
    .replace(/\b([A-Z][A-Za-z&]{1,9})\s*\(([A-Z][^()]{5,100})\)/g,
      (match, short: string, full: string) => lower.includes(full.toLowerCase()) ? match : short);
}

const STOP = new Set(['africa','african','south','north','east','west','central','energy','power','solar','project','projects','million','billion','storage',
  'battery','batteries','financing','finance','funding','investment','renewable','electricity','plant','deal','deals','company','first','about','after','their',
  'which','would','could','there','these','those','where','while','being','under','across','through','with','from','into','over','year','years','says','said']);
for (const country of ['zambia','nigeria','egypt','kenya','ghana','malawi','zimbabwe','tanzania','mozambique','uganda','ethiopia','namibia','botswana','morocco']) STOP.add(country);

export type DealReading = {
  publish: boolean; skipReason: string | null; dealType: DealType | null; headline: string; summary: string; whyItMatters: string;
  amountText: string | null; amountUsd: number | null; tenderDeadline: string | null; countries: string[]; technologies: string[]; parties: string[]; relevance: number;
  /** PUBLISH, HOLD for a person (something could not be confirmed), or SKIP (certainly not a Market deal). */
  outcome: 'PUBLISH' | 'HOLD' | 'SKIP';
  evidence: string | null; projectKey: string | null; milestone: Milestone;
};
const list = (value: unknown, max: number) => Array.isArray(value)
  ? Array.from(new Set(value.filter((v): v is string => typeof v === 'string').map(v => plainText(v).slice(0, 60)).filter(Boolean))).slice(0, max) : [];
const text = (value: unknown, max: number) => typeof value === 'string' ? plainText(value).slice(0, max) : '';
const digits = (value: string) => value.replace(/[^0-9.]/g, '').replace(/^\.+|\.+$/g, '');
/** The figure appears in the source as a whole number, not as part of a longer one ("1" is not in "$12 million"). */
const statesFigure = (compactSource: string, figure: string) => Boolean(figure) &&
  new RegExp('(^|[^0-9.])' + figure.replace(/\./g, '\\.') + '($|[^0-9])').test(compactSource);

export type StorySource = Pick<FeedStory, 'title' | 'excerpt'> & { text?: string | null };
/** Validates the model's JSON against the source. Anything not grounded in the source is dropped or blocks publication. */
export function readDeal(raw: string, story: StorySource, options: { now?: Date } = {}): DealReading | null {
  const json = raw.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  let value: Record<string, unknown>;
  try { value = JSON.parse(json); } catch { return null; }
  const source = [story.title, story.excerpt, story.text ?? ''].join(' ');
  const compact = source.replace(/,/g, '');
  let dealType = typeof value.dealType === 'string' && (DEAL_TYPES as readonly string[]).includes(value.dealType.toUpperCase())
    ? value.dealType.toUpperCase() as DealType : null;
  let block: string | null = null;
  // The source must establish the type. A "grant" the source calls a loan is financing.
  if (dealType === 'GRANT' && !TYPE_EVIDENCE.GRANT!.test(source) && TYPE_EVIDENCE.FINANCING!.test(source)) dealType = 'FINANCING';
  if (dealType && TYPE_EVIDENCE[dealType] && !TYPE_EVIDENCE[dealType]!.test(source)) block = 'The source does not establish the deal type';
  // An amount must carry a currency and appear in the source; capacities and terms are not amounts.
  let amountText = text(value.amountText, 60) || null;
  if (amountText && !(CURRENCY.test(amountText) && statesFigure(compact, digits(amountText)))) amountText = null;
  const fromText = amountText ? usdFromText(amountText) : null;
  const claimed = typeof value.amountUsd === 'number' && Number.isFinite(value.amountUsd) ? value.amountUsd : null;
  const amountUsd = fromText != null && (claimed == null || Math.abs(claimed - fromText) / fromText > 0.02) ? fromText : (fromText != null ? Math.round(claimed! * 100) / 100 : null);
  // A tender is published only as an open call with a deadline the source states.
  let tenderDeadline = text(value.tenderDeadline, 80) || null;
  if (tenderDeadline && !(digits(tenderDeadline) && compact.toLowerCase().includes(tenderDeadline.replace(/,/g, '').toLowerCase()))) {
    const parts = tenderDeadline.match(/\d+/g) ?? [];
    const month = tenderDeadline.match(MONTHS)?.[0]?.slice(0, 3).toLowerCase();
    if (!(parts.length && parts.every(p => statesFigure(compact, p)) && (!month || compact.toLowerCase().includes(month)))) tenderDeadline = null;
  }
  if (dealType === 'TENDER') {
    const closes = tenderDeadline ? Date.parse(tenderDeadline.replace(/(\d)(st|nd|rd|th)\b/g, '$1')) : NaN;
    if (!tenderDeadline) block = 'Tender coverage without an open deadline';
    else if (Number.isFinite(closes) && closes < (options.now ?? new Date()).getTime() - 864e5) block = 'The tender has closed';
  } else tenderDeadline = null;
  const relevance = typeof value.relevance === 'number' && Number.isFinite(value.relevance) ? Math.max(0, Math.min(100, Math.round(value.relevance))) : 0;
  const headline = keepSourceAbbreviations(text(value.headline, 200) || plainText(story.title).slice(0, 200), source);
  const summary = keepSourceAbbreviations(text(value.summary, 600), source);
  // "Why it matters" must not speak for Enerlectra or invent a competitive effect.
  let whyItMatters = keepSourceAbbreviations(text(value.whyItMatters, 400), source);
  if (/enerlectra/i.test(whyItMatters) || (/competit/i.test(whyItMatters) && !/competit/i.test(source))) whyItMatters = '';
  // Countries are kept only when the story names them, like amounts.
  const named = list(value.countries, 6).filter(country => namedIn(source, country));
  // Where the deal is: the countries of the asset or operation, named in the story. Mentioning Africa is not enough.
  const locations = list(value.locations, 6).filter(place => /^(sub-saharan |west |east |southern |north |central )?africa$/i.test(place) || namedIn(source, place));
  const evidence = transactionEvidence({ dealType, evidence: text(value.evidence, 600), locations, primarilyEnergy: value.primarilyEnergy,
    summary, headline, source, sourceTitle: story.title });
  const countries = locations.length ? Array.from(new Set([...locations.filter(isAfricanCountry), ...named.filter(isAfricanCountry)])).slice(0, 6)
    .concat(locations.some(isAfricanCountry) || named.some(isAfricanCountry) ? [] : locations.filter(l => /africa/i.test(l)).slice(0, 1)) : named;
  // Organisations as the story names them; a name the story never uses is dropped.
  const parties = list(value.parties, 6).filter(party => partyInSource(party, source, PARTY_ALIASES.find(a => a.includes(party.toLowerCase())) ?? []));
  // Technologies from Market's list that the deal sentence, the story's title or its opening actually name.
  const dealText = [evidence.quote ?? '', story.title, source.slice(0, 600)].join(' ');
  const technologies = groundedTechnologies(list(value.technologies, 8), dealText);
  if (whyItMatters && /\b(solar|payg\w*|pay-as-you-go|mini-?grids?|off-grid)\b/i.test(whyItMatters)
      && !technologies.some(t => ['solar', 'mini-grid', 'off-grid solar', 'storage'].includes(t))) whyItMatters = '';
  // Material claims in the card must be the story's own: names of organisations and capacities.
  const strangeNames = unsourcedOrganisations(summary, source);
  const strangeCapacities = unsourcedCapacities(headline + ' ' + summary, source);
  const hold = strangeNames.length ? `Names an organisation the source does not: ${strangeNames[0]}`.slice(0, 200)
    : strangeCapacities.length ? `States a capacity the source does not: ${strangeCapacities[0]}` : null;
  const wanted = value.publish === true && Boolean(dealType) && !block && relevance >= 50 && Boolean(summary);
  let outcome: DealReading['outcome'] = !wanted ? 'SKIP' : evidence.outcome !== 'PUBLISH' ? evidence.outcome : hold ? 'HOLD' : 'PUBLISH';
  if (outcome === 'PUBLISH' && !countries.some(isAfricanCountry) && !countries.some(c => /africa/i.test(c))) outcome = 'HOLD';
  const skipReason = block ?? (outcome === 'PUBLISH' ? null : outcome === 'HOLD' ? (evidence.reason ?? hold ?? 'Ellie did not say where the deal is')
    : (wanted ? evidence.reason : text(value.skipReason, 200) || null));
  const country = countries.find(isAfricanCountry) ?? null;
  return {
    publish: outcome === 'PUBLISH', outcome,
    skipReason, dealType, headline, summary, whyItMatters,
    amountText, amountUsd, tenderDeadline, countries, technologies, parties, relevance,
    evidence: evidence.quote, projectKey: projectKey(value.project, country, source), milestone: milestoneOf(dealType, [evidence.quote ?? '', headline, summary].join(' ')),
  };
}

// --- One deal, many reports: recognise the same deal however outlets word it. ---
export { PARTY_ALIASES } from './marketDealChecks.js';
import { PARTY_ALIASES } from './marketDealChecks.js';
const partyKey = (party: string) => {
  const name = party.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[’']/g, "'").replace(/\b(group|limited|ltd|plc|inc|holdings|sa|bank|corporation|corp)\b\.?/g, ' ').replace(/\s+/g, ' ').trim();
  const alias = PARTY_ALIASES.find(names => names.some(n => n === party.toLowerCase().replace(/\([^)]*\)/g, '').trim() || n === name));
  return alias ? alias[0] : name;
};
const partyNames = (party: string) => {
  const key = partyKey(party);
  return Array.from(new Set([key, party.toLowerCase().replace(/\([^)]*\)/g, '').trim(), ...(PARTY_ALIASES.find(a => a[0] === key) ?? [])])).filter(n => n.length >= 3);
};
const mentions = (text: string, party: string) => partyNames(party).some(name => new RegExp('(^|[^a-z0-9])' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9])', 'i').test(text));
// "59 MWp" and "59 MW" are one capacity for telling reports apart.
const capacities = (text: string) => new Set((text.toLowerCase().replace(/,/g, '').match(/\d+(?:\.\d+)?\s?(?:gwh|mwh|kwh|gwp|mwp|kwp|gw|mw|kw)\b/g) ?? [])
  .map(c => c.replace(/\s/g, '').replace(/(g|m|k)wp$/, '$1w')));

export type DealSignature = { headline: string | null; parties: string[] | null; amountText?: string | null; amountUsd?: number | null; countries?: string[] | null;
  summary?: string | null; dealType?: string | null; projectKey?: string | null; milestone?: string | null };
type PublishedDeal = { headline: string | null; parties: string[] | null; amount_text: string | null; deal_type?: string | null; amount_usd?: number | string | null; countries?: string[] | null;
  summary?: string | null; project_key?: string | null; milestone?: string | null };
/** Two readings describe the same deal: a shared party with the same amount, capacity or largely the same headline;
 * the same US dollar amount in the same country; or almost the same headline. */
export function sameDeal(deal: DealSignature, other: PublishedDeal): boolean {
  const mine = deal.parties ?? [], theirs = other.parties ?? [];
  const headline = deal.headline ?? '', otherHeadline = other.headline ?? '';
  const a = distinctive(headline), b = distinctive(otherHeadline);
  const shared = Array.from(a).filter(w => b.has(w)).length;
  const overlap = shared / Math.max(1, Math.min(a.size, b.size));
  const keys = new Set(mine.map(partyKey).filter(k => k.length >= 3));
  const sameParty = theirs.some(p => keys.has(partyKey(p))) || mine.some(p => mentions(otherHeadline, p)) || theirs.some(p => mentions(headline, p));
  const myUsd = deal.amountUsd ?? (deal.amountText ? usdFromText(deal.amountText) : null);
  const theirUsd = other.amount_usd != null ? Number(other.amount_usd) : (other.amount_text ? usdFromText(other.amount_text) : null);
  const sameUsd = myUsd != null && theirUsd != null && myUsd >= 1e6 && Math.abs(myUsd - theirUsd) / Math.max(myUsd, theirUsd) <= 0.02;
  const sameAmount = sameUsd || Boolean(deal.amountText && other.amount_text && digits(deal.amountText) && digits(deal.amountText) === digits(other.amount_text));
  const myCountries = new Set((deal.countries ?? []).map(c => c.toLowerCase()));
  const sameCountry = (other.countries ?? []).some(c => myCountries.has(c.toLowerCase()));
  const capsA = capacities(headline), capsB = capacities(otherHeadline);
  const sameCapacity = Array.from(capsA).some(c => capsB.has(c));
  // One named project: the same stage is the same deal reported again; a new stage (financing closed, then commissioned) is news.
  if (deal.projectKey && other.project_key) {
    if (deal.projectKey === other.project_key) return !deal.milestone || !other.milestone || deal.milestone === other.milestone;
    return overlap >= 0.9;
  }
  // Without a party in common, one capacity in one country for the same kind of deal, sharing a distinctive name, is one deal
  // ("Financing closes for 59 MW third phase of Zambia's Mailo solar plant" and "Solarcentury Africa closes financing for Mailo 3, 59 MWp").
  const fullA = distinctive(headline + ' ' + (deal.summary ?? '')), fullB = distinctive(otherHeadline + ' ' + (other.summary ?? ''));
  const sharedName = Array.from(fullA).some(w => fullB.has(w) && !GENERIC_DEAL_WORDS.has(w));
  const capsFullA = capacities(headline + ' ' + (deal.summary ?? '')), capsFullB = capacities(otherHeadline + ' ' + (other.summary ?? ''));
  const sameStatedCapacity = Array.from(capsFullA).some(c => capsFullB.has(c));
  const sameType = Boolean(deal.dealType && other.deal_type && deal.dealType === other.deal_type);
  if (sameStatedCapacity && sameCountry && sameType && sharedName) return true;
  return (sameParty && (sameAmount || sameCapacity || (shared >= 2 && overlap >= 0.4))) || (sameUsd && sameCountry) || overlap >= 0.75;
}
const GENERIC_DEAL_WORDS = new Set(['closes','closed','close','phase','third','second','signs','signed','secures','secured','approves','approved','announces','agreement',
  'megawatt','megawatts','capacity','facility','commissions','commissioned','launches','tender','loan','plant','grid','national','government','country']);

// --- Reading one item: find the original, read it, ask Ellie, check her answer. ---
type ReviewItem = { id: string; url: string; source_id: string; source_title: string; source_excerpt: string | null; source_text?: string | null;
  original_url?: string | null; publisher: string | null; published_at: string | null; attempts: number };
export type ItemReview = { reading: DealReading | null; originalUrl: string | null; sourceText: string | null; failure: string | null };
export type ReadSource = (url: string) => Promise<{ url: string; title: string; text: string } | 'NOT_FOUND' | 'UNREADABLE'>;
/** Finds the original announcement behind a link (a news aggregator's link included) and reads it. */
export function sourceReader(options: SourceOptions = {}): ReadSource {
  return async (url) => {
    const original = await originalSourceUrl(url, options);
    if (!original) return 'NOT_FOUND';
    const article = await readArticle(original, options);
    if (!article) return 'UNREADABLE';
    return { url: article.url, title: article.title, text: [article.description, article.text].filter(Boolean).join('\n').slice(0, 8000) };
  };
}

/** Finds and reads the original announcement, then has Ellie read it. A failure says why nothing could be read. */
export async function reviewItem(item: ReviewItem, deps: { adapter: InferenceAdapter; model: string; readSource: ReadSource; now?: Date }): Promise<ItemReview> {
  let originalUrl = item.original_url ?? null, sourceText = item.source_text ?? null, title = item.source_title;
  if (!sourceText) {
    const read = await deps.readSource(item.url);
    if (read === 'NOT_FOUND') return { reading: null, originalUrl: null, sourceText: null, failure: 'The original announcement could not be found' };
    if (read === 'UNREADABLE') return { reading: null, originalUrl: null, sourceText: null, failure: 'The original announcement could not be read' };
    originalUrl = read.url;
    sourceText = read.text;
    if (read.title) title = read.title;
  }
  const story: StorySource = { title, excerpt: item.source_excerpt ?? '', text: sourceText };
  try {
    const result = await deps.adapter.complete({ model: deps.model, maxTokens: 500, temperature: 0.1, messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: JSON.stringify({ title, publisher: item.publisher, publishedAt: item.published_at, article: (sourceText ?? '').slice(0, 6000) }) },
    ] });
    const reading = readDeal(result.content, story, { now: deps.now });
    return { reading, originalUrl, sourceText, failure: reading ? null : 'Ellie could not read this story' };
  } catch {
    return { reading: null, originalUrl, sourceText, failure: 'Ellie could not read this story' };
  }
}

const RECENT_SELECT = 'id,headline,summary,parties,amount_text,amount_usd,countries,deal_type,project_key,milestone';
export async function reviewMarketItems(db: SupabaseClient, options: {
  adapter?: InferenceAdapter; model?: string; env?: NodeJS.ProcessEnv; batch?: number; now?: () => Date; readSource?: ReadSource;
} = {}) {
  const env = options.env ?? process.env;
  const model = options.model ?? (env.MARKET_DEAL_MODEL?.trim() || DEFAULT_MARKET_MODEL);
  let adapter = options.adapter;
  if (!adapter) {
    if (!(env.CF_ACCOUNT_ID?.trim() && env.CF_API_TOKEN?.trim())) return { reviewed: 0, published: 0, reason: 'NO_MODEL_CREDENTIALS' };
    adapter = createInferenceAdapter({ ...inferenceEnvFor('cloudflare', model, env), PLATFORM_ELLIE_INFERENCE_TIMEOUT_MS: '30000' }).adapter;
  }
  const now = options.now?.() ?? new Date();
  const readSource = options.readSource ?? sourceReader();
  const dailyLimit = Number(env.MARKET_DEAL_DAILY_LIMIT ?? 200);
  const { count } = await db.from('market_items').select('id', { count: 'exact', head: true })
    .gte('reviewed_at', new Date(now.getTime() - 864e5).toISOString());
  const room = Math.max(0, Math.min(options.batch ?? 8, (Number.isFinite(dailyLimit) ? dailyLimit : 200) - (count ?? 0)));
  if (!room) return { reviewed: 0, published: 0, reason: 'DAILY_LIMIT' };
  const { data: items, error } = await db.from('market_items')
    .select('id,url,source_id,source_title,source_excerpt,source_text,original_url,publisher,published_at,attempts')
    .eq('status', 'NEW').lt('attempts', 3).order('published_at', { ascending: false, nullsFirst: false }).limit(room);
  if (error) throw new Error('MARKET_ITEMS_UNAVAILABLE');
  let reviewed = 0, published = 0;
  for (const item of (items ?? []) as ReviewItem[]) {
    const { reading, originalUrl, sourceText, failure } = await reviewItem(item, { adapter, model, readSource, now });
    reviewed++;
    if (!reading) {
      const attempts = item.attempts + 1;
      await db.from('market_items').update({ attempts, reviewed_at: now.toISOString(), model, original_url: originalUrl, source_text: sourceText,
        ...(attempts >= 3 ? { status: failure?.startsWith('The original') ? 'SKIPPED' : 'FAILED', skip_reason: failure } : {}) }).eq('id', item.id).eq('status', 'NEW');
      continue;
    }
    let duplicateOf: string | null = null;
    if (reading.publish) {
      // The same deal is often reported by several outlets: publish it once, and keep the other report as evidence beside it.
      const { data: recent } = await db.from('market_items').select(RECENT_SELECT)
        .eq('status', 'PUBLISHED').gte('collected_at', new Date(now.getTime() - 45 * 864e5).toISOString()).limit(300);
      const twin = (recent ?? []).find(other => sameDeal(reading, other as PublishedDeal));
      if (twin) {
        reading.publish = false;
        reading.outcome = 'HOLD';
        reading.skipReason = 'Same deal already published';
        duplicateOf = (twin as { id?: string }).id ?? null;
      }
    }
    if (reading.publish) published++;
    const status = reading.outcome === 'PUBLISH' ? 'PUBLISHED' : reading.outcome === 'HOLD' ? 'HELD' : 'SKIPPED';
    const { error: saveError } = await db.from('market_items').update({
      status, attempts: item.attempts + 1, reviewed_at: now.toISOString(), model,
      original_url: originalUrl, source_text: sourceText, duplicate_of: duplicateOf,
      headline: reading.headline, summary: reading.summary || null, why_it_matters: reading.whyItMatters || null, deal_type: reading.dealType,
      amount_text: reading.amountText, amount_usd: reading.amountUsd, tender_deadline: reading.tenderDeadline, countries: reading.countries,
      technologies: reading.technologies, parties: reading.parties, relevance: reading.relevance,
      evidence_quote: reading.evidence, project_key: reading.projectKey, milestone: reading.milestone,
      skip_reason: reading.publish ? null : (reading.skipReason || 'Not a concrete deal').slice(0, 200),
    }).eq('id', item.id).eq('status', 'NEW');
    // Linking companies is part of publishing: exact names link at once, new names wait for a person.
    if (reading.publish && !saveError) await linkDealCompanies(db, item.id, reading.parties).catch(() => null);
  }
  return { reviewed, published, reason: null };
}

/**
 * Cards published before the original-link check still point at a Google News link. This finds the
 * publisher's own address behind each one, a few at a time, and records it so the card links there.
 * Only the link changes: the card's text was already checked. A link that can't be found is left as it is
 * and not tried again until the server restarts.
 */
export async function resolvePublishedLinks(db: SupabaseClient, options: {
  batch?: number; findOriginal?: (url: string) => Promise<string | null>; isPublic?: (url: string) => Promise<boolean>; skip?: Set<string>;
} = {}) {
  const findOriginal = options.findOriginal ?? (url => originalSourceUrl(url));
  const isPublic = options.isPublic ?? (async url => Boolean(await publicHttpUrl(url)));
  const skip = options.skip ?? unresolvedLinks;
  const { data, error } = await db.from('market_items').select('id,url')
    .eq('status', 'PUBLISHED').is('original_url', null).like('url', 'https://news.google.com/%')
    .order('published_at', { ascending: false, nullsFirst: false }).limit(50);
  if (error) throw new Error('MARKET_ITEMS_UNAVAILABLE');
  let resolved = 0, tried = 0;
  for (const item of (data ?? []) as Array<{ id: string; url: string }>) {
    if (skip.has(item.id)) continue;
    if (tried >= (options.batch ?? 5)) break;
    tried++;
    const original = await findOriginal(item.url).catch(() => null);
    let host = '';
    try { host = original ? new URL(original).hostname : ''; } catch { host = ''; }
    if (!original || !host || host.endsWith('google.com') || !(await isPublic(original).catch(() => false))) { skip.add(item.id); continue; }
    const { error: updateError } = await db.from('market_items').update({ original_url: original })
      .eq('id', item.id).eq('status', 'PUBLISHED').is('original_url', null);
    if (updateError) { skip.add(item.id); continue; }
    resolved++;
  }
  return { tried, resolved };
}
const unresolvedLinks = new Set<string>();

/**
 * Collect every 15 minutes and review what came in straight after each collection. Submissions
 * from the public Market page are checked within a minute of being sent. A review also runs every
 * 15 minutes on its own as a safety net. (It used to run every 3 minutes all day, mostly finding
 * nothing new.)
 */
export function startMarketDealFeed(db: SupabaseClient, onError: (error: unknown) => void, env = process.env,
  options: { subscribe?: (listener: (reason: string) => void) => () => void } = {}) {
  if (env.MARKET_DEAL_FEED_DISABLED === 'true') return () => undefined;
  let collecting = false, reviewing = false, reviewAgain = false;
  let reviewSoon: ReturnType<typeof setTimeout> | null = null;
  const review = () => {
    if (reviewing) { reviewAgain = true; return; }
    reviewing = true;
    void verifySubmissions(db).catch(onError).then(() => reviewMarketItems(db)).catch(onError)
      .then(() => resolvePublishedLinks(db)).catch(onError).finally(() => {
        reviewing = false;
        if (reviewAgain) { reviewAgain = false; review(); }
      });
  };
  const collect = () => {
    if (collecting) return; collecting = true;
    void collectMarketSources(db).catch(onError).finally(() => { collecting = false; review(); });
  };
  const first = setTimeout(collect, 90_000);
  const collector = setInterval(collect, 15 * 60_000);
  const reviewer = setInterval(review, 15 * 60_000);
  for (const timer of [first, collector, reviewer]) timer.unref?.();
  const unsubscribe = (options.subscribe ?? onWorkSignal)((reason) => {
    if (!reason.startsWith('POST /api/public/market') || reviewSoon) return;
    reviewSoon = setTimeout(() => { reviewSoon = null; review(); }, 30_000);
    reviewSoon.unref?.();
  });
  return () => {
    unsubscribe(); clearTimeout(first); clearInterval(collector); clearInterval(reviewer);
    if (reviewSoon) clearTimeout(reviewSoon);
  };
}
