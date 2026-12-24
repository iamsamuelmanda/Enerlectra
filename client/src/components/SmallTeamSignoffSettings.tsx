import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { getOrganizationContext, updateOrganizationContext, type OrganizationOperatingContext } from '@/lib/operational-api';

const POLICY_KEY = 'small_team_signoff';

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Lets a small team allow owners and managers to accept commissioning tests they ran themselves. */
export default function SmallTeamSignoffSettings() {
  const [context, setContext] = useState<OrganizationOperatingContext | null>(null);
  const [commissioning, setCommissioning] = useState(false);
  const [stockCount, setStockCount] = useState(false);
  const [savedStockCount, setSavedStockCount] = useState(false);
  const [saved, setSaved] = useState(false);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const result = await getOrganizationContext();
      const value = asRecord(result.operatingContext.policies?.[POLICY_KEY]).commissioning === true;
      const counts = asRecord(result.operatingContext.policies?.[POLICY_KEY]).stock_count === true;
      setStockCount(counts); setSavedStockCount(counts);
      setContext(result.operatingContext);
      setCanManage(result.canManage);
      setCommissioning(value);
      setSaved(value);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load sign-off settings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (!context || !canManage || saving) return;
    setSaving(true);
    try {
      // Policies are saved one key at a time; other policies are left as they are.
      const statuses = context.capabilityStatuses ?? Object.fromEntries(context.capabilities.map(key => [key, 'ENABLED' as const]));
      const result = await updateOrganizationContext({
        profileName: context.profileName || 'Operating profile',
        profileConfiguration: context.profileConfiguration ?? {},
        capabilities: Object.entries(statuses).map(([key, status]) => ({ key, status, configuration: context.capabilityConfiguration?.[key] ?? {} })),
        policies: [{ key: POLICY_KEY, value: { commissioning, stock_count: stockCount } }],
      });
      setContext(result.operatingContext);
      setSaved(commissioning); setSavedStockCount(stockCount);
      toast.success('Sign-off settings saved.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save sign-off settings');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <section className="panel settings-single-column"><p className="muted" role="status">Loading sign-off settings…</p></section>;
  if (loadError) return <section className="panel settings-single-column"><div className="notice" role="alert">{loadError}</div><button type="button" className="button button-light" onClick={() => void load()}>Try again</button></section>;
  if (!canManage) return null;

  return <section className="panel settings-single-column" aria-labelledby="small-team-signoff-title">
    
    <h2 id="small-team-signoff-title">Small-team sign-off</h2>
    <p className="muted">By default, commissioning tests and stock counts must be approved by someone who did not do them. If your team is too small for that, you can let owners and managers approve their own.</p>
    <div className="settings-list">
      <label className="settings-row">
        <span><b>Owners and managers may accept their own commissioning tests</b><small>Each self-accepted handover is marked as such in its record, so it is always clear that no second person checked it.</small></span>
        <span className="settings-toggle"><input type="checkbox" checked={commissioning} disabled={saving} onChange={event => setCommissioning(event.target.checked)} aria-label="Allow owners and managers to accept their own commissioning tests"/><span>{commissioning ? 'Allowed' : 'Second person required'}</span></span>
      </label>
      <label className="settings-row">
        <span><b>Owners and managers may approve their own stock counts</b><small>The count still records who counted and who approved, so it is clear when one person did both.</small></span>
        <span className="settings-toggle"><input type="checkbox" checked={stockCount} disabled={saving} onChange={event => setStockCount(event.target.checked)} aria-label="Allow owners and managers to approve their own stock counts"/><span>{stockCount ? 'Allowed' : 'Second person required'}</span></span>
      </label>
    </div>
    <div className="button-row"><button type="button" className="button button-dark" disabled={saving || (commissioning === saved && stockCount === savedStockCount)} onClick={() => void save()}>{saving ? 'Saving…' : 'Save sign-off setting'}</button></div>
  </section>;
}
