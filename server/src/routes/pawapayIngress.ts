import {routeLimiter} from '../services/ratePolicies.js';
import type {CounterNamespace} from '../services/durableRateStore.js';
import express, { type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { SupabaseClient } from '@supabase/supabase-js';
import { receiveIntegrationEvent, type NormalizedIntegrationEvent } from '../services/integrationEventInbox.js';
import { decryptConnectorCredentials } from '../services/integrationCredentialVault.js';
import { isPawapayDepositId } from '../services/pawapayMobileMoneyAdapter.js';
import {
  PAWAPAY_PROVIDER_KEY, pawapayEnvironmentAllowed, pawapayEnvironmentOf, reconcilePawapayCollection, type PawapayConnectionRow,
} from '../services/pawapayCollections.js';

import { postProviderCollection } from '../services/providerPayments.js';
import type { FetchLike } from '../services/pawapayMobileMoneyAdapter.js';
export type PawapayIngressOptions = {
  fetchImpl?: FetchLike;
  env?: NodeJS.ProcessEnv;
  receiveEvent?: (serviceDb: SupabaseClient, input: NormalizedIntegrationEvent) => Promise<unknown>;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * pawaPay deposit callbacks, one URL per operator connection. The callback
 * body is not trusted: it only names a deposit. The status is read back from
 * pawaPay with that operator's own token before anything is recorded, so a
 * forged callback cannot mark a payment as paid.
 */
export function createPawapayIngressRouter(serviceDb: SupabaseClient, options: PawapayIngressOptions = {}, rateNamespace?:CounterNamespace) {
  const router = express.Router();
  const env = options.env ?? process.env;
  const receiveEvent = options.receiveEvent ?? receiveIntegrationEvent;
  const limiter = routeLimiter(rateNamespace,'pawapay-ingress',{
    windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'INTEGRATION_RATE_LIMITED' },
  });

  router.post('/mobile-money/pawapay/:connectionId', limiter, async (req: Request, res: Response) => {
    if (env.PAWAPAY_STOP === 'true') return res.sendStatus(404);
    const body = req.body;
    if (!UUID.test(req.params.connectionId) || !isRecord(body) || !isPawapayDepositId(body.depositId)) return res.sendStatus(400);
    const depositId = body.depositId;
    const { data, error } = await serviceDb.from('integration_connections')
      .select('id,organization_id,connector_key,provider_key,status,credential_ciphertext,access_scopes,configuration')
      .eq('id', req.params.connectionId).eq('provider_key', PAWAPAY_PROVIDER_KEY).eq('status', 'ACTIVE').maybeSingle();
    if (error) return res.sendStatus(503);
    const connection = data as PawapayConnectionRow | null;
    if (!connection || !connection.credential_ciphertext) return res.sendStatus(404);
    const environment = pawapayEnvironmentOf(connection);
    if (!environment || !pawapayEnvironmentAllowed(environment, env)) return res.sendStatus(404);
    let token: string;
    try {
      const credentials = decryptConnectorCredentials(connection.credential_ciphertext);
      if (typeof credentials.api_token !== 'string') return res.sendStatus(503);
      token = credentials.api_token;
    } catch { return res.sendStatus(503); }
    try {
      const outcome = await reconcilePawapayCollection(serviceDb, {
        organizationId: connection.organization_id, connectionId: connection.id, depositId, token, environment, fetchImpl: options.fetchImpl,
      });
      // Not one of this operator's deposits. Nothing to record.
      if (!outcome.collection) return res.sendStatus(404);
      const status = String(outcome.collection.status);
      // Recorded for every final state, not only the first change, so a retry
      // after a failed write still lands it. The event id makes it idempotent.
      if (status === 'successful' || status === 'failed') {
        await postProviderCollection(serviceDb, { organizationId: connection.organization_id, connectionId: connection.id, reference: depositId, environment, env });
        await receiveEvent(serviceDb, {
          organizationId: connection.organization_id, connectorKey: connection.connector_key,
          sourceEventId: `pawapay:${depositId}:${status}`,
          eventType: status === 'successful' ? 'mobile_money.collection.successful' : 'mobile_money.collection.failed',
          occurredAt: typeof outcome.collection.completed_at === 'string' ? outcome.collection.completed_at : new Date().toISOString(),
          payload: {
            reference: depositId, status, amount: outcome.collection.amount, currency: outcome.collection.currency,
            operator: outcome.collection.operator, providerReference: outcome.collection.provider_reference ?? null,
            failureReason: outcome.collection.failure_reason ?? null, providerStatus: outcome.state.providerStatus,
          },
          provenance: { provider: PAWAPAY_PROVIDER_KEY, connectionId: connection.id, verifiedBy: 'provider_status_lookup', environment },
        });
      }
      // A callback that arrives before pawaPay reports a final state is still
      // acknowledged; the deposit can be reconciled later from the app.
      return res.sendStatus(200);
    } catch { return res.sendStatus(503); }
  });

  return router;
}
