// Enerlectra Market sourcing: where Ellie looks for supply, and how she shortlists it (migration 265).
//
// Ellie reads only sources whose permission is recorded: a supplier's opt-in stock sheet or feed, a
// published dealer list, or public product pages that the site's robots.txt allows. Live reading is
// off unless MARKET_SOURCING_CATALOGUE_FETCH_ENABLED=true. Everything a page says is a claim with a
// time and a source: a listing is never a quote, and stock is only confirmed by the supplier's reply.
//
// The shortlist is deterministic and explained: each pick carries one reason and the unknowns that
// still need confirming, so the buyer can see why Ellie chose it before approving any enquiry.

export const SOURCING_USER_AGENT = 'EnerlectraMarketSourcing/0.1 (+https://enerlectra.com/market)';

export type StockLabel = 'IN_STOCK' | 'OUT_OF_STOCK' | 'BACKORDER' | 'UNKNOWN';

export type SourcingRequest = {
  id: string; item_model: string; alternatives: string[]; quantity: number;
  destination_city: string; destination_country: string; need_by: string; status: string;
  search_notes?: { commercial_terms_v1?: boolean;commercial_terms_v2?:boolean };
};

export type SupplierRow = {
  id: string; name: string; sales_email: string | null; city: string | null; country: string | null;
  serves_countries: string[]; opted_out_at: string | null;
};

export type ListingRow = {
  id: string; supplier_id: string; source_id: string; model: string; model_key: string;
  price_amount: number | null; currency: string | null; stock_label: StockLabel; quantity_available: number | null;
  listing_url: string | null; seen_at: string;
};

export type ShortlistPick = {
  supplierId: string; supplierName: string; listingId: string; listedModel: string; score: number;
  reason: string; unknowns: string[]; leadDaysAssumed: number;
};

export type ShortlistExclusion = { supplierId: string; supplierName: string; why: string };

/** Model names compared without spaces, case or punctuation: "Pylontech US3000C" = "pylontech-us3000c". */
export function modelKey(model: string): string {
  return model.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '').slice(0, 120);
}

// Lead-time assumptions used only to rule out suppliers who cannot meet the date. They are stated
// to the buyer as assumptions; the supplier's reply replaces them with a real delivery date.
export const LEAD_DAYS = { sameCity: 2, sameCountry: 7, servesCountry: 14, elsewhere: 45 } as const;
const FRESH_DAYS = 14;

function daysBetween(fromIso: string, toIso: string): number {
  return Math.floor((Date.parse(toIso) - Date.parse(fromIso)) / 86_400_000);
}

function same(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());
}

/**
 * Shortlists suppliers for one request. Only exact model matches (or alternatives the buyer named)
 * count; a supplier who cannot be emailed, opted out, lists it out of stock, or cannot plausibly
 * deliver by the need-by date is excluded with the reason shown.
 */
