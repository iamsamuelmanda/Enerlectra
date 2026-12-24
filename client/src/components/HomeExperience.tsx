import HomePaymentAttention from './HomePaymentAttention';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BriefcaseBusiness, ChevronRight, ClipboardList, CreditCard, Headset, MapPin, MessageSquare, Wrench, ChartNoAxesCombined } from 'lucide-react';
import HomeNeedsAttention, { responsibilityWritePermissions } from '@/components/HomeNeedsAttention';
import ProviderIcon from '@/components/ProviderIcon';
import GoogleToolIcon from '@/components/GoogleToolIcon';
import './home-facelift.css';
import type { WorkspaceCapabilityRegistryEntry } from '@/lib/operational-api';
import { ConnectedAppItems, ConnectedAppRunner, useConnectedAppTools } from './ConnectedApps';
import { byOpenedMost } from '@/lib/home-order';

type Props = {
  organizationId: string; organizationName: string; onRetryCapabilities: () => void;
  capabilityInventory: WorkspaceCapabilityRegistryEntry[];
  capabilityInventoryStatus: 'LOADING' | 'AVAILABLE' | 'UNAVAILABLE';
  permissions: string[]; roles: string[]; businessModels?: string[]; permissionStatus: 'loading' | 'ready' | 'error'; onRetryPermissions: () => Promise<void>;
  onOpenMessages: () => void;
  onOpenCapability: (key: string, kind: 'NATIVE'|'CONNECTED', connectionId?: string) => void;
};
const workGroups = [
  { key: 'customers', label: 'Customers', jobs: { CUSTOMER_SUPPORT: 'Customer support', CUSTOMER_MANAGEMENT: 'Find a customer' } },
  { key: 'payments', label: 'Payments', jobs: { SALES: 'Quotes and invoices', PAYMENT_RECONCILIATION: 'Payment reconciliation', COLLECTIONS: 'Payment follow-ups', PAYGO: 'Pay-as-you-go accounts' } },
  { key: 'sites', label: 'Sites', jobs: { SITE_MANAGEMENT: 'Find a site', MONITORING: 'Monitoring', STOCK: 'Stock' } },
  { key: 'contracts', label: 'Contracts', jobs: { CONTRACT_MANAGEMENT: 'Contracts' } },
  { key: 'jobs', label: 'Installations', jobs: { INSTALLATION: 'Installations', COMMISSIONING: 'Check an installation' } },
  { key: 'service', label: 'Service and repairs', jobs: { FIELD_SERVICE: 'Site visits', MAINTENANCE: 'Maintenance', WARRANTY: 'Warranty', REMOTE_SERVICE: 'Remote service' } },
  { key: 'reports', label: 'Reports', jobs: { PORTFOLIO_REPORTING: 'Reports' } },
] satisfies Array<{key:string;label:string;jobs:Record<string,string>}>;
const groupByWork = new Map(workGroups.flatMap(group => Object.entries(group.jobs).map(([workKey, label]) => [workKey, { group: group.key, label }])));

const groupIcons = { customers:Headset, payments:CreditCard, sites:MapPin, contracts:ClipboardList, jobs:ClipboardList, service:Wrench, reports:ChartNoAxesCombined, other:BriefcaseBusiness };

const attentionOutsideHome: Readonly<Record<string, string>> = {
  CONTRACT_MANAGEMENT: 'Contracts', COLLECTIONS: 'Payment follow-ups', INSTALLATION: 'Installations',
  COMMISSIONING: 'Commissioning', MAINTENANCE: 'Maintenance', REMOTE_SERVICE: 'Remote service',
  PORTFOLIO_REPORTING: 'Reports',
};

const isMessage = (item: WorkspaceCapabilityRegistryEntry) => item.resourceKeys?.some(resource => ['whatsapp_messages', 'gmail_messages'].includes(resource));

