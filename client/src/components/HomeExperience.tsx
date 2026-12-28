import HomePaymentAttention from './HomePaymentAttention';
import HomeMorningBrief from './HomeMorningBrief';
import QuickPaymentSheet from './QuickPaymentSheet';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  BriefcaseBusiness,
  Camera,
  ChartNoAxesCombined,
  ChevronRight,
  ClipboardList,
  CreditCard,
  Headset,
  MapPin,
  MessageSquare,
  Package,
  ShieldAlert,
  UserPlus,
  Users,
  Wallet,
  Wrench,
} from 'lucide-react';
import HomeNeedsAttention, { responsibilityWritePermissions } from '@/components/HomeNeedsAttention';
import ProviderIcon from '@/components/ProviderIcon';
import GoogleToolIcon from '@/components/GoogleToolIcon';
import './home-facelift.css';
import type { WorkspaceCapabilityRegistryEntry } from '@/lib/operational-api';
import { ConnectedAppItems, ConnectedAppRunner, useConnectedAppTools } from './ConnectedApps';
import { WORK_AREA_GROUPS, WORK_AREA_META } from '@/lib/work-area-taxonomy';
import { byOpenedMost } from '@/lib/home-order';
import {
  getOperatingModelBlueprint,
  homeSubtitleForSetup,
  type TeamStructure,
} from '@/lib/operating-model-blueprints';
import { homeLayoutForRole, resolveHomeRoleMode } from '@/lib/home-role-brief';

type Props = {
  organizationId: string;
  organizationName: string;
  userName?: string;
  onRetryCapabilities: () => void;
  capabilityInventory: WorkspaceCapabilityRegistryEntry[];
  capabilityInventoryStatus: 'LOADING' | 'AVAILABLE' | 'UNAVAILABLE';
  permissions: string[];
  roles: string[];
  businessModels?: string[];
  teamStructure?: TeamStructure;
  plannedRoles?: readonly string[];
  setupCompletedAt?: string;
  permissionStatus: 'loading' | 'ready' | 'error';
  onRetryPermissions: () => Promise<void>;
  onOpenMessages: () => void;
  /** Set only for an owner whose first setup was never finished. */
  onResumeSetup?: () => void;
  onOpenCapability: (key: string, kind: 'NATIVE' | 'CONNECTED', connectionId?: string) => void;
};

const workGroups = WORK_AREA_GROUPS.map(group => ({
  key: group.key,
  label: group.label,
  jobs: Object.fromEntries(group.keys.map(key => [key, WORK_AREA_META[key].homeLabel])) as Record<string, string>,
}));
const groupByWork = new Map(workGroups.flatMap(group => Object.entries(group.jobs).map(([workKey, label]) => [workKey, { group: group.key, label }])));

const groupIcons = {
  customers: Headset,
  payments: CreditCard,
  sites: MapPin,
  contracts: ClipboardList,
  jobs: ClipboardList,
  service: Wrench,
  reports: ChartNoAxesCombined,
  other: BriefcaseBusiness,
};

const attentionOutsideHome: Readonly<Record<string, string>> = {
  CONTRACT_MANAGEMENT: 'Contracts',
  COLLECTIONS: 'Payment follow-ups',
  INSTALLATION: 'Installations',
  COMMISSIONING: 'Commissioning',
  MAINTENANCE: 'Maintenance',
  REMOTE_SERVICE: 'Remote service',
  PORTFOLIO_REPORTING: 'Reports',
};

const isMessage = (item: WorkspaceCapabilityRegistryEntry) =>
  item.resourceKeys?.some(resource => ['whatsapp_messages', 'gmail_messages'].includes(resource));

const AFTER_SALES_AREAS = ['INSTALLATION', 'COMMISSIONING', 'FIELD_SERVICE', 'MAINTENANCE', 'WARRANTY', 'REMOTE_SERVICE', 'MONITORING'];

