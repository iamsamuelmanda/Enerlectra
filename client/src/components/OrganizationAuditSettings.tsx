import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiGet } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import { defaultPersonalPreferences, formatUserDateTime, readPersonalPreferences } from '@/lib/personal-preferences';

type AuditRecord = {
  id: string;
  actor_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  outcome: string;
  reason: string | null;
  correlation_id: string | null;
  occurred_at: string;
  actor_name?: string | null;
};

// "PAYGO_ACCOUNTS_IMPORTED" reads "Pay-as-you-go accounts imported".
const WORDS: Record<string, string> = { paygo: 'pay-as-you-go', organization: 'business', organisation: 'business', context: 'settings', capability: 'work area', capabilities: 'work areas', ellie: 'Ellie', party: 'contact', relationship: 'role', native: '' };
function sentence(value: string): string {
  const words = value.toLowerCase().split('_').filter(Boolean).map(word => WORDS[word] ?? word).filter(Boolean).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export default function OrganizationAuditSettings() {
  const [datePreferences,setDatePreferences] = useState(defaultPersonalPreferences());
  useEffect(() => { void supabase.auth.getUser().then(({data}) => setDatePreferences(readPersonalPreferences(data.user?.user_metadata))); }, []);
  const [records, setRecords] = useState<AuditRecord[]>([]);
  const [busy, setBusy] = useState(true);
  const load = useCallback(async () => {
    setBusy(true);
    try {
      const result = await apiGet<{ records: AuditRecord[] }>('/organization/audit?limit=50');
      setRecords(result.records || []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load audit history');
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  return <section className="panel organization-audit-settings">
    <div className="panel-head">
      <div>
        <p className="muted">Every important change in your workspace, with who made it and when.</p>
      </div>
      <button type="button" className="button button-light" onClick={() => void load()} disabled={busy}>
        <RefreshCw size={15} className={busy ? 'spin' : ''}/> Refresh
      </button>
    </div>
    {busy ? <p className="muted" role="status">Loading audit history…</p> : records.length === 0
      ? <div className="empty-state">Nothing has been recorded yet.</div>
      : <div className="member-list">{records.map(record => <article className="member-row" key={record.id}>
          <div>
            <b>{sentence(record.action)}</b>
            <p className="muted">{[formatUserDateTime(record.occurred_at,datePreferences), record.actor_id ? record.actor_name || 'Someone who has left the business' : 'Enerlectra', record.outcome && record.outcome !== 'SUCCESS' ? 'Did not complete' : ''].filter(Boolean).join(' · ')}</p>
            {record.reason ? <p className="muted">{record.reason}</p> : null}
          </div>
        </article>)}</div>}
    <p className="muted">Showing the latest 50 changes.</p>
  </section>;
}
