import {routeLimiter} from '../services/ratePolicies.js';
import type {CounterNamespace} from '../services/durableRateStore.js';
import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  FlowError, SOURCING_CONSENT, approveRequest, cancelRequest, requestFlowConfig, sourcingCarriesThrough, submitRequest, supabaseRequestFlowStore, verifyAndSearch, viewRequest,
  type FlowDeps, type RequestFlowStore,
} from '../services/marketSourcingRequests.js';
import { resendSender, type ResendMessageId, type ResendSend } from '../services/marketSourcingSend.js';
import { SOURCING_USER_AGENT, type FetchText } from '../services/marketSourcingSearch.js';

// Public, no account: an installer's private sourcing request on Enerlectra Market (migration 266).
// Mounted at /api/public/market/sourcing; the website reaches it through /api/market/sourcing/*.
// Every call after the first carries the request's private key in the body (never in the URL),
// and a wrong key gets the same answer as a missing request. Closed unless switched on.

const visitor = (req: Request) => String(req.header('x-vercel-forwarded-for') ?? req.ip ?? 'unknown').split(',')[0].trim().slice(0, 64);

export type PublicSourcingOptions = {
  env?: NodeJS.ProcessEnv; store?: RequestFlowStore; now?: () => Date;
  sendEmail?: FlowDeps['sendEmail']; resend?: { send: ResendSend; messageIdOf: ResendMessageId };
  fetchText?: FetchText; fetchJson?: FlowDeps['fetchJson'];
};

export function createPublicMarketSourcingRouter(db: SupabaseClient | null, options: PublicSourcingOptions = {}, rateNamespace?:CounterNamespace): Router {
  const router = Router();
  const env = options.env ?? process.env;
  const deps = (): FlowDeps | null => {
    const config = requestFlowConfig(env);
    const store = options.store ?? (db ? supabaseRequestFlowStore(db) : null);
    if (!config || !store) return null;
    const live = resendSender(config.apiKey);
    return {
      store, config, env, now: options.now ?? (() => new Date()),
      sendEmail: options.sendEmail ?? (async (m) => { await live.send({ ...m, replyTo: m.from }); }),
      resend: options.resend ?? live,
      fetchText: options.fetchText ?? (async (url) => { const r = await fetch(url, { headers: { 'User-Agent': SOURCING_USER_AGENT }, signal: AbortSignal.timeout(15_000), redirect: 'error' }); return { ok: r.ok, status: r.status, text: () => r.text() }; }),
      fetchJson: options.fetchJson,
    };
  };
  const fail = (res: Response, error: unknown) => {
    if (error instanceof FlowError) return res.status(error.status).json({ code: error.code });
    return res.status(503).json({ code: 'MARKET_SOURCING_UNAVAILABLE' });
  };
  const submitLimit = routeLimiter(rateNamespace,'market-source-submit',{ windowMs: 60 * 60_000, limit: 5, standardHeaders: true, legacyHeaders: false, validate: false, keyGenerator: visitor, message: { code: 'TOO_MANY_REQUESTS' } });
  const keyLimit = routeLimiter(rateNamespace,'market-source-key',{ windowMs: 15 * 60_000, limit: 60, standardHeaders: true, legacyHeaders: false, validate: false, keyGenerator: visitor, message: { code: 'TOO_MANY_REQUESTS' } });

  // open: the request form accepts requests. ready: a request can also be carried through to a usable answer
  // (worker, sending, replies and at least one permitted supplier source), which is when Market offers "Find equipment".
  router.get('/status', async (_req, res) => {
    res.set('Cache-Control', 'public, max-age=60');
    const open = Boolean(requestFlowConfig(env));
    let ready = false;
    if (open) {
      const store = options.store ?? (db ? supabaseRequestFlowStore(db) : null);
      try { ready = Boolean(store) && sourcingCarriesThrough(env, (await store!.permittedSources()).length); } catch { ready = false; }
    }
    res.json({ open, ready, consent: SOURCING_CONSENT });
  });

  router.post('/requests', submitLimit, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const d = deps(); if (!d) return res.status(503).json({ code: 'MARKET_SOURCING_CLOSED' });
    const body = req.body ?? {};
    if (typeof body.website === 'string' && body.website) return res.status(202).json({ accepted: true }); // honeypot
    try { return res.status(202).json(await submitRequest(d, body)); } catch (error) { return fail(res, error); }
  });

  const withKey = (handler: (d: FlowDeps, id: string, key: unknown, body: Record<string, unknown>) => Promise<unknown>) => async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    const d = deps(); if (!d) return res.status(503).json({ code: 'MARKET_SOURCING_CLOSED' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    try { return res.json(await handler(d, req.params.id, body.key, body)); } catch (error) { return fail(res, error); }
  };
  router.post('/requests/:id/verify', keyLimit, withKey((d, id, key) => verifyAndSearch(d, id, key)));
  router.post('/requests/:id/view', keyLimit, withKey((d, id, key) => viewRequest(d, id, key)));
  router.post('/requests/:id/approve', keyLimit, withKey((d, id, key, body) => approveRequest(d, id, key, body)));
  router.post('/requests/:id/cancel', keyLimit, withKey((d, id, key) => cancelRequest(d, id, key)));
  return router;
}
