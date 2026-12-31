import {routeLimiter} from '../services/ratePolicies.js';
import type {CounterNamespace} from '../services/durableRateStore.js';
import express, { type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { SupabaseClient } from '@supabase/supabase-js';
import { verifyResendWebhook, type FetchLike } from '../services/marketSourcingReplies.js';
import { demandConfig } from '../services/marketDemandIntro.js';
import { processDemandEmail, supabaseDemandStore, type DemandStore } from '../services/marketDemandWork.js';

export const MARKET_DEMAND_WEBHOOK_PATH = '/resend/market-demand';

export type MarketDemandIngressOptions = {
  env?: NodeJS.ProcessEnv;
  store?: DemandStore;
  fetchImpl?: FetchLike;
  now?: () => Date;
  log?: (event: string, detail: Record<string, unknown>) => void;
};

/**
 * Resend email.received events for the Market demand finder (migration 267): installers answering
 * an offer, and buyers answering a request for the RFQ pack. Mounted at /api/integrations, so the
 * full path is POST /api/integrations/resend/market-demand. Closed (404) unless
 * MARKET_DEMAND_INBOUND_ENABLED=true with its own Resend key, webhook secret and reply domain.
 */
export function createMarketDemandIngressRouter(serviceDb: SupabaseClient | null, options: MarketDemandIngressOptions = {}, rateNamespace?:CounterNamespace) {
  const router = express.Router();
  const env = options.env ?? process.env;
  const log = options.log ?? (() => undefined);
  const limiter = routeLimiter(rateNamespace,'market-demand-ingress',{ windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'INTEGRATION_RATE_LIMITED' } });

  router.post(MARKET_DEMAND_WEBHOOK_PATH, limiter, async (req: Request, res: Response) => {
    const config = demandConfig(env);
    if (!config.inbound) return res.sendStatus(404);
    const raw = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!raw || raw.length === 0) return res.sendStatus(400);
    const headers = { id: req.header('svix-id') ?? undefined, timestamp: req.header('svix-timestamp') ?? undefined, signature: req.header('svix-signature') ?? undefined };
    let event: unknown;
    try {
      event = verifyResendWebhook(raw, headers, config.webhookSecret as string);
    } catch {
      log('market_demand_webhook_rejected', { reason: 'signature' });
      return res.status(401).json({ error: 'INVALID_SIGNATURE' });
    }
    const store = options.store ?? (serviceDb ? supabaseDemandStore(serviceDb) : null);
    if (!store) return res.sendStatus(503);
    try {
      const outcome = await processDemandEmail({ store, config, fetchImpl: options.fetchImpl }, event, headers.id as string, (options.now ?? (() => new Date()))());
      if (outcome.kind !== 'SAVED') return res.status(200).json({ received: true, [outcome.kind.toLowerCase()]: true });
      log('market_demand_reply_saved', outcome.match.status === 'MATCHED'
        ? { kind: outcome.match.kind, status: 'MATCHED', classification: outcome.classification }
        : { kind: outcome.match.kind, status: 'HELD', reason: outcome.match.reason });
      return res.status(200).json({ received: true, status: outcome.match.status });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'UNKNOWN';
      log('market_demand_reply_failed', { error: message.slice(0, 120) });
      return res.sendStatus(message.startsWith('RESEND_RECEIVING') ? 502 : 503);
    }
  });
  return router;
}
