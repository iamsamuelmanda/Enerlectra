import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { getOrganizationContext, updateOrganizationContext, type OrganizationOperatingContext } from '@/lib/operational-api';

const CONSEQUENCE_CLASSES = [
  { key: 'OPERATIONAL', label: 'Suggest work', description: 'Follow-ups, visits and changes Ellie thinks your business needs' },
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

  if (loading) return <section className="panel settings-single-column"><p className="muted">Loading Ellie’s settings…</p></section>;
  if (loadError) return <section className="panel settings-single-column"><div className="notice">{loadError}</div><button type="button" className="button button-light" onClick={() => void load()}>Retry</button></section>;
  if (!canManage) return <section className="panel settings-single-column"><div className="notice">Only an owner can change what Ellie may do.</div></section>;

  return <section className="panel settings-single-column">
    
    <h2>What Ellie may do</h2>
    <p className="muted">Choose whether Ellie can suggest work for your team.</p>
    <div className="notice"><b>A person always decides.</b> Ellie can suggest, but nothing happens until someone on your team approves it.</div>
    <div className="settings-list">
      {CONSEQUENCE_CLASSES.map(item => <label className="settings-row" key={item.key}>
        <span><b>{item.label}</b><small>{item.description}</small></span>
        <span className="settings-toggle"><input type="checkbox" checked={!blocked.includes(item.key)} onChange={event => toggle(item.key, !event.target.checked)} aria-label={'Let Ellie '+item.label.toLowerCase()}/><span>{blocked.includes(item.key) ? 'Off' : 'On, with approval'}</span></span>
      </label>)}
    </div>
    <div className="button-row"><button type="button" className="button button-dark" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</button><button type="button" className="button button-light" disabled={saving} onClick={() => void load()}>Reload</button></div>
  </section>;
}
