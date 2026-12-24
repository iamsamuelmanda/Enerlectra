import {Link} from 'react-router-dom';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiGet, apiPost } from '@/lib/api';
import toast from 'react-hot-toast';

type RoutineWork = {
  id: string;
  title: string;
  workType: string;
  status: string;
  priority: string;
  assignedActorId: string | null;
  dueAt: string | null;
  overdue: boolean;
  evidenceRef: string;
};
type EllieNotification = { id: string; notification_type: string; title: string; body: string; source_event_id: string | null; agent_run_id: string | null; active?:boolean; href?:string; created_at: string; readAt: string | null };
type Brief = {
  organizationId: string;
  summary: {
    activeWork?: number | null;
    openSituations?: number | null;
    routineWorkInMotion: number | null;
    unassignedRoutineWork: number | null;
    overdueRoutineWork: number | null;
  };
  attentionItems?: Array<{ id: string; title: string; severity: string; status: string }>;
  routineWork: RoutineWork[];
  generatedAt: string;
};

export default function EllieWorkspacePresence({ organizationId, canReadBrief, onAskEllie }: { organizationId: string; canReadBrief: boolean; onAskEllie: (message: string) => void }) {
  const [brief, setBrief] = useState<Brief | null>(null);
  const [notifications, setNotifications] = useState<EllieNotification[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const requestVersion = useRef(0);
  const knownNotificationIds = useRef<Set<string>>(new Set());
  const notificationFeedInitialized = useRef(false);

  const refreshNotifications = useCallback(async () => {
    if (!organizationId || !canReadBrief) return;
    const version = requestVersion.current;
    try {
      const result = await apiGet<{ organizationId: string; notifications: EllieNotification[] }>('/intelligence/ellie/notifications');
      if (version !== requestVersion.current || result.organizationId !== organizationId) return;
      const incoming = (result.notifications || []).filter(item => !item.readAt && item.active!==false&&!knownNotificationIds.current.has(item.id));
      if (notificationFeedInitialized.current) incoming.forEach(item => toast(item.title, { duration: 6500 }));
      knownNotificationIds.current = new Set((result.notifications || []).map(item => item.id));
      notificationFeedInitialized.current = true;
      setNotifications(result.notifications || []);
    } catch {
      // The operational brief remains available if notification delivery is not deployed yet.
    }
  }, [organizationId, canReadBrief]);

  const markRead = useCallback(async (id: string) => {
    const version = requestVersion.current;
    try {
      const result = await apiPost<{ success: boolean; readAt: string }>('/intelligence/ellie/notifications/' + id + '/read', {});
      if (version !== requestVersion.current || !result.success) return;
      setNotifications(current => current.map(item => item.id === id ? { ...item, readAt: result.readAt } : item));
    } catch {
      // Keep the notification unread when the server cannot persist the read receipt.
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!organizationId || !canReadBrief) return;
    const version = ++requestVersion.current;
    setBusy(true);
    try {
      const next = await apiGet<Brief>('/intelligence/ellie/brief');
      if (version !== requestVersion.current) return;
      if (next.organizationId !== organizationId) throw new Error('The returned briefing belongs to a different organization.');
      setBrief(next);
      setError('');
    } catch (cause) {
      if (version !== requestVersion.current) return;
      setError(cause instanceof Error ? cause.message : 'Ellie could not refresh the operational review.');
    } finally {
      if (version === requestVersion.current) setBusy(false);
    }
  }, [organizationId, canReadBrief]);

  useEffect(() => {
    requestVersion.current += 1;
    setBrief(null);
    setNotifications([]);
    knownNotificationIds.current = new Set();
    notificationFeedInitialized.current = false;
    setError('');
    if (!canReadBrief || !organizationId) return;
    void refresh();
    void refreshNotifications();
    const interval = window.setInterval(() => { void refresh(); void refreshNotifications(); }, 60000);
    return () => window.clearInterval(interval);
  }, [organizationId, canReadBrief, refresh, refreshNotifications]);

  if (!organizationId || !canReadBrief) return null;
  const items = brief?.routineWork ?? [];
  const situations = brief?.attentionItems ?? [];
  const unreadCount = notifications.filter(item => !item.readAt&&item.active!==false).length;

  return <section className="ellie-operational-review" aria-label="Ellie’s view of current work">
      <header><div><span className="home-overline">ELLIE’S VIEW</span><h3>What needs attention</h3></div><button type="button" aria-label="Refresh Ellie’s work review" onClick={() => void refresh()} disabled={busy}><RefreshCw size={14}/>{busy ? 'Refreshing…' : 'Refresh'}</button></header>
      {error ? <p className="ellie-workspace-error">{error}</p> : !brief ? <p className="ellie-workspace-muted">{busy ? 'Reviewing saved operational records…' : 'No briefing is available yet.'}</p> : <>
        <div className="ellie-workspace-summary">
          <span><b>{brief.summary.activeWork ?? '—'}</b><small>Active work, all types</small></span>
          <span><b>{brief.summary.routineWorkInMotion ?? '—'}</b><small>Independent active work</small></span>
          <span><b>{brief.summary.openSituations ?? '—'}</b><small>Open situations</small></span>
        </div>
        {notifications.length > 0 && <div className="ellie-workspace-list">
          <div className="ellie-workspace-section-label">NOTIFICATIONS · {unreadCount} UNREAD</div>
          {notifications.slice(0, 8).map(item => <article key={item.id} className={item.readAt ? 'ellie-notification read' : 'ellie-notification'}>
            <span className={'ellie-work-dot ' + (item.readAt ? '' : 'attention')}/>
            <div><b>{item.title}</b><small>{item.body}</small>{item.href&&<Link className="button button-light" to={item.href}>Open action</Link>}{item.active===false&&<small>This reminder is no longer current.</small>}<small>{new Date(item.created_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</small></div>
            {!item.readAt && <button type="button" className="ellie-notification-read" onClick={() => void markRead(item.id)}>Mark read</button>}
          </article>)}
        </div>}
        {brief.summary.openSituations != null && <div className="ellie-workspace-list">
          <div className="ellie-workspace-section-label">OPEN SITUATIONS</div>
          {situations.length ? situations.slice(0, 8).map(item => <article key={item.id}>
            <span className={'ellie-work-dot ' + (['HIGH', 'CRITICAL'].includes(item.severity) ? 'attention' : '')}/>
            <div><Link className="button button-light" to={'/workspace/situation/' + encodeURIComponent(item.id)}>{item.title}</Link>
              <small>{item.status.replaceAll('_', ' ').toLowerCase()} · {item.severity.toLowerCase()} severity</small></div>
          </article>) : <p className="ellie-workspace-muted">No open situations in this view.</p>}
        </div>}
        <div className="ellie-workspace-list">
          <div className="ellie-workspace-section-label">INDEPENDENT ROUTINE WORK</div>
          {brief.summary.routineWorkInMotion != null && <p className="ellie-workspace-muted">{brief.summary.unassignedRoutineWork} unassigned · {brief.summary.overdueRoutineWork} overdue</p>}
          {items.length ? items.slice(0, 8).map(item => <article key={item.id}>
            <span className={'ellie-work-dot ' + (item.overdue || item.priority === 'URGENT' ? 'attention' : '')}/>
            <div><b>{item.title || item.workType.replaceAll('_', ' ')}</b><small>{item.status.replaceAll('_', ' ').toLowerCase()} · {item.assignedActorId ? 'Assigned' : 'Needs an owner'}</small>{item.dueAt && <small>{item.overdue ? 'Overdue · ' : 'Due · '}{new Date(item.dueAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</small>}</div>
            <span className="ellie-work-priority">{item.priority}</span>
            <button type="button" className="ellie-review-handoff" onClick={() => onAskEllie(`Help me review this work: ${item.title || item.workType.replaceAll('_', ' ')}. Current status: ${item.status.replaceAll('_', ' ')}. Priority: ${item.priority}. ${item.assignedActorId ? 'It has an owner.' : 'It needs an owner.'} ${item.dueAt ? `Due: ${new Date(item.dueAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}.` : ''}`)}>Discuss with Ellie</button>
          </article>) : <p className="ellie-workspace-muted">{brief.summary.routineWorkInMotion == null ? 'Your role cannot view work counts.' : brief.summary.routineWorkInMotion ? 'No independent work in this preview. Open the Work list to see all items.' : 'No independent routine work is currently in the review queue.'}</p>}
        </div>
        <footer>Based on saved organisation records · Refreshed {new Date(brief.generatedAt).toLocaleTimeString()}</footer>
      </>}
  </section>;
}
