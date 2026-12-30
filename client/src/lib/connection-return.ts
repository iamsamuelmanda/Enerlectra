import { safeReturnPath } from './return-path';

/** Any service the connect steps can open on. */
export type ConnectProvider = 'MICROSOFT_365' | 'GOOGLE_WORKSPACE' | 'WHATSAPP_BUSINESS' | 'PAWAPAY_MOBILE_MONEY' | 'AFRICAS_TALKING_SMS' | 'PHONE_SMS_GATEWAY' | 'MCP_APP' | 'VICTRON_VRM' | 'DEYE_CLOUD';
export const CONNECTIONS_CHANGED = 'enerlectra:connections-changed';
export type ConnectionSetupProvider = 'GOOGLE_WORKSPACE' | 'WHATSAPP_BUSINESS';
type Scope = { userId: string; organizationId: string };
export type ConnectionAttempt = Scope & { provider: ConnectionSetupProvider; connectionId: string; attemptId: string; expiresAt: number; returnTo?: string };
const storageKey = (provider: ConnectionSetupProvider) => 'enerlectra:connection-attempt:v1:' + provider;
const outcome = (value: string | null) => value === 'pending' || value === 'cancelled' || value === 'retry' ? value : null;
const isAttemptId = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export function saveConnectionAttempt(storage: Storage, scope: Scope, provider: ConnectionSetupProvider, connectionId: string, attemptId: string, expiresAt: number, returnTo?: string) {
  try {
    storage.setItem(storageKey(provider), JSON.stringify({ ...scope, provider, connectionId, attemptId, expiresAt, ...(safeReturnPath(returnTo) ? { returnTo: safeReturnPath(returnTo) } : {}) }));
    return true;
  } catch { return false; }
}

export function getConnectionAttempt(storage: Storage, provider: ConnectionSetupProvider): ConnectionAttempt | null {
  try {
    const saved = JSON.parse(storage.getItem(storageKey(provider)) ?? 'null') as Partial<ConnectionAttempt> | null;
    if (!saved || saved.provider !== provider || !isAttemptId(saved.attemptId) || !saved.connectionId ||
        !saved.userId || !saved.organizationId || typeof saved.expiresAt !== 'number') return null;
    return saved as ConnectionAttempt;
  } catch { return null; }
}

export function dropConnectionAttempt(storage: Storage, attempt: ConnectionAttempt) {
  try {
    if (getConnectionAttempt(storage, attempt.provider)?.attemptId === attempt.attemptId) storage.removeItem(storageKey(attempt.provider));
  } catch { /* History is not required to finish. */ }
}

export function resolveConnectionReturn(url: URL, storage: Storage, scope: Scope, now = Date.now()) {
  const result = outcome(url.searchParams.get('connect_result'));
  if (!result) return { kind: 'NONE' as const };
  const attempt = getConnectionAttempt(storage, 'GOOGLE_WORKSPACE');
  if (!attempt || (url.searchParams.has('connect_attempt') && attempt.attemptId !== url.searchParams.get('connect_attempt')) ||
      (result === 'pending' && attempt.attemptId !== url.searchParams.get('connect_attempt'))) return { kind: 'OTHER_TAB' as const };
  if (attempt.userId !== scope.userId || attempt.organizationId !== scope.organizationId) return { kind: 'OTHER_SCOPE' as const };
  if (attempt.expiresAt <= now) return { kind: 'EXPIRED' as const, attempt };
  return { kind: result, attempt };
}

export const returnedFromConnecting = (url: URL) => Boolean(outcome(url.searchParams.get('connect_result')));

/** Google always comes back to Settings. If the person started somewhere else, send them there with the result. */
export function connectionReturnScreen(url: URL, storage: Storage): string | null {
  if (!returnedFromConnecting(url)) return null;
  const attempt = getConnectionAttempt(storage, 'GOOGLE_WORKSPACE');
  const back = safeReturnPath(attempt?.returnTo);
  const id = url.searchParams.get('connect_attempt');
  if (!attempt || !back || (id && id !== attempt.attemptId)) return null;
  const target = new URL(back, url.origin);
  target.searchParams.set('connect_result', url.searchParams.get('connect_result')!);
  if (id) target.searchParams.set('connect_attempt', id);
  return target.pathname + target.search;
}

export function connectionSetupFocus(url: URL): ConnectionSetupProvider | null {
  const key = url.searchParams.get('tool');
  return key === 'google' ? 'GOOGLE_WORKSPACE' : key === 'whatsapp' ? 'WHATSAPP_BUSINESS' : null;
}

export function setConnectionSetupFocus(provider: ConnectionSetupProvider | null, clearReturn = true) {
  const url = new URL(window.location.href);
  if (provider) url.searchParams.set('tool', provider === 'GOOGLE_WORKSPACE' ? 'google' : 'whatsapp');
  else url.searchParams.delete('tool');
  if (clearReturn) {
    url.searchParams.delete('connect_attempt');
    url.searchParams.delete('connect_result');
  }
  window.history.replaceState(window.history.state, '', url);
}
