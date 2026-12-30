import { useState } from 'react';
import { ArrowRight, MessageSquare, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { WorkspaceCapability, WorkspaceConnectionStatus } from '@/lib/operational-api';
import ConnectTool from './ConnectTool';
import ConnectedWorkspaceTools from './ConnectedWorkspaceTools';
import CommunicationHistory from './CommunicationHistory';
import ProviderIcon from './ProviderIcon';
import InboxConversations from './InboxConversations';
import './workspace-work.css';
import { isWorkspaceMessageCapability } from '@/lib/workspace-message-sources';

export { isWorkspaceMessageCapability };

type Props = {
  organizationId: string;
  userId: string;
  permissions: string[];
  capabilities: WorkspaceCapability[];
  connections: WorkspaceConnectionStatus[];
  status: 'LOADING' | 'AVAILABLE' | 'UNAVAILABLE';
  canManage: boolean;
  capabilityKey?: string;
  connectionId?: string | null;
  onRetry: () => void;
  onRefresh: () => Promise<unknown> | unknown;
};

export default function WorkspaceMessages({ organizationId, userId, permissions, capabilities, connections, status, canManage, capabilityKey, connectionId, onRetry, onRefresh }: Props) {
  const [refreshing, setRefreshing] = useState(false);
  const [gmailSync, setGmailSync] = useState<{connectionId:string;status:string}|null>(null);
  const canReadRelationships = permissions.includes('relationship.read');
  const showingRelationships = capabilityKey === 'relationships';
  const directProvider = capabilityKey === 'google.gmail' ? 'Gmail' : capabilityKey === 'whatsapp.inbox' ? 'WhatsApp Business' : undefined;
  // The shared inbox offers all sources; a directly opened tool only offers its own accounts.
  const sources = capabilities.filter(isWorkspaceMessageCapability).filter(source => !directProvider || source.key === capabilityKey);
  const selected = sources.find(source => source.key === capabilityKey && (connectionId ? source.connectionId === connectionId : sources.filter(item => item.key === capabilityKey).length === 1));
  // Settings can open the exact Gmail account before its first sync to allow a deliberate sync.
  // Never use this fallback to show records or silently select among several accounts.
  const gmailCandidates = connections.filter(item => item.providerKey === 'GOOGLE_WORKSPACE' && item.status === 'ACTIVE' && item.grantedRead);
  const pendingGmail = !selected && canManage && capabilityKey === 'google.gmail'
    ? gmailCandidates.find(item => connectionId ? item.connectionId === connectionId : gmailCandidates.length === 1)
    : undefined;
  const hasUnreadyMessaging = connections.some(item => ['WHATSAPP_BUSINESS', 'GOOGLE_WORKSPACE'].includes(item.providerKey) && item.readiness !== 'AVAILABLE');

  const showGmailWarning = !selected && capabilityKey==='google.gmail' &&
    gmailSync?.connectionId === (connectionId || pendingGmail?.connectionId) &&
    gmailSync?.status === 'PARTIAL';
  const gmailWarning = showGmailWarning ? <p role="status">Gmail was checked, but some messages still need to be matched to the right contacts.</p> : null;

  function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    void Promise.resolve(onRetry()).finally(() => setRefreshing(false));
  }

  if (!permissions.includes('communication.read')) return <section className="panel">
    <h1>{directProvider ?? 'Messages'}</h1><p role="status">Your role doesn’t include access to messages. Ask a workspace administrator if you need it for your work.</p>
    <Link className="tap-link" to="/workspace">Back to Home</Link>
  </section>;
  if (showingRelationships) return <section className="workspace-messages">
    <Link className="tap-link" to="/workspace/messages">Back to Messages</Link>
    {canReadRelationships ? <CommunicationHistory key={organizationId+':relationships'} permissions={permissions} scope={{ organizationId, userId }} relationshipsOnly/>
      : <p role="status">Your role doesn’t include access to relationship activity. Ask a workspace administrator if you need it.</p>}
  </section>;
  if (status === 'LOADING') return <section className="panel" aria-busy="true"><h1>{directProvider ?? 'Messages'}</h1>{gmailWarning}<p role="status">Checking your connected message sources…</p></section>;
  if (status === 'UNAVAILABLE') return <section className="panel"><h1>{directProvider ?? 'Messages'}</h1>{gmailWarning}<p role="alert">Could not check your message sources.</p><button type="button" className="button button-light" disabled={refreshing} onClick={refresh}><RefreshCw size={15}/> Try again</button></section>;

  const notReady = <section className="panel">
        <MessageSquare size={20} aria-hidden="true"/>
        <h2>{capabilityKey ? (capabilityKey === 'google.gmail' ? 'Gmail' : capabilityKey === 'whatsapp.inbox' ? 'WhatsApp' : 'This inbox') + ' isn’t connected yet' : sources.length ? 'Choose an inbox' : hasUnreadyMessaging ? 'Messages aren’t ready yet' : 'No messages yet'}</h2>
        <p>{capabilityKey && sources.length ? 'Choose an inbox above.' : sources.length ? 'Choose an inbox above to see its messages.' : canManage ? 'Connect ' + (capabilityKey === 'google.gmail' ? 'Gmail' : capabilityKey === 'whatsapp.inbox' ? 'WhatsApp' : 'WhatsApp or Gmail') + ' and your messages open here.' : 'Ask your workspace owner to connect ' + (directProvider ?? 'WhatsApp or Gmail') + '.'}</p>
        {canManage && (!sources.length || capabilityKey) && <ConnectTool label={capabilityKey === 'google.gmail' ? 'Connect Gmail' : capabilityKey === 'whatsapp.inbox' ? 'Connect WhatsApp' : 'Connect a tool'} provider={capabilityKey === 'google.gmail' ? 'GOOGLE_WORKSPACE' : capabilityKey === 'whatsapp.inbox' ? 'WHATSAPP_BUSINESS' : undefined}/>}
      </section>;
  return <div className="workspace-messages">
    {directProvider ? <><Link className="tap-link" to="/workspace">Back to Home</Link>
      <header className="page-title"><div><h1>{directProvider}</h1></div></header></>
      : <header className="page-title"><div><h1>Messages</h1><p>Every customer conversation in one place. Reply right where the message is.</p></div></header>}
    {gmailWarning}
    {selected?.savedOnly && !selected.signInNeeded && <p role="status">Showing saved Gmail messages. The latest sync didn’t finish.</p>}
    {(!directProvider ? sources.length > 0 : !selected && !pendingGmail && sources.length > 0) && <nav aria-label="Message sources" className={'home-tool-list' + (selected ? ' is-switch' : '')}>
      {sources.map(source => <Link className="home-tool-card workspace-work-link" key={source.key+':'+source.connectionId}
        aria-current={selected === source ? 'page' : undefined}
        to={'/workspace/messages/' + encodeURIComponent(source.key) + '?connection=' + encodeURIComponent(source.connectionId)}>
        <ProviderIcon providerKey={source.providerKey}/><span className="home-tool-copy"><strong>{source.providerKey === 'WHATSAPP_BUSINESS' ? 'WhatsApp Business' : source.providerKey === 'GOOGLE_WORKSPACE' ? 'Gmail' : source.label}</strong><small>{source.connectionName}</small></span><ArrowRight size={15}/>
      </Link>)}
    </nav>}
    {selected && !selected.resourceKeys.includes('gmail_messages') ?
      <InboxConversations key={organizationId + ':whatsapp'} scope={{ organizationId, userId }} permissions={permissions} channel="WHATSAPP"/> :
    selected ?
      <CommunicationHistory key={userId+':'+organizationId+':'+selected.connectionId} permissions={permissions} scope={{ organizationId, userId }}
        inbox={selected} canManage={canManage} onSyncComplete={syncStatus=>{
          setGmailSync({connectionId:selected.connectionId,status:syncStatus});
          return onRefresh();
        }}/> : pendingGmail ?
      <ConnectedWorkspaceTools key={organizationId+':'+pendingGmail.connectionId} organizationId={organizationId} capabilities={[]} capabilityKey="google.gmail" connections={[pendingGmail]} canManage={canManage} onSyncComplete={onRetry} embedded/> :
      !capabilityKey && sources.length > 0 ? <InboxConversations key={organizationId} scope={{ organizationId, userId }} permissions={permissions}/> :
      !capabilityKey ? <InboxConversations key={organizationId} scope={{ organizationId, userId }} permissions={permissions} emptyFallback={notReady}/> :
      notReady}
    {!capabilityKey && canReadRelationships && <p className="muted messages-notes-link">Notes from calls and meetings are kept separately: <Link to="/workspace/messages/relationships">Call and meeting notes</Link></p>}
  </div>;
}
