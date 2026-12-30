import ConnectTool from './ConnectTool';
import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search, ShieldCheck, MailOpen } from 'lucide-react';
import toast from 'react-hot-toast';
import { Link } from 'react-router-dom';
import { connectedReaderError, gmailSetupRequired } from '@/lib/connection-status';
import { listIntegrationSourceRecords, type IntegrationSourceRecord, type WorkspaceCapability, type WorkspaceConnectionStatus } from '@/lib/operational-api';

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
  const connectionName = capability?.connectionName ?? linkedGoogle?.displayName ?? 'Google';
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
  useEffect(()=>{
    if(!isGmailCapability||!connectionId||setupRequired)return;
    let running=false;
    const tick=async()=>{
      if(running||document.visibilityState!=='visible')return;
      running=true;
      try {await onSyncComplete?.();} finally {running=false;}
    };
    const timer=setInterval(()=>void tick().catch(()=>undefined),30000);
    const visibility=()=>{void tick().catch(()=>undefined);};
    document.addEventListener('visibilitychange',visibility);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visibility);};
  },[isGmailCapability,connectionId,setupRequired,onSyncComplete]);
  const refresh = async () => {
    if (!connectionId || setupRequired || !capability || isGmailCapability) return;
    setBusy(true);
    try {
      const resourceKeys = capability?.resourceKeys ?? ['gmail_messages'];
      const result = await listIntegrationSourceRecords(connectionId, resourceKeys);
      if (result.organizationId !== organizationId) throw new Error('Connected records belong to a different organization context');
      const allowed = new Set(resourceKeys);
      setRecords(result.records.filter(record => allowed.has(record.resource_key)));
      setSelectedMessageId(null);
      setLoadError('');
      setLoaded(true);
      toast.success(`${result.records.length} records refreshed`);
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
  if (!capability && !linkedGoogle) {
    const google = capabilityKey.startsWith('google');
    const name = google ? 'Gmail' : capabilityKey.startsWith('whatsapp') ? 'WhatsApp' : 'This tool';
    return <section className="panel"><h1>{name} isn’t connected yet</h1>
      {canManage ? <><p className="muted">Connect it once and your team can use it here and in their work.</p><p><ConnectTool label={'Connect ' + (name === 'This tool' ? 'a tool' : name)} provider={google ? 'GOOGLE_WORKSPACE' : name === 'WhatsApp' ? 'WHATSAPP_BUSINESS' : undefined} className="button button-dark"/></p></>
        : <p className="muted">Ask your workspace owner to connect it.</p>}</section>;
  }
  if (setupRequired) return <section className="panel">
    {embedded?<h2>Connect Gmail</h2>:<h1>Gmail</h1>}
    {canManage ? <>
      <p>Finish Google sign-in before your messages can open here.</p>
      <ConnectTool label="Continue Google connection" provider="GOOGLE_WORKSPACE" className="button button-dark"/>
    </> : <p>Ask a workspace administrator to finish connecting Google before you can read messages here.</p>}
  </section>;
  const displayLabel = capability?.label ?? 'Gmail';
  return <div>
    {!embedded && capabilities.length > 0 && <nav className="workspace-tool-tabs" aria-label="Connected apps">{capabilities.map(item => <Link key={item.key} to={'/workspace/tools/' + item.key} className={item.key === capabilityKey ? 'active' : ''}>{item.label}</Link>)}</nav>}
    <div className="page-title"><div>{embedded?<h2>{displayLabel}</h2>:<h1>{displayLabel}</h1>}<p>Messages from {connectionName}.</p></div>{!isGmailCapability&&<div className="connected-tool-actions"><button className="button button-dark" onClick={() => void refresh()} disabled={busy}><RefreshCw size={15}/> {busy ? 'Checking…' : 'Refresh'}</button></div>}</div>
    <div className="notice"><ShieldCheck size={17}/> {isGmailCapability ? 'Read your Gmail messages here. Nothing on this page changes or deletes them.' : 'Read your WhatsApp messages here. Reply from Messages.'}</div>
    <section className="panel"><div className="panel-head"><h2>{visible.length} {visible.length === 1 ? 'message' : 'messages'}</h2></div>
      <label className="field-wrap"><span className="field-label">Search messages</span><span className="search-wrap"><Search size={15}/><input className="field" value={search} onChange={event => setSearch(event.target.value)} placeholder="Name, subject or words in the message"/></span></label>
      {loadError ? <div className="empty-state" role="alert">{loadError} <button type="button" className="text-link" onClick={() => void reloadRecords()}>Try again</button></div> : !loaded ? <div className="empty-state" role="status">Loading messages…</div> : visible.length === 0 ? <div className="empty-state">{search.trim() ? 'No messages match that search. Try a different term.' : isGmailCapability && canManage ? 'No Gmail messages are available yet. New email appears automatically.' : 'No messages yet.'}</div> :
      <div className="queue-list">{visible.map(record => {
        const value = asObject(record.current_normalized);
        const isGmail = record.resource_key === 'gmail_messages';
        const details = recordDetails(record);
        const isSelected = selectedMessageId === record.id;
        return <article className="queue-row" key={record.id}><div className="queue-copy">
          <b>{recordSummary(record)}</b>
          <small>{isGmail ? 'Gmail message' : record.resource_key.replaceAll('_', ' ')} · {dateLabel(record.last_seen_at)}</small>
          {details.length > 0 && <span className="queue-meta">{details.map(([key, value]) => <span key={key}>{key}: {value}</span>)}</span>}
          {isGmail && <button type="button" className="text-link" onClick={() => setSelectedMessageId(isSelected ? null : record.id)}><MailOpen size={14}/> {isSelected ? 'Close message' : 'Read message'}</button>}
          {isGmail && isSelected && <div className="gmail-message-reader">
            <div><b>{textValue(value.subject) || '(No subject)'}</b></div>
            <p className="muted">From: {textValue(value.from)} · To: {textValue(value.to)} · {dateLabel(value.date || value.occurredAt)}</p>
            <div className="gmail-message-body">{textValue(value.textBody, 50000) || textValue(value.snippet) || 'This message has no text.'}</div>
            {Array.isArray(value.attachments) && value.attachments.length > 0 && <p className="muted">Attachments: {value.attachments.map(item => textValue(asObject(item).filename, 255)).filter(Boolean).join(', ')}</p>}
          </div>}
        </div></article>;
      })}</div>}
    </section><p className="muted">Last sync: {capability?.lastSyncAt ? dateLabel(capability.lastSyncAt) : 'Not recorded'}.</p>
  </div>;
}
