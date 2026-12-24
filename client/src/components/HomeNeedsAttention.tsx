import { useEffect, useState } from 'react';
import { ArrowRight, ClipboardCheck, TriangleAlert, UserRoundCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiGet } from '@/lib/api';
import { selectEllieSignal, type SignalApproval } from '@/lib/ellie-activity-signal';

const assignments = '/capability-operations/native-responsibilities';
const monitoring = '/capability-operations/monitoring/attention';
const approvals = '/agent-approvals?view=signal';
const monitoringPath = '/workspace/capabilities/MONITORING';

export const responsibilityWritePermissions: Readonly<Record<string, string>> = {
  CUSTOMER_SUPPORT: 'work.execute', FIELD_SERVICE: 'work.execute',
  PAYMENT_RECONCILIATION: 'organization.manage', WARRANTY: 'work.execute',
  CUSTOMER_MANAGEMENT: 'customer.write',
};

type More = { key: string; label: string; href: string };
type Assignment = { id: string; capability: string; capabilityLabel: string; title: string; nextStep: string; href: string; dueAt?: string | null };
// "Overdue since 17 Dec" or "Due 19 Dec"; nothing when no date was set.
const dueText = (dueAt?: string | null) => { if (!dueAt) return ''; const date = new Date(dueAt); if (Number.isNaN(date.getTime())) return ''; const day = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); return date.getTime() < Date.now() ? 'Overdue since ' + day : 'Due ' + day; };
type Native = { organizationId: string; items: Assignment[]; more: More[] };
type Alert = { id: string; title: string; severity: string; nextStep: string; href: string };
type AlertList = { items: Alert[]; more: boolean };
type Monitor = AlertList & { organizationId: string; routing?: AlertList };
type Approvals = { organizationId: string; approvals: SignalApproval[] };
type AttentionRow = { key: string; href: string; title: string; description: string; kind: 'assignment' | 'monitoring' | 'approval'; urgent?: boolean };
type Feed<T> = { state: 'idle' | 'loading' | 'error' } | { state: 'ready'; value: T };

function useAttentionFeed<T extends { organizationId: string }>(organizationId: string, path: string | null, attempt: number, valid: (result: T) => boolean): Feed<T> {
  const [snapshot, setSnapshot] = useState<{ organizationId: string; path: string; attempt: number; feed: Feed<T> } | null>(null);
  useEffect(() => {
    if (!path || !organizationId) return;
    let active = true;
    let version = 0;
    const commit = (feed: Feed<T>) => setSnapshot({ organizationId, path, attempt, feed });
    async function load() {
      const request = ++version;
      commit({ state: 'loading' });
      try {
        const result = await apiGet<T>(path!);
        if (!active || request !== version) return;
        commit(result.organizationId === organizationId && valid(result) ? { state: 'ready', value: result } : { state: 'error' });
      } catch {
        if (active && request === version) commit({ state: 'error' });
      }
    }
    const onVisibility = () => { if (document.visibilityState === 'visible') void load(); };
    void load();
    document.addEventListener('visibilitychange', onVisibility);
    return () => { active = false; document.removeEventListener('visibilitychange', onVisibility); };
  }, [organizationId, path, attempt, valid]);

  if (!path) return { state: 'idle' };
  return snapshot?.organizationId === organizationId && snapshot.path === path && snapshot.attempt === attempt
    ? snapshot.feed : { state: 'loading' };
}

const validNative = (value: Native) => Array.isArray(value.items) && Array.isArray(value.more);
const validMonitor = (value: Monitor) => Array.isArray(value.items) && (!value.routing || Array.isArray(value.routing.items));
const validApprovals = (value: Approvals) => Array.isArray(value.approvals);
const rowIcons = { assignment: UserRoundCheck, monitoring: TriangleAlert, approval: ClipboardCheck };
const initialLimit = 3;

type Props = { organizationId: string; assignmentCapabilities: readonly string[]; otherAttentionAreas: readonly string[]; canReadMonitoring: boolean; canRouteMonitoring: boolean; canApprove: boolean };

