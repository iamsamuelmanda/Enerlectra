import { modelKey, readCatalogueSource, robotsAllows, type FetchText, type StockLabel } from './marketSourcingSearch.js';

// Enerlectra Market sourcing: Ellie looks for the requested item across the permitted sources after a
// request comes in (migration 266). Nothing is handed to her: she reads each source's sitemap or the
// supplier's opt-in stock feed, picks the pages or rows whose model matches the request, reads them,
// and records what she found with the time and the page. A failure at one source is noted and the
// others still run. Live reading is off unless MARKET_SOURCING_CATALOGUE_FETCH_ENABLED=true.

export type PermittedSource = {
  id: string; name: string; kind: 'PUBLIC_CATALOGUE' | 'SUPPLIER_FEED' | 'DEALER_LIST'; permission: string; enabled: boolean;
  supplier_id: string | null; base_url: string | null; sitemap_url: string | null; feed_url: string | null;
};

export type FoundListing = {
  supplier_id: string; source_id: string; model: string; model_key: string; price_amount: number | null; currency: string | null;
  stock_label: StockLabel; quantity_available: number | null; listing_url: string | null; seen_at: string;
};

export type DiscoveryNote = { source: string; read: number; found: number; note?: string };

const MAX_PAGES_PER_SOURCE = 10;
const MAX_SITEMAPS = 5;

function locsOf(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map(m => m[1].replace(/&amp;/g, '&')).slice(0, 50_000);
}

function sameSiteHttps(raw: string, base: URL): URL | null {
  try { const url = new URL(raw); return url.protocol === 'https:' && url.host === base.host ? url : null; } catch { return null; }
}

/** Product page addresses from a sitemap (and up to five child sitemaps) whose path names one of the wanted models. */
export async function candidatePages(source: PermittedSource, wantedKeys: string[], fetchText: FetchText, robotsTxt: string): Promise<string[]> {
  const base = new URL(source.base_url as string);
  const first = sameSiteHttps(source.sitemap_url ?? new URL('/sitemap.xml', base).toString(), base);
  if (!first || !robotsAllows(robotsTxt, first.pathname)) return [];
  const queue = [first.toString()]; const pages: string[] = []; let sitemaps = 0;
  while (queue.length && sitemaps < MAX_SITEMAPS) {
    const response = await fetchText(queue.shift() as string); sitemaps += 1;
    if (!response.ok) continue;
    const xml = (await response.text()).slice(0, 5_000_000);
    const isIndex = /<sitemapindex[\s>]/i.test(xml);
    for (const loc of locsOf(xml)) {
      const url = sameSiteHttps(loc, base);
      if (!url || url.search || !robotsAllows(robotsTxt, url.pathname)) continue;
      if (isIndex) { if (queue.length + sitemaps < MAX_SITEMAPS) queue.push(url.toString()); continue; }
      const pathKey = modelKey(decodeURIComponent(url.pathname));
      if (wantedKeys.some(k => k.length >= 4 && pathKey.includes(k))) pages.push(url.toString());
    }
  }
  return [...new Set(pages)].slice(0, MAX_PAGES_PER_SOURCE);
}

function stockOf(value: unknown): StockLabel {
  const v = String(value ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return v === 'instock' || v === 'available' ? 'IN_STOCK' : v === 'outofstock' || v === 'soldout' ? 'OUT_OF_STOCK' : v === 'backorder' || v === 'preorder' ? 'BACKORDER' : 'UNKNOWN';
}

/** A supplier's opt-in stock feed: JSON { items: [{ model, quantity_available, price, currency, stock }] }. */
export function listingsFromFeed(body: unknown): Array<Omit<FoundListing, 'supplier_id' | 'source_id' | 'seen_at' | 'model_key' | 'listing_url'>> {
  const items = body && typeof body === 'object' && Array.isArray((body as { items?: unknown }).items) ? (body as { items: unknown[] }).items : [];
  const out = [];
  for (const raw of items.slice(0, 5000)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.model !== 'string' || !item.model.trim()) continue;
    const qty = Number(item.quantity_available);
    const price = Number(item.price);
    const stock = item.stock !== undefined ? stockOf(item.stock) : Number.isInteger(qty) ? (qty > 0 ? 'IN_STOCK' : 'OUT_OF_STOCK') : 'UNKNOWN';
    out.push({ model: item.model.trim().slice(0, 200), quantity_available: Number.isInteger(qty) && qty >= 0 ? qty : null,
      price_amount: Number.isFinite(price) && price > 0 ? price : null,
      currency: typeof item.currency === 'string' && /^[A-Za-z]{3}$/.test(item.currency) ? item.currency.toUpperCase() : null, stock_label: stock });
  }
  return out;
}

