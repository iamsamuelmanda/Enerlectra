// Enerlectra Market: the brief page for one published deal, at https://enerlectra.com/market/deal/:id
// (Vercel rewrites that path here). It is rendered on the server so that link previews and search
// engines see the real headline. Everything on it comes from the published card; the original
// article is linked, never copied.

const SITE = 'https://enerlectra.com';
const TYPE_LABEL: Record<string, string> = { FINANCING: 'Financing', INVESTMENT: 'Investment', ACQUISITION: 'Acquisition',
  PPA: 'Power purchase agreement', TENDER: 'Tender', GRANT: 'Grant', PROJECT: 'Project', POLICY: 'Policy', PARTNERSHIP: 'Partnership', PRICE: 'Prices' };

export type DealRow = {
  id: string; headline: string; summary?: string | null; why_it_matters?: string | null; deal_type?: string | null;
  amount_text?: string | null; countries?: string[] | null; technologies?: string[] | null; parties?: string[] | null;
  source_url?: string | null; publisher?: string | null; shared_by?: string | null; source_kind?: string | null;
  published_at?: string | null; tender_deadline?: string | null;
  /** Published Market companies linked to this deal (migration 261). */
  companies?: Array<{ party: string; slug: string; name: string }> | null;
  /** Migration 285: the project this deal is about, its stage, other outlets' reports, and its other published stages. */
  project_key?: string | null; milestone?: string | null;
  also_reported?: Array<{ publisher?: string | null; url?: string | null; published_at?: string | null }> | null;
  project_stages?: Array<{ id: string; headline: string; milestone?: string | null; published_at?: string | null }> | null;
};

export const MILESTONE_LABEL: Record<string, string> = { TENDER_OPEN: 'Tender open', AWARDED: 'Contract awarded', APPROVED: 'Approved',
  PPA_SIGNED: 'Power purchase agreement signed', FINANCIAL_CLOSE: 'Financial close', FUNDING: 'Funding committed', ACQUIRED: 'Acquired',
  INVESTED: 'Investment made', CONSTRUCTION: 'Construction', COMMISSIONED: 'Commissioned', POLICY: 'Policy', PARTNERSHIP: 'Partnership' };

/** Other outlets that reported the same deal, oldest first, each linked to its own article. */
function alsoReportedHtml(deal: DealRow): string {
  const items = (deal.also_reported ?? []).slice(0, 10).flatMap(r => {
    const url = outboundLink(r.url);
    const name = escapeHtml(String(r.publisher ?? 'Another outlet').slice(0, 120));
    const when = longDate(r.published_at);
    return url ? [`<li><a href="${escapeHtml(url)}" rel="noopener noreferrer nofollow" target="_blank">${name}</a>${when ? ', ' + escapeHtml(when) : ''}</li>`] : [];
  });
  return items.length ? `<h2>Also reported by</h2>\n<ul class="market-brief-also">${items.join('')}</ul>` : '';
}

/** The project's other published stages, so a financing and a later commissioning read as one project. */
function stagesHtml(deal: DealRow): string {
  const items = (deal.project_stages ?? []).slice(0, 10).filter(s => typeof s.id === 'string' && /^[0-9a-f-]{36}$/.test(s.id)).map(s =>
    `<li><a href="${escapeHtml(dealPath(s.id))}">${escapeHtml(MILESTONE_LABEL[String(s.milestone)] ?? 'Update')}</a>: ${escapeHtml(String(s.headline).slice(0, 200))}${longDate(s.published_at) ? ', ' + escapeHtml(longDate(s.published_at)) : ''}</li>`);
  return items.length ? `<h2>Other stages of this project</h2>\n<ul class="market-brief-stages">${items.join('')}</ul>` : '';
}

export const companyPath = (slug: string) => '/market/company/' + slug;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The deal's parties as written on the card; those with a published company page link to it. */
function whoHtml(deal: DealRow): string {
  const pages = new Map((deal.companies ?? []).filter(c => SLUG.test(c.slug)).map(c => [c.party, c]));
  return (deal.parties ?? []).filter(Boolean).map(party => {
    const page = pages.get(party);
    return page ? `<a href="${escapeHtml(companyPath(page.slug))}">${escapeHtml(party)}</a>` : escapeHtml(party);
  }).join(', ');
}

