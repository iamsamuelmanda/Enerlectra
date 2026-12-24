import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { getOrganizationContext, updateOrganizationContext, type OrganizationOperatingContext } from '@/lib/operational-api';

const CONSEQUENCE_CLASSES = [
  { key: 'OPERATIONAL', label: 'Operational proposals', description: 'Evidence-backed follow-up work and operational changes currently proposed by Ellie' },
] as const;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export default function EllieGovernanceSettings() {
  const [context, setContext] = useState<OrganizationOperatingContext | null>(null);
  const [blocked, setBlocked] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [canManage, setCanManage] = useState(false);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const result = await getOrganizationContext();
      setContext(result.operatingContext);
      setCanManage(result.canManage);
      const policy = asRecord(result.operatingContext.policies?.ellie_governance);
      const value = policy.blockedConsequenceClasses;
      setBlocked(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load Ellie governance settings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const toggle = (key: string, checked: boolean) => {
    setBlocked(current => checked
      ? [...new Set([...current, key])]
      : current.filter(item => item !== key));
  };

  const save = async () => {
    if (!context || !canManage || saving) return;
    setSaving(true);
    try {
      const currentPolicies = context.policies ?? {};
      const policies = Object.entries(currentPolicies)
        .filter(([key]) => key !== 'ellie_governance')
        .map(([key, value]) => ({ key, value: asRecord(value) }));
      policies.push({ key: 'ellie_governance', value: { blockedConsequenceClasses: blocked } });
      const statuses = context.capabilityStatuses ?? Object.fromEntries(
        context.capabilities.map(key => [key, 'ENABLED' as const]),
      );
      const capabilities = Object.entries(statuses).map(([key, status]) => ({
        key,
        status,
        configuration: context.capabilityConfiguration?.[key] ?? {},
      }));
      const result = await updateOrganizationContext({
        profileName: context.profileName || 'Operating profile',
        profileConfiguration: context.profileConfiguration ?? {},
        capabilities,
        policies,
      });
      setContext(result.operatingContext);
      toast.success('Ellie governance policy saved.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save Ellie governance policy');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <section className="panel settings-single-column"><p className="muted">Loading Ellie governance settings…</p></section>;
  if (loadError) return <section className="panel settings-single-column"><div className="notice">{loadError}</div><button type="button" className="button button-light" onClick={() => void load()}>Retry</button></section>;
  if (!canManage) return <section className="panel settings-single-column"><div className="notice">Your membership does not grant permission to change Ellie governance policies.</div></section>;

  return <section className="panel settings-single-column">
    
    <h2>Autonomy and action controls</h2>
    <p className="muted">Choose whether Ellie is allowed to propose operational follow-up actions for this organisation. Blocked classes are stopped by the server before an Ellie action proposal is created.</p>
    <div className="notice"><b>Human approval remains mandatory.</b> Every consequential Ellie action that is not blocked still requires a separate authorised human decision before execution. These controls do not grant Ellie autonomous execution rights.</div>
    <div className="settings-list">
      {CONSEQUENCE_CLASSES.map(item => <label className="settings-row" key={item.key}>
        <span><b>{item.label}</b><small>{item.description}</small></span>
        <span className="settings-toggle"><input type="checkbox" checked={!blocked.includes(item.key)} onChange={event => toggle(item.key, !event.target.checked)} aria-label={'Allow Ellie to propose '+item.label+' actions'}/><span>{blocked.includes(item.key) ? 'Blocked' : 'Allowed with approval'}</span></span>
      </label>)}
    </div>
    <p className="muted">Ellie currently proposes operational follow-up actions only. Additional consequence classes will appear here when the corresponding agent capabilities are introduced. Human-created work remains governed by normal organisation permissions and approval workflow.</p>
    <div className="button-row"><button type="button" className="button button-dark" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save Ellie policy'}</button><button type="button" className="button button-light" disabled={saving} onClick={() => void load()}>Reload</button></div>
  </section>;
}
