import { useCallback, useEffect, useRef, useState } from 'react';
import { apiGet, apiPost, ApiRequestError, getActiveOrganizationId } from './api';

export const NOTIFICATION_HISTORY = '/workspace/notifications';

export type WorkspaceNotification = {
  id: string; notification_type: string; title: string; body: string;
  active?: boolean; href?: string; created_at: string; readAt: string | null;
  notificationSource?: string;
};

type Phase = 'loading' | 'ready' | 'denied' | 'access-error' | 'offline' | 'error';
type Feed = { scope: string; phase: Phase; items: WorkspaceNotification[]; error?: string };
export type NotificationAccess = 'loading' | 'allowed' | 'denied' | 'error';
export function isUnreadNotification(item: WorkspaceNotification) {
  return item.readAt === null && item.active !== false;
}

// Follow a record link from the server only when it is one of our own record pages.
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const recordPage = (areas: string, key: string) => new RegExp('^/workspace/capabilities/(?:' + areas + ')\\?' + key + '=' + uuid + '$', 'i');
const LINKS: Record<string, [RegExp, string]> = {
  CONTRACT_ACTION_DUE: [new RegExp('^/workspace/capabilities/CONTRACT_MANAGEMENT\\?recordId=' + uuid + '&actionId=' + uuid + '$', 'i'), 'Open contract action'],
  WARRANTY_EXPIRY: [recordPage('WARRANTY', 'coverageId'), 'Open warranty'],
  EQUIPMENT_ALERT: [recordPage('MONITORING', 'recordId'), 'Open alert'],
  PORTFOLIO_REPORT_DELIVERED: [recordPage('PORTFOLIO_REPORTING', 'recordId'), 'Open report'],
  COLLECTIONS_OVERDUE: [recordPage('COLLECTIONS', 'recordId'), 'Open payment'],
  VISIT_ASSIGNED: [recordPage('FIELD_SERVICE', 'recordId'), 'Open visit'],
};
export function notificationRecordLink(item: WorkspaceNotification): { to: string; label: string } | null {
  const link = LINKS[item.notification_type];
  return link && item.active !== false && typeof item.href === 'string' && link[0].test(item.href) ? { to: item.href, label: link[1] } : null;
}

const emptyItems: WorkspaceNotification[] = [];
export function useWorkspaceNotifications(organizationId: string, userId: string, access: NotificationAccess) {
  const scope = JSON.stringify([userId, organizationId, access]);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [writeState, setWriteState] = useState<{scope: string; ids: ReadonlySet<string>; error?: string} | null>(null);
  const request = useRef(0);
  const activeScope = useRef('');
  const writing = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    if (access !== 'allowed' || !organizationId || !userId || activeScope.current !== scope
      || getActiveOrganizationId() !== organizationId) return;
    const revision = ++request.current;
    const current = () => activeScope.current === scope && revision === request.current && getActiveOrganizationId() === organizationId;
    if (!navigator.onLine) {
      setFeed({ scope, phase: 'offline', items: emptyItems });
      return;
    }
    setFeed(prev => prev?.scope === scope && prev.phase === 'ready' ? prev : { scope, phase: 'loading', items: emptyItems });
    try {
      const result = await apiGet<{ organizationId: string; notifications: WorkspaceNotification[] }>('/intelligence/ellie/notifications');
      if (!current()) return;
      if (result.organizationId !== organizationId || !Array.isArray(result.notifications)) throw new Error();
      setFeed({ scope, phase: 'ready', items: result.notifications });
    } catch (cause) {
      if (!current()) return;
      if (cause instanceof ApiRequestError && cause.status === 403) {
        setFeed({ scope, phase: 'denied', items: emptyItems });
      } else if (!navigator.onLine) {
        setFeed({ scope, phase: 'offline', items: emptyItems });
      } else {
        setFeed({ scope, phase: 'error', items: emptyItems, error:
          cause instanceof ApiRequestError && cause.status === 401
            ? 'Your session expired. Sign in again to view notifications.'
            : cause instanceof ApiRequestError && cause.code === 'ELLIE_NOTIFICATIONS_DISABLED'
              ? 'Notifications aren’t available in this workspace yet.'
              : 'Notifications couldn’t load. Try again.',
        });
      }
    }
  }, [access, organizationId, scope, userId]);

  useEffect(() => {
    activeScope.current = scope;
    writing.current = new Set();
    if (access !== 'allowed') return () => { activeScope.current = ''; request.current++; };
    void refresh();
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    const onNetwork = () => { void refresh(); };
    const timer = window.setInterval(onVisible, 60_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onNetwork);
    window.addEventListener('offline', onNetwork);
    return () => {
      activeScope.current = '';
      request.current++;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onNetwork);
      window.removeEventListener('offline', onNetwork);
    };
  }, [access, refresh, scope]);

  const visible = feed?.scope === scope ? feed : null;
  const phase: Phase = access === 'allowed' ? visible?.phase ?? 'loading'
    : access === 'error' ? 'access-error' : access;
  const items = phase === 'ready' ? visible?.items ?? emptyItems : emptyItems;
  const markRead = useCallback(async (item: WorkspaceNotification) => {
    if (access !== 'allowed' || phase !== 'ready' || !navigator.onLine || activeScope.current !== scope
      || getActiveOrganizationId() !== organizationId || !items.some(row => row.id === item.id && row.readAt === null)
      || writing.current.has(item.id)) return;
    const writes = writing.current;
    writes.add(item.id);
    setWriteState({ scope, ids: new Set(writes) });
    let error: string | undefined;
    try {
      const result = await apiPost<{ success: boolean; notificationId: string; readAt: string }>(
        '/intelligence/ellie/notifications/' + encodeURIComponent(item.id) + '/read', {}, { userId, organizationId, timeoutMs: 15_000 },
      );
      if (activeScope.current !== scope || getActiveOrganizationId() !== organizationId) return;
      if (!result.success || result.notificationId !== item.id || !Number.isFinite(Date.parse(result.readAt))) throw new Error();
      // Invalidate pre-write reads; they cannot undo a persisted read receipt.
      request.current++;
      setFeed(prev => prev?.scope === scope && prev.phase === 'ready'
        ? {...prev, items: prev.items.map(row => row.id === item.id ? {...row, readAt: result.readAt} : row)} : prev);
      void refresh();
    } catch {
      error = 'Couldn’t mark that notification as read. Try again.';
    } finally {
      writes.delete(item.id);
      if (activeScope.current === scope && getActiveOrganizationId() === organizationId) {
        setWriteState({ scope, ids: new Set(writes), error });
      }
    }
  }, [access, phase, scope, items, organizationId, userId, refresh]);

  return { phase, items, unread: items.filter(isUnreadNotification), error: visible?.error,
    writing: writeState?.scope === scope ? writeState.ids : undefined, writeError: writeState?.scope === scope ? writeState.error : undefined,
    refresh, markRead };
}
export type WorkspaceNotificationFeed = ReturnType<typeof useWorkspaceNotifications>;
