import { withoutLiveTestSecrets } from './liveSending.js';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const CONNECTIONS_RETURN_PATH = '/workspace/settings/connections';
export const isConnectionAttemptId = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

export function connectionAuthorizationReturnUrl(
  frontend: string | undefined,
  result: 'pending' | 'cancelled' | 'retry',
  attempt?: string,
): string | null {
  if (!frontend) return null;
  try {
    const origin = new URL(frontend);
    if (origin.username || origin.password ||
        (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost','127.0.0.1'].includes(origin.hostname)))) return null;
    const url = new URL(CONNECTIONS_RETURN_PATH, origin.origin);
    url.searchParams.set('connect_result', result);
    if (attempt && isConnectionAttemptId(attempt)) url.searchParams.set('connect_attempt', attempt);
    return url.toString();
  } catch { return null; }
}

export function publicConnectionConfiguration(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const { pending_google_oauth: _google, pending_meta_signup: _meta, pending_microsoft_oauth: _microsoft, microsoft_completed_attempt: _microsoftCompleted,
    latest_google_oauth_attempt: _attempt, last_google_oauth_failure: _lastGoogleFailure, ...publicConfiguration } = value as Record<string,unknown>;
  return withoutLiveTestSecrets(publicConfiguration);
}
