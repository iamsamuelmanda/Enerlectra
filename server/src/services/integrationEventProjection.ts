import type { SupabaseClient } from '@supabase/supabase-js';

export type ProjectedIntegrationEvent = {
  observation_id: string;
  event_id: string;
};

/**
 * Atomically creates immutable observation + normalized event records and
 * acknowledges the inbox item. An expired or superseded lease returns null.
 */
export async function projectIntegrationEvent(
  serviceDb: SupabaseClient,
  eventId: string,
  leaseToken: string,
): Promise<ProjectedIntegrationEvent | null> {
  const { data, error } = await serviceDb.rpc('project_integration_event', {
    p_event_id: eventId,
    p_lease_token: leaseToken,
  });
  if (error) throw new Error('INTEGRATION_EVENT_PROJECTION_FAILED');
  const result = Array.isArray(data) ? data[0] : null;
  if (!result?.observation_id || !result?.event_id) return null;
  return result as ProjectedIntegrationEvent;
}
