import { useCallback, useEffect, useState } from 'react';
import { Activity, ArrowRight, ShieldCheck, Users, MonitorSmartphone } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiGet } from '@/lib/api';

type SecuritySummary = {
  organization: { id: string; name: string; status: string; onboarding_state: string; created_at: string };
  membership: { active?: number; suspended?: number; pendingInvitations?: number; canManage: boolean };
  audit: { readable: boolean; eventsLast30Days?: number; latestEventAt?: string | null };
  access: { roles: string[]; permissions: string[] };
  limitation: string;
};

export default function OrganizationSecurityCenter({ onNavigate }: { onNavigate: (section: string) => void }) {
  const [summary, setSummary] = useState<SecuritySummary | null>(null);
  const [busy, setBusy] = useState(true);
  const load = useCallback(async () => {
    setBusy(true);
    try { setSummary(await apiGet<SecuritySummary>('/organization/security')); }
    catch (error) { toast.error(error instanceof Error ? error.message : 'Could not load organisation security overview'); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (busy && !summary) return <section className="panel" role="status">Loading organisation security overview…</section>;
  if (!summary) return <section className="panel"><h2>Security details unavailable</h2><p className="muted">We couldn’t load this. Reload the page to try again.</p><button type="button" className="button button-light" onClick={() => void load()}>Retry</button></section>;
  const active = summary.organization.status === 'ACTIVE' && summary.organization.onboarding_state === 'ACTIVE';
  return <section className="settings-single-column organization-security-center">
    <section className="panel">
      <div className="panel-head"><div><h2>{summary.organization.name}</h2><p className="muted">Who is in your workspace and what they can do.</p></div></div>
      <div className="security-status-row"><span className={active ? 'status status-success' : 'status status-danger'}>{active ? 'Active' : 'Needs attention'}</span><span className="muted">Organisation lifecycle status</span></div>
    </section>
    <div className="settings-grid">
      <section className="panel security-summary-card"><div className="security-summary-icon"><Users size={18}/></div><h3>{summary.membership.canManage ? (summary.membership.active ?? 0) + (summary.membership.active===1?' active member':' active members') : 'Membership controls restricted'}</h3>{summary.membership.canManage ? <p className="muted">{summary.membership.suspended ?? 0} suspended · {summary.membership.pendingInvitations ?? 0} pending invitations</p> : <p className="muted">Your role does not grant membership administration access.</p>}<button type="button" className="button button-light" onClick={() => onNavigate('people')} disabled={!summary.membership.canManage}>Manage people & roles <ArrowRight size={14}/></button></section>
      <section className="panel security-summary-card"><div className="security-summary-icon"><Activity size={18}/></div><h3>{summary.audit.readable ? (summary.audit.eventsLast30Days ?? 0) + ' recorded events' : 'Audit access restricted'}</h3><p className="muted">{summary.audit.readable ? <>Events recorded in the last 30 days. Historical coverage depends on event emitters. {summary.audit.latestEventAt ? <>Latest: {new Date(summary.audit.latestEventAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</> : 'No recent event timestamp returned.'}</> : 'Your role does not grant audit history access.'}</p><button type="button" className="button button-light" onClick={() => onNavigate('audit')} disabled={!summary.audit.readable}>View audit history <ArrowRight size={14}/></button></section>
      <section className="panel security-summary-card"><div className="security-summary-icon"><MonitorSmartphone size={18}/></div><h3>Signed-in devices</h3><p className="muted">Review and revoke sessions associated with your own account. This is account-level, not organisation-wide.</p><button type="button" className="button button-light" onClick={() => onNavigate('sessions')}>Review my sessions <ArrowRight size={14}/></button></section>
      <section className="panel security-summary-card"><div className="security-summary-icon"><ShieldCheck size={18}/></div><h3>{summary.access.roles.join(', ') || 'Active member'}</h3><p className="muted">{summary.access.permissions.length} effective permissions in this organisation.</p><button type="button" className="button button-light" onClick={() => onNavigate('people')} disabled={!summary.membership.canManage}>Review role permissions <ArrowRight size={14}/></button></section>
    </div>
    <div className="notice"><ShieldCheck size={17}/>{summary.limitation}</div>
  </section>;
}