export function shortlistSuppliers(
  request: SourcingRequest, suppliers: SupplierRow[], listings: ListingRow[], now: Date, limit = 3,
): { picks: ShortlistPick[]; excluded: ShortlistExclusion[] } {
  const wanted = new Map<string, 'exact' | 'alternative'>([[modelKey(request.item_model), 'exact']]);
  for (const alt of request.alternatives) if (!wanted.has(modelKey(alt))) wanted.set(modelKey(alt), 'alternative');
  const daysLeft = daysBetween(now.toISOString(), `${request.need_by}T23:59:59Z`);
  const bySupplier = new Map(suppliers.map(s => [s.id, s]));
  const best = new Map<string, ShortlistPick>();
  const excluded = new Map<string, ShortlistExclusion>();
  const exclude = (s: SupplierRow, why: string) => { if (!best.has(s.id)) excluded.set(s.id, { supplierId: s.id, supplierName: s.name, why }); };

  for (const listing of listings) {
    const kind = wanted.get(listing.model_key);
    const supplier = bySupplier.get(listing.supplier_id);
    if (!kind || !supplier) continue;
    if (supplier.opted_out_at) { exclude(supplier, 'asked not to receive Market enquiries'); continue; }
    if (!supplier.sales_email) { exclude(supplier, 'no sales email to send an enquiry to'); continue; }
    if (listing.stock_label === 'OUT_OF_STOCK') { exclude(supplier, `lists ${listing.model} as out of stock`); continue; }

    let lead: number = LEAD_DAYS.elsewhere; let where: string;
    if (same(supplier.city, request.destination_city) && same(supplier.country, request.destination_country)) { lead = LEAD_DAYS.sameCity; where = `is in ${request.destination_city}`; }
    else if (same(supplier.country, request.destination_country)) { lead = LEAD_DAYS.sameCountry; where = `is in ${request.destination_country}`; }
    else if (supplier.serves_countries.some(c => same(c, request.destination_country))) { lead = LEAD_DAYS.servesCountry; where = `says it serves ${request.destination_country}`; }
    else where = `is outside ${request.destination_country}`;
    if (lead > daysLeft) { exclude(supplier, `${where}, and about ${lead} days to deliver would miss ${request.need_by}`); continue; }

    const unknowns: string[] = [];
    let score = kind === 'exact' ? 50 : 30;
    if (listing.stock_label === 'IN_STOCK') score += 20; else if (listing.stock_label === 'BACKORDER') { score += 5; unknowns.push('listed on backorder, so the arrival date needs confirming'); } else unknowns.push('stock is not listed');
    if (listing.quantity_available != null) {
      if (listing.quantity_available >= request.quantity) score += 10; else unknowns.push(`lists ${listing.quantity_available}, fewer than the ${request.quantity} needed`);
    } else unknowns.push(`whether ${request.quantity} are available`);
    const age = daysBetween(listing.seen_at, now.toISOString());
    if (age <= FRESH_DAYS) score += 10; else unknowns.push(`the listing was last seen ${age} days ago`);
    score += Math.max(0, 10 - lead);
    if (daysLeft - lead < 3) { score -= 15; unknowns.push(`about ${lead} days to deliver leaves little room before ${request.need_by}`); }
    unknowns.push('the delivered total, including delivery and any taxes or duties');

    const stock = listing.stock_label === 'IN_STOCK' ? 'lists it in stock' : listing.stock_label === 'BACKORDER' ? 'lists it on backorder' : 'lists it';
    const reason = `${supplier.name} ${stock} (${kind === 'exact' ? listing.model : `${listing.model}, an alternative you accept`}) and ${where}.`;
    const pick: ShortlistPick = { supplierId: supplier.id, supplierName: supplier.name, listingId: listing.id, listedModel: listing.model, score, reason, unknowns, leadDaysAssumed: lead };
    const current = best.get(supplier.id);
    if (!current || current.score < score) { best.set(supplier.id, pick); excluded.delete(supplier.id); }
  }
  const picks = [...best.values()].sort((a, b) => b.score - a.score || a.supplierName.localeCompare(b.supplierName)).slice(0, limit);
  return { picks, excluded: [...excluded.values()] };
}

// ---------- Permitted catalogue reading ----------

/** Minimal robots.txt check for the "*" group (and our own agent's group if present). */
export function robotsAllows(robotsTxt: string, path: string, agent = 'EnerlectraMarketSourcing'): boolean {
  const groups: Array<{ agents: string[]; rules: Array<{ allow: boolean; path: string }> }> = [];
  let current: { agents: string[]; rules: Array<{ allow: boolean; path: string }> } | null = null;
  let lastWasAgent = false;
  for (const raw of robotsTxt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^(user-agent|allow|disallow)\s*:\s*(.*)$/i);
    if (!m) continue;
    const key = m[1].toLowerCase(); const value = m[2].trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase()); lastWasAgent = true;
    } else if (current) {
      if (value) current.rules.push({ allow: key === 'allow', path: value });
      lastWasAgent = false;
    }
  }
  const own = groups.filter(g => g.agents.some(a => a !== '*' && agent.toLowerCase().includes(a)));
  const chosen = own.length ? own : groups.filter(g => g.agents.includes('*'));
  let verdict = true; let longest = -1;
  for (const rule of chosen.flatMap(g => g.rules)) {
    const pattern = new RegExp('^' + rule.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (pattern.test(path) && rule.path.length > longest) { longest = rule.path.length; verdict = rule.allow; }
  }
  return verdict;
}

