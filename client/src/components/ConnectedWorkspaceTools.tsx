import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, ShieldCheck, MailOpen } from 'lucide-react';
import toast from 'react-hot-toast';
import { Link } from 'react-router-dom';
import { connectedReaderError, gmailSetupRequired } from '@/lib/connection-status';
import { listIntegrationSourceRecords, runByocSync, type IntegrationSourceRecord, type WorkspaceCapability, type WorkspaceConnectionStatus } from '@/lib/operational-api';

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const textValue = (value: unknown, max = 500): string =>
  typeof value === 'string' ? value.trim().slice(0, max) :
  typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
const messageText = (value: unknown): string => {
  const message = asObject(value);
  return textValue(message.text || message.caption || message.filename);
};
const dateLabel = (value: unknown): string => {
  const raw = textValue(value, 80);
  if (!raw) return 'Date not supplied';
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? raw : date.toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
};
function recordSummary(record: IntegrationSourceRecord): string {
  const value = asObject(record.current_normalized);
  if (record.resource_key === 'whatsapp_messages') {
    return messageText(value.message) || textValue(value.summary) || 'WhatsApp message';
  }
  return textValue(value.subject) || textValue(value.name) || textValue(value.title) ||
    textValue(value.summary) || textValue(value.snippet) || record.external_record_id;
}

function recordDetails(record: IntegrationSourceRecord): Array<[string, string]> {
  const value = asObject(record.current_normalized);
  const keys = record.resource_key === 'gmail_messages'
    ? ['from', 'to', 'date', 'snippet']
    : record.resource_key === 'whatsapp_messages'
      ? ['direction', 'origin', 'occurredAt']
      : record.resource_key === 'google_drive_files' || record.resource_key === 'google_sheets'
        ? ['mimeType', 'modifiedTime', 'firstSheetTitle', 'description']
        : ['status', 'occurredAt'];
  return keys.flatMap(key => {
    const raw = key === 'message' ? messageText(value.message) : textValue(value[key], 500);
    return raw ? [[key, raw] as [string, string]] : [];
  });
}

