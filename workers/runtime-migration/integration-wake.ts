import type { SupabaseClient } from '@supabase/supabase-js';
import { processIntegrationEventBatch } from '../../server/src/services/integrationEventWorker.js';

// Wake messages never contain customer data or authority to select a tenant.
// The canonical inbox RPC claims the allowed work using a durable, expiring lease.
export async function runIntegrationWake(db: SupabaseClient) {
  const result = await processIntegrationEventBatch(db, {
    limit: 5, leaseSeconds: 60, maxAttempts: 8,
  });
  const accounted = result.projected + result.stale + result.retried + result.deadLettered;
  // If a projection failed and retry persistence itself failed, do not ack the wake.
  // A future wake (scheduled fallback) can recover expired database leases.
  if (accounted !== result.claimed) throw new Error('INTEGRATION_WAKE_UNACCOUNTED');
  return result;
}

export type Wake = { version: 1; kind: 'integration-events' };
export function isIntegrationWake(value: unknown): value is Wake {
  if (!value || typeof value !== 'object') return false;
  const record=value as Record<string,unknown>;
  return Object.keys(record).length===2 && record.version===1 && record.kind==='integration-events';
}