export default function HomeExperience({ organizationId, onRetryCapabilities, capabilityInventory, capabilityInventoryStatus, permissions, roles, businessModels = [], permissionStatus, onRetryPermissions, onOpenMessages, onOpenCapability }: Props) {
  const [online, setOnline] = useState(() => navigator.onLine);
  const [checkingAccess, setCheckingAccess] = useState(false);
  async function reloadAccess() {
    setCheckingAccess(true);
    onRetryCapabilities();
    try { await onRetryPermissions(); } finally { setCheckingAccess(false); }
  }
  useEffect(() => {
    function disconnected() { setOnline(false); }
    function connected() { setOnline(true); void reloadAccess(); }
    window.addEventListener('offline', disconnected);
    window.addEventListener('online', connected);
    return () => { window.removeEventListener('offline', disconnected); window.removeEventListener('online', connected); };
  }, [onRetryCapabilities, onRetryPermissions]);
  const accessUnavailable = capabilityInventoryStatus === 'UNAVAILABLE' || permissionStatus === 'error';
  const available = online && !checkingAccess && capabilityInventoryStatus === 'AVAILABLE' && permissionStatus === 'ready';
  const native = available ? capabilityInventory.filter(item => item.kind === 'NATIVE' && item.enabled && item.authorized && item.readiness !== 'NOT_AVAILABLE') : [];
  const connected = available ? capabilityInventory.filter(item =>
    item.kind === 'CONNECTED' && item.authorized && item.enabled && Boolean(item.connectionId) &&
    permissions.includes(item.requiredPermission) && (item.readiness === 'AVAILABLE' ||
      item.readiness === 'PARTIAL' && ['google.gmail','google.sheets'].includes(item.key))) : [];
  const canManageConnections = permissions.includes('organization.manage');
  const messageAccess = permissions.includes('communication.read');
  // A tool is listed only when this person can open it now, or can finish its setup.
  const gmail = messageAccess ? connected.filter(item => item.key === 'google.gmail' && item.resourceKeys?.includes('gmail_messages')
    && (item.readiness === 'AVAILABLE' || item.savedOnly || canManageConnections)) : [];
  const sheets = connected.filter(item => item.key === 'google.sheets' && (item.sheetsPicker || item.resourceKeys?.includes('google_sheets'))
    && (item.readiness === 'AVAILABLE' || canManageConnections));
  const canOpenMessages = messageAccess && connected.some(item => item.resourceKeys?.includes('whatsapp_messages'));
  const otherTools = connected.filter(item => !isMessage(item) && item.key !== 'google.sheets');
  // Tools from apps the business connected by MCP address sit in the same Connected tools list.
  const appTools = useConnectedAppTools(organizationId, available);
  const [openAppTool, setOpenAppTool] = useState<{ appId: string; tool: string } | null>(null);
  const hasConnectedTools = canOpenMessages || gmail.length > 0 || sheets.length > 0 || otherTools.length > 0 || appTools.apps.length > 0;
  const fieldFirst = roles.includes('TECHNICIAN') && !roles.some(role => ['OWNER', 'OPERATOR'].includes(role));
  const financeFirst = roles.includes('FINANCE') && !roles.some(role => ['OWNER', 'OPERATOR'].includes(role));
  // Roles and the kind of business affect order only; the authorized inventory above is still the
  // only source of links. A person's role comes first (a technician's day starts with visits), then
  // what this kind of business opens most, then the usual order.
  const priority = (key: string) => fieldFirst ? (key === 'service' ? -2 : key === 'sites' ? -1 : 0) : financeFirst && key === 'payments' ? -1 : 0;
  const grouped = [...workGroups, {key:'other',label:'Other work',jobs:{}}]
    .map(group => {
      const order = Object.keys(group.jobs);
      const entries = native.filter(item => (groupByWork.get(item.key)?.group ?? 'other') === group.key)
        .sort((a,b) => order.indexOf(a.key) - order.indexOf(b.key));
      return { ...group, entries: byOpenedMost(entries, businessModels, item => [item.key]) };
    })
    .filter(group => group.entries.length > 0);
  const directory = byOpenedMost(grouped, businessModels, group => group.entries.map(item => item.key))
    .map((group, index) => ({ group, index }))
    .sort((a,b) => priority(a.group.key) - priority(b.group.key) || a.index - b.index)
    .map(entry => entry.group);
  const canStart = (key: string, required: string[]) =>
    native.some(item=>item.key===key) && required.every(permission=>permissions.includes(permission));
  const firstActions = byOpenedMost([
    ...(canStart('PAYMENT_RECONCILIATION', ['organization.manage']) ? [{ workArea: 'PAYMENT_RECONCILIATION',
      title: 'Check a payment', description: 'Compare a transaction with its settlement evidence.', href: '/workspace/capabilities/PAYMENT_RECONCILIATION',
      Icon: CreditCard,
    }] : []),
    ...(canStart('CUSTOMER_MANAGEMENT', ['customer.read','customer.write']) ? [{ workArea: 'CUSTOMER_MANAGEMENT',
      title: 'Import customers', description: 'Review a CSV for matches before you save it.', href: '/workspace/capabilities/CUSTOMER_MANAGEMENT?view=import',
      Icon: Headset,
    }] : []),
  ], businessModels, action => [action.workArea]);
  const assignmentCapabilities = native.filter(item => Boolean(responsibilityWritePermissions[item.key]) && permissions.includes(responsibilityWritePermissions[item.key])).map(item => item.key);
  // Generated maintenance occurrences and other assigned jobs have their own record route.
  if (available && permissions.includes('work.read') && permissions.includes('work.execute')) assignmentCapabilities.push('WORK');
  const otherAttentionAreas = native.flatMap(item => attentionOutsideHome[item.key] ? [attentionOutsideHome[item.key]] : []);
  const canReadMonitoring = native.some(item => item.key === 'MONITORING');
  const canRouteMonitoring = permissions.includes('work.assign') && permissions.includes('work.execute');

  return <div className="home-experience home-facelift">
    <header className="home-facelift-intro"><h1>Home</h1><p>Your responsibilities and work areas.</p></header>
    <div className="home-facelift-lead">
      {available && organizationId && <HomeNeedsAttention key={organizationId+':'+assignmentCapabilities.join('|')} organizationId={organizationId} assignmentCapabilities={assignmentCapabilities}
        otherAttentionAreas={otherAttentionAreas} canReadMonitoring={canReadMonitoring} canRouteMonitoring={canRouteMonitoring} canApprove={permissions.includes('action.authorize')}/>}
      {available && organizationId && native.some(item=>item.key==='PAYMENT_RECONCILIATION'||item.key==='CUSTOMER_SUPPORT')&&
        <HomePaymentAttention key={organizationId} organizationId={organizationId}/>}
      {!available && <section className="home-facelift-lead-section" aria-labelledby="home-attention">
        <h2 id="home-attention">Needs you</h2>
        <p role="status" className="home-facelift-note">{!online ? 'You’re offline. Reconnect to check what needs your attention.' : accessUnavailable ? 'Could not check what needs your attention.' : 'Checking what needs your attention…'}</p>
      </section>}
      {hasConnectedTools && <section className="home-facelift-lead-section" aria-labelledby="home-connected-tools">
        <h2 id="home-connected-tools">Tools</h2>
        <div className="home-work-group"><ul>
          {gmail.map(item => {
            const name = gmail.length > 1 && item.connectionName ? 'Gmail · '+item.connectionName : 'Gmail';
            const note = item.savedOnly ? 'Saved messages available. Latest sync incomplete.' : item.readiness === 'PARTIAL' ? 'Waiting for messages to sync.' : '';
            const open = item.readiness === 'AVAILABLE' || item.savedOnly || canManageConnections;
            return <li key={item.key+':'+item.connectionId}>{open ? <button type="button" onClick={() => onOpenCapability(item.key, 'CONNECTED', item.connectionId)}>
              <span className="home-connected-tool-name"><GoogleToolIcon tool="gmail"/> {name}</span><ChevronRight size={16} aria-hidden="true"/>
            </button> : <span className="home-connected-tool-name"><GoogleToolIcon tool="gmail"/> {name}</span>}{note && <p className="home-facelift-note">{note}</p>}</li>;
          })}
          {sheets.map(item => {
            const name = sheets.length > 1 && item.connectionName ? 'Google Sheets · '+item.connectionName : 'Google Sheets';
            const chooseRange = item.missingWorkflows?.includes('SHEETS_RANGE_NOT_CONFIGURED');
            const note = item.sheetsPicker ? '' : chooseRange ? 'Spreadsheet editing is not enabled for this workspace.' : item.readiness === 'PARTIAL' ? 'The selected range has not been imported yet.' : '';
            const open = item.readiness === 'AVAILABLE' || canManageConnections;
            return <li key={item.key+':'+item.connectionId}>{open ? <button type="button" onClick={() => onOpenCapability(item.key, 'CONNECTED', item.connectionId)}>
              <span className="home-connected-tool-name"><GoogleToolIcon tool="sheets"/> {name}</span><ChevronRight size={16} aria-hidden="true"/>
            </button> : <span className="home-connected-tool-name"><GoogleToolIcon tool="sheets"/> {name}</span>}{note && <p className="home-facelift-note">{note}</p>}</li>;
          })}
          {canOpenMessages && <li><button type="button" onClick={onOpenMessages}><span><MessageSquare size={15} aria-hidden="true"/> Messages</span><ChevronRight size={16} aria-hidden="true"/></button></li>}
          {otherTools.map(item => <li key={item.key+':'+item.connectionId}><button type="button" onClick={() => onOpenCapability(item.key, 'CONNECTED', item.connectionId)}>
            <span aria-hidden="true" className="home-work-provider"><ProviderIcon providerKey={item.providerKey || item.key}/></span>
            <span>{item.label}{item.connectionName ? <small>{item.connectionName}</small> : null}</span><ChevronRight size={16} aria-hidden="true"/>
          </button></li>)}
          <ConnectedAppItems apps={appTools.apps} open={openAppTool} onOpen={setOpenAppTool}/>
        </ul></div>
        <ConnectedAppRunner apps={appTools.apps} open={openAppTool}/>
      </section>}
      {firstActions.length > 0 && <section aria-labelledby="home-ordinary-work" className="home-facelift-lead-section">
        <h2 id="home-ordinary-work">Start work</h2>
        <ul className="home-facelift-list">{firstActions.map(({title,description,href,Icon})=><li key={href}>
          <Link className="home-facelift-row" to={href}>
            <Icon size={18} aria-hidden="true"/><span><strong>{title}</strong><small>{description}</small></span><ChevronRight size={16} aria-hidden="true"/>
          </Link>
        </li>)}</ul>
      </section>}
      <section aria-labelledby="home-start" className="home-facelift-lead-section home-facelift-start">
        <h2 id="home-start">Work areas</h2>
        {available && roles.length === 1 && roles[0] === 'VIEWER' && directory.length > 0 && <p className="home-facelift-note">Read-only access</p>}
        {!online ? <p role="status" className="home-facelift-note">Reconnect to open your work areas.</p>
          : checkingAccess || !available && !accessUnavailable ? <p role="status" className="home-facelift-note">Checking what’s available to you…</p>
          : accessUnavailable ? <p role="alert" className="home-facelift-note">Work and tools could not be loaded. <button type="button" className="home-facelift-text-button" onClick={() => void reloadAccess()}>Try again</button></p>
          : directory.length > 0 ? <div className="home-work-directory">
            {directory.map(group => { const Icon = groupIcons[group.key as keyof typeof groupIcons]; return <section className="home-work-group" key={group.key} aria-labelledby={`home-job-${group.key}`}>
              <h3 id={`home-job-${group.key}`}><Icon size={17} strokeWidth={1.8} aria-hidden="true"/>{group.label}</h3>
              <ul>{group.entries.map(item => <li key={item.key}><button type="button" onClick={() => onOpenCapability(item.key, 'NATIVE')}><span>{groupByWork.get(item.key)?.label ?? item.label}</span><ChevronRight size={16} strokeWidth={1.8} aria-hidden="true"/></button></li>)}</ul>
            </section>; })}
          </div> : <p className="home-facelift-note">{permissions.includes('organization.manage') ? 'No work areas are ready yet. Choose what your team does in Settings › Work areas.' : 'No work areas are available to your role. Ask your workspace administrator if you need access.'}</p>}
      </section>

    </div>
  </div>;
}
