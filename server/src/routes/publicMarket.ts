import {routeLimiter} from '../services/ratePolicies.js';
import type {CounterNamespace} from '../services/durableRateStore.js';
import { Router } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import rateLimit from 'express-rate-limit';
import { submitDealForReview } from '../services/marketDealFeed.js';
import { cacheSecondsFor, openOpportunities } from '../services/marketOpportunities.js';
import { dealPath, renderDealPage, renderDealSitemap, renderMissingDealPage, type DealRow } from './marketDealPage.js';

// Public, read-only: Enerlectra Market's published deals (migration 251).
const TYPES = new Set(['FINANCING','INVESTMENT','ACQUISITION','PPA','TENDER','GRANT','PROJECT','POLICY','PARTNERSHIP','PRICE']);
const word = /^[A-Za-z][A-Za-z .'-]{1,59}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createPublicMarketRouter(db: SupabaseClient, rateNamespace?:CounterNamespace): Router {
  const router = Router();
  router.get('/deals', async (req, res) => {
    const q = req.query;
    const type = typeof q.type === 'string' && q.type ? q.type.toUpperCase() : null;
    const country = typeof q.country === 'string' && q.country ? q.country : null;
    const technology = typeof q.technology === 'string' && q.technology ? q.technology : null;
    const before = typeof q.before === 'string' && q.before ? q.before : null;
    const limit = Number(typeof q.limit === 'string' ? q.limit : 30);
    if ((type && !TYPES.has(type)) || (country && !word.test(country)) || (technology && !word.test(technology)) ||
      (before && !Number.isFinite(Date.parse(before))) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      return res.status(400).json({ code: 'MARKET_INVALID_FILTER' });
    }
    const { data, error } = await db.rpc('market_deal_feed', { p_limit: limit, p_before: before ? new Date(before).toISOString() : null,
      p_type: type, p_country: country, p_technology: technology });
    if (error) return res.status(503).json({ code: 'MARKET_UNAVAILABLE' });
    const deals = (data ?? []) as Array<Record<string, unknown>>;
    res.set('Cache-Control', 'public, max-age=60, s-maxage=120, stale-while-revalidate=600');
    return res.json({
      deals: deals.map(d => ({ id: d.id, headline: d.headline, summary: d.summary, whyItMatters: d.why_it_matters, type: d.deal_type,
        amount: d.amount_text, amountUsd: d.amount_usd == null ? null : Number(d.amount_usd), countries: d.countries ?? [],
        technologies: d.technologies ?? [], parties: d.parties ?? [], sourceUrl: d.source_url, publisher: d.publisher, tenderDeadline: d.tender_deadline ?? null,
        sharedBy: d.shared_by ?? null, fromLinkedIn: d.source_kind === 'SHARED_POST', submitted: d.source_kind === 'SUBMISSION', publishedAt: d.published_at,
        milestone: d.milestone ?? null, alsoReported: Array.isArray(d.also_reported) ? (d.also_reported as Array<{ publisher?: string }>).map(r => r.publisher).filter(Boolean).slice(0, 5) : [] })),
      next: deals.length === limit ? deals[deals.length - 1].published_at : null,
      generatedAt: new Date().toISOString(),
    });
  });
  // Open opportunities, apart from the news: jobs read at the buyer's own notice whose deadline is still ahead.
  // An empty list is an honest answer, not an error.
  router.get('/opportunities', async (_req, res) => {
    try {
      const now = new Date();
      const opportunities = await openOpportunities(db, now);
      // Never cached past the soonest deadline, and never served stale, so a closed job can't linger.
      const seconds = cacheSecondsFor(opportunities, now);
      res.set('Cache-Control', seconds > 0 ? `public, max-age=${seconds}, s-maxage=${seconds}` : 'no-store');
      return res.json({ opportunities, generatedAt: new Date().toISOString() });
    } catch {
      return res.status(503).set('Cache-Control', 'no-store').json({ code: 'MARKET_UNAVAILABLE' });
    }
  });
  // Every published brief page, for search engines (served at https://enerlectra.com/market/sitemap.xml).
  router.get('/deals/sitemap.xml', async (_req, res) => {
    const rows: DealRow[] = [];
    let before: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const { data, error } = await db.rpc('market_deal_feed', { p_limit: 100, p_before: before, p_type: null, p_country: null, p_technology: null });
      if (error) return res.status(503).set('Cache-Control', 'no-store').type('text/plain').send('Market is unavailable right now.');
      const batch = (data ?? []) as DealRow[];
      rows.push(...batch);
      if (batch.length < 100 || !batch[batch.length - 1].published_at) break;
      before = new Date(String(batch[batch.length - 1].published_at)).toISOString();
    }
    // Company pages search engines may index (migration 262). If they can't be read, the deals are still listed.
    const { data: companies, error: companyError } = await db.rpc('market_company_sitemap');
    res.set('Cache-Control', 'public, max-age=600, s-maxage=1800, stale-while-revalidate=3600');
    return res.type('application/xml').send(renderDealSitemap(rows.filter(r => UUID.test(String(r.id))),
      companyError ? [] : ((companies ?? []) as Array<{ slug: string; last_deal_at: string | null }>)));
  });
  // One deal's brief page (migration 258). A card merged into another sends people to the one that stayed.
  router.get('/deals/:id/page', async (req, res) => {
    res.type('html');
    const id = String(req.params.id ?? '');
    if (!UUID.test(id)) return res.status(404).set('Cache-Control', 'public, max-age=300').send(renderMissingDealPage());
    const { data, error } = await db.rpc('market_deal', { p_id: id.toLowerCase() });
    if (error) return res.status(503).set('Cache-Control', 'no-store').send(renderMissingDealPage());
    const deal = ((data ?? []) as DealRow[])[0];
    if (!deal) return res.status(404).set('Cache-Control', 'public, max-age=300').send(renderMissingDealPage());
    res.set('Cache-Control', 'public, max-age=300, s-maxage=600, stale-while-revalidate=3600');
    if (deal.id !== id.toLowerCase()) return res.redirect(301, dealPath(deal.id));
    return res.send(renderDealPage(deal));
  });
  // Anyone submits a deal for review: a link to its public source (an official announcement, a tender
  // notice, a company's own post) and what it says. Nothing goes live until the source page is read
  // and shows the deal. No account, no personal details kept.
  // The website reaches this through Vercel's rewrite, so count per visitor, not per edge.
  const shareLimit = routeLimiter(rateNamespace,'market-share',{ windowMs: 60 * 60_000, limit: 10, standardHeaders: true, legacyHeaders: false,
    message: { code: 'MARKET_POST_LIMIT' }, validate: false,
    keyGenerator: (req) => String(req.header('x-vercel-forwarded-for') ?? req.ip ?? 'unknown').split(',')[0].trim().slice(0, 64) });
  router.post('/posts', shareLimit, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const body = req.body ?? {};
    if (typeof body.website === 'string' && body.website) return res.status(202).json({ received: true });
    try {
      const result = await submitDealForReview(db, { url: body.url, text: body.text, sharedBy: body.company });
      return res.status(202).json(result);
    } catch (error) {
      const code = error instanceof Error && /^MARKET_[A-Z_]+$/.test(error.message) ? error.message : 'MARKET_UNAVAILABLE';
      return res.status(code === 'MARKET_UNAVAILABLE' ? 503 : 400).json({ code });
    }
  });
  return router;
}
