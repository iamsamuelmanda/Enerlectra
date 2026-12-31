import {routeLimiter} from '../services/ratePolicies.js';
import type {CounterNamespace} from '../services/durableRateStore.js';
import { Router, urlencoded } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import rateLimit from 'express-rate-limit';
import { CONSENT_TEXT, confirmFollow, decideDigest, escapeHtml, followConfig, requestFollow, resendClient, reviewableDigest,
  type FollowConfig, type Resend } from '../services/marketFollow.js';

// Public: follow Enerlectra Market by email (migration 263). The website reaches these through
// Vercel's /api/market/* rewrite, so the pages below live at enerlectra.com/api/market/follow/…
// Confirming and approving happen only on a button press (POST): email security scanners open
// links, and must never confirm a sign-up or approve an email by doing so.
const visitor = (req: { header(name: string): string | undefined; ip?: string }) =>
  String(req.header('x-vercel-forwarded-for') ?? req.ip ?? 'unknown').split(',')[0].trim().slice(0, 64);

export function createPublicMarketFollowRouter(db: SupabaseClient, options: { env?: NodeJS.ProcessEnv; resend?: Resend } = {}, rateNamespace?:CounterNamespace): Router {
  const router = Router();
  const config = (): FollowConfig | null => followConfig(options.env ?? process.env);
  const deps = (cfg: FollowConfig) => ({ db, config: cfg, resend: options.resend ?? resendClient(cfg), env: options.env ?? process.env });
  const form = urlencoded({ extended: false, limit: '4kb' });

  // Open only when the email settings exist and the follower table is there (migration 263 applied),
  // so the box never shows before a sign-up can actually be saved.
  router.get('/status', async (_req, res) => {
    let open = Boolean(config());
    if (open) {
      const { error } = await db.from('market_followers').select('id', { count: 'exact', head: true });
      open = !error;
    }
    res.set('Cache-Control', open ? 'public, max-age=300' : 'public, max-age=60');
    res.json({ open, consent: CONSENT_TEXT });
  });

  const signupLimit = routeLimiter(rateNamespace,'market-follow-signup',{ windowMs: 60 * 60_000, limit: 5, standardHeaders: true, legacyHeaders: false,
    message: { code: 'MARKET_FOLLOW_LIMIT' }, validate: false, keyGenerator: visitor });
  router.post('/', signupLimit, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const cfg = config();
    if (!cfg) return res.status(503).json({ code: 'MARKET_FOLLOW_CLOSED' });
    const body = req.body ?? {};
    if (typeof body.website === 'string' && body.website) return res.status(202).json({ accepted: true });
    try {
      return res.status(202).json(await requestFollow(deps(cfg), { email: body.email, page: body.page }));
    } catch (error) {
      const code = error instanceof Error && /^MARKET_[A-Z_]+$/.test(error.message) ? error.message : 'MARKET_FOLLOW_UNAVAILABLE';
      return res.status(code === 'MARKET_FOLLOW_EMAIL_INVALID' ? 400 : 503).json({ code });
    }
  });

  router.get('/confirm', (req, res) => {
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer').type('html');
    const token = typeof req.query.t === 'string' ? req.query.t : '';
    if (!/^[\w-]{20,100}$/.test(token)) return res.status(400).send(page('This link doesn’t work', '<p>Sign up again on <a href="/market/">Market</a> to get a new confirmation email.</p>'));
    return res.send(page('Confirm your Market email', `<p>${escapeHtml(CONSENT_TEXT)}</p>
<form method="post" action="/api/market/follow/confirm"><input type="hidden" name="t" value="${escapeHtml(token)}"><button class="btn dark" type="submit">Confirm</button></form>`));
  });
  const actionLimit = routeLimiter(rateNamespace,'market-follow-action',{ windowMs: 15 * 60_000, limit: 30, standardHeaders: true, legacyHeaders: false, validate: false, keyGenerator: visitor });
  router.post('/confirm', actionLimit, form, async (req, res) => {
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer').type('html');
    const cfg = config();
    if (!cfg) return res.status(503).send(page('Sign-up is closed for now', '<p>Please try again later.</p>'));
    try {
      const result = await confirmFollow(deps(cfg), req.body?.t);
      if (result === 'INVALID') return res.status(400).send(page('This link doesn’t work', '<p>It may have expired. Sign up again on <a href="/market/">Market</a> to get a new confirmation email.</p>'));
      return res.send(page('You’re signed up', '<p>The first email comes on a Monday. Each one has an unsubscribe link.</p><p><a href="/market/">Back to Market</a></p>'));
    } catch {
      return res.status(503).send(page('That didn’t work', '<p>Please open the link in your email again in a few minutes.</p>'));
    }
  });

  // The reviewer's preview of Monday's email, from the link in their Sunday email.
  router.get('/review', async (req, res) => {
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer').set('X-Robots-Tag', 'noindex').type('html');
    const digest = await reviewableDigest(db, req.query.d, req.query.t).catch(() => null);
    if (!digest) return res.status(404).send(page('This link doesn’t work', ''));
    const hidden = `<input type="hidden" name="d" value="${escapeHtml(digest.id)}"><input type="hidden" name="t" value="${escapeHtml(String(req.query.t))}">`;
    const buttons = digest.status === 'DRAFT'
      ? `<form method="post" action="/api/market/follow/review" class="market-follow-decide">${hidden}<button class="btn dark" name="action" value="approve">Approve for Monday</button> <button class="btn" name="action" value="skip">Skip this week</button></form>`
      : `<p><b>Status:</b> ${escapeHtml(digest.status.toLowerCase())}</p>`;
    return res.send(page('Monday’s Market email', `<p><b>Subject:</b> ${escapeHtml(digest.subject)}</p>${buttons}
<div class="market-follow-preview">${digest.html.replace('{{{RESEND_UNSUBSCRIBE_URL}}}', '#')}</div>`));
  });
  router.post('/review', actionLimit, form, async (req, res) => {
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer').set('X-Robots-Tag', 'noindex').type('html');
    const cfg = config();
    if (!cfg) return res.status(503).send(page('Market email is switched off', ''));
    try {
      const result = await decideDigest(deps(cfg), req.body?.d, req.body?.t, req.body?.action);
      const messages = { APPROVED: ['Approved', 'It goes to subscribers on Monday from 07:00 Lusaka time.'], SKIPPED: ['Skipped', 'Nothing goes out this week.'],
        ALREADY: ['Already decided', 'This week’s email was already approved, skipped or sent.'], TOO_LATE: ['Too late for this week', 'Monday has passed, so it won’t be sent.'],
        INVALID: ['This link doesn’t work', ''] } as const;
      const [title, text] = messages[result];
      return res.status(result === 'INVALID' ? 404 : 200).send(page(title, text ? `<p>${text}</p>` : ''));
    } catch {
      return res.status(503).send(page('That didn’t work', '<p>Please try again in a few minutes.</p>'));
    }
  });
  return router;
}

function page(title: string, body: string) {
  const t = escapeHtml(title);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${t} | Enerlectra Market</title><link rel="icon" href="/brand-mark.svg" type="image/svg+xml">
<link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/detail-pages.css"><link rel="stylesheet" href="/market/market.css"></head>
<body><main id="main"><section class="detail-hero"><div class="wrap detail-copy market-hero"><p class="eyebrow">Enerlectra Market</p><h1>${t}</h1>${body}</div></section></main></body></html>`;
}
