import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CircleCheck, Clock3, LoaderCircle, TriangleAlert } from 'lucide-react';
import { apiGet } from '@/lib/api';
import {
  selectEllieSignal, type SignalApproval, type SignalSituation, type SignalNotification,
} from '@/lib/ellie-activity-signal';
import './ellie-activity-signal.css';

const labels = {
  checking: 'Checking',
  approval: 'Needs your approval',
  urgent: 'Urgent situation',
  verified: 'Verified complete',
} as const;

const icons = {
  checking: LoaderCircle,
  approval: Clock3,
  urgent: TriangleAlert,
  verified: CircleCheck,
} as const;

type Signals = {
  approvals: SignalApproval[];
  situations: SignalSituation[];
  notifications: SignalNotification[];
};
const empty: Signals = { approvals: [], situations: [], notifications: [] };

export default function EllieActivitySignal({ organizationId, canApprove, canReadSituations, checking }: {
  organizationId: string;
  canApprove: boolean;
  canReadSituations: boolean;
  checking: boolean;
}) {
  const [snapshot, setSnapshot] = useState<({ organizationId: string; canApprove: boolean; canReadSituations: boolean } & Signals) | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!organizationId) return;
    let sequence = 0;
    let disposed = false;
    async function load<T>(path: string, key: string): Promise<T[]> {
      try {
        const result = await apiGet<Record<string, unknown>>(path);
        return result.organizationId === organizationId && Array.isArray(result[key]) ? result[key] as T[] : [];
      } catch {
        // Disabled or unavailable data cannot justify a status on its own.
        return [];
      }
    }
    async function refresh() {
      const current = ++sequence;
      const [approvals, situations, notifications] = await Promise.all([
        canApprove ? load<SignalApproval>('/agent-approvals?view=signal', 'approvals') : [],
        canReadSituations ? load<SignalSituation>('/intelligence/ellie/notifications/urgent-signal', 'attentionItems') : [],
        load<SignalNotification>('/intelligence/ellie/notifications', 'notifications'),
      ]);
      if (!disposed && current === sequence) setSnapshot({ organizationId, canApprove, canReadSituations, approvals, situations, notifications });
    }
    function onVisible() {
      if (document.visibilityState === 'visible') {
        setNow(Date.now());
        void refresh();
      }
    }
    void refresh();
    const poll = window.setInterval(onVisible, 60_000);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [organizationId, canApprove, canReadSituations]);

  useEffect(() => {
    if (!snapshot) return;
    const current = Date.now();
    const expiry = snapshot.approvals
      .map(item => Date.parse(item.expiresAt ?? ''))
      .filter(time => time > current)
      .sort((a, b) => a - b)[0];
    if (!expiry) return;
    const timeout = window.setTimeout(() => setNow(Date.now()), Math.min(60_000, expiry - current + 10));
    return () => window.clearTimeout(timeout);
  }, [snapshot, now]);

  const data = snapshot?.organizationId === organizationId && snapshot.canApprove === canApprove
    && snapshot.canReadSituations === canReadSituations ? snapshot : empty;
  const signal = selectEllieSignal({ ...data, checking }, Math.max(now, Date.now()));
  const Icon = signal && icons[signal.kind];
  return <span className={'ellie-activity-signal' + (signal ? ' ellie-activity-' + signal.kind : ' ellie-activity-idle')}>
    <span className="ellie-activity-announcement" role="status" aria-atomic="true">
      {signal ? 'Ellie: ' + labels[signal.kind] : ''}
    </span>
    {signal && Icon && ('href' in signal
      ? <Link to={signal.href}><Icon aria-hidden="true" size={15}/>{labels[signal.kind]}</Link>
      : <span aria-hidden="true"><Icon aria-hidden="true" size={15}/>{labels[signal.kind]}</span>)}
  </span>;
}
