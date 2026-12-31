import {routeLimiter} from '../services/ratePolicies.js';
import type {CounterNamespace} from '../services/durableRateStore.js';
import express, { type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  processReceivedEmail, sourcingInboundConfig, supabaseSourcingReplyStore, verifyResendWebhook,
  type FetchLike, type SourcingReplyStore,
} from '../services/marketSourcingReplies.js';

export const MARKET_SOURCING_WEBHOOK_PATH = '/resend/market-sourcing';

export type MarketSourcingIngressOptions = {
  env?: NodeJS.ProcessEnv;
  store?: SourcingReplyStore;
  fetchImpl?: FetchLike;
  log?: (event: string, detail: Record<string, unknown>) => void;
};

/**
 * Resend email.received events for Market sourcing replies (migration 264).
 * Mounted at /api/integrations, so the full path is POST /api/integrations/resend/market-sourcing.
 * Closed (404) unless MARKET_SOURCING_INBOUND_ENABLED=true and the sourcing Resend settings exist,
 * so it does nothing until someone points a Resend webhook at it and switches it on.
 */
export function createMarketSourcingIngressRouter(serviceDb: SupabaseClient | null, options: MarketSourcingIngressOptions = {}, rateNamespace?:CounterNamespace) {
  const router = express.Router();
  const env = options.env ?? process.env;
  const log = options.log ?? (() => undefined);
  const limiter = routeLimiter(rateNamespace,'market-source-ingress',{
    windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'INTEGRATION_RATE_LIMITED' },
  });

  router.post(MARKET_SOURCING_WEBHOOK_PATH, limiter, async (req: Request, res: Response) => {
    const config = sourcingInboundConfig(env);
    if (!config) return res.sendStatus(404);
    const raw = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!raw || raw.length === 0) return res.sendStatus(400);

    const headers = {
      id: req.header('svix-id') ?? undefined,
      timestamp: req.header('svix-timestamp') ?? undefined,
      signature: req.header('svix-signature') ?? undefined,
    };
    let event: unknown;
    try {
      event = verifyResendWebhook(raw, headers, config.webhookSecret);
    } catch {
      log('market_sourcing_webhook_rejected', { reason: 'signature' });
      return res.status(401).json({ error: 'INVALID_SIGNATURE' });
    }

    const store = options.store ?? (serviceDb ? supabaseSourcingReplyStore(serviceDb) : null);
    if (!store) return res.sendStatus(503);
    try {
      const outcome = await processReceivedEmail({ store, config, fetchImpl: options.fetchImpl }, event, headers.id as string);
      if (outcome.kind === 'IGNORED') return res.status(200).json({ received: true, ignored: true });
      if (outcome.kind === 'DUPLICATE') return res.status(200).json({ received: true, duplicate: true });
      log('market_sourcing_reply_saved', outcome.match.status === 'MATCHED'
        ? { status: 'MATCHED', enquiryId: outcome.match.enquiryId }
        : { status: 'HELD', reason: outcome.match.reason });
      return res.status(200).json({ received: true, status: outcome.match.status });
    } catch (error) {
      // Non-2xx makes Resend retry; the unique email id keeps a retry from saving twice.
      const message = error instanceof Error ? error.message : 'UNKNOWN';
      log('market_sourcing_reply_failed', { error: message.slice(0, 120) });
      return res.sendStatus(message.startsWith('RESEND_RECEIVING') ? 502 : 503);
    }
  });

  return router;
}
