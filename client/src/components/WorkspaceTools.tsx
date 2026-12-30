import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, MapPin, MessageSquare } from 'lucide-react';
import ConnectTool from './ConnectTool';
import { connectionSettingsPath, type ConnectProvider } from '@/lib/connection-return';
import ProviderIcon from '@/components/ProviderIcon';
import GoogleToolIcon from '@/components/GoogleToolIcon';
import { ConnectedAppItems, ConnectedAppRunner, useConnectedAppTools } from './ConnectedApps';
import { SiteLocationExplorer } from './SiteMapComponents';
import { GOOGLE_MAPS_API_KEY, type SelectedPlace } from '@/lib/google-maps';
import { listSites, type Site, type WorkspaceCapabilityRegistryEntry, type WorkspaceConnectionStatus } from '@/lib/operational-api';
import './home-facelift.css';

/**
 * Tools: open an app from Home and work in it, without starting a job first. Only tools that open here are listed; connecting one is done once, in Settings.
 */
export const MAP_TOOL_PATH = '/workspace/tools/map';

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
  const whatsapp = messageAccess ? connected.find(item => item.key === 'whatsapp.inbox' && item.resourceKeys?.includes('whatsapp_messages')) : undefined;
  const canOpenMessages = messageAccess && (gmail.length > 0 || Boolean(whatsapp));
  const others = connected.filter(item => !isMessage(item) && item.key !== 'google.sheets' && item.key !== 'google.calendar');
  const calendars = connected.filter(item => item.key === 'google.calendar');
  const { apps } = useConnectedAppTools(organizationId, available);
  const canOpenMap = available && Boolean(GOOGLE_MAPS_API_KEY) && permissions.includes('site.read') &&
    inventory.some(item => item.key === 'SITE_MANAGEMENT' && item.enabled && item.authorized);
  return { ready: available, canManage, gmail, whatsapp, sheets, calendars, canOpenMessages, others, apps, canOpenMap,
    any: canOpenMessages || canOpenMap || gmail.length > 0 || sheets.length > 0 || calendars.length > 0 || others.length > 0 || apps.length > 0 };
}
export type WorkspaceToolSet = ReturnType<typeof useWorkspaceTools>;

