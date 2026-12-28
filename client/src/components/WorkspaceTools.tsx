import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, MapPin, MessageSquare, Plug } from 'lucide-react';
import ProviderIcon from '@/components/ProviderIcon';
import GoogleToolIcon from '@/components/GoogleToolIcon';
import { ConnectedAppItems, ConnectedAppRunner, useConnectedAppTools } from './ConnectedApps';
import { SiteLocationExplorer } from './SiteMapComponents';
import { GOOGLE_MAPS_API_KEY, type SelectedPlace } from '@/lib/google-maps';
import { listSites, type Site, type WorkspaceCapabilityRegistryEntry, type WorkspaceConnectionStatus } from '@/lib/operational-api';
import './home-facelift.css';

/**
 * Tools: the place to open an app and work in it, without starting a job first. Home and the Tools
 * page show the same list. Only tools that open here are listed; connecting one is done once, in Settings.
 */
export const MAP_TOOL_PATH = '/workspace/tools/map';
const CONNECT = '/workspace/settings/connections';

const isMessage = (item: WorkspaceCapabilityRegistryEntry) =>
  item.resourceKeys?.some(resource => ['whatsapp_messages', 'gmail_messages'].includes(resource));

type ListInput = { organizationId: string; inventory: WorkspaceCapabilityRegistryEntry[]; available: boolean; permissions: string[] };

export function useWorkspaceTools({ organizationId, inventory, available, permissions }: ListInput) {
  const canManage = permissions.includes('organization.manage');
  const connected = available ? inventory.filter(item => item.kind === 'CONNECTED' && item.authorized && item.enabled && Boolean(item.connectionId) &&
    permissions.includes(item.requiredPermission) &&
    (item.readiness === 'AVAILABLE' || (item.readiness === 'PARTIAL' && ['google.gmail', 'google.sheets'].includes(item.key)))) : [];
  const messageAccess = permissions.includes('communication.read');
  const gmail = messageAccess ? connected.filter(item => item.key === 'google.gmail' && item.resourceKeys?.includes('gmail_messages') &&
    (item.readiness === 'AVAILABLE' || item.savedOnly || canManage)) : [];
  const sheets = connected.filter(item => item.key === 'google.sheets' && (item.sheetsPicker || item.resourceKeys?.includes('google_sheets')) &&
    (item.readiness === 'AVAILABLE' || canManage));
  const canOpenMessages = messageAccess && connected.some(item => item.resourceKeys?.includes('whatsapp_messages'));
  const others = connected.filter(item => !isMessage(item) && item.key !== 'google.sheets');
  const { apps } = useConnectedAppTools(organizationId, available);
  const canOpenMap = available && Boolean(GOOGLE_MAPS_API_KEY) && permissions.includes('site.read') &&
    inventory.some(item => item.key === 'SITE_MANAGEMENT' && item.enabled && item.authorized);
  return { canManage, gmail, sheets, canOpenMessages, others, apps, canOpenMap,
    any: canOpenMessages || canOpenMap || gmail.length > 0 || sheets.length > 0 || others.length > 0 || apps.length > 0 };
}
export type WorkspaceToolSet = ReturnType<typeof useWorkspaceTools>;

export function WorkspaceToolList({ tools, showMessages = false, onOpenMessages, onOpenCapability }: {
  tools: WorkspaceToolSet; showMessages?: boolean; onOpenMessages: () => void;
  onOpenCapability: (key: string, kind: 'NATIVE' | 'CONNECTED', connectionId?: string) => void;
}) {
  const [openAppTool, setOpenAppTool] = useState<{ appId: string; tool: string } | null>(null);
  const navigate = useNavigate();
  const { gmail, sheets, others, apps, canManage } = tools;
  return <>
    <div className="home-work-group">
      <ul>
        {gmail.map(item => {
          const name = gmail.length > 1 && item.connectionName ? 'Gmail · ' + item.connectionName : 'Gmail';
          const note = item.savedOnly ? 'Saved messages available. Latest sync incomplete.' : item.readiness === 'PARTIAL' ? 'Waiting for messages to sync.' : '';
          const open = item.readiness === 'AVAILABLE' || item.savedOnly || canManage;
          const label = <span className="home-connected-tool-name"><GoogleToolIcon tool="gmail" /> {name}</span>;
          return <li key={item.key + ':' + item.connectionId}>
            {open ? <button type="button" onClick={() => onOpenCapability(item.key, 'CONNECTED', item.connectionId)}>{label}<ChevronRight size={16} aria-hidden="true" /></button> : label}
            {note && <p className="home-facelift-note">{note}</p>}
          </li>;
        })}
        {sheets.map(item => {
          const name = sheets.length > 1 && item.connectionName ? 'Google Sheets · ' + item.connectionName : 'Google Sheets';
          const note = item.sheetsPicker ? '' : item.missingWorkflows?.includes('SHEETS_RANGE_NOT_CONFIGURED') ? 'Spreadsheet editing is not enabled for this workspace.'
            : item.readiness === 'PARTIAL' ? 'The selected range has not been imported yet.' : '';
          const open = item.readiness === 'AVAILABLE' || canManage;
          const label = <span className="home-connected-tool-name"><GoogleToolIcon tool="sheets" /> {name}</span>;
          return <li key={item.key + ':' + item.connectionId}>
            {open ? <button type="button" onClick={() => onOpenCapability(item.key, 'CONNECTED', item.connectionId)}>{label}<ChevronRight size={16} aria-hidden="true" /></button> : label}
            {note && <p className="home-facelift-note">{note}</p>}
          </li>;
        })}
        {(tools.canOpenMessages || showMessages) && <li><button type="button" onClick={onOpenMessages}>
          <span><MessageSquare size={18} aria-hidden="true" /> Messages</span><ChevronRight size={16} aria-hidden="true" />
        </button></li>}
        {tools.canOpenMap && <li><button type="button" onClick={() => navigate(MAP_TOOL_PATH)}>
          <span><MapPin size={18} aria-hidden="true" /> Google Maps</span><ChevronRight size={16} aria-hidden="true" />
        </button></li>}
        {others.map(item => <li key={item.key + ':' + item.connectionId}><button type="button" onClick={() => onOpenCapability(item.key, 'CONNECTED', item.connectionId)}>
          <span aria-hidden="true" className="home-work-provider"><ProviderIcon providerKey={item.providerKey || item.key} /></span>
          <span>{item.label}{item.connectionName ? <small>{item.connectionName}</small> : null}</span><ChevronRight size={16} aria-hidden="true" />
        </button></li>)}
        <ConnectedAppItems apps={apps} open={openAppTool} onOpen={setOpenAppTool} />
      </ul>
    </div>
    <ConnectedAppRunner apps={apps} open={openAppTool} />
  </>;
}

