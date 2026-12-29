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
    catch (error) { toast.error(error instanceof Error ? error.message : 'Couldn’t load security'); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (busy && !summary) return <section className="panel" role="status">Loading security…</section>;
  if (!summary) return <section className="panel"><h2>Security details unavailable</h2><p className="muted">We couldn’t load this. Reload the page to try again.</p><button type="button" className="button button-light" onClick={() => void load()}>Retry</button></section>;
  const active = summary.organization.status === 'ACTIVE' && summary.organization.onboarding_state === 'ACTIVE';
  return <section className="settings-single-column organization-security-center">
    <section className="panel">
      <div className="panel-head"><div><h2>{summary.organization.name}</h2><p className="muted">Who is in your workspace and what they can do.</p></div></div>
      <div className="security-status-row"><span className={active ? 'status status-success' : 'status status-danger'}>{active ? 'Active' : 'Needs attention'}</span><span className="muted">{active ? 'Your workspace is active.' : 'Finish setting up your workspace to use everything.'}</span></div>
    </section>
    <div className="settings-grid">
      <section className="panel security-summary-card"><div className="security-summary-icon"><Users size={18}/></div><h3>{summary.membership.canManage ? (summary.membership.active ?? 0) + (summary.membership.active===1?' active member':' active members') : 'Your team'}</h3>{summary.membership.canManage ? <p className="muted">{summary.membership.suspended ?? 0} suspended · {summary.membership.pendingInvitations ?? 0} pending invitations</p> : <p className="muted">Only an owner can manage the team.</p>}<button type="button" className="button button-light" onClick={() => onNavigate('people')} disabled={!summary.membership.canManage}>Manage people & roles <ArrowRight size={14}/></button></section>
      <section className="panel security-summary-card"><div className="security-summary-icon"><Activity size={18}/></div><h3>{summary.audit.readable ? (summary.audit.eventsLast30Days ?? 0) + ' changes in the last 30 days' : 'Activity log'}</h3><p className="muted">{summary.audit.readable ? <>What changed and who changed it. {summary.audit.latestEventAt ? <>Latest: {new Date(summary.audit.latestEventAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</> : 'Nothing has changed recently.'}</> : 'Your role can’t open the activity log.'}</p><button type="button" className="button button-light" onClick={() => onNavigate('audit')} disabled={!summary.audit.readable}>Open activity log <ArrowRight size={14}/></button></section>
      <section className="panel security-summary-card"><div className="security-summary-icon"><MonitorSmartphone size={18}/></div><h3>Signed-in devices</h3><p className="muted">See the phones and computers signed in to your account, and sign out any you don’t recognise.</p><button type="button" className="button button-light" onClick={() => onNavigate('sessions')}>See my devices <ArrowRight size={14}/></button></section>
      <section className="panel security-summary-card"><div className="security-summary-icon"><ShieldCheck size={18}/></div><h3>Your role: {summary.access.roles.map(role => role.charAt(0) + role.slice(1).toLowerCase().replaceAll('_', ' ')).join(', ') || 'Member'}</h3><p className="muted">What each role can see and change is listed on the Team page.</p><button type="button" className="button button-light" onClick={() => onNavigate('people')} disabled={!summary.membership.canManage}>See what roles can do <ArrowRight size={14}/></button></section>
    </div>
  </section>;
}