export default function ConnectedWorkspaceTools({ capabilities, capabilityKey, organizationId, connections = [], canManage = false, onSyncComplete, embedded = false }: { capabilities: WorkspaceCapability[]; capabilityKey: string; organizationId: string; connections?: WorkspaceConnectionStatus[]; canManage?: boolean; embedded?: boolean; onSyncComplete?: () => Promise<unknown> | unknown }) {
  const capability = capabilities.find(item => item.key === capabilityKey);
  const isGmailCapability = capabilityKey === 'google.gmail';
  const linkedGoogle = isGmailCapability ? connections.find(item => item.providerKey === 'GOOGLE_WORKSPACE' && item.status === 'ACTIVE' && item.grantedRead) : undefined;
  const setupRequired = !capability && Boolean(linkedGoogle && gmailSetupRequired(linkedGoogle));
  const connectionId = capability?.connectionId ?? linkedGoogle?.connectionId;
  const connectionName = capability?.connectionName ?? linkedGoogle?.displayName ?? 'Google Workspace';
  const [records, setRecords] = useState<IntegrationSourceRecord[]>([]);
  const [busy, setBusy] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const lastSyncAt = capability?.lastSyncAt;
  const resourceKeySignature = capability?.resourceKeys.join(',') ?? '';
  const [loadAttempt, setLoadAttempt] = useState(0);
  const reloadRecords = () => { setLoadError(''); setLoaded(false); setLoadAttempt(value => value + 1); };
  useEffect(() => {
    if (!connectionId) return;
    if (!capability) { setLoaded(true); setBusy(false); return; }
    let cancelled = false;
    const load = async () => {
      setBusy(true);
      try {
        const result = await listIntegrationSourceRecords(connectionId, resourceKeySignature.split(',').filter(Boolean));
        if (result.organizationId !== organizationId) throw new Error('Connected records belong to a different organization context');
        if (cancelled) return;
        const allowed = new Set(resourceKeySignature.split(',').filter(Boolean));
        setRecords(result.records.filter(record => allowed.has(record.resource_key)));
        setLoadError('');
        setLoaded(true);
      } catch (error) {
        if (!cancelled) {
          const message = connectedReaderError(error);
          setLoadError(message);
          toast.error(message);
        }
      } finally {
        if (!cancelled) setBusy(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [connectionId, lastSyncAt, organizationId, resourceKeySignature, isGmailCapability, capability, loadAttempt]);
  const refresh = async () => {
    if (!connectionId || setupRequired || (!capability && (!isGmailCapability || !canManage))) return;
    setBusy(true);
    try {
      const sync = isGmailCapability ? await runByocSync(connectionId) : null;
      if (sync && onSyncComplete) await onSyncComplete();
      const resourceKeys = capability?.resourceKeys ?? ['gmail_messages'];
      const result = await listIntegrationSourceRecords(connectionId, resourceKeys);
      if (result.organizationId !== organizationId) throw new Error('Connected records belong to a different organization context');
      const allowed = new Set(resourceKeys);
      setRecords(result.records.filter(record => allowed.has(record.resource_key)));
      setSelectedMessageId(null);
      setLoadError('');
      setLoaded(true);
      toast.success(sync ? `Sync ${sync.status}: ${sync.recordsSeen} messages loaded` : `${result.records.length} records refreshed`);
    } catch (error) {
      const message = connectedReaderError(error);
      setLoadError(message);
      toast.error(message);
    } finally { setBusy(false); }
  };
  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query ? records.filter(record => {
      const details = recordDetails(record).map(([, value]) => value).join(' ');
      const body = textValue(asObject(record.current_normalized).textBody, 50000);
      return (recordSummary(record) + ' ' + details + ' ' + body).toLowerCase().includes(query);
    }) : records;
  }, [records, search]);
  if (!capability && !linkedGoogle) return <section className="panel"><h2>Capability unavailable</h2><p className="muted">This capability is no longer available to your current organisation or membership.</p></section>;
  if (setupRequired) return <section className="panel">
    <h1>Gmail message reader</h1>
    {canManage ? <>
      <p>Finish Google sign-in before you can sync messages.</p>
      <Link className="button button-dark" to="/workspace/settings/connections?tool=google">Continue Google connection</Link>
    </> : <p>Ask a workspace administrator to finish connecting Google before you can read messages here.</p>}
  </section>;
  const displayLabel = capability?.label ?? 'Gmail message reader';
  return <div>
    {!embedded && capabilities.length > 0 && <nav className="workspace-tool-tabs" aria-label="Connected apps">{capabilities.map(item => <Link key={item.key} to={'/workspace/tools/' + item.key} className={item.key === capabilityKey ? 'active' : ''}>{item.label}</Link>)}</nav>}
    <div className="page-title"><div><div className="eyebrow">CONNECTED APP</div><h1>{displayLabel}</h1><p>Records from {connectionName}. Email access is read-only; connection access is managed from <Link to="/workspace/settings/connections">Connected tools</Link>.</p></div><div className="connected-tool-actions"><button className="button button-dark" onClick={() => void refresh()} disabled={busy || (!canManage && isGmailCapability)}><RefreshCw size={15}/> {busy ? 'Synchronizing…' : isGmailCapability ? (canManage ? 'Sync messages' : 'Ask an administrator to sync') : 'Refresh records'}</button></div></div>
    <div className="notice"><ShieldCheck size={17}/> {isGmailCapability ? 'Gmail messages are synchronized into Enerlectra and can be read here. Enerlectra does not send, delete or modify your email.' : 'WhatsApp messages available to this organisation are shown here. Message delivery and replies remain governed by the WhatsApp workspace.'}</div>
    <section className="panel"><div className="panel-head"><div><div className="eyebrow">SOURCE RECORDS</div><h2>{visible.length} records</h2></div><span className="status status-neutral">READ ONLY</span></div>
      <label className="field-wrap"><span className="field-label">Search connected records</span><span className="search-wrap"><Search size={15}/><input className="field" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search this connected source"/></span></label>
      {loadError ? <div className="empty-state" role="alert">{loadError} <button type="button" className="text-link" onClick={() => void reloadRecords()}>Try again</button></div> : !loaded ? <div className="empty-state" role="status">Loading messages…</div> : visible.length === 0 ? <div className="empty-state">{search.trim() ? 'No messages match that search. Try a different term.' : isGmailCapability && canManage ? 'No Gmail messages are available yet. Choose Sync messages to start the read-only sync.' : 'No synchronized records yet.'}</div> :
      <div className="queue-list">{visible.map(record => {
        const value = asObject(record.current_normalized);
        const isGmail = record.resource_key === 'gmail_messages';
        const details = recordDetails(record);
        const isSelected = selectedMessageId === record.id;
        return <article className="queue-row" key={record.id}><div className="queue-copy">
          <b>{recordSummary(record)}</b>
          <small>{isGmail ? 'Gmail message' : record.resource_key.replaceAll('_', ' ')} · Last observed {dateLabel(record.last_seen_at)}</small>
          {details.length > 0 && <span className="queue-meta">{details.map(([key, value]) => <span key={key}>{key}: {value}</span>)}</span>}
          {isGmail && <button type="button" className="text-link" onClick={() => setSelectedMessageId(isSelected ? null : record.id)}><MailOpen size={14}/> {isSelected ? 'Close message' : 'Read message'}</button>}
          {isGmail && isSelected && <div className="gmail-message-reader">
            <div><b>{textValue(value.subject) || '(No subject)'}</b></div>
            <p className="muted">From: {textValue(value.from)} · To: {textValue(value.to)} · {dateLabel(value.date || value.occurredAt)}</p>
            <div className="gmail-message-body">{textValue(value.textBody, 50000) || textValue(value.snippet) || 'No readable message body was returned by Gmail.'}</div>
            {Array.isArray(value.attachments) && value.attachments.length > 0 && <p className="muted">Attachments: {value.attachments.map(item => textValue(asObject(item).filename, 255)).filter(Boolean).join(', ')}</p>}
          </div>}
        </div></article>;
      })}</div>}
    </section><p className="muted">Last sync: {capability?.lastSyncAt ? dateLabel(capability.lastSyncAt) : 'Not recorded'}.</p>
  </div>;
}
