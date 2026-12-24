// Enerlectra Market: a company's page, at https://enerlectra.com/market/company/:slug (Vercel rewrites that
// path here). Rendered on the server so search engines and link previews see it. Everything on it comes from
// the published deals that name the company: no description, logo or claim is added from anywhere else.
import { profileIndexable } from '../services/marketCompanies.js';
import { companyPath, dealPath, escapeHtml, shell } from './marketDealPage.js';

const SITE = 'https://enerlectra.com';
const TYPE_LABEL: Record<string, string> = { FINANCING: 'Financing', INVESTMENT: 'Investment', ACQUISITION: 'Acquisition',
  PPA: 'Power purchase agreement', TENDER: 'Tender', GRANT: 'Grant', PROJECT: 'Project', POLICY: 'Policy', PARTNERSHIP: 'Partnership', PRICE: 'Prices' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export type CompanyDeal = { id: string; headline: string; deal_type?: string | null; amount_text?: string | null;
  countries?: string[] | null; technologies?: string[] | null; publisher?: string | null; published_at?: string | null };
export type CompanyRow = { id: string; slug: string; name: string; claimed: boolean; deals: CompanyDeal[] | null; partners: Array<{ slug: string; name: string }> | null };

function shortDate(iso: string | null | undefined): string {
  const time = Date.parse(String(iso));
  return Number.isFinite(time) ? new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
}

/** Values that appear in the company's deals, most frequent first. */
function seenIn(deals: CompanyDeal[], pick: (d: CompanyDeal) => string[] | null | undefined): string[] {
  const counts = new Map<string, number>();
  for (const deal of deals) for (const value of new Set(pick(deal) ?? [])) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  return Array.from(counts).sort(([a, n], [b, m]) => m - n || a.localeCompare(b)).map(([v]) => v);
}

export function renderCompanyPage(company: CompanyRow): string {
  const deals = (company.deals ?? []).filter(d => UUID.test(d.id));
  const partners = (company.partners ?? []).filter(p => SLUG.test(p.slug));
  const countries = seenIn(deals, d => d.countries), technologies = seenIn(deals, d => d.technologies);
  const count = deals.length === 1 ? 'one deal' : `${deals.length} deals`;
  const name = escapeHtml(company.name);
  const dealItems = deals.map(d => {
    const facts = [TYPE_LABEL[String(d.deal_type)] ?? 'Deal', d.amount_text, shortDate(d.published_at)].filter(Boolean).join(' · ');
    return `<li class="market-company-deal"><a href="${escapeHtml(dealPath(d.id.toLowerCase()))}">${escapeHtml(d.headline)}</a>
<span>${escapeHtml(facts)}${d.publisher ? ' · reported by ' + escapeHtml(d.publisher) : ''}</span></li>`;
  }).join('\n');
  const facts: Array<[string, string]> = [];
  if (countries.length) facts.push(['Where its deals are', countries.join(', ')]);
  if (technologies.length) facts.push(['Technology', technologies.join(', ')]);
  const body = `<article class="market-company-page" data-company="${escapeHtml(company.slug)}">
<section class="detail-hero"><div class="wrap detail-copy market-hero">
<p class="market-back-row"><a class="market-back" href="/market/" data-market-back>← Back to Market</a></p>
<div class="eyebrow">ENERLECTRA MARKET / COMPANY</div>
<h1 class="market-brief-title">${name}</h1>
<p>${name} appears in ${count} on Enerlectra Market.</p>
</div></section>
<section class="market-live"><div class="wrap market-inner market-brief">
<h2>Deals on Market</h2>
<ul class="market-company-deals">
${dealItems || '<li>No published deals right now.</li>'}
</ul>
${partners.length ? `<h2>Worked with</h2>
<p class="market-company-partners">${partners.map(p => `<a href="${escapeHtml(companyPath(p.slug))}">${escapeHtml(p.name)}</a>`).join(', ')}</p>
<p class="market-brief-note">Companies named on the same deals.</p>` : ''}
${facts.length ? `<dl class="market-brief-facts">${facts.map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join('')}</dl>` : ''}
<p class="market-brief-note">This page lists what published reports say about ${name}. ${company.claimed ? '' : `It was not written or checked by ${name}. `}Is this your company, or is something here wrong? <a href="/#contact">Tell us</a>.</p>
</div></section>
</article>`;
  const description = `${company.name} on Enerlectra Market: ${count}${countries.length ? ' in ' + countries.slice(0, 3).join(', ') : ''}, from published reports.`;
  return shell(`${company.name} | Enerlectra Market`, description, SITE + companyPath(company.slug), body,
    profileIndexable({ deals, claimed: company.claimed }) ? undefined : 'noindex, follow');
}

export function renderMissingCompanyPage(): string {
  return shell('Company not found | Enerlectra Market', 'This company has no page on Enerlectra Market.', null,
    `<section class="detail-hero"><div class="wrap detail-copy market-hero">
<h1>This company has no page on Market</h1>
<p>Company pages appear once their deals are published and the company has been checked.</p>
<p><a class="btn dark" href="/market/">See the latest deals</a></p>
</div></section>`);
}