export const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/** Only http(s) links leave the page. */
export function outboundLink(url: unknown): string | null {
  try { const u = new URL(String(url)); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null; } catch { return null; }
}

export const dealPath = (id: string) => '/market/deal/' + id;

function longDate(iso: string | null | undefined): string {
  const time = Date.parse(String(iso));
  return Number.isFinite(time) ? new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
}

function list(values: string[] | null | undefined): string {
  return (values ?? []).filter(Boolean).join(', ');
}

export function shell(title: string, description: string, canonical: string | null, body: string, robots?: string): string {
  const t = escapeHtml(title), d = escapeHtml(description);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#17251d">
<title>${t}</title>
<meta name="description" content="${d}">
${canonical ? `<link rel="canonical" href="${escapeHtml(canonical)}">` : '<meta name="robots" content="noindex">'}${canonical && robots ? `\n<meta name="robots" content="${escapeHtml(robots)}">` : ''}
<link rel="icon" href="/brand-mark.svg" type="image/svg+xml">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Enerlectra Market">
<meta property="og:title" content="${t}">
<meta property="og:description" content="${d}">
${canonical ? `<meta property="og:url" content="${escapeHtml(canonical)}">` : ''}
<meta property="og:image" content="${SITE}/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="stylesheet" href="/styles.css">
<link rel="stylesheet" href="/detail-pages.css">
<link rel="stylesheet" href="/site-depth.css">
<link rel="stylesheet" href="/market/market.css">
<script src="/script.js" defer></script>
<script defer src="/_vercel/insights/script.js"></script>
<script src="/market/market-deal.js" type="module"></script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="header"><div class="wrap navrow">
<a class="brand" href="/" aria-label="Enerlectra home"><span class="mark"><img src="/brand-mark.svg" alt=""></span><b>ENERLECTRA</b></a>
<button class="menu" aria-expanded="false" aria-controls="nav" aria-label="Toggle navigation"><svg class="site-symbol" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M4 6h16M4 12h16M4 18h16"/></svg></button>
<nav id="nav" aria-label="Main navigation"><a href="/platform/">Platform</a><a href="/ellie/">Ellie</a><a href="/industries/">Industries</a><a href="/market/" aria-current="page">Market</a><a href="/#contact">Contact</a></nav>
<a class="btn dark small" href="https://app.enerlectra.com/signin">Sign in</a>
</div></header>
<main id="main">
${body}
</main>
<footer class="footer"><div class="wrap foot-top">
<a class="brand" href="/"><span class="mark"><img src="/brand-mark.svg" alt=""></span><b>ENERLECTRA</b></a>
<span>Intelligent operations for energy businesses.</span>
<a href="/ellie/">How Ellie works</a><a href="/privacy-policy/">Privacy Notice</a><a href="/terms-of-use/">Terms of Use</a>
</div><div class="wrap foot-bottom"><span>© 2026 Enerlectra. All rights reserved.</span><a href="/#contact">Contact Enerlectra</a></div></footer>
</body>
</html>
`;
}

export function renderDealPage(deal: DealRow): string {
  const type = TYPE_LABEL[String(deal.deal_type)] ?? 'Deal';
  const source = outboundLink(deal.source_url);
  const date = longDate(deal.published_at);
  const where = list(deal.countries), who = list(deal.parties), what = list(deal.technologies);
  const submittedBy = deal.source_kind === 'SUBMISSION' && deal.shared_by ? deal.shared_by : null;
  const facts: Array<[string, string, string?]> = [['Type', type]];
  if (deal.amount_text) facts.push(['Amount', deal.amount_text]);
  if (deal.milestone && MILESTONE_LABEL[deal.milestone]) facts.push(['Stage', MILESTONE_LABEL[deal.milestone]]);
  if (deal.tender_deadline) facts.push(['Bids close', deal.tender_deadline]);
  // A tender in the news is a report of a call, not a checked opportunity (those are listed apart on /market/).
  if (deal.deal_type === 'TENDER') facts.push(['Buyer’s notice', 'Not checked by Ellie yet. Read it before you spend time on a bid.']);
  if (where) facts.push(['Where', where]);
  if (who) facts.push(['Who', who, whoHtml(deal)]);
  if (what) facts.push(['Technology', what]);
  facts.push(['Source', (deal.publisher ?? 'Original article') + (date ? ', reported ' + date : '')]);
  if (submittedBy) facts.push(['Submitted by', submittedBy]);
  const description = deal.summary || `${type}${where ? ' in ' + where : ''}, from ${deal.publisher ?? 'the original source'}.`;
  const body = `<article class="market-brief-page" data-deal-id="${escapeHtml(deal.id)}">
<section class="detail-hero"><div class="wrap detail-copy market-hero">
<p class="market-back-row"><a class="market-back" href="/market/" data-market-back>← Back to Market</a></p>
<div class="eyebrow">ENERLECTRA MARKET / ${escapeHtml(type.toUpperCase())}${date ? ' / ' + escapeHtml(date.toUpperCase()) : ''}</div>
<h1 class="market-brief-title">${escapeHtml(deal.headline)}</h1>
</div></section>
<section class="market-live"><div class="wrap market-inner market-brief">
<h2>What happened</h2>
<p>${escapeHtml(deal.summary || deal.headline)}</p>
<h2>What the source confirms</h2>
<dl class="market-brief-facts">${facts.map(([k, v, html]) => `<div><dt>${escapeHtml(k)}</dt><dd>${html ?? escapeHtml(v)}</dd></div>`).join('')}</dl>
${deal.why_it_matters ? `<h2>Why it matters</h2>
<p>${escapeHtml(deal.why_it_matters)}</p>
<p class="market-brief-note">This part is Ellie’s reading of the deal, not a claim from the source.</p>` : ''}
${alsoReportedHtml(deal)}
${stagesHtml(deal)}
<div class="market-brief-actions">
${source ? `<a class="btn dark" href="${escapeHtml(source)}" rel="noopener noreferrer nofollow" target="_blank">Read the original source</a>` : ''}
<button type="button" class="btn market-share-button" data-share-url="${escapeHtml(SITE + dealPath(deal.id))}" data-share-title="${escapeHtml(deal.headline)}">Share</button>
<span class="market-share-status" role="status" aria-live="polite"></span>
</div>
<p class="market-brief-note">Ellie checks every card against its original article before it is published. If something here doesn’t match the source, <a href="/#contact">tell us</a>.</p>
</div></section>
</article>`;
  return shell(`${deal.headline} | Enerlectra Market`, description, SITE + dealPath(deal.id), body);
}

export function renderMissingDealPage(): string {
  return shell('Deal not found | Enerlectra Market', 'This deal is not on Enerlectra Market.', null,
    `<section class="detail-hero"><div class="wrap detail-copy market-hero">
<h1>This deal isn’t on Market</h1>
<p>It may have been merged with another card or taken down after a check against its source.</p>
<p><a class="btn dark" href="/market/">See the latest deals</a></p>
</div></section>`);
}

/** A sitemap of every published brief page, so search engines find them without running the feed's script,
 * and of the company pages they may index (migration 262: two or more deals, or claimed). */
export function renderDealSitemap(deals: Array<Pick<DealRow, 'id' | 'published_at'>>,
  companies: Array<{ slug: string; last_deal_at?: string | null }> = []): string {
  const lastmod = (iso: string | null | undefined) => {
    const time = Date.parse(String(iso));
    return Number.isFinite(time) ? `<lastmod>${new Date(time).toISOString().slice(0, 10)}</lastmod>` : '';
  };
  const companySlug = /^[a-z0-9]+(-[a-z0-9]+)*$/;
  const urls = deals.map(d => `<url><loc>${escapeHtml(SITE + dealPath(d.id))}</loc>${lastmod(d.published_at)}</url>`)
    .concat(companies.filter(c => companySlug.test(String(c.slug)) && c.slug.length <= 80)
      .map(c => `<url><loc>${escapeHtml(SITE + '/market/company/' + c.slug)}</loc>${lastmod(c.last_deal_at)}</url>`));
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${SITE}/market/</loc><changefreq>hourly</changefreq></url>
${urls.join('\n')}
</urlset>
`;
}
