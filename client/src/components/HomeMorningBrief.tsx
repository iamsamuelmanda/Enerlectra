import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { History, AlertCircle, ArrowRight, Banknote, Headset, MapPin, UserPlus, Wrench } from 'lucide-react';
import EllieFlowmark from '@/components/EllieFlowmark';
import { apiGet } from '@/lib/api';
import { lastLooked, rememberLooking } from '@/lib/last-looked';
import { normalizeBusinessModelKeys } from '@/lib/operating-model-blueprints';
import {
  buildMorningBriefSummary,
  formatRelativeUpdate,
  greetingForHour,
  selectUniqueSituationalCues,
  type HomeRoleMode,
  type SituationalSignal,
} from '@/lib/home-role-brief';

type BriefApiResponse = {
  organizationId: string;
  summary?: string | {
    openSituations?: number;
    activeWork?: number;
  };
  generatedAt?: string;
  counts?: {
    outOfCreditCount?: number;
    awaitingDepositCount?: number;
    activePaygoCount?: number;
    unmatchedPaymentsCount?: number;
    overduePaymentsCount?: number;
    openSituationsCount?: number;
    openWorkCount?: number;
    customerCount?: number;
    enabledCapabilityCount?: number;
  };
  /** What is different since this person last opened Home. Counts only; Ellie has the details. */
  changes?: { since: string; counts: string[]; question: string };
  situational?: {
    operatingModelLabels?: string[];
    teamStructure?: string;
    primaryRole?: string;
    enabledCapabilityCount?: number;
    signals?: SituationalSignal[];
  };
};

type Props = {
  organizationId: string;
  userId?: string;
  userName?: string;
  roleMode: HomeRoleMode;
  businessModels: readonly string[];
  enabledCapabilities: readonly string[];
  permissions: readonly string[];
  refreshKey: number;
  onOpenQuickPay: () => void;
};