export type CatalogueListing = { model: string; priceAmount: number | null; currency: string | null; stockLabel: StockLabel; url: string };

/**
 * Reads schema.org Product data (JSON-LD) from one public product page. Only the structured block is
 * used: names, prices and availability. Free text on the page is ignored.
 */
export function listingsFromProductPage(html: string, pageUrl: string): CatalogueListing[] {
  const out: CatalogueListing[] = [];
  const blocks = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) ?? [];
  for (const block of blocks.slice(0, 20)) {
    const json = block.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '');
    let parsed: unknown;
    try { parsed = JSON.parse(json); } catch { continue; }
    const nodes: unknown[] = Array.isArray(parsed) ? parsed : isRecord(parsed) && Array.isArray(parsed['@graph']) ? parsed['@graph'] as unknown[] : [parsed];
    for (const node of nodes) {
      if (!isRecord(node) || !String(node['@type'] ?? '').toLowerCase().includes('product')) continue;
      const name = [node.name, node.mpn, node.sku].find(v => typeof v === 'string' && v.trim()) as string | undefined;
      if (!name) continue;
      const offers = Array.isArray(node.offers) ? node.offers[0] : node.offers;
      const offer = isRecord(offers) ? offers : {};
      const price = Number(offer.price ?? offer.lowPrice);
      const availability = String(offer.availability ?? '').toLowerCase();
      const stockLabel: StockLabel = availability.includes('instock') ? 'IN_STOCK' : availability.includes('outofstock') || availability.includes('soldout') ? 'OUT_OF_STOCK'
        : availability.includes('backorder') || availability.includes('preorder') ? 'BACKORDER' : 'UNKNOWN';
      out.push({ model: name.trim().slice(0, 200), priceAmount: Number.isFinite(price) && price > 0 ? price : null,
        currency: typeof offer.priceCurrency === 'string' ? offer.priceCurrency.slice(0, 3).toUpperCase() : null, stockLabel, url: pageUrl });
    }
  }
  return out;
}

export type CatalogueSource = { id: string; base_url: string; permission: string; enabled: boolean };
export type FetchText = (url: string) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** Reads the given product pages of one permitted source. Refuses anything robots.txt disallows. */
export async function readCatalogueSource(
  source: CatalogueSource, productUrls: string[], options: { env: NodeJS.ProcessEnv; fetchText: FetchText },
): Promise<{ listings: CatalogueListing[]; skipped: Array<{ url: string; why: string }> }> {
  if (options.env.MARKET_SOURCING_CATALOGUE_FETCH_ENABLED !== 'true') throw new Error('CATALOGUE_FETCH_DISABLED');
  if (!source.enabled || source.permission !== 'ROBOTS_ALLOWED_PAGES') throw new Error('SOURCE_NOT_PERMITTED');
  const base = new URL(source.base_url);
  const robots = await options.fetchText(new URL('/robots.txt', base).toString());
  const robotsTxt = robots.ok ? await robots.text() : robots.status >= 400 && robots.status < 500 ? '' : null;
  if (robotsTxt === null) throw new Error('ROBOTS_UNAVAILABLE');
  const listings: CatalogueListing[] = []; const skipped: Array<{ url: string; why: string }> = [];
  for (const raw of productUrls.slice(0, 50)) {
    let url: URL;
    try { url = new URL(raw); } catch { skipped.push({ url: raw, why: 'not a URL' }); continue; }
    if (url.host !== base.host || url.protocol !== 'https:') { skipped.push({ url: raw, why: 'outside the permitted site' }); continue; }
    if (url.search) { skipped.push({ url: raw, why: 'search and filter pages are not read' }); continue; }
    if (!robotsAllows(robotsTxt, url.pathname)) { skipped.push({ url: raw, why: 'robots.txt disallows it' }); continue; }
    const page = await options.fetchText(url.toString());
    if (!page.ok) { skipped.push({ url: raw, why: `page answered ${page.status}` }); continue; }
    listings.push(...listingsFromProductPage((await page.text()).slice(0, 2_000_000), url.toString()));
  }
  return { listings, skipped };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