export default function HomeNeedsAttention({ organizationId, assignmentCapabilities, otherAttentionAreas, canReadMonitoring, canRouteMonitoring, canApprove }: Props) {
  const [attempts, setAttempts] = useState({ native: 0, monitor: 0, approval: 0 });
  const [expanded, setExpanded] = useState(false);
  const [expandedFeed, setExpandedFeed] = useState(false);
  const [now, setNow] = useState(Date.now);
  const native = useAttentionFeed<Native>(organizationId, assignmentCapabilities.length ? assignments + (expandedFeed ? '?expanded=true' : '') : null, attempts.native, validNative);
  const monitor = useAttentionFeed<Monitor>(organizationId, canReadMonitoring ? monitoring : null, attempts.monitor, validMonitor);
  const approval = useAttentionFeed<Approvals>(organizationId, canApprove ? approvals : null, attempts.approval, validApprovals);
  const rows: AttentionRow[] = [];
  const more: More[] = [];
  const signal = approval.state === 'ready' ? selectEllieSignal({ approvals: approval.value.approvals, checking: false, situations: [], notifications: [] }, Math.max(now, Date.now())) : null;
  useEffect(() => {
    if (approval.state !== 'ready') return;
    const current = Date.now();
    const expiry = approval.value.approvals.map(item => Date.parse(item.expiresAt ?? '')).filter(time => time > current).sort((a, b) => a - b)[0];
    if (!expiry) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(60_000, expiry - current + 10));
    return () => window.clearTimeout(timer);
  }, [approval, now]);

  if (monitor.state === 'ready') {
    const monitorView = monitor.value;
    const add = (items: Alert[], routing: boolean) => items.forEach(item => {
      const urgent = ['HIGH', 'CRITICAL'].includes(item.severity);
      rows.push({ key: 'monitoring:'+item.id, href: item.href, kind: 'monitoring', urgent, title: item.title,
        description: ['Monitoring', urgent ? item.severity === 'CRITICAL' ? 'Critical' : 'High priority' : '', routing ? '' : 'Assigned to you', item.nextStep].filter(Boolean).join(' · ') });
    });
    add(monitorView.items, false);
    if (canRouteMonitoring && monitorView.routing) add(monitorView.routing.items, true);
    if (monitorView.more || (canRouteMonitoring && monitorView.routing?.more)) more.push({ key: 'MONITORING', label: 'Monitoring', href: monitoringPath });
  }
  if (signal?.kind === 'approval') rows.push({ key: 'approvals', href: signal.href, kind: 'approval', title: 'Approval required', description: 'Review the pending action before it runs.' });
  if (native.state === 'ready') {
    rows.push(...native.value.items.filter(item => assignmentCapabilities.includes(item.capability)).map(item => ({ key: item.capability+':'+item.id, href: item.href, kind: 'assignment' as const, title: item.title,
      description: [item.capabilityLabel, dueText(item.dueAt) || 'Assigned to you', item.nextStep].filter(Boolean).join(' · ') })));
    more.push(...native.value.more.filter(source => assignmentCapabilities.includes(source.key)));
  }
  const priority = (row: AttentionRow) => row.urgent ? 0 : row.kind === 'approval' ? 1 : row.kind === 'assignment' ? 2 : 3;
  const uniqueRows = [...new Map(rows.map(row => [row.href, row])).values()].sort((a, b) => priority(a) - priority(b));
  const availableRows = expanded ? uniqueRows : uniqueRows.slice(0, initialLimit);
  const hasMoreJobs = more.some(source => source.key === 'WORK');
  const loading = [native, monitor, approval].some(feed => feed.state === 'loading');
  const feeds = {
    native: { state: native.state, label: 'assignments' },
    monitor: { state: monitor.state, label: 'monitoring alerts' },
    approval: { state: approval.state, label: 'approvals' },
  };
  const failed = (Object.keys(feeds) as (keyof typeof feeds)[]).filter(key => feeds[key].state === 'error');
  const enabled = [assignmentCapabilities.length > 0, canReadMonitoring, canApprove].some(Boolean);
  function retryFailed() {
    setAttempts(current => ({
      native: current.native + Number(failed.includes('native')),
      monitor: current.monitor + Number(failed.includes('monitor')),
      approval: current.approval + Number(failed.includes('approval')),
    }));
  }
  return <section className="home-facelift-lead-section" aria-labelledby="home-attention">
    <h2 id="home-attention">Needs you</h2>
    {availableRows.length > 0 && <ul className="home-facelift-list">{availableRows.map((row,index) => {
      const Icon = rowIcons[row.kind];
      const lead = index === 0 && (row.urgent || row.kind === 'assignment' || row.kind === 'approval');
      const label = row.urgent ? 'Priority alert' : row.kind === 'approval' ? 'Decision needed' : 'Next for you';
      return <li key={row.key}><Link to={row.href} className={'home-facelift-row'+(row.urgent ? ' home-facelift-urgent' : '')+(lead ? ' cp-attention-lead' : '')}>
        <Icon size={19} aria-hidden="true"/><span>{lead && <small className="cp-attention-label">{label}</small>}<strong>{row.title}</strong><small>{row.description}</small></span><ArrowRight size={17} aria-hidden="true"/>
      </Link></li>;
    })}</ul>}
    {loading && <p role="status" className="home-facelift-note">Checking what needs your attention…</p>}
    {failed.length > 0 && <p role="alert" className="home-facelift-note">Could not check {failed.map(key => feeds[key].label).join(', ')}. <button type="button" className="home-facelift-text-button" onClick={retryFailed}>Try again</button></p>}
    {!loading && !failed.length && !availableRows.length && !more.length && <div className="cp-clear-state"><span className="cp-clear-mark" aria-hidden="true">{enabled ? '✓' : '–'}</span><p className="home-facelift-note">{enabled ? 'No items in the checks shown here.' : 'Home has no attention feeds for your access.'}</p></div>}
    {otherAttentionAreas.length > 0
      ? <p className="home-facelift-note">Home doesn’t check every work area. Open {new Intl.ListFormat('en').format(otherAttentionAreas)} under Work areas for deadlines and follow-ups.</p>
      : enabled && <p className="home-facelift-note">This list only includes checks available on Home. Check your work areas for other updates.</p>}
    {(uniqueRows.length > initialLimit || hasMoreJobs || expanded) && <button type="button" className="home-facelift-text-button" aria-expanded={expanded} onClick={() => { if (!expanded && hasMoreJobs) setExpandedFeed(true); setExpanded(value => !value); }}>{expanded ? 'Show fewer' : 'Show more'}</button>}
    {expanded && hasMoreJobs && expandedFeed && <p className="home-facelift-note">More assigned jobs exist than can fit in this list. Complete or review the jobs shown first, or open the relevant work area.</p>}
    {more.length > 0 && (expanded || uniqueRows.length <= initialLimit) && <ul className="home-facelift-source-links">{more.filter(source => source.key !== 'WORK').map(source => <li key={source.key}><Link to={source.href}>See more in {source.label}</Link></li>)}</ul>}
  </section>;
}
