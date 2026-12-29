import { Link } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { CheckCheck } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { defaultPersonalPreferences, formatUserDateTime, readPersonalPreferences } from '@/lib/personal-preferences';
import { notificationRecordLink, type WorkspaceNotificationFeed } from '@/lib/workspace-notifications';
import { NotificationFeedStatus } from './WorkspaceNotificationBell';

export default function OrganizationNotificationHistory({ feed, onRetryAccess }: {
  feed: WorkspaceNotificationFeed; onRetryAccess: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [datePreferences,setDatePreferences] = useState(defaultPersonalPreferences());
  useEffect(() => {
    heading.current?.focus();
    let active = true;
    void supabase.auth.getUser().then(({data}) => {
      if (active) setDatePreferences(readPersonalPreferences(data.user?.user_metadata));
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  return <section className="panel workspace-notification-history" aria-labelledby="notification-history-title">
    <div className="panel-head"><div>
      <h1 ref={heading} tabIndex={-1} id="notification-history-title">Notification history</h1>
      <p className="muted">What you were told about recently. Reading one doesn’t finish the work.</p>
    </div></div>
    <NotificationFeedStatus feed={feed} onRetryAccess={onRetryAccess}/>
    {feed.writeError && <p role="alert">{feed.writeError}</p>}
    {feed.phase === 'ready' && <>
      <p role="status">{feed.unread.length ? feed.unread.length + ' unread' : 'You’ve read everything.'}</p>
      {feed.items.map(item => {
        const link = notificationRecordLink(item);
        const saving = feed.writing?.has(item.id);
        return <article className="notification-row" key={item.id}>
          <div><b>{item.title}</b><p>{item.body}</p>
            {item.active === false && <p className="muted">This reminder is no longer current.</p>}
            {link && <Link to={link.to}>{link.label}</Link>}
            <small>{formatUserDateTime(item.created_at,datePreferences)}</small>
          </div>
          {item.readAt ? <span className="muted">Read {formatUserDateTime(item.readAt,datePreferences)}</span>
            : <button type="button" className="button button-light" disabled={saving} onClick={() => void feed.markRead(item)}>
              <CheckCheck size={14} aria-hidden="true"/> {saving ? 'Saving…' : 'Mark as read'}
            </button>}
        </article>;
      })}
      <Link className="tap-link" to="/workspace/settings/notifications">Choose what you’re told about</Link>
    </>}
  </section>;
}