/** Reads every enabled, permitted source for the wanted models. Returns what was found and a note per source. */
export async function discoverListings(
  sources: PermittedSource[], wantedModels: string[], options: { env: NodeJS.ProcessEnv; fetchText: FetchText; fetchJson?: (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>; now: Date },
): Promise<{ listings: FoundListing[]; notes: DiscoveryNote[] }> {
  if (options.env.MARKET_SOURCING_CATALOGUE_FETCH_ENABLED !== 'true') return { listings: [], notes: [{ source: 'all', read: 0, found: 0, note: 'reading sources is switched off' }] };
  const wantedKeys = [...new Set(wantedModels.map(modelKey))];
  const listings: FoundListing[] = []; const notes: DiscoveryNote[] = [];
  const seenAt = options.now.toISOString();
  for (const source of sources) {
    if (!source.enabled || !source.supplier_id) continue;
    try {
      if (source.kind === 'PUBLIC_CATALOGUE' && source.permission === 'ROBOTS_ALLOWED_PAGES' && source.base_url) {
        const base = new URL(source.base_url);
        const robots = await options.fetchText(new URL('/robots.txt', base).toString());
        const robotsTxt = robots.ok ? await robots.text() : robots.status >= 400 && robots.status < 500 ? '' : null;
        if (robotsTxt === null) { notes.push({ source: source.name, read: 0, found: 0, note: 'robots.txt could not be read, so nothing was read' }); continue; }
        const pages = await candidatePages(source, wantedKeys, options.fetchText, robotsTxt);
        const read = pages.length ? await readCatalogueSource({ id: source.id, base_url: source.base_url, permission: source.permission, enabled: source.enabled }, pages, options) : { listings: [], skipped: [] };
        const matches = read.listings.filter(l => wantedKeys.includes(modelKey(l.model)));
        for (const l of matches) listings.push({ supplier_id: source.supplier_id, source_id: source.id, model: l.model, model_key: modelKey(l.model), price_amount: l.priceAmount,
          currency: l.currency, stock_label: l.stockLabel, quantity_available: null, listing_url: l.url, seen_at: seenAt });
        notes.push({ source: source.name, read: pages.length, found: matches.length });
      } else if (source.kind === 'SUPPLIER_FEED' && source.permission === 'SUPPLIER_OPT_IN' && source.feed_url) {
        const url = new URL(source.feed_url);
        if (url.protocol !== 'https:') { notes.push({ source: source.name, read: 0, found: 0, note: 'feed is not https' }); continue; }
        const fetchJson = options.fetchJson ?? (async (u: string) => { const r = await fetch(u, { signal: AbortSignal.timeout(15_000) }); return { ok: r.ok, status: r.status, json: () => r.json() }; });
        const response = await fetchJson(url.toString());
        if (!response.ok) { notes.push({ source: source.name, read: 0, found: 0, note: `feed answered ${response.status}` }); continue; }
        const rows = listingsFromFeed(await response.json());
        const matches = rows.filter(r => wantedKeys.includes(modelKey(r.model)));
        for (const r of matches) listings.push({ ...r, supplier_id: source.supplier_id, source_id: source.id, model_key: modelKey(r.model), listing_url: null, seen_at: seenAt });
        notes.push({ source: source.name, read: rows.length, found: matches.length });
      }
    } catch (error) {
      notes.push({ source: source.name, read: 0, found: 0, note: `could not be read (${error instanceof Error ? error.message.slice(0, 60) : 'error'})` });
    }
  }
  return { listings, notes };
}