export default function HomeExperience({
  organizationId,
  organizationName,
  userName,
  onRetryCapabilities,
  capabilityInventory,
  capabilityInventoryStatus,
  permissions,
  roles,
  businessModels = [],
  teamStructure = 'TEAM',
  plannedRoles = [],
  permissionStatus,
  onRetryPermissions,
  onOpenMessages,
  onResumeSetup,
  onOpenCapability,
}: Props) {
  const [online, setOnline] = useState(() => navigator.onLine);
  const [checkingAccess, setCheckingAccess] = useState(false);
  const [quickPayOpen, setQuickPayOpen] = useState(false);
  const [briefRefreshKey, setBriefRefreshKey] = useState(0);

  async function reloadAccess() {
    setCheckingAccess(true);
    onRetryCapabilities();
    try {
      await onRetryPermissions();
    } finally {
      setCheckingAccess(false);
    }
  }

  useEffect(() => {
    function disconnected() { setOnline(false); }
    function connected() { setOnline(true); void reloadAccess(); }
    window.addEventListener('offline', disconnected);
    window.addEventListener('online', connected);
    return () => {
      window.removeEventListener('offline', disconnected);
      window.removeEventListener('online', connected);
    };
  }, [onRetryCapabilities, onRetryPermissions]);

  const accessUnavailable = capabilityInventoryStatus === 'UNAVAILABLE' || permissionStatus === 'error';
  const available = online && !checkingAccess && capabilityInventoryStatus === 'AVAILABLE' && permissionStatus === 'ready';
  const native = available
    ? capabilityInventory.filter(item => item.kind === 'NATIVE' && item.enabled && item.authorized && item.readiness !== 'NOT_AVAILABLE')
    : [];
  const connected = available
    ? capabilityInventory.filter(item =>
        item.kind === 'CONNECTED' &&
        item.authorized &&
        item.enabled &&
        Boolean(item.connectionId) &&
        permissions.includes(item.requiredPermission) &&
        (item.readiness === 'AVAILABLE' || (item.readiness === 'PARTIAL' && ['google.gmail', 'google.sheets'].includes(item.key))),
      )
    : [];

  const canManageConnections = permissions.includes('organization.manage');
  const messageAccess = permissions.includes('communication.read');
  const gmail = messageAccess
    ? connected.filter(item => item.key === 'google.gmail' && item.resourceKeys?.includes('gmail_messages') && (item.readiness === 'AVAILABLE' || item.savedOnly || canManageConnections))
    : [];
  const sheets = connected.filter(item => item.key === 'google.sheets' && (item.sheetsPicker || item.resourceKeys?.includes('google_sheets')) && (item.readiness === 'AVAILABLE' || canManageConnections));
  const canOpenMessages = messageAccess && connected.some(item => item.resourceKeys?.includes('whatsapp_messages'));
  const otherTools = connected.filter(item => !isMessage(item) && item.key !== 'google.sheets');
  const appTools = useConnectedAppTools(organizationId, available);
  const [openAppTool, setOpenAppTool] = useState<{ appId: string; tool: string } | null>(null);
  const hasConnectedTools = canOpenMessages || gmail.length > 0 || sheets.length > 0 || otherTools.length > 0 || appTools.apps.length > 0;

  const roleMode = resolveHomeRoleMode(roles, teamStructure);
  const layout = homeLayoutForRole(roleMode, businessModels);
  const groupRank = (key: string) => {
    if (roleMode === 'OWNER_OPERATOR') return 0;
    const idx = layout.priorityGroupOrder.indexOf(key);
    return idx === -1 ? 99 : idx;
  };
  const actionRank = (workArea: string) => {
    if (roleMode === 'OWNER_OPERATOR') return businessModels.length === 0 && workArea === 'PAYMENT_RECONCILIATION' ? -1 : 0;
    const idx = layout.priorityActionOrder.indexOf(workArea);
    return idx === -1 ? 99 : idx;
  };

  const grouped = [...workGroups, { key: 'other', label: 'Other work', jobs: {} }]
    .map(group => {
      const order = Object.keys(group.jobs);
      const entries = native
        .filter(item => (groupByWork.get(item.key)?.group ?? 'other') === group.key)
        .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
      return { ...group, entries: byOpenedMost(entries, businessModels, item => [item.key]) };
    })
    .filter(group => group.entries.length > 0);

  const directory = byOpenedMost(grouped, businessModels, group => group.entries.map(item => item.key))
    .map((group, index) => ({ group, index }))
    .sort((a, b) => groupRank(a.group.key) - groupRank(b.group.key) || a.index - b.index)
    .map(entry => entry.group);

  const canStart = (key: string, required: string[]) =>
    native.some(item => item.key === key) && required.every(permission => permissions.includes(permission));

  const primaryBlueprint = businessModels.length === 1 ? getOperatingModelBlueprint(businessModels[0]) : undefined;
  const salesDesc = primaryBlueprint?.salesDescription ?? 'Write a quote, track acceptance and raise invoices.';

  const candidateActions = [
    ...(canStart('PAYGO', ['paygo.write'])
      ? [{ workArea: 'PAYGO', title: 'New PAYGo account or plan', description: 'Register a buyer kit, repayment plan and unlock token.', href: '/workspace/capabilities/PAYGO?start=1', Icon: Wallet }]
      : []),
    ...(canStart('SALES', ['sales.write'])
      ? [{ workArea: 'SALES', title: 'New quote or invoice', description: salesDesc, href: '/workspace/capabilities/SALES?start=1', Icon: ClipboardList }]
      : []),
    ...(canStart('STOCK', ['stock.write'])
      ? [{ workArea: 'STOCK', title: 'Add or count stock', description: 'Record panels, inverters, batteries and serial numbers.', href: '/workspace/capabilities/STOCK?start=1', Icon: Package }]
      : []),
    ...(canStart('SITE_MANAGEMENT', ['site.write'])
      ? [{ workArea: 'SITE_MANAGEMENT', title: 'Find or register a site', description: 'Search a location, save a map pin and link installed equipment.', href: '/workspace/capabilities/SITE_MANAGEMENT', Icon: MapPin }]
      : []),
    ...(canStart('MONITORING', ['situation.read'])
      ? [{ workArea: 'MONITORING', title: 'Check equipment alerts', description: 'Inspect site faults and assign follow-ups to your team.', href: '/workspace/capabilities/MONITORING', Icon: ShieldAlert }]
      : []),
    ...(canStart('CONTRACT_MANAGEMENT', ['work.execute'])
      ? [{ workArea: 'CONTRACT_MANAGEMENT', title: 'Add a service or power contract', description: 'Record SLA terms, obligations and renewal dates.', href: '/workspace/capabilities/CONTRACT_MANAGEMENT?start=1', Icon: ClipboardList }]
      : []),
    ...(canStart('MAINTENANCE', ['work.execute'])
      ? [{ workArea: 'MAINTENANCE', title: 'Schedule maintenance', description: 'Plan recurring or one-off site servicing.', href: '/workspace/capabilities/MAINTENANCE?start=1', Icon: Wrench }]
      : []),
    ...(canStart('FIELD_SERVICE', ['work.execute'])
      ? (permissions.includes('work.assign') || permissions.includes('organization.manage')
        ? [{ workArea: 'FIELD_SERVICE', title: 'Book a service or repair job', description: 'Assign a technician visit and log verified completion.', href: '/workspace/capabilities/FIELD_SERVICE?start=1', Icon: Wrench }]
        : [{ workArea: 'FIELD_SERVICE', title: 'Open my assigned visits', description: 'See your own service jobs and record the work you complete.', href: '/workspace/capabilities/FIELD_SERVICE', Icon: Wrench }])
      : []),
    ...(canStart('PAYMENT_RECONCILIATION', ['organization.manage'])
      ? [{ workArea: 'PAYMENT_RECONCILIATION', title: 'Check a payment', description: 'Compare bank or mobile-money deposits against receipts.', href: '/workspace/capabilities/PAYMENT_RECONCILIATION', Icon: CreditCard }]
      : []),
    ...(canStart('CUSTOMER_SUPPORT', ['work.execute'])
      ? [{ workArea: 'CUSTOMER_SUPPORT', title: 'Open a support case', description: 'Track a fault or customer question from start to fix.', href: '/workspace/capabilities/CUSTOMER_SUPPORT?start=1', Icon: Headset }]
      : []),
    // Bringing customers in also takes one typed customer, so it is the customer action Home keeps.
    ...(canStart('CUSTOMER_MANAGEMENT', ['customer.read', 'customer.write'])
      ? [{ workArea: 'CUSTOMER_MANAGEMENT', title: 'Bring customers in', description: 'Snap a notebook page, record a voice note, use phone contacts or upload a sheet.', href: '/workspace/capabilities/CUSTOMER_MANAGEMENT?view=import', Icon: Camera }]
      : []),
    ...(canStart('CUSTOMER_MANAGEMENT', ['customer.read', 'customer.write', 'relationship.write'])
      ? [{ workArea: 'CUSTOMER_MANAGEMENT', title: 'Add a customer', description: 'Save a new buyer or phone contact in seconds.', href: '/workspace/capabilities/CUSTOMER_MANAGEMENT?add=1', Icon: UserPlus }]
      : []),
  ];

  const rankedActions = byOpenedMost(candidateActions, businessModels, action => [action.workArea])
    .map((item, index) => ({ item, index }))
    .sort((a, b) => actionRank(a.item.workArea) - actionRank(b.item.workArea) || a.index - b.index)
    .map(entry => entry.item)
    // One action per active work area, so one area can't fill Home on its own.
    .filter((action, index, list) => list.findIndex(other => other.workArea === action.workArea) === index);
  const actionLimit = roleMode === 'VIEWER' ? 3 : 5;
  // A business that does after-sales work gets complaints, so its support case comes right after its main job.
  const handlesAfterSales = native.some(item => AFTER_SALES_AREAS.includes(item.key));
  const supportIndex = rankedActions.findIndex(action => action.workArea === 'CUSTOMER_SUPPORT');
  const orderedActions = handlesAfterSales && supportIndex > 1
    ? [rankedActions[0], rankedActions[supportIndex], ...rankedActions.slice(1).filter((_, index) => index + 1 !== supportIndex)]
    : rankedActions;
  const firstActions = orderedActions.slice(0, actionLimit);

  const assignmentCapabilities = native
    .filter(item => Boolean(responsibilityWritePermissions[item.key]) && permissions.includes(responsibilityWritePermissions[item.key]))
    .map(item => item.key);
  const otherAttentionAreas = native.flatMap(item => (attentionOutsideHome[item.key] ? [attentionOutsideHome[item.key]] : []));
  const canReadMonitoring = native.some(item => item.key === 'MONITORING');
  const canRouteMonitoring = permissions.includes('work.assign') && permissions.includes('work.execute');

  const subtitle = homeSubtitleForSetup({ models: businessModels, roles, teamStructure });
  const enabledCapabilityKeys = native.map(item => item.key);
  const showInviteShortcut = available && layout.showInviteShortcut && canManageConnections && teamStructure === 'TEAM' && plannedRoles.length > 0;
  const showPaymentsSection = available && organizationId && native.some(item => item.key === 'PAYMENT_RECONCILIATION' || item.key === 'CUSTOMER_SUPPORT');

  const sectionNodes: Record<typeof layout.sectionOrder[number], ReactNode> = {
    brief: available && organizationId ? (
      <HomeMorningBrief
        key={`brief:${organizationId}`}
        organizationId={organizationId}
        userName={userName}
        roleMode={roleMode}
        businessModels={businessModels}
        enabledCapabilities={enabledCapabilityKeys}
        permissions={permissions}
        refreshKey={briefRefreshKey}
        onOpenQuickPay={() => setQuickPayOpen(true)}
      />
    ) : null,

    attention: available && organizationId ? (
      <HomeNeedsAttention
        key={`${organizationId}:${assignmentCapabilities.join('|')}:${briefRefreshKey}`}
        organizationId={organizationId}
        assignmentCapabilities={assignmentCapabilities}
        otherAttentionAreas={otherAttentionAreas}
        canReadMonitoring={canReadMonitoring}
        canRouteMonitoring={canRouteMonitoring}
        canApprove={permissions.includes('action.authorize')}
        heading={layout.attentionHeading}
      />
    ) : (
      <section className="home-facelift-lead-section" aria-labelledby="home-attention" key="attention-offline">
        <h2 id="home-attention">{layout.attentionHeading}</h2>
        <p role="status" className="home-facelift-note">
          {!online
            ? 'You’re offline. Reconnect to check what needs your attention.'
            : accessUnavailable
              ? 'Could not check what needs your attention.'
              : 'Checking what needs your attention…'}
        </p>
      </section>
    ),

    payments: showPaymentsSection ? (
      <HomePaymentAttention
        key={`payments:${organizationId}:${briefRefreshKey}`}
        organizationId={organizationId}
        heading={layout.paymentsHeading}
      />
    ) : null,

    tailored: showInviteShortcut ? (
      <section className="home-facelift-lead-section" aria-labelledby="home-ellie-plan" key="tailored">
        <h2 id="home-ellie-plan">Set up your team</h2>
        <ul className="home-facelift-list">
          <li>
            <Link className="home-facelift-row" to="/workspace/settings/people">
              <Users size={18} aria-hidden="true" />
              <span>
                <strong>Invite your team ({plannedRoles.length} role{plannedRoles.length === 1 ? '' : 's'} planned)</strong>
                <small>
                  {primaryBlueprint
                    ? `Give each staff member access that fits ${primaryBlueprint.label}.`
                    : `Give each staff member access that fits how ${organizationName} operates.`}
                </small>
              </span>
              <ChevronRight size={16} aria-hidden="true" />
            </Link>
          </li>
        </ul>
      </section>
    ) : null,

    tools: hasConnectedTools ? (
      <section className="home-facelift-lead-section" aria-labelledby="home-connected-tools" key="tools">
        <h2 id="home-connected-tools">Tools</h2>
        <div className="home-work-group">
          <ul>
            {gmail.map(item => {
              const name = gmail.length > 1 && item.connectionName ? 'Gmail · ' + item.connectionName : 'Gmail';
              const note = item.savedOnly
                ? 'Saved messages available. Latest sync incomplete.'
                : item.readiness === 'PARTIAL'
                  ? 'Waiting for messages to sync.'
                  : '';
              const open = item.readiness === 'AVAILABLE' || item.savedOnly || canManageConnections;
              return (
                <li key={item.key + ':' + item.connectionId}>
                  {open ? (
                    <button type="button" onClick={() => onOpenCapability(item.key, 'CONNECTED', item.connectionId)}>
                      <span className="home-connected-tool-name"><GoogleToolIcon tool="gmail" /> {name}</span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>
                  ) : (
                    <span className="home-connected-tool-name"><GoogleToolIcon tool="gmail" /> {name}</span>
                  )}
                  {note && <p className="home-facelift-note">{note}</p>}
                </li>
              );
            })}
            {sheets.map(item => {
              const name = sheets.length > 1 && item.connectionName ? 'Google Sheets · ' + item.connectionName : 'Google Sheets';
              const chooseRange = item.missingWorkflows?.includes('SHEETS_RANGE_NOT_CONFIGURED');
              const note = item.sheetsPicker
                ? ''
                : chooseRange
                  ? 'Spreadsheet editing is not enabled for this workspace.'
                  : item.readiness === 'PARTIAL'
                    ? 'The selected range has not been imported yet.'
                    : '';
              const open = item.readiness === 'AVAILABLE' || canManageConnections;
              return (
                <li key={item.key + ':' + item.connectionId}>
                  {open ? (
                    <button type="button" onClick={() => onOpenCapability(item.key, 'CONNECTED', item.connectionId)}>
                      <span className="home-connected-tool-name"><GoogleToolIcon tool="sheets" /> {name}</span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>
                  ) : (
                    <span className="home-connected-tool-name"><GoogleToolIcon tool="sheets" /> {name}</span>
                  )}
                  {note && <p className="home-facelift-note">{note}</p>}
                </li>
              );
            })}
            {canOpenMessages && (
              <li>
                <button type="button" onClick={onOpenMessages}>
                  <span><MessageSquare size={15} aria-hidden="true" /> Messages</span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              </li>
            )}
            {otherTools.map(item => (
              <li key={item.key + ':' + item.connectionId}>
                <button type="button" onClick={() => onOpenCapability(item.key, 'CONNECTED', item.connectionId)}>
                  <span aria-hidden="true" className="home-work-provider">
                    <ProviderIcon providerKey={item.providerKey || item.key} />
                  </span>
                  <span>{item.label}{item.connectionName ? <small>{item.connectionName}</small> : null}</span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
            <ConnectedAppItems apps={appTools.apps} open={openAppTool} onOpen={setOpenAppTool} />
          </ul>
        </div>
        <ConnectedAppRunner apps={appTools.apps} open={openAppTool} />
      </section>
    ) : null,

    actions: firstActions.length > 0 ? (
      <section aria-labelledby="home-ordinary-work" className="home-facelift-lead-section" key="actions">
        <h2 id="home-ordinary-work">{layout.actionsHeading}</h2>
        <ul className="home-facelift-list">
          {firstActions.map(({ title, description, href, Icon }) => (
            <li key={href}>
              <Link className="home-facelift-row" to={href}>
                <Icon size={18} aria-hidden="true" />
                <span>
                  <strong>{title}</strong>
                  <small>{description}</small>
                </span>
                <ChevronRight size={16} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </section>
    ) : null,

    workAreas: (
      <section aria-labelledby="home-start" className="home-facelift-lead-section home-facelift-start" key="workAreas">
        <h2 id="home-start">{layout.workAreasHeading}</h2>
        {available && layout.showReadOnlyNote && directory.length > 0 && (
          <p className="home-facelift-note">Read-only access</p>
        )}
        {!online ? (
          <p role="status" className="home-facelift-note">Reconnect to open your work areas.</p>
        ) : checkingAccess || (!available && !accessUnavailable) ? (
          <p role="status" className="home-facelift-note">Checking what’s available to you…</p>
        ) : accessUnavailable ? (
          <p role="alert" className="home-facelift-note">
            Work and tools could not be loaded.{' '}
            <button type="button" className="home-facelift-text-button" onClick={() => void reloadAccess()}>
              Try again
            </button>
          </p>
        ) : directory.length > 0 ? (
          <div className="home-work-directory">
            {directory.map(group => {
              const Icon = groupIcons[group.key as keyof typeof groupIcons];
              return (
                <section className="home-work-group" key={group.key} aria-labelledby={`home-job-${group.key}`}>
                  <h3 id={`home-job-${group.key}`}>
                    <Icon size={17} strokeWidth={1.8} aria-hidden="true" />
                    {group.label}
                  </h3>
                  <ul>
                    {group.entries.map(item => (
                      <li key={item.key}>
                        <button type="button" onClick={() => onOpenCapability(item.key, 'NATIVE')}>
                          <span>{groupByWork.get(item.key)?.label ?? item.label}</span>
                          <ChevronRight size={16} strokeWidth={1.8} aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        ) : available && onResumeSetup ? (
          <div className="home-facelift-note form-stack">
            <p>Your setup isn’t finished, so there are no work areas here yet. It takes a few minutes and you can change everything later.</p>
            <div><button type="button" className="button button-dark" onClick={onResumeSetup}>Finish setting up</button></div>
          </div>
        ) : (
          <p className="home-facelift-note">
            {permissions.includes('organization.manage')
              ? 'No work areas are enabled yet. Choose your operating model in Settings › Business profile or turn areas on in Settings › Work areas.'
              : 'No work areas are available to your role. Ask your workspace administrator if you need access.'}
          </p>
        )}
      </section>
    ),
  };

  return (
    <div className="home-experience home-facelift" data-home-role={roleMode}>
      <header className="home-facelift-intro">
        <h1>{layout.heading}</h1>
        <p>{subtitle}</p>
      </header>
      <div className="home-facelift-lead">
        {layout.sectionOrder.map(sectionKey => sectionNodes[sectionKey])}
      </div>
      <QuickPaymentSheet
        open={quickPayOpen}
        organizationName={organizationName}
        onClose={() => setQuickPayOpen(false)}
        onSaved={() => setBriefRefreshKey(value => value + 1)}
      />
    </div>
  );
}
