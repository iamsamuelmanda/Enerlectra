import type { SupabaseClient } from '@supabase/supabase-js';
import type { IntegrationInboxRecord } from './integrationEventInbox.ts';
import { projectIntegrationEvent } from './integrationEventProjection.ts';
import { startAdaptivePoller } from './adaptivePoller.ts';
import { onWorkSignal, signalWork } from './workSignal.ts';

export type ClaimedIntegrationEvent = IntegrationInboxRecord & {
  lease_token: string; lease_expires_at: string; attempt_count: number;
  payload: Record<string, unknown>; provenance: Record<string, unknown>;
  occurred_at: string; correlation_id: string | null;
};

export async function claimIntegrationEvents(serviceDb: SupabaseClient, options: {
  limit?: number; leaseSeconds?: number; maxAttempts?: number;
} = {}): Promise<ClaimedIntegrationEvent[]> {
  const { data, error } = await serviceDb.rpc('claim_integration_events', {
    p_limit: options.limit ?? 10,
    p_lease_seconds: options.leaseSeconds ?? 60,
    p_max_attempts: options.maxAttempts ?? 8,
  });
  if (error) throw new Error('INTEGRATION_EVENT_CLAIM_FAILED');
  return (data ?? []) as ClaimedIntegrationEvent[];
}

export async function acknowledgeIntegrationEvent(serviceDb: SupabaseClient, eventId: string, leaseToken: string): Promise<boolean> {
  const { data, error } = await serviceDb.rpc('acknowledge_integration_event', {
    p_event_id: eventId, p_lease_token: leaseToken,
  });
  if (error) throw new Error('INTEGRATION_EVENT_ACKNOWLEDGEMENT_FAILED');
  return data === true;
}

export async function retryIntegrationEvent(serviceDb: SupabaseClient, eventId: string, leaseToken: string, errorCode: string, options: {
  retryAfterSeconds?: number; maxAttempts?: number;
} = {}): Promise<'RETRY' | 'DEAD_LETTER' | null> {
  const { data, error } = await serviceDb.rpc('retry_integration_event', {
    p_event_id: eventId, p_lease_token: leaseToken, p_error_code: errorCode,
    p_retry_after_seconds: options.retryAfterSeconds ?? 60,
    p_max_attempts: options.maxAttempts ?? 8,
  });
  if (error) throw new Error('INTEGRATION_EVENT_RETRY_FAILED');
  return data === 'RETRY' || data === 'DEAD_LETTER' ? data : null;
}

/**
 * Projection is the success transition: the database transaction writes the
 * observation/event and acknowledges the inbox row under the same lease.
 * A null result means the lease is stale and must not be retried.
 */
export type IntegrationBatchResult = {
  claimed: number;
  projected: number;
  stale: number;
  retried: number;
  deadLettered: number;
};

export async function processIntegrationEventBatch(serviceDb: SupabaseClient, options: {
  limit?: number; leaseSeconds?: number; maxAttempts?: number; retryAfterSeconds?: number;
  onError?: (error: unknown) => void;
} = {}): Promise<IntegrationBatchResult> {
  const onError = options.onError ?? (() => undefined);
  const maxAttempts = options.maxAttempts ?? 8;
  const events = await claimIntegrationEvents(serviceDb, {
    limit: options.limit ?? 10, leaseSeconds: options.leaseSeconds ?? 60, maxAttempts,
  });
  const result: IntegrationBatchResult = {
    claimed: events.length, projected: 0, stale: 0, retried: 0, deadLettered: 0,
  };
  for (const event of events) {
    if (!event.lease_token) {
      onError(new Error('INTEGRATION_EVENT_LEASE_MISSING'));
      result.stale += 1;
      continue;
    }
    try {
      // Projection and inbox acknowledgement are one lease-fenced transaction.
      const projection = await projectIntegrationEvent(serviceDb, event.id, event.lease_token);
      if (projection) result.projected += 1;
      else result.stale += 1;
    } catch (error) {
      onError(error);
      const exponent = Math.min(Math.max((event.attempt_count ?? 1) - 1, 0), 4);
      const retryAfterSeconds = options.retryAfterSeconds ?? Math.min(60 * (2 ** exponent), 900);
      try {
        const outcome = await retryIntegrationEvent(serviceDb, event.id, event.lease_token,
          'INTEGRATION_EVENT_PROJECTION_FAILED', { retryAfterSeconds, maxAttempts });
        if (outcome === 'RETRY') result.retried += 1;
        else if (outcome === 'DEAD_LETTER') result.deadLettered += 1;
        else result.stale += 1;
      } catch (retryError) {
        // Keep payloads and provider details out of persisted error codes.
        onError(retryError);
      }
    }
  }
  return result;
}

/** Backwards-compatible count API retained for existing worker callers. */
export async function runIntegrationEventWorkerBatch(serviceDb: SupabaseClient, options: {
  limit?: number; leaseSeconds?: number; maxAttempts?: number;
  retryAfterSeconds?: number; onError?: (error: unknown) => void;
} = {}): Promise<number> {
  const result = await processIntegrationEventBatch(serviceDb, { ...options, retryAfterSeconds: options.retryAfterSeconds ?? 60 });
  return result.claimed;
}

/**
 * Single-flight loop with an immediate first poll and graceful shutdown. Polls every
 * `pollIntervalMs` while events are arriving or the server has just been written to (a provider
 * notification is an API write), and backs off to `idlePollIntervalMs` when nothing is happening.
 * Events retried after a failure are picked up on the next poll, at most `idlePollIntervalMs` late.
 */
export function startIntegrationEventWorker(serviceDb: SupabaseClient, options: {
  pollIntervalMs?: number; idlePollIntervalMs?: number; activeWindowMs?: number; batchSize?: number; leaseSeconds?: number;
  maxAttempts?: number; retryAfterSeconds?: number;
  onError?: (error: unknown) => void;
  subscribe?: (listener: (reason: string) => void) => () => void;
} = {}): () => Promise<void> {
  const pollIntervalMs = Math.max(250, options.pollIntervalMs ?? 5000);
  const onError = options.onError ?? (() => undefined);
  const poller = startAdaptivePoller({
    activeMs: pollIntervalMs,
    idleMaxMs: options.idlePollIntervalMs ?? 60_000,
    activeWindowMs: options.activeWindowMs,
    onError,
    run: async () => {
      const claimed = await runIntegrationEventWorkerBatch(serviceDb, {
        limit: options.batchSize ?? 10, leaseSeconds: options.leaseSeconds ?? 60,
        maxAttempts: options.maxAttempts ?? 8,
        retryAfterSeconds: options.retryAfterSeconds ?? 60, onError,
      });
      // Projected events can create Ellie wake-ups; let the agent worker look straight away.
      if (claimed > 0) signalWork('integration-events');
      return claimed;
    },
  });
  const unsubscribe = (options.subscribe ?? onWorkSignal)(() => poller.wake());
  return async () => {
    unsubscribe();
    await poller.stop();
  };
}