export default function WorkspaceTools({ organizationId, inventory, inventoryStatus, permissionStatus, permissions, connections, onRetry, onOpenMessages, onOpenCapability }: {
  organizationId: string; inventory: WorkspaceCapabilityRegistryEntry[]; inventoryStatus: 'LOADING' | 'AVAILABLE' | 'UNAVAILABLE';
  permissionStatus: 'loading' | 'ready' | 'error'; permissions: string[]; connections: WorkspaceConnectionStatus[]; onRetry: () => void;
  onOpenMessages: () => void; onOpenCapability: (key: string, kind: 'NATIVE' | 'CONNECTED', connectionId?: string) => void;
}) {
  const available = inventoryStatus === 'AVAILABLE' && permissionStatus === 'ready';
  const tools = useWorkspaceTools({ organizationId, inventory, available, permissions });
  const showMessages = permissions.includes('communication.read');
  // A connected account that stopped opening would otherwise vanish from the list without a word.
  const broken = tools.canManage ? connections.filter(item => item.readiness === 'NOT_AVAILABLE' && item.status !== 'DISABLED') : [];
  const failed = inventoryStatus === 'UNAVAILABLE' || permissionStatus === 'error';
  return <section className="workspace-more workspace-tools" aria-labelledby="workspace-tools-title">
    <h1 id="workspace-tools-title">Tools</h1>
    {failed ? <><p role="alert">Couldn’t load your tools.</p><button type="button" className="button button-light" onClick={onRetry}>Try again</button></>
      : !available ? <p className="muted" role="status">Loading your tools…</p> : <>
        {tools.any || showMessages
          ? <WorkspaceToolList tools={tools} showMessages={showMessages} onOpenMessages={onOpenMessages} onOpenCapability={onOpenCapability} />
          : <p className="muted">{tools.canManage ? 'No tools connected yet.' : 'No tools are open to your role yet. Your administrator can add them.'}</p>}
        {broken.length > 0 && <div className="workspace-tools-broken" role="group" aria-label="Not opening">{broken.map(item =>
          <p key={item.connectionId}><span><b>{item.displayName}</b> isn’t opening.</span> <Link className="text-link" to={CONNECT}>Fix it</Link></p>)}</div>}
        {tools.canManage && <Link className="button button-light workspace-tools-add" to={CONNECT}><Plug size={16} aria-hidden="true" /> Connect a tool</Link>}
      </>}
  </section>;
}

/** Google Maps on its own: find a place, see your sites, get directions, or save a new site there. */
export function MapTool({ permissions }: { permissions: string[] }) {
  const navigate = useNavigate();
  const canRead = permissions.includes('site.read');
  const [sites, setSites] = useState<Site[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!canRead) return;
    let live = true;
    setFailed(false);
    listSites({ page: 1, pageSize: 100 }).then(result => { if (live) setSites(result.sites ?? []); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [canRead, attempt]);
  const saveHere = (place: SelectedPlace) => {
    const params = new URLSearchParams({ add: '1', lat: String(place.latitude), lng: String(place.longitude) });
    if (place.name) params.set('name', place.name);
    if (place.address) params.set('address', place.address);
    navigate('/workspace/capabilities/SITE_MANAGEMENT?' + params);
  };
  return <section aria-labelledby="map-tool-title">
    <Link className="tap-link" to="/workspace/tools">Back to Tools</Link>
    <header className="page-title"><div><h1 id="map-tool-title">Google Maps</h1></div></header>
    {!canRead ? <p role="status">Your role doesn’t include access to sites.</p> : !GOOGLE_MAPS_API_KEY ? <p role="status">Maps aren’t available right now.</p> : <>
      {failed && <p role="alert">Couldn’t load your saved sites. <button type="button" className="text-link" onClick={() => setAttempt(value => value + 1)}>Try again</button></p>}
      <SiteLocationExplorer savedSites={sites} canWrite={permissions.includes('site.write')} onUseLocationForSite={saveHere} />
    </>}
  </section>;
}