export default function HomeMorningBrief({
  organizationId,
  userId,
  userName,
  roleMode,
  businessModels,
  enabledCapabilities,
  permissions,
  refreshKey,
  onOpenQuickPay,
}: Props) {
  const [data, setData] = useState<BriefApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [changes, setChanges] = useState<BriefApiResponse['changes']>();
  // Set once as Home opens: the time of the visit before this one.
  const since = useRef<string | null | undefined>(undefined);

  const pending = useRef<AbortController | null>(null);
  const load = useCallback(async (quiet = false) => {
    if (quiet && pending.current) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    if (!quiet) setLoading(true);
    setError(false);
    try {
      if (since.current === undefined) since.current = userId ? lastLooked(organizationId, userId) : null;
      // Asked once as Home opens. The quiet updates each minute do not read the whole history again.
      const response = await apiGet<BriefApiResponse>('/intelligence/ellie/brief' + (!quiet && since.current ? '?since=' + encodeURIComponent(since.current) : ''), undefined, controller.signal);
      if (controller.signal.aborted) return;
      if (response.organizationId !== organizationId) throw new Error('Workspace changed');
      setData(response);
      if (!quiet) setChanges(response.changes);
      if (userId) rememberLooking(organizationId, userId);
      setNowMs(Date.now());
    } catch {
      if (!controller.signal.aborted && !quiet) setError(true);
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }, [organizationId, userId]);

  useEffect(() => {
    void load(false);
    return () => { pending.current?.abort(); pending.current = null; };
  }, [organizationId, refreshKey, attempt, load]);

  // Update quietly in the background as time passes or when returning to this tab.
  useEffect(() => {
    const refreshQuietly = () => {
      if (document.visibilityState === 'visible') {
        setNowMs(Date.now());
        void load(true);
      }
    };
    const tick = window.setInterval(refreshQuietly, 60_000);
    document.addEventListener('visibilitychange', refreshQuietly);
    window.addEventListener('focus', refreshQuietly);
    return () => {
      window.clearInterval(tick);
      document.removeEventListener('visibilitychange', refreshQuietly);
      window.removeEventListener('focus', refreshQuietly);
    };
  }, [load]);

  const validModels = normalizeBusinessModelKeys(businessModels);
  const canRecordPaygo = enabledCapabilities.includes('PAYGO') && permissions.includes('paygo.write');
  const canAddCustomer = enabledCapabilities.includes('CUSTOMER_MANAGEMENT') && permissions.includes('customer.write');
  const canBookVisit = enabledCapabilities.includes('FIELD_SERVICE') && permissions.includes('work.execute');
  const canCheckPayments = enabledCapabilities.includes('PAYMENT_RECONCILIATION') && permissions.includes('payments.manage');
  const canOpenSupport = enabledCapabilities.includes('CUSTOMER_SUPPORT') && permissions.includes('work.execute');
  const canOpenSites = enabledCapabilities.includes('SITE_MANAGEMENT') && permissions.includes('site.read');

  const currentHour = new Date(nowMs).getHours();
  const counts = data?.counts;
  const brief = counts
    ? buildMorningBriefSummary({
        roleMode,
        businessModels: validModels,
        outOfCreditCount: counts.outOfCreditCount ?? 0,
        awaitingDepositCount: counts.awaitingDepositCount ?? 0,
        activePaygoCount: counts.activePaygoCount ?? 0,
        unmatchedPaymentsCount: counts.unmatchedPaymentsCount,
        overduePaymentsCount: counts.overduePaymentsCount,
        openSituationsCount: counts.openSituationsCount ?? 0,
        openWorkCount: counts.openWorkCount ?? 0,
        customerCount: counts.customerCount ?? 0,
        enabledCapabilityCount: counts.enabledCapabilityCount ?? enabledCapabilities.length,
        hour: currentHour,
      })
    : null;

  // Surface only missing setup and out-of-place records here so we do not duplicate Needs you queues below.
  const distinctCues = selectUniqueSituationalCues(
    (data?.situational?.signals ?? []).filter(item => item.kind === 'OUT_OF_PLACE' || item.kind === 'MISSING'),
    2,
  );

  // The authenticated Ellie endpoint returns a structured summary, not a display string.
  // Do not report organization-wide workload as a technician's assigned jobs.
  const summary = data?.summary;
  const hasBusinessOverview = roleMode === 'OWNER_OPERATOR' || roleMode === 'OPS_LEAD';
  const summaryParts: string[] = [];
  if (hasBusinessOverview && summary && typeof summary === 'object') {
    if (typeof summary.openSituations === 'number' && Number.isFinite(summary.openSituations) && summary.openSituations > 0) {
      summaryParts.push(`${summary.openSituations} open issue${summary.openSituations === 1 ? '' : 's'}`);
    }
    if (typeof summary.activeWork === 'number' && Number.isFinite(summary.activeWork) && summary.activeWork > 0) {
      summaryParts.push(`${summary.activeWork} active task${summary.activeWork === 1 ? '' : 's'}`);
    }
  }
  const fallbackHeadline = roleMode === 'FIELD_TECH'
    ? 'Your assigned visits and alerts are below.'
    : roleMode === 'FINANCE_COLLECTIONS'
      ? 'Review the payments and follow-ups that need your attention.'
      : summaryParts.length > 0
        ? summaryParts.join(' and ') + '.'
        : typeof summary === 'string' && summary.trim()
          ? summary
          : 'Review the work that needs your attention below.';

  const outstanding = [counts?.overduePaymentsCount, counts?.unmatchedPaymentsCount, counts?.outOfCreditCount, counts?.openSituationsCount, counts?.openWorkCount].some(count => (count ?? 0) > 0);
  const greeting = greetingForHour(currentHour, userName);
  const updatedLabel = formatRelativeUpdate(data?.generatedAt, nowMs);

  return (
    <section className="home-brief-card" aria-labelledby="home-live-greeting">
      <div className={`home-brief-top${error ? ' has-error' : ''}`}>
        <EllieFlowmark className="home-brief-mark" compact />
        <div className="home-brief-copy">
          <div className="home-brief-eyebrow-row">
            <span className="home-brief-eyebrow">{greeting}</span>
            {!loading && !error && (
              <span className="home-brief-live" aria-live="polite">
                {updatedLabel}
              </span>
            )}
          </div>
          <h2 id="home-live-greeting">
            {loading
              ? 'Checking what’s happening right now…'
              : error
                ? 'Could not load your live workspace update.'
                : brief?.headline || fallbackHeadline}
          </h2>
        </div>
        {error && (
          <button
            type="button"
            className="home-facelift-text-button"
            onClick={() => setAttempt(value => value + 1)}
          >
            Try again
          </button>
        )}
      </div>

      {!loading && !error && brief && brief.metrics.length > 0 && (
        <div className="home-brief-metrics" role="list" aria-label="Live business numbers">
          {brief.metrics.map(metric => {
            const inner = (
              <>
                <span className={`home-brief-metric-value${metric.tone === 'warning' ? ' is-warning' : metric.tone === 'positive' ? ' is-positive' : ''}`}>
                  {metric.value}
                </span>
                <span className="home-brief-metric-label">{metric.label}</span>
              </>
            );
            return (
              <div key={metric.id} role="listitem" className="home-brief-metric-wrap">
                {metric.href ? (
                  <Link className="home-brief-metric" to={metric.href}>
                    {inner}
                  </Link>
                ) : (
                  <div className="home-brief-metric">{inner}</div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {!loading && !error && changes && (
        <Link className="home-brief-cue-link home-brief-changes" to={'/workspace/ellie?prompt=' + encodeURIComponent(changes.question)} state={{ ask: changes.question }}>
          <History size={15} aria-hidden="true" />
          <span className="home-brief-cue-copy"><strong>Since {changes.since}:</strong> {changes.counts.join(', ')}</span>
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      )}

      {!loading && !error && distinctCues.length > 0 && (
        <ul className="home-brief-cues" aria-label="Spotted by Ellie">
          {distinctCues.map(cue => {
            const badge = cue.kind === 'MISSING'
              ? 'Setup gap'
              : cue.id === 'stock-low'
                ? 'Low stock'
                : 'Flagged';
            const content = (
              <>
                <AlertCircle size={15} className={cue.kind === 'OUT_OF_PLACE' ? 'is-anomaly' : 'is-missing'} aria-hidden="true" />
                <span className="home-brief-cue-copy">
                  <strong>{badge}:</strong> {cue.title}
                </span>
                {cue.href && <ArrowRight size={14} aria-hidden="true" />}
              </>
            );
            return (
              <li key={cue.id}>
                {cue.href ? (
                  <Link className="home-brief-cue-link" to={cue.href}>
                    {content}
                  </Link>
                ) : (
                  <div className="home-brief-cue-link">{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="home-brief-actions" aria-label="Quick actions">
        {canRecordPaygo && (
          <button type="button" className="home-brief-action is-primary" onClick={onOpenQuickPay}>
            <Banknote size={16} aria-hidden="true" />
            Record payment
          </button>
        )}
        {roleMode === 'FIELD_TECH' && canBookVisit && (
          <Link className={`home-brief-action${!canRecordPaygo ? ' is-primary' : ''}`} to="/workspace/capabilities/FIELD_SERVICE?start=1">
            <Wrench size={16} aria-hidden="true" />
            Log visit / swap
          </Link>
        )}
        {roleMode === 'FIELD_TECH' && canOpenSites && (
          <Link className="home-brief-action" to="/workspace/capabilities/SITE_MANAGEMENT">
            <MapPin size={16} aria-hidden="true" />
            Find site pin
          </Link>
        )}
        {roleMode !== 'FIELD_TECH' && (counts?.outOfCreditCount ?? 0) > 0 && enabledCapabilities.includes('PAYGO') && (
          <Link className="home-brief-action" to="/workspace/capabilities/PAYGO?filter=OUT_OF_CREDIT">
            Open out of credit
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        )}
        {roleMode !== 'FIELD_TECH' && canCheckPayments && (counts?.unmatchedPaymentsCount ?? 0) > 0 && (
          <Link className="home-brief-action" to="/workspace/capabilities/PAYMENT_RECONCILIATION">
            Match payments
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        )}
        {canAddCustomer && roleMode !== 'VIEWER' && (
          <Link className="home-brief-action" to="/workspace/capabilities/CUSTOMER_MANAGEMENT?add=1">
            <UserPlus size={15} aria-hidden="true" />
            Add customer
          </Link>
        )}
        {canOpenSupport && roleMode === 'OPS_LEAD' && (
          <Link className="home-brief-action" to="/workspace/capabilities/CUSTOMER_SUPPORT?start=1">
            <Headset size={15} aria-hidden="true" />
            Support case
          </Link>
        )}
        <Link className="home-brief-action" to={outstanding ? '/workspace/ellie?prompt=' + encodeURIComponent('What needs my attention today?') : '/workspace/ellie'}>
          {outstanding ? 'Go through these with Ellie' : 'Open Ellie'}
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}