export function WorkspaceToolList({ tools, onOpenMessages, onOpenCapability }: {
  tools: WorkspaceToolSet; onOpenMessages: () => void;
  onOpenCapability: (key: string, kind: 'NATIVE' | 'CONNECTED', connectionId?: string) => void;
}) {
  const [openAppTool, setOpenAppTool] = useState<{ appId: string; tool: string } | null>(null);
  const navigate = useNavigate();
  const { gmail, whatsapp, sheets, others, apps, canManage } = tools;
  return <>
    <div className="home-work-group">
      <ul>
        {gmail.map(item => {
          const name = gmail.length > 1 && item.connectionName ? 'Gmail · ' + item.connectionName : 'Gmail';
          const note = item.signInNeeded ? (canManage ? '' : 'New email isn’t coming in. Ask the owner to sign in to Google again.') : item.savedOnly ? 'Saved messages available. Latest sync incomplete.' : item.readiness === 'PARTIAL' ? 'Waiting for messages to sync.' : '';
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
        {tools.calendars.map(item => <li key={item.key + ':' + item.connectionId}><button type="button" onClick={() => onOpenCapability(item.key, 'CONNECTED', item.connectionId)}>
          <span className="home-connected-tool-name"><GoogleToolIcon tool="calendar" /> {tools.calendars.length > 1 && item.connectionName ? 'Google Calendar · ' + item.connectionName : 'Google Calendar'}</span><ChevronRight size={16} aria-hidden="true" />
        </button></li>)}
        {whatsapp && <li><button type="button" onClick={() => onOpenCapability(whatsapp.key, 'CONNECTED', whatsapp.connectionId)}>
          <span className="home-connected-tool-name"><span className="home-work-provider" aria-hidden="true"><ProviderIcon providerKey="WHATSAPP_BUSINESS" /></span> WhatsApp Business</span><ChevronRight size={16} aria-hidden="true" />
        </button></li>}
        {tools.canOpenMessages && <li><button type="button" onClick={onOpenMessages}>
          <span className="home-connected-tool-name"><MessageSquare size={20} aria-hidden="true" /> Messages</span><ChevronRight size={16} aria-hidden="true" />
        </button></li>}
        {tools.canOpenMap && <li><button type="button" onClick={() => navigate(MAP_TOOL_PATH)}>
          <span className="home-connected-tool-name"><MapPin size={20} aria-hidden="true" /> Google Maps</span><ChevronRight size={16} aria-hidden="true" />
        </button></li>}
        {others.map(item => <li key={item.key + ':' + item.connectionId}><button type="button" onClick={() => onOpenCapability(item.key, 'CONNECTED', item.connectionId)}>
          <span className="home-connected-tool-name"><span aria-hidden="true" className="home-work-provider"><ProviderIcon providerKey={item.providerKey || item.key} /></span>
          <span>{item.label}{item.connectionName ? <small>{item.connectionName}</small> : null}</span></span><ChevronRight size={16} aria-hidden="true" />
        </button></li>)}
        <ConnectedAppItems apps={apps} open={openAppTool} onOpen={setOpenAppTool} />
      </ul>
    </div>
    <ConnectedAppRunner apps={apps} open={openAppTool} />
  </>;
}

/** Home's Tools section: open an app that is already allowed, and see at once when one stopped opening. Setting one up happens in Settings. */
export function HomeTools({ tools, connections, onOpenMessages, onOpenCapability }: {
  tools: WorkspaceToolSet; connections: WorkspaceConnectionStatus[]; onOpenMessages: () => void;
  onOpenCapability: (key: string, kind: 'NATIVE' | 'CONNECTED', connectionId?: string) => void;
}) {
  // A connected account that stopped opening would otherwise vanish from the list without a word.
  const broken = brokenTools(tools, connections);
  return <section className="home-facelift-lead-section" aria-labelledby="home-connected-tools">
    <h2 id="home-connected-tools">Tools</h2>
    {tools.any && <WorkspaceToolList tools={tools} onOpenMessages={onOpenMessages} onOpenCapability={onOpenCapability} />}
    {broken.length > 0 && <div className="workspace-tools-broken" role="group" aria-label="Not opening">{broken.map(item =>
      <div key={item.connectionId}><p>{item.signInNeeded ? <>Google needs you to sign in again. New email isn’t coming in.</> : <><b>{item.displayName}</b> isn’t opening.</>}</p>
        <ConnectTool label={item.signInNeeded ? 'Sign in to Google again' : 'Open in Settings'} provider={item.providerKey as ConnectProvider} signIn={item.signInNeeded} /></div>)}</div>}
    {tools.ready && !tools.any && !broken.length && <p className="home-facelift-note">{tools.canManage ? <>No tools yet. <Link to={connectionSettingsPath()}>Add one in Settings</Link>.</> : 'No tools yet. The owner adds them in Settings.'}</p>}
  </section>;
}

export const brokenTools = (tools: WorkspaceToolSet, connections: WorkspaceConnectionStatus[]) =>
  tools.canManage ? connections.filter(item => item.signInNeeded || (item.readiness === 'NOT_AVAILABLE' && item.status !== 'DISABLED')) : [];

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
    <Link className="tap-link" to="/workspace">Back to Home</Link>
    <header className="page-title"><div><h1 id="map-tool-title">Google Maps</h1></div></header>
    {!canRead ? <p role="status">Your role doesn’t include access to sites.</p> : !GOOGLE_MAPS_API_KEY ? <p role="status">Maps aren’t available right now.</p> : <>
      {failed && <p role="alert">Couldn’t load your saved sites. <button type="button" className="text-link" onClick={() => setAttempt(value => value + 1)}>Try again</button></p>}
      <SiteLocationExplorer savedSites={sites} canWrite={permissions.includes('site.write')} onUseLocationForSite={saveHere} />
    </>}
  </section>;
}
