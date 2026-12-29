import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Bell, X } from 'lucide-react';
import {
  isUnreadNotification, notificationRecordLink, NOTIFICATION_HISTORY,
  type WorkspaceNotificationFeed,
} from '@/lib/workspace-notifications';
import PhoneAlerts from './PhoneAlerts';
import './workspace-notifications.css';

export function NotificationFeedStatus({ feed, compact, onRetryAccess }: {
  feed: WorkspaceNotificationFeed; compact?: boolean; onRetryAccess?: () => void;
}) {
  if (feed.phase === 'loading') return <p role="status">Loading notifications…</p>;
  if (feed.phase === 'denied') return <p>This role can’t view workspace notifications. Ask a workspace administrator if you need access.</p>;
  if (feed.phase === 'offline') return <p role="status">You’re offline. Reconnect to see the latest notifications.</p>;
  if (feed.phase === 'access-error') return <div><p role="alert">We couldn’t check your notification access.</p>{onRetryAccess && <button type="button" onClick={onRetryAccess}>Try again</button>}</div>;
  if (feed.phase === 'error') return <div><p role="alert">{feed.error}</p><button type="button" onClick={() => void feed.refresh()}>Try again</button></div>;
  if (!feed.items.length) return <p>No notifications yet.</p>;
  if (compact && !feed.unread.length) return <p>No unread recent notifications.</p>;
  return null;
}

export default function WorkspaceNotificationBell({ feed }: { feed: WorkspaceNotificationFeed }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const location = useLocation();
  useEffect(() => { setOpen(false); }, [location.pathname, location.search]);
  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    function onPointer(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !root.current?.contains(document.activeElement)) return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  // Someone working in Enerlectra hears about a visit as it arrives, not when they next look at the bell.
  const told = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (feed.phase !== 'ready') return;
    const visits = feed.unread.filter(item => item.notification_type === 'VISIT_ASSIGNED').map(item => [item.id + item.created_at, item] as const);
    if (told.current) for (const [key, item] of visits) if (!told.current.has(key)) toast(item.title, { duration: 8000 });
    told.current = new Set([...(told.current ?? []), ...visits.map(([key]) => key)]);
  }, [feed.phase, feed.unread]);
  const unread = feed.unread.length;
  const name = unread ? 'Notifications, unread recent updates' : 'Notifications';
  return <div className="workspace-notification-bell" ref={root} onBlur={event => {
    if (event.relatedTarget && !root.current?.contains(event.relatedTarget as Node)) setOpen(false);
  }}>
    <button className="workspace-notification-trigger" ref={trigger} type="button" aria-label={name}
      title="Notifications" aria-expanded={open} aria-controls={open ? panelId : undefined}
      onClick={() => { if (!open) void feed.refresh(); setOpen(!open); }}>
      <Bell size={20} strokeWidth={1.8} aria-hidden="true"/>
      {unread > 0 && <span aria-hidden="true" className="workspace-notification-dot"/>}
    </button>
    {open && <section className="workspace-notification-preview" id={panelId} aria-labelledby={panelId + '-title'}>
      <header><h2 id={panelId + '-title'}>Notifications</h2><button ref={closeButton} type="button"
        aria-label="Close notifications" onClick={() => {setOpen(false); trigger.current?.focus();}}><X size={18} aria-hidden="true"/></button></header>
      <NotificationFeedStatus feed={feed} compact/>
      {feed.phase === 'ready' && feed.unread.length > 0 && <ul>
        {feed.items.filter(isUnreadNotification).slice(0, 4).map(item => {
          const link = notificationRecordLink(item);
          return <li key={item.id}>{link
            ? <Link to={link.to}><strong>{item.title}</strong><span>{item.notification_type === 'VISIT_ASSIGNED' ? item.body + ' ' : ''}{link.label}</span></Link>
            : <><strong>{item.title}</strong>{item.notification_type === 'VISIT_ASSIGNED' && <span>{item.body}</span>}</>}</li>;
        })}
      </ul>}
      <PhoneAlerts offerOnly/>
      <Link className="workspace-notification-all" to={NOTIFICATION_HISTORY} onClick={() => setOpen(false)}>View notification history</Link>
    </section>}
  </div>;
}
