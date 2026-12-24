import { Router } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { renderCompanyPage, renderMissingCompanyPage, type CompanyRow } from './marketCompanyPage.js';

// Public, read-only: a published Market company's page (migration 261). Only companies a person has
// published are returned, with only their published deals.
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function createPublicMarketCompanyRouter(db: SupabaseClient): Router {
  const router = Router();
  router.get('/:slug/page', async (req, res) => {
    res.type('html');
    const slug = String(req.params.slug ?? '');
    if (!SLUG.test(slug) || slug.length > 80) return res.status(404).set('Cache-Control', 'public, max-age=300').send(renderMissingCompanyPage());
    const { data, error } = await db.rpc('market_company', { p_slug: slug });
    if (error) return res.status(503).set('Cache-Control', 'no-store').send(renderMissingCompanyPage());
    const company = ((data ?? []) as CompanyRow[])[0];
    if (!company) return res.status(404).set('Cache-Control', 'public, max-age=300').send(renderMissingCompanyPage());
    res.set('Cache-Control', 'public, max-age=300, s-maxage=600, stale-while-revalidate=3600');
    return res.send(renderCompanyPage(company));
  });
  return router;
}
