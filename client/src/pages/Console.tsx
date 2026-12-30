import { workDescription, workHistorySentence } from '../lib/work-history';
import { workspaceRoleDetails } from '@/lib/workspace-role-presentation';
import {pruneVisitRecovery,visitResumeSignInPath} from '@/lib/service-visit-recovery';
import EllieFlowmark from '@/components/EllieFlowmark';
import { FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import '@/components/connected-precision.css';
import '@/components/connected-precision-native.css';
import { precisionMenuKeys } from '@/components/precision-menu';
import { Suspense } from 'react';
import AppLoading, { OPENING_MESSAGE } from '@/components/AppLoading';
import { lazyScreen, prefetchScreens } from '@/lib/lazy-screen';
import { isWorkspaceMessageCapability } from '@/lib/workspace-message-sources';
import HomeExperience from '@/components/HomeExperience';
import { CONNECTIONS_CHANGED, connectionReturnScreen } from '@/lib/connection-return';
import CalendarTool from '@/components/CalendarTool';
import { FinishConnecting } from '@/components/ConnectTool';
import { MapTool } from '@/components/WorkspaceTools';
import CustomerConversation from '@/components/CustomerConversation';
import FirstWorkGuide from '@/components/FirstWorkGuide';
import WorkspaceSetup, { SetupProgress, type WorkspaceSetupSaveInput } from '@/components/WorkspaceSetup';
import { firstWorkHref, firstWorkIntent, firstWorkJobs, isFirstWorkJob, mayStartFirstWork, type FirstWorkJob, type WorkspaceFirstWork } from '@/lib/first-work-intent';
import { INVITATION_PATH } from '@/lib/invitation-recovery';
import WorkspaceSearch from '@/components/WorkspaceSearch';
import WorkspaceNotificationBell from '@/components/WorkspaceNotificationBell';
import { turnOffPhoneAlerts } from '@/lib/phone-alerts';
import { NOTIFICATION_HISTORY, useWorkspaceNotifications, type NotificationAccess } from '@/lib/workspace-notifications';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Activity, ArrowLeft, ArrowRight, Bell, Building2, Check, ChevronDown, ClipboardCheck, CreditCard, History, Home, HousePlug, LayoutGrid, LogOut, MessageCircle, Plug, Plus, RefreshCw, ShieldCheck, SlidersHorizontal, Smartphone, UserRound, Users, Zap } from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '@/lib/supabase';
import type { Session } from '@supabase/supabase-js';
import { selectedEnabledCapabilities, capabilitySelectionPayload } from '@/lib/capability-selection';
import { safeReturnPath } from '@/lib/return-path';
import { refreshWorkspaceWhenVisible } from '@/lib/workspace-refresh';
import { apiGet, getActiveOrganizationId, setActiveOrganizationId, clearActiveOrganizationId } from '@/lib/api';
import { BUSINESS_MODELS, savedBusinessModels, workAreasAfterTurningOn, type BusinessModelKey, profileNameForModels } from '@/lib/business-models';
import { roleBlueprintForKey, WORKSPACE_ROLE_KEYS, type TeamStructure, type WorkspaceRoleKey } from '@/lib/operating-model-blueprints';
const SETUP_STEP_KEY = 'enerlectra.workspaceSetupStep.v1:';
const SETUP_CURRENCY_KEY = 'enerlectra.setupCurrency.v1:';
const SETUP_CURRENCIES = [
  { code: 'ZMW', label: 'ZMW — Zambian Kwacha' },
  { code: 'USD', label: 'USD — US Dollar' },
  { code: 'KES', label: 'KES — Kenyan Shilling' },
  { code: 'UGX', label: 'UGX — Ugandan Shilling' },
  { code: 'TZS', label: 'TZS — Tanzanian Shilling' },
  { code: 'NGN', label: 'NGN — Nigerian Naira' },
  { code: 'ZAR', label: 'ZAR — South African Rand' },
  { code: 'EUR', label: 'EUR — Euro' },
] as const;
import { listWorkspaceCapabilities, type WorkspaceCapability, type WorkspaceCapabilityRegistryEntry, type WorkspaceConnectionStatus } from '@/lib/operational-api';
import { normalizeOperatingActivities, serializeOperatingActivities, legacyBusinessActivityNames, type OperatingActivity } from '@/lib/operating-model';
import { authorizeAction, createAction, createActionAttempt, createVerification, getOperationalQueue, getOrganizationContext, listCustomers, createCustomer, transitionAction, transitionActionAttempt, updateOrganizationContext, type OperationalQueueItem, type OrganizationOperatingContext, type CapabilityActivation, type Customer, listWorkCentreItems, transitionWorkItem, type WorkCentreItem } from '@/lib/operational-api';

// Screens download the first time they are opened (see lib/lazy-screen.ts).
const Microsoft365Tools = lazyScreen(() => import('@/components/Microsoft365Tools'));
const loadGoogleSheetWorkspace = () => import('@/components/GoogleSheetWorkspace');
const GoogleSheetWorkspace = lazyScreen(loadGoogleSheetWorkspace);
const loadEllieConversationPage = () => import('@/components/EllieConversationPage');
const EllieConversationPage = lazyScreen(loadEllieConversationPage);
const loadEllieVoiceSettings = () => import('@/components/EllieVoiceSettings');
const EllieVoiceSettings = lazyScreen(loadEllieVoiceSettings);
const loadWorkResourceContext = () => import('@/components/WorkResourceContext');
const WorkResourceContext = lazyScreen(loadWorkResourceContext);
const loadWorkFieldVisit = () => import('@/components/WorkFieldVisit');
const WorkFieldVisit = lazyScreen(loadWorkFieldVisit);
const loadNativeCapabilityWorkspace = () => import('@/components/NativeCapabilityWorkspace');
const NativeCapabilityWorkspace = lazyScreen(loadNativeCapabilityWorkspace);
const loadCustomerExperience = () => import('@/components/CustomerExperience');
const CustomerExperience = lazyScreen(loadCustomerExperience);
const loadCustomerImport = () => import('@/components/CustomerImport');
const CustomerImport = lazyScreen(loadCustomerImport);
const loadConnectionsCenter = () => import('@/components/ConnectionsCenter');
const ConnectionsCenter = lazyScreen(loadConnectionsCenter);
const loadConnectedWorkspaceTools = () => import('@/components/ConnectedWorkspaceTools');
const ConnectedWorkspaceTools = lazyScreen(loadConnectedWorkspaceTools);
const loadAutomationCenter = () => import('@/features/automation/AutomationCenter');
const AutomationCenter = lazyScreen(loadAutomationCenter);
const loadBusinessProfileConfigurator = () => import('@/components/BusinessProfileConfigurator');
const BusinessProfileConfigurator = lazyScreen(loadBusinessProfileConfigurator);
const loadPeopleTeamsSettings = () => import('@/components/PeopleTeamsSettings');
const PeopleTeamsSettings = lazyScreen(loadPeopleTeamsSettings);
const loadOrganizationAuditSettings = () => import('@/components/OrganizationAuditSettings');
const OrganizationAuditSettings = lazyScreen(loadOrganizationAuditSettings);
const loadOrganizationNotificationHistory = () => import('@/components/OrganizationNotificationHistory');
const OrganizationNotificationHistory = lazyScreen(loadOrganizationNotificationHistory);
const loadOrganizationNotificationSettings = () => import('@/components/OrganizationNotificationSettings');
const OrganizationNotificationSettings = lazyScreen(loadOrganizationNotificationSettings);
const loadSecuritySessionsSettings = () => import('@/components/SecuritySessionsSettings');
const SecuritySessionsSettings = lazyScreen(loadSecuritySessionsSettings);
const loadOrganizationSecurityCenter = () => import('@/components/OrganizationSecurityCenter');
const OrganizationSecurityCenter = lazyScreen(loadOrganizationSecurityCenter);
const loadOrganizationApprovalsSettings = () => import('@/components/OrganizationApprovalsSettings');
const OrganizationApprovalsSettings = lazyScreen(loadOrganizationApprovalsSettings);
const loadPersonalPreferencesSettings = () => import('@/components/PersonalPreferencesSettings');
const PersonalPreferencesSettings = lazyScreen(loadPersonalPreferencesSettings);
const loadOrganizationBillingSettings = () => import('@/components/OrganizationBillingSettings');
const OrganizationBillingSettings = lazyScreen(loadOrganizationBillingSettings);
const loadEllieGovernanceSettings = () => import('@/components/EllieGovernanceSettings');
const EllieGovernanceSettings = lazyScreen(loadEllieGovernanceSettings);
const loadSmallTeamSignoffSettings = () => import('@/components/SmallTeamSignoffSettings');
const SmallTeamSignoffSettings = lazyScreen(loadSmallTeamSignoffSettings);
const loadWorkspaceMessages = () => import('@/components/WorkspaceMessages');
const WorkspaceMessages = lazyScreen(loadWorkspaceMessages);
// The screens people open most, fetched quietly once Home is showing.
const commonScreens = [loadWorkspaceMessages, loadNativeCapabilityWorkspace, loadCustomerExperience, loadConnectionsCenter, loadEllieConversationPage];
const screenLoading = <p className="muted screen-loading" role="status">Loading…</p>;

import { WORK_AREA_GROUPS, WORK_AREA_META } from '@/lib/work-area-taxonomy';

type Organization = { id: string; name: string; roles: string[] };
type Screen = 'notifications' | 'overview' | 'ellie' | 'more' | 'customers' | 'customer-detail' | 'detail' | 'work' | 'verify' | 'settings' | 'automation' | 'connections' | 'tools' | 'activity' | 'messages' | 'capability';
type NativeCapabilityKey = keyof typeof WORK_AREA_META;
const capabilityKeys = Object.keys(WORK_AREA_META) as NativeCapabilityKey[];
function isNativeCapabilityKey(value: string): value is NativeCapabilityKey { return Object.prototype.hasOwnProperty.call(WORK_AREA_META, value); }
const capabilities = capabilityKeys.map(key => [key, WORK_AREA_META[key].title] as const);

// The same groups Home uses, so a work area is found in the same place on both pages.
const capabilityGroups = WORK_AREA_GROUPS.map(group => ({ title: group.label, keys: group.keys }));

// These summaries describe purpose. Availability comes from the shared capability registry.
const capabilityGuidance: Record<string, string> = Object.fromEntries(
  capabilityKeys.map(key => [key, WORK_AREA_META[key].guidance]),
);
const inputClass = 'field';
const buttonClass = 'button button-dark';
const secondaryClass = 'button button-light';

function Brand() {
  return <Link to="/" className="brand" aria-label="Enerlectra home"><span className="brand-mark"><img src="/enerlectra-mark.svg" alt="" /></span><span>ENERLECTRA</span></Link>;
}

function Field({ label, value, onChange, placeholder, type = 'text', required = false }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string; required?: boolean }) {
  return <label className="field-wrap"><span className="field-label">{label}</span><input className={inputClass} type={type} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} required={required} /></label>;
}


function Panel({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <section className={'panel ' + className}>{children}</section>;
}
function PageTitle({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: React.ReactNode }) {
  return <div className="page-title"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h1>{title}</h1>{description && <p>{description}</p>}</div>{action}</div>;
}
function Status({ value }: { value: string }) {
  const normalized = value.toLowerCase();
  return <span className={'status status-' + (normalized.includes('critical') || normalized.includes('overdue') ? 'danger' : normalized.includes('high') || normalized.includes('proposed') ? 'warning' : normalized.includes('succeed') || normalized.includes('verified') || normalized.includes('closed') ? 'success' : 'neutral')}>{value.replaceAll('_', ' ')}</span>;
}

const NO_PERMISSIONS: string[] = [];

const ADD_BUSINESS_PATH = '/onboarding?add=business';

export default function Console() {
  // Once a workspace is open, fetch the most-used screens quietly so they open instantly later.
  const prefetchedScreens = useRef(false);

  const location = useLocation();
  const navigate = useNavigate();
  const path = location.pathname;
  // Configuration entered from an operational task carries its origin here so the task can be resumed after saving.
  const [searchParams] = useSearchParams();
  const returnToPath = safeReturnPath(searchParams.get('returnTo'));
  const suggestedArea = searchParams.get('focus');
  const firstWorkFocus = isFirstWorkJob(suggestedArea) && returnToPath === firstWorkHref(suggestedArea) ? suggestedArea : null;
  // Only the business-operations form resumes an operational task; other settings forms never navigate away.
  const returningToTask = Boolean(returnToPath) && path.includes('/workspace/settings/capabilities');
  useLayoutEffect(() => { window.scrollTo({ top: 0, left: 0, behavior: 'auto' }); document.querySelector<HTMLElement>('.main-area')?.scrollTo({ top: 0, left: 0, behavior: 'auto' }); }, [path]);
  const [sessionReady, setSessionReady] = useState(false);
  const [sessionCheck, setSessionCheck] = useState(0);
  const [sessionCheckError, setSessionCheckError] = useState(false);
  const [startupSlow, setStartupSlow] = useState(false);
  const [organizationCheck, setOrganizationCheck] = useState(0);
  const [session, setSession] = useState<Session | null>(null);
  const organizationDiscoveryUserId = useRef<string | null>(null);
  const organizationDiscoveryRequest = useRef(0);
  const organizationDiscoveryController = useRef<AbortController | null>(null);
  const [organizationName, setOrganizationName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [onboardingCurrency, setOnboardingCurrency] = useState('ZMW');
  const [workspaceFirstChoice, setWorkspaceFirstChoice] = useState<{ scope: string; job: WorkspaceFirstWork }>();
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [withoutAccess, setWithoutAccess] = useState<Array<{ name: string; access: 'PAUSED' | 'ENDED' }>>([]);
  const [organizationsReady, setOrganizationsReady] = useState(false);
  const [organizationLoadError, setOrganizationLoadError] = useState('');
  const [organizationId, setOrganizationId] = useState(getActiveOrganizationId() || '');
  useEffect(() => {
    if (!organizationId || prefetchedScreens.current) return;
    prefetchedScreens.current = true;
    prefetchScreens(commonScreens);
  }, [organizationId]);
  const [organizationBusy, setOrganizationBusy] = useState(false);
  const [organizationSwitcherOpen, setOrganizationSwitcherOpen] = useState(false);
  // An owner who already has a workspace can set up another business from the switcher,
  // or launch a fresh First 5 Minutes business walkthrough.
  const addingBusiness = path === '/onboarding' && searchParams.get('add') === 'business';
  const settingUpFirstFive = path === '/onboarding' && searchParams.get('setup') === 'first5';
  const knownOwnerName = typeof session?.user.user_metadata?.full_name === 'string' ? session.user.user_metadata.full_name.trim() : '';
  const currentOrgName = organizations.find(org => org.id === organizationId)?.name || '';
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [queue, setQueue] = useState<OperationalQueueItem[]>([]);
  const [workCentreItems, setWorkCentreItems] = useState<WorkCentreItem[]>([]);
  const [workCentreBusy, setWorkCentreBusy] = useState(true);
  const [workCentreError, setWorkCentreError] = useState('');
  const workCentreRequest = useRef(0);
  const queueRequest = useRef(0);
  const customerRequest = useRef(0);
  const contextRequest = useRef(0);
  const contextController = useRef<AbortController | null>(null);
  const capabilityController = useRef<AbortController | null>(null);
  const contextSaveRequest = useRef(0);
  const capabilityRequest = useRef(0);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customersCanWrite, setCustomersCanWrite] = useState(false);
  const [customersBusy, setCustomersBusy] = useState(true);
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerGroupsInput, setCustomerGroupsInput] = useState('');
  const [customerGroupFilter, setCustomerGroupFilter] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerPage, setCustomerPage] = useState(1);
  const [customerTotal, setCustomerTotal] = useState(0);
  const customerPageSize = 50;
  const [customerCreateBusy, setCustomerCreateBusy] = useState(false);
  const permissionScope = session?.user.id && organizationId ? session.user.id + ':' + organizationId : '';
  const [permissionLookup, setPermissionLookup] = useState<
    | { scope: string; status: 'ready'; permissions: string[]; canManage: boolean; canReadNotifications?: boolean }
    | { scope: string; status: 'error' }
  >();
  const [contextReadRoute, setContextReadRoute] = useState<{ scope: string; path: string }>();
  const currentAccess = permissionScope && permissionLookup?.scope === permissionScope ? permissionLookup : undefined;
  const permissionStatus = currentAccess?.status ?? 'loading';
  const permissions = currentAccess?.status === 'ready' ? currentAccess.permissions : NO_PERMISSIONS;
  const canManage = currentAccess?.status === 'ready' && currentAccess.canManage;
  const [workspaceCapabilities, setWorkspaceCapabilities] = useState<WorkspaceCapability[]>([]);
  const [workspaceCapabilityRegistry, setWorkspaceCapabilityRegistry] = useState<WorkspaceCapabilityRegistryEntry[]>([]);
  const [workspaceConnectionInventory, setWorkspaceConnectionInventory] = useState<WorkspaceConnectionStatus[]>([]);
  const [workspaceCapabilityInventoryStatus, setWorkspaceCapabilityInventoryStatus] = useState<'LOADING' | 'AVAILABLE' | 'UNAVAILABLE'>('LOADING');
  const [queueError, setQueueError] = useState('');
  const [selectedSituation, setSelectedSituation] = useState<OperationalQueueItem | null>(null);
  const [context, setContext] = useState<OrganizationOperatingContext | null>(null);
  const [profileName, setProfileName] = useState('Operating profile');
  const [selectedCapabilities, setSelectedCapabilities] = useState<string[]>([]);
  const [capabilityActivation, setCapabilityActivation] = useState<CapabilityActivation[]>([]);
  const [operatingActivities, setOperatingActivities] = useState<OperatingActivity[]>([]);
  const [businessModels, setBusinessModels] = useState<BusinessModelKey[]>([]);
  const [teamStructure, setTeamStructure] = useState<TeamStructure>('TEAM');
  const [plannedRoles, setPlannedRoles] = useState<WorkspaceRoleKey[]>([]);
  const [setupCompletedAt, setSetupCompletedAt] = useState('');
  const [customerSegments, setCustomerSegments] = useState('');
  const [serviceResponsibilities, setServiceResponsibilities] = useState('');
  const [paymentModels, setPaymentModels] = useState('');
  const [operatingModelDescription, setOperatingModelDescription] = useState('');
  const [saveBusy, setSaveBusy] = useState(false);
  const [evidence, setEvidence] = useState('');
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState('');
  const [workTransitionBusy, setWorkTransitionBusy] = useState(false);
  const [workTransitionReason, setWorkTransitionReason] = useState('');
  // Cancelling has its own reason box, so typing an outcome never enables Cancel and clearing a
  // cancel reason never erases the outcome.
  const [workCancelReason, setWorkCancelReason] = useState('');

  useEffect(() => {
    let mounted = true;
    let receivedAuthState = false;
    const applySession = (next: Session | null) => {
      if (!mounted) return;
      if (next?.user.id) pruneVisitRecovery(next.user.id);
      setSession(next);
      setSessionCheckError(false);
      setSessionReady(true);
    };
    const failSessionCheck = () => { if (mounted && !receivedAuthState) setSessionCheckError(true); };
    supabase.auth.getSession().then(({ data, error }) => {
      if (error) failSessionCheck();
      else if (!receivedAuthState) applySession(data.session);
    }).catch(failSessionCheck);
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => {
      receivedAuthState = true;
      applySession(next);
    });
    return () => { mounted = false; listener.subscription.unsubscribe(); };
  }, [sessionCheck]);

  const startupPhase = !sessionReady ? 'session' : session && !organizationsReady ? 'organization' : 'ready';
  useEffect(() => {
    setStartupSlow(false);
    if (startupPhase === 'ready') return;
    const timer = window.setTimeout(() => setStartupSlow(true), 12000);
    return () => window.clearTimeout(timer);
  }, [startupPhase, sessionCheck, organizationCheck]);

  const loadOrganizations = useCallback(async () => {
    const requestId = ++organizationDiscoveryRequest.current;
    organizationDiscoveryController.current?.abort();
    const controller = new AbortController();
    organizationDiscoveryController.current = controller;
    let timeout: number | undefined;
    setOrganizationsReady(false);
    setOrganizationLoadError('');
    try {
      const result = await Promise.race([
        apiGet<{ organizations: Organization[]; withoutAccess?: Array<{ name: string; access: 'PAUSED' | 'ENDED' }> }>('/onboarding/organizations', undefined, controller.signal),
        new Promise<never>((_, reject) => {
          timeout = window.setTimeout(() => {
            reject(new Error('Your workspace took too long to load. Check your connection and try again.'));
            controller.abort();
          }, 20000);
        }),
      ]);
      if (requestId !== organizationDiscoveryRequest.current) return;
      setOrganizations(result.organizations || []);
      setWithoutAccess(result.withoutAccess || []);
      const saved = getActiveOrganizationId() || '';
      const valid = (result.organizations || []).some(item => item.id === saved);
      if (valid) setOrganizationId(saved);
      else if (result.organizations?.length === 1) {
        setOrganizationId(result.organizations[0].id);
        setActiveOrganizationId(result.organizations[0].id);
      } else {
        setOrganizationId('');
        clearActiveOrganizationId();
      }
    } catch (error) {
      if (requestId !== organizationDiscoveryRequest.current) return;
      setOrganizationLoadError(error instanceof Error ? error.message : 'Could not load your organizations.');
      throw error;
    } finally {
      window.clearTimeout(timeout);
      if (organizationDiscoveryController.current === controller) organizationDiscoveryController.current = null;
      if (requestId === organizationDiscoveryRequest.current) setOrganizationsReady(true);
    }
  }, []);

  const loadCustomers = useCallback(async () => {
    if (!organizationId) return;
    const requestId = ++customerRequest.current;
    setCustomersBusy(true);
    try {
      const result = await listCustomers({ search: customerSearch, group: customerGroupFilter, page: customerPage, pageSize: customerPageSize });
      if (requestId !== customerRequest.current) return;
      setCustomers(result.customers || []);
      setCustomerTotal(result.total || 0);
      setCustomersCanWrite(result.canWrite);
    } catch (error) {
      if (requestId === customerRequest.current) toast.error(error instanceof Error ? error.message : 'Could not load customers');
    } finally {
      if (requestId === customerRequest.current) setCustomersBusy(false);
    }
  }, [organizationId, customerSearch, customerGroupFilter, customerPage]);

  const loadWorkspaceCapabilities = useCallback(async (background = false) => {
    const requestId = ++capabilityRequest.current;
    capabilityController.current?.abort();
    const controller = new AbortController();
    capabilityController.current = controller;
    if (!organizationId || !session?.user.id) { setWorkspaceCapabilities([]); setWorkspaceCapabilityRegistry([]); setWorkspaceConnectionInventory([]); setWorkspaceCapabilityInventoryStatus('UNAVAILABLE'); return; }
    if (!background) setWorkspaceCapabilityInventoryStatus('LOADING');
    try {
      const result = await listWorkspaceCapabilities({ organizationId, userId: session.user.id }, controller.signal);
      if (controller.signal.aborted || requestId !== capabilityRequest.current) return;
      if (result.organizationId === organizationId) {
        setWorkspaceCapabilities(result.capabilities || []);
        setWorkspaceCapabilityRegistry(result.registry?.entries || []);
        setWorkspaceConnectionInventory(result.registry?.connections || []);
        setWorkspaceCapabilityInventoryStatus('AVAILABLE');
      } else {
        setWorkspaceCapabilities([]);
        setWorkspaceCapabilityRegistry([]);
        setWorkspaceConnectionInventory([]);
        setWorkspaceCapabilityInventoryStatus('UNAVAILABLE');
      }
    } catch (error) {
      if (controller.signal.aborted || requestId !== capabilityRequest.current) return;
      setWorkspaceCapabilities([]);
      setWorkspaceCapabilityRegistry([]);
      setWorkspaceConnectionInventory([]);
      setWorkspaceCapabilityInventoryStatus('UNAVAILABLE');
      if (path.includes('/workspace/tools/')) toast.error(error instanceof Error ? error.message : 'Could not load connected tools');
    }
  }, [organizationId, path, session?.user.id]);
  useEffect(() => {
    const changed = () => { void loadWorkspaceCapabilities(true); };
    window.addEventListener(CONNECTIONS_CHANGED, changed);
    return () => window.removeEventListener(CONNECTIONS_CHANGED, changed);
  }, [loadWorkspaceCapabilities]);
  // Authorize and load the route's operating model first. The inventory is
  // secondary; starting it in parallel duplicates the same tenant queries
  // while the settings form has not yet received its essential response.
  const contextReadyForRoute = contextReadRoute?.scope === permissionScope && contextReadRoute.path === path && permissionStatus === 'ready';
  useEffect(() => {
    if (session?.user.id && organizationsReady && organizationId && contextReadyForRoute) void loadWorkspaceCapabilities();
    return () => { capabilityController.current?.abort(); };
  }, [session?.user.id, organizationsReady, organizationId, contextReadyForRoute, loadWorkspaceCapabilities]);

  const loadQueue = useCallback(async () => {
    if (!organizationId) return;
    const requestId = ++queueRequest.current;
    const detail = path.match(/^\/workspace\/(?:situation|verify)\/([^/]+)$/);
    setQueueError('');
    try {
      const queueResult = await getOperationalQueue(detail?.[1]);
      if (requestId !== queueRequest.current) return;
      setQueue(queueResult.situations || []);
      if (detail && !queueResult.situations?.length) setSelectedSituation(null);
    } catch {
      if (requestId === queueRequest.current) {
        if (detail) { setQueue([]); setSelectedSituation(null); }
        setQueueError('Could not check the latest situations.');
      }
    }
  }, [organizationId, path]);

  const loadWorkCentre = useCallback(async (background = false) => {
    if (!organizationId) return;
    const requestId = ++workCentreRequest.current;
    if (!background) setWorkCentreBusy(true);
    setWorkCentreError('');
    try {
      const result = await listWorkCentreItems(path.includes('/workspace/work/')?path.split('/').pop():undefined);
      if (requestId !== workCentreRequest.current) return;
      setWorkCentreItems(result.work || []);
    } catch (error) {
      if (requestId !== workCentreRequest.current) return;
      setWorkCentreError(error instanceof Error ? error.message : 'Could not load work. Try again.');
    } finally {
      if (requestId === workCentreRequest.current) setWorkCentreBusy(false);
    }
  }, [organizationId,path]);

  const loadOperatingContext = useCallback(async () => {
    const userId = session?.user.id;
    if (!organizationId || !userId) return;
    const requestId = ++contextRequest.current;
    contextController.current?.abort();
    const controller = new AbortController();
    contextController.current = controller;
    // A bounded, cancellable read. This allows a slow membership lookup to
    // finish without keeping an obsolete request alive after navigation.
    try {
      const result = await getOrganizationContext({ organizationId, userId }, AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]));
      if (controller.signal.aborted || requestId !== contextRequest.current || getActiveOrganizationId() !== organizationId) return;
      if (result.organizationId !== organizationId || !Array.isArray(result.permissions) || typeof result.canManage !== 'boolean') {
        throw new Error('Could not confirm access for this organisation.');
      }
      setContext(result.operatingContext);
      setCapabilityActivation(result.capabilityActivation || []);
      setProfileName(result.operatingContext.profileName || 'Operating profile');
      setSelectedCapabilities(selectedEnabledCapabilities(result.operatingContext));
      const cfg = result.operatingContext.profileConfiguration || {};
      const asList = (key: string) => Array.isArray(cfg[key]) ? (cfg[key] as string[]).join('\n') : '';
      setOperatingActivities(normalizeOperatingActivities(cfg.operating_activities, cfg.business_activities));
      setBusinessModels(savedBusinessModels(cfg.business_models ?? cfg.businessModels));
      setTeamStructure(cfg.team_structure === 'SOLO' ? 'SOLO' : 'TEAM');
      setPlannedRoles(
        Array.isArray(cfg.planned_roles)
          ? cfg.planned_roles.filter((r): r is WorkspaceRoleKey => typeof r === 'string' && WORKSPACE_ROLE_KEYS.includes(r as WorkspaceRoleKey))
          : [],
      );
      setSetupCompletedAt(typeof cfg.setup_completed_at === 'string' ? cfg.setup_completed_at : '');
      setCustomerSegments(asList('customer_segments'));
      setServiceResponsibilities(asList('service_responsibilities'));
      setPaymentModels(asList('payment_models'));
      setOperatingModelDescription(typeof cfg.operating_model_description === 'string' ? cfg.operating_model_description : '');
      setPermissionLookup({ scope: permissionScope, status: 'ready', permissions: result.permissions, canManage: result.canManage, canReadNotifications: result.canReadNotifications });
      setContextReadRoute({ scope: permissionScope, path });
    } catch {
      if (!controller.signal.aborted && requestId === contextRequest.current) setPermissionLookup({ scope: permissionScope, status: 'error' });
    }
  }, [organizationId, permissionScope, session?.user.id, path]);

  useEffect(() => {
    if (!sessionReady) return;
    if (!session) {
      organizationDiscoveryUserId.current = null;
      organizationDiscoveryRequest.current += 1;
      organizationDiscoveryController.current?.abort();
      return;
    }
    const userId = String(session.user?.id || '');
    if (!userId || organizationDiscoveryUserId.current === userId) return;
    organizationDiscoveryUserId.current = userId;
    void loadOrganizations().catch(() => undefined); // The startup screen owns this error.
  }, [session?.user?.id, sessionReady, loadOrganizations]);

  useEffect(() => {
    const needsWork = path.includes('/situation/') || path.includes('/work/') || path.includes('/verify/');
    if (session && organizationsReady && organizationId && needsWork) { void loadQueue(); if (path.includes('/work/')) void loadWorkCentre(); }
  }, [session, organizationsReady, organizationId, path, loadQueue, loadWorkCentre]);

  useEffect(() => {
    if (!session || !organizationsReady || !organizationId) return;
    return refreshWorkspaceWhenVisible({
      visibility: document,
      path,
      isCurrentOrganization: () => getActiveOrganizationId() === organizationId,
      refreshSituations: () => void loadQueue(),
      refreshWork: () => void loadWorkCentre(true),
      refreshCapabilities: () => { if (contextReadyForRoute) void loadWorkspaceCapabilities(true); },
    });
  }, [session, organizationsReady, organizationId, path, loadQueue, loadWorkCentre, loadWorkspaceCapabilities, contextReadyForRoute]);

  useEffect(() => {
    if (session && organizationsReady && organizationId) void loadOperatingContext();
    return () => { contextController.current?.abort(); };
  }, [session, organizationsReady, organizationId, path, loadOperatingContext]);

  useEffect(() => {
    if (session && organizationsReady && organizationId && (path === '/workspace/customers')) void loadCustomers();
  }, [session, organizationsReady, organizationId, path, loadCustomers]);

  const saveCustomer = async (event: FormEvent) => {
    event.preventDefault();
    if (!customerName.trim()) return;
    setCustomerCreateBusy(true);
    try {
      const customerGroups = [...new Set(customerGroupsInput.split(',').map(value => value.trim()).filter(Boolean))];
      const result = await createCustomer({ name: customerName.trim(), email: customerEmail.trim() || undefined, phone: customerPhone.trim() || undefined, customerGroups });
      setCustomers(current => [result.customer, ...current]);
      setCustomerTotal(total => total + 1);
      setCustomerName(''); setCustomerEmail(''); setCustomerPhone(''); setCustomerGroupsInput('');
      toast.success('Customer record created.');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not create customer'); }
    finally { setCustomerCreateBusy(false); }
  };

  const firstWorkUserId = session?.user.id ?? '';
  // Honour an existing tab-scoped signup preference from before jobs moved into Home.
  const pickedFirstWork = firstWorkIntent().signupFor(firstWorkUserId);
  const firstWorkScope = firstWorkUserId + ':' + organizationId;
  const pendingFirstWork = workspaceFirstChoice?.scope === firstWorkScope ? workspaceFirstChoice.job : firstWorkIntent().workspaceFor(firstWorkUserId, organizationId);
  const visibleFirstWork = isFirstWorkJob(pendingFirstWork) ? pendingFirstWork : '';

  function selectWorkspaceFirstWork(job: Exclude<WorkspaceFirstWork, ''>) {
    if (!currentOrg?.roles.includes('OWNER') || !firstWorkUserId || !organizationId || !pendingFirstWork) return;
    firstWorkIntent().updateWorkspace(firstWorkUserId, organizationId, job);
    setWorkspaceFirstChoice({ scope: firstWorkScope, job });
  }

  const [firstSetup, setFirstSetup] = useState<{ scope: string; busy: boolean; error: string }>();
  const firstSetupInFlight = useRef(false);

  async function startFirstWork(job: FirstWorkJob) {
    if (firstSetupInFlight.current || job !== visibleFirstWork || !canManage || permissionStatus !== 'ready' ||
      !currentOrg?.roles.includes('OWNER') || !firstWorkUserId || !organizationId) return;
    const allowed = mayStartFirstWork(job, permissions) && workspaceCapabilityRegistry.find(entry => entry.kind === 'NATIVE' && entry.key === job &&
      entry.authorized && entry.readiness !== 'NOT_AVAILABLE');
    if (!allowed) return;
    firstSetupInFlight.current = true;
    const org = organizationId;
    const scope = firstWorkScope;
    const version = ++contextSaveRequest.current;
    setFirstSetup({ scope, busy: true, error: '' });
    async function stillCurrent() {
      const { data } = await supabase.auth.getSession();
      return version === contextSaveRequest.current && getActiveOrganizationId() === org && data.session?.user.id === firstWorkUserId;
    }
    try {
      const before = await getOrganizationContext();
      if (!await stillCurrent()) return;
      if (before.organizationId !== org || !before.canManage || !mayStartFirstWork(job, before.permissions)) {
        throw new Error('Your access changed. Reload Home and check your workspace.');
      }
      const saved = before.operatingContext.capabilities.includes(job) ? before : await updateOrganizationContext({
        profileName: before.operatingContext.profileName || 'Operating profile',
        profileConfiguration: before.operatingContext.profileConfiguration || {},
        capabilities: [{ key: job, status: 'ENABLED', configuration: before.operatingContext.capabilityConfiguration?.[job] || {} }],
      });
      if (!await stillCurrent()) return;
      if (saved.organizationId !== org || !saved.operatingContext.capabilities.includes(job) || !mayStartFirstWork(job, saved.permissions)) {
        throw new Error('We couldn’t confirm that this work area was turned on. Try again.');
      }
      await Promise.all([loadOperatingContext(), loadWorkspaceCapabilities()]);
      if (await stillCurrent()) navigate(firstWorkHref(job));
    } catch (error) {
      if (await stillCurrent()) setFirstSetup({ scope, busy: false, error: error instanceof Error ? error.message : 'Could not start this job. Try again.' });
    } finally {
      firstSetupInFlight.current = false;
      setFirstSetup(current => current?.scope === scope ? { ...current, busy: false } : current);
    }
  }

  // The setup choice is kept per tab, so closing the tab part-way used to leave a new owner on an empty Home.
  const resumeSetup = () => {
    firstWorkIntent().startWorkspace(firstWorkUserId, organizationId, '');
    setWorkspaceFirstChoice({ scope: firstWorkScope, job: 'CHOOSE' });
  };

  const dismissFirstWork = () => {
    firstWorkIntent().finishWorkspace(firstWorkUserId, organizationId);
    setWorkspaceFirstChoice({ scope: firstWorkScope, job: '' });
  };

  const createOrganization = async (event: FormEvent) => {
    event.preventDefault(); setOrganizationBusy(true);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token || data.session?.user.id !== firstWorkUserId) throw new Error('Your session changed. Sign in again before creating a workspace.');
      const response = await fetch('/api/onboarding/organizations', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ name: organizationName.trim(), intent: 'OWNER' }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.message || body?.code || 'Could not create organization');
      const createdId = body?.organization?.id;
      if (typeof createdId === 'string' && createdId) {
        try {
          sessionStorage.setItem(SETUP_CURRENCY_KEY + createdId, onboardingCurrency);
          localStorage.removeItem(SETUP_STEP_KEY + firstWorkUserId + ':' + createdId);
        } catch { /* Storage is optional. */ }
        firstWorkIntent().startWorkspace(firstWorkUserId, createdId, pickedFirstWork);
        setWorkspaceFirstChoice({ scope: firstWorkUserId + ':' + createdId, job: pickedFirstWork || 'CHOOSE' });
        setOrganizationId(createdId);
        setActiveOrganizationId(createdId);
      } else firstWorkIntent().clearSignup(firstWorkUserId);
      if (ownerName.trim()) void supabase.auth.updateUser({ data: { full_name: ownerName.trim() } }).catch(() => undefined);
      setOrganizationName('');
      await loadOrganizations();
      navigate('/workspace', { replace: true });
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not create organization'); }
    finally { setOrganizationBusy(false); }
  };

  const selectOrganization = (id: string) => {
    if (!organizations.some(item => item.id === id) || id === organizationId) {
      setOrganizationSwitcherOpen(false);
      return;
    }
    setOrganizationSwitcherOpen(false);
    queueRequest.current += 1;
    workCentreRequest.current += 1;
    customerRequest.current += 1;
    contextRequest.current += 1;
    contextSaveRequest.current += 1;
    capabilityRequest.current += 1;
    setOrganizationId(id);
    setActiveOrganizationId(id);
    setQueue([]);
    setQueueError('');
    setWorkCentreItems([]);
    setCustomers([]);
    setCustomerTotal(0);
    setPermissionLookup(undefined);
    setWorkspaceCapabilities([]);
    setWorkspaceCapabilityRegistry([]);
    setWorkspaceConnectionInventory([]);
    setWorkspaceCapabilityInventoryStatus('LOADING');
    setContext(null);
    setSaveBusy(false);
    setCapabilityActivation([]);
    setProfileName('Operating profile');
    setSelectedCapabilities([]);
    setBusinessModels([]);
    setTeamStructure('TEAM');
    setPlannedRoles([]);
    setSetupCompletedAt('');
    setOperatingActivities([]);
    setCustomerSegments('');
    setServiceResponsibilities('');
    setPaymentModels('');
    setOperatingModelDescription('');
    setCustomersCanWrite(false);
    setSelectedSituation(null);
    navigate('/workspace', { replace: true });
  };

  const signOut = async () => {
    await Promise.race([turnOffPhoneAlerts().catch(() => undefined), new Promise(done => window.setTimeout(done, 3000))]);
    pruneVisitRecovery(null);
    firstWorkIntent().clearAll();
    setWorkspaceFirstChoice(undefined);
    clearActiveOrganizationId();
    await supabase.auth.signOut(); setSession(null); navigate('/', { replace: true });
  };

  const profile = context?.profileConfiguration ?? {};
  const cleanProfileList = (value: string) => [...new Set(value.split(/[\n,]/).map(item => item.trim()).filter(Boolean))];
  const savedList = (key: string) => Array.isArray(profile[key]) ? cleanProfileList((profile[key] as string[]).join('\n')) : [];
  const profileChanges: Record<string, unknown> = {};
  const nextProfileName = profileName.trim() || 'Operating profile';
  const priorProfileName = context?.profileName || 'Operating profile';
  const nextSummary = operatingModelDescription.trim();
  if (nextSummary !== (typeof profile.operating_model_description === 'string' ? profile.operating_model_description.trim() : '')) {
    profileChanges.operating_model_description = nextSummary;
  }
  const nextActivities = serializeOperatingActivities(operatingActivities);
  const savedActivities = serializeOperatingActivities(normalizeOperatingActivities(profile.operating_activities, profile.business_activities));
  if (JSON.stringify(nextActivities) !== JSON.stringify(savedActivities)) {
    profileChanges.operating_activities = nextActivities;
    profileChanges.business_activities = legacyBusinessActivityNames(operatingActivities);
  }
  for (const [key, value] of [['customer_segments', customerSegments], ['service_responsibilities', serviceResponsibilities], ['payment_models', paymentModels]]) {
    const next = cleanProfileList(value);
    if (JSON.stringify(next) !== JSON.stringify(savedList(key))) profileChanges[key] = next;
  }
  const savedProfileModels = savedBusinessModels(profile.business_models ?? profile.businessModels);
  const textProfileDirty = Boolean(context && (nextProfileName !== priorProfileName || Object.keys(profileChanges).length > 0));
  if (JSON.stringify([...businessModels].sort()) !== JSON.stringify([...savedProfileModels].sort())) {
    profileChanges.business_models = businessModels;
  }
  const profileDirty = Boolean(context && (nextProfileName !== priorProfileName || Object.keys(profileChanges).length > 0));

  const discardProfileChanges = () => {
    if (!context) return;
    const cfg = context.profileConfiguration || {};
    const asList = (key: string) => Array.isArray(cfg[key]) ? (cfg[key] as string[]).join('\n') : '';
    setProfileName(context.profileName || 'Operating profile');
    setOperatingActivities(normalizeOperatingActivities(cfg.operating_activities, cfg.business_activities));
    setBusinessModels(savedBusinessModels(cfg.business_models ?? cfg.businessModels));
    setCustomerSegments(asList('customer_segments'));
    setServiceResponsibilities(asList('service_responsibilities'));
    setPaymentModels(asList('payment_models'));
    setOperatingModelDescription(typeof cfg.operating_model_description === 'string' ? cfg.operating_model_description : '');
  };

  const saveProfileFromConfigurator = async (options?: { alignWorkAreas?: string[]; navigateHome?: boolean; suppressToast?: boolean }): Promise<boolean> => {
    if (!context || saveBusy) return false;
    const requestId = ++contextSaveRequest.current;
    contextRequest.current += 1;
    const savingOrganizationId = organizationId;
    setSaveBusy(true);
    try {
      const enabled = selectedEnabledCapabilities(context);
      const capabilityPayload = options?.alignWorkAreas?.length
        ? capabilitySelectionPayload(capabilities.map(([key]) => key), workAreasAfterTurningOn(enabled, options.alignWorkAreas), context.capabilityConfiguration || {})
        : [];
      const response = await updateOrganizationContext({
        profileName: nextProfileName,
        profileConfiguration: { ...profile, ...profileChanges },
        capabilities: capabilityPayload,
      });
      if (requestId !== contextSaveRequest.current || getActiveOrganizationId() !== savingOrganizationId || response.organizationId !== savingOrganizationId) return false;
      contextRequest.current += 1;
      setContext(response.operatingContext);
      setCapabilityActivation(response.capabilityActivation || []);
      setPermissionLookup(current=>current?.status==='ready'&&current.scope===permissionScope?{...current,canReadNotifications:response.canReadNotifications}:current);
      setSelectedCapabilities(selectedEnabledCapabilities(response.operatingContext));
      await loadWorkspaceCapabilities();
      if (requestId !== contextSaveRequest.current || getActiveOrganizationId() !== savingOrganizationId) return false;
      if (!options?.suppressToast) {
        toast.success(
          options?.alignWorkAreas?.length
            ? `Business profile saved and ${options.alignWorkAreas.length} work ${options.alignWorkAreas.length === 1 ? 'area' : 'areas'} switched on.`
            : 'Business profile saved.',
        );
      }
      if (options?.navigateHome) navigate('/workspace');
      return true;
    } catch (error) {
      if (requestId === contextSaveRequest.current) toast.error(error instanceof Error ? error.message : 'Could not save business profile.');
      return false;
    } finally {
      if (requestId === contextSaveRequest.current) setSaveBusy(false);
    }
  };

  const saveContext = async (event: FormEvent) => {
    event.preventDefault();
    if (!context || saveBusy || (settingsSection === 'organisation' && !profileDirty)) return;
    const requestId = ++contextSaveRequest.current;
    contextRequest.current += 1;
    const savingOrganizationId = organizationId;
    setSaveBusy(true);
    try {
      const response = await updateOrganizationContext({
        profileName: settingsSection === 'organisation' ? nextProfileName : priorProfileName,
        profileConfiguration: settingsSection === 'organisation' ? { ...profile, ...profileChanges } : profile,
        capabilities: settingsSection === 'capabilities' ? capabilitySelectionPayload(capabilities.map(([key]) => key), selectedCapabilities, context?.capabilityConfiguration || {}) : [],
      });
      if (requestId !== contextSaveRequest.current || getActiveOrganizationId() !== savingOrganizationId || response.organizationId !== savingOrganizationId) return;
      contextRequest.current += 1;
      setContext(response.operatingContext);
      setCapabilityActivation(response.capabilityActivation || []);
      setPermissionLookup(current=>current?.status==='ready'&&current.scope===permissionScope?{...current,canReadNotifications:response.canReadNotifications}:current);
      setSelectedCapabilities(selectedEnabledCapabilities(response.operatingContext));
      await loadWorkspaceCapabilities();
      if (requestId !== contextSaveRequest.current || getActiveOrganizationId() !== savingOrganizationId) return;
      toast.success(returningToTask ? 'Work areas saved. Taking you back.' : 'Operating settings saved.');
      if (returningToTask) navigate(returnToPath, { replace: true });
      else if (quickBusinessProfile) navigate('/workspace');
    } catch (error) { if (requestId === contextSaveRequest.current) toast.error(error instanceof Error ? error.message : 'Could not save operating settings'); }
    finally { if (requestId === contextSaveRequest.current) setSaveBusy(false); }
  };

  const propose = async (item: OperationalQueueItem) => {
    const work = item.workItems[0]; if (!work) return;
    setActionBusy(work.id);
    try {
      await createAction({ workItemId: work.id, actionType: 'INVESTIGATE', consequenceClass: 'OPERATIONAL', target: { situationId: item.id, workItemId: work.id }, metadata: { source: 'web_console' }, idempotencyKey: crypto.randomUUID() });
      toast.success('Investigation proposed. It must be authorized before execution.');
      await loadQueue();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not propose work'); }
    finally { setActionBusy(''); }
  };

  const runAction = async (action: OperationalQueueItem['workItems'][number]['actions'][number]) => {
    setActionBusy(action.id);
    try {
      const attempt = action.attempts[action.attempts.length - 1];
      if (action.status === 'PROPOSED') await authorizeAction(action.id);
      else if (action.status === 'AUTHORIZED') await transitionAction(action.id, 'EXECUTING');
      else if (action.status === 'EXECUTING' && !attempt) await createActionAttempt(action.id, 1);
      else if (action.status === 'EXECUTING' && attempt?.status === 'CREATED') await transitionActionAttempt(action.id, attempt.id, 'EXECUTING');
      else if (action.status === 'EXECUTING' && attempt?.status === 'SUCCEEDED') await transitionAction(action.id, 'SUCCEEDED');
      else if (action.status === 'EXECUTING' && attempt?.status === 'EXECUTING') {
        await transitionActionAttempt(action.id, attempt.id, 'SUCCEEDED', { resultSummary: 'Technician marked the assigned work complete. Add verification evidence before closing the situation.', source: 'web_console' });
      }
      toast.success('Work status updated.'); await loadQueue();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not update work'); }
    finally { setActionBusy(''); }
  };

  const verifySituation = async (event: FormEvent) => {
    event.preventDefault(); if (!selectedSituation || !evidence.trim()) return;
    const work = selectedSituation.workItems[0]; if (!work) return;
    setVerifyBusy(true);
    try {
      await createVerification({ situationId: selectedSituation.id, workItemId: work.id, verificationType: 'OPERATOR_CONFIRMATION', status: 'PARTIAL', result: { evidenceStatement: evidence.trim(), source: 'web_console', resolutionEffect: 'none' } });
      toast.success('Verification evidence recorded. The situation remains open until a verified resolution is recorded.');
      setEvidence(''); await loadQueue(); navigate('/workspace/situation/' + selectedSituation.id);
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not record evidence'); }
    finally { setVerifyBusy(false); }
  };

  const transitionIndependentWork = async (id: string, status: 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED') => {
    const text = status === 'CANCELLED' ? workCancelReason : workTransitionReason;
    if ((status === 'COMPLETED' || status === 'CANCELLED') && text.trim().length < 10) {
      toast.error(status === 'COMPLETED' ? 'Describe what was done in at least 10 characters.' : 'Give a reason of at least 10 characters.');
      return;
    }
    setWorkTransitionBusy(true);
    try {
      await transitionWorkItem(id, status, text.trim() || undefined);
      if (status === 'CANCELLED') setWorkCancelReason(''); else setWorkTransitionReason('');
      toast.success(status === 'COMPLETED' ? 'Work completed. It has not been checked by anyone else.' : status === 'CANCELLED' ? 'Work cancelled. Your reason is saved with it.' : 'Work started.');
      await loadWorkCentre();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not update work status'); }
    finally { setWorkTransitionBusy(false); }
  };

  useEffect(() => { if (path === '/workspace/activity') navigate('/workspace/messages', { replace: true }); else if (path === '/workspace/customers') navigate('/workspace/capabilities/CUSTOMER_MANAGEMENT', { replace: true }); }, [path, navigate]);

  const activeScreen: Screen = /^\/workspace\/notifications\/?$/.test(path) ? 'notifications' : /^\/workspace\/more\/?$/.test(path) ? 'more' : /^\/workspace\/messages(?:\/|$)/.test(path) ? 'messages' : path.endsWith('/activity') ? 'activity' : path.includes('/capabilities/') ? 'capability' : /^\/workspace\/tools(?:\/|$)/.test(path) ? 'tools' : path.includes('/customers/') ? 'customer-detail' : path.includes('/workspace/settings/') ? 'settings' : path.endsWith('/connections') ? 'connections' : path.endsWith('/automation') ? 'automation' : path.endsWith('/settings') ? 'settings' : path.endsWith('/customers') ? 'customers' : path === '/workspace/ellie' || path === '/workspace/ellie/' ? 'ellie' : path.includes('/situation/') ? 'detail' : path.includes('/work/') ? 'work' : path.includes('/verify/') ? 'verify' : 'overview';
  const notificationScopeLookup = currentAccess?.status === 'ready' ? currentAccess.canReadNotifications : undefined;
  const canReadNotificationFeed=notificationScopeLookup ?? (permissions.includes('recommendation.read')||(permissions.includes('customer.read')&&workspaceCapabilityRegistry.some(item=>item.key==='CONTRACT_MANAGEMENT'&&item.enabled)));
  const awaitingNotificationCapability = notificationScopeLookup === undefined && !permissions.includes('recommendation.read') && permissions.includes('customer.read')
    && workspaceCapabilityInventoryStatus === 'LOADING';
  const notificationAccess: NotificationAccess = permissionStatus === 'loading' || awaitingNotificationCapability ? 'loading'
    : permissionStatus === 'error' ? 'error' : canReadNotificationFeed ? 'allowed' : 'denied';
  const notificationFeed = useWorkspaceNotifications(organizationId, session?.user.id ?? '', notificationAccess);
  const selectedId = path.split('/').pop() || '';
  const activeWorkItem = workCentreItems.find(item => item.id === selectedId) || null;
  const activeSituation = useMemo(() => queue.find(item => item.id === selectedId) || (selectedSituation?.id === selectedId && (path.includes('/situation/') || path.includes('/verify/')) ? selectedSituation : null), [queue, selectedId, selectedSituation, path]);
  useEffect(() => { if (activeSituation) setSelectedSituation(activeSituation); }, [activeSituation]);

  if (!sessionReady) return <AppLoading message={sessionCheckError ? "We could not check your sign-in." : startupSlow ? "This is taking longer than usual." : OPENING_MESSAGE}>{(startupSlow || sessionCheckError) && <button type="button" className={buttonClass} onClick={() => { setStartupSlow(false); setSessionCheckError(false); setSessionCheck(value => value + 1); }}>Retry sign-in check</button>}</AppLoading>;
  if (path === '/' && session) return <Navigate to="/workspace" replace />;
  if (path === '/' && !session) return <main className="public-page"><header className="topbar"><div className="frame"><Brand/><div className="top-actions"><Link to="/signin" className={secondaryClass}>Sign in</Link><Link to="/signin?mode=signup" className={buttonClass}>Create account <ArrowRight size={15}/></Link></div></div></header><section className="hero frame"><div className="hero-copy"><div className="eyebrow"><span className="live-dot"/> OPERATIONS, MADE CLEAR</div><h1>Know what happened.<br/><em>Know what to do next.</em></h1><p>Enerlectra brings your people, records and daily work into one workspace. It connects operational evidence, organizational knowledge and accountable work so teams can see what is happening, understand why and verify what changed.</p><div className="hero-actions"><Link to="/signin?mode=signup" className={buttonClass}>Set up your workspace <ArrowRight size={16}/></Link><Link to="/signin" className={secondaryClass}>Sign in</Link></div><div className="hero-proof"><ShieldCheck size={16}/> Private company workspaces. Explicit authority. Verifiable outcomes.</div></div><div className="hero-art"><div className="hero-art-head"><span>ENERLECTRA / OPERATIONS</span><span>ACCOUNTABLE WORKSPACE</span></div><div className="art-status"><span className="art-kicker">OPERATING PRINCIPLE</span><strong>Evidence before action.</strong><p>Context informs recommendations. Authorization controls work. Verification establishes outcomes.</p></div><div className="art-flow">{['REPORT','UNDERSTAND','AUTHORIZE','VERIFY'].map((item, index) => <div key={item}><span>0{index + 1}</span><b>{item}</b>{index < 3 && <ArrowRight size={15}/>}</div>)}</div><div className="art-footer"><span>BUILT FOR YOUR BUSINESS</span><Zap size={18}/></div></div></section><section className="value-strip"><div className="frame value-grid">{[['01','One operating view','Customers, sites, assets and work in one organization-scoped workspace.'],['02','Authority stays explicit','Membership and server permissions—not configuration—control access.'],['03','Outcomes are evidenced','Keep the work record connected to the proof and final decision.']].map(([n,t,d])=><article key={n}><span>{n}</span><h3>{t}</h3><p>{d}</p></article>)}</div></section><footer className="frame footer"><Brand/><span>Clear authority. Evidence-led work. Verified outcomes.</span></footer></main>;


  if (!session) return <Navigate to={visitResumeSignInPath(path,location.search)} replace />;
  // Same screen and message as the sign-in check, so opening Enerlectra reads as one step.
  if (!organizationsReady) return <AppLoading message={startupSlow ? "Finding your workspace is taking longer than usual." : OPENING_MESSAGE}>{startupSlow && <button type="button" className={buttonClass} onClick={() => { setStartupSlow(false); setOrganizationCheck(value => value + 1); void loadOrganizations().catch(() => undefined); }}>Try again</button>}</AppLoading>;
  if (organizationLoadError) return <main className="loading-screen"><span role="alert">{organizationLoadError.includes('ACTOR_INACTIVE') ? 'Your access to Enerlectra is switched off.' : 'We couldn’t open your workspace.'}</span><p>{organizationLoadError.includes('ACTOR_INACTIVE') ? 'You don’t need a new account. Ask your workspace owner or Enerlectra to switch it back on.' : organizationLoadError}</p><button className={buttonClass} onClick={() => void loadOrganizations().catch(() => undefined)}>Try again</button></main>;
  const paused = withoutAccess.find(item => item.access === 'PAUSED');
  if (paused && !organizations.length && !addingBusiness && (path === '/onboarding' || path.startsWith('/workspace'))) return <main className="loading-screen">
    <h1 style={{ margin: 0, fontSize: 22, color: 'var(--ink)', textAlign: 'center' }}>Your access to {paused.name} is paused</h1>
    <p style={{ margin: 0, fontSize: 14, textAlign: 'center' }}>Ask the owner to turn it back on. Your work there is kept.</p>
    <button type="button" className={buttonClass} onClick={() => void loadOrganizations().catch(() => undefined)}>Check again</button>
    <Link to="/onboarding?add=business" className="text-link">Set up a different business</Link>
    <button type="button" className="text-link" onClick={signOut}>Sign out</button>
  </main>;
  if (path === '/onboarding' && organizations.length > 0 && !addingBusiness && !settingUpFirstFive) return <Navigate to="/workspace" replace />;
  if (path === '/onboarding' || organizations.length === 0 && path.startsWith('/workspace')) return <main className="workspace-setup cp-workspace cp-workspace-setup">
    <header className="setup-head">
      <div className="setup-head-row"><span className="setup-brand"><img src="/enerlectra-mark.svg" alt=""/> Enerlectra</span>{addingBusiness ? <Link to="/workspace" className="setup-signout">Back to {currentOrgName || 'your workspace'}</Link> : <button type="button" className="setup-signout" onClick={signOut}>Sign out</button>}</div>
      <SetupProgress step={1}/>
    </header>
    <section className="setup-body" aria-labelledby="cp-setup-heading">
      <div className="setup-ellie-callout">
        <EllieFlowmark className="setup-ellie-mark" compact/>
        <p><strong>Ellie:</strong> {addingBusiness ? 'Let’s create a separate workspace for this business so its customers, stock and team stay clean.' : 'Welcome. Give me your name, your business name and main currency so we can set up the right workspace in five quick steps.'}</p>
      </div>
      <h1 id="cp-setup-heading">{addingBusiness ? 'Add a business' : 'Tell Ellie about you and your business'}</h1>
      <p className="setup-lead">{addingBusiness ? 'It gets its own customers, team and records. You can switch between businesses from the name at the top.' : 'Your workspace starts empty by design—your choices next will decide which tools appear.'}</p>
      <form onSubmit={createOrganization} className="form-stack cp-setup-form">
        {!(addingBusiness && knownOwnerName) && <Field label="Your name" value={ownerName} onChange={setOwnerName} placeholder="e.g. Chanda Mwale" required/>}
        <Field label="Business name" value={organizationName} onChange={setOrganizationName} placeholder="e.g. Kabulonga Solar" required/>
        <label className="field-wrap">
          <span className="field-label">Main currency</span>
          <select className={inputClass} value={onboardingCurrency} onChange={e => setOnboardingCurrency(e.target.value)}>
            {SETUP_CURRENCIES.map(item => <option key={item.code} value={item.code}>{item.label}</option>)}
          </select>
        </label>
        <button disabled={organizationBusy} className={buttonClass}>{organizationBusy ? 'Getting things ready…' : 'Continue'} <ArrowRight size={16} aria-hidden="true"/></button>
      </form>
      {!addingBusiness && withoutAccess[0] && <p className="setup-aside-link" role="status">You no longer have access to {withoutAccess[0].name}. If that is a mistake, ask the owner to invite you again.</p>}
      {!addingBusiness && <p className="setup-aside-link"><Link to={INVITATION_PATH} className="first-work-invite">Already invited? Enter your invitation code</Link></p>}
    </section>
  </main>;

  if (path.startsWith('/workspace') && !organizationId && organizations.length > 1) return <main className="setup-page"><header className="topbar"><div className="frame"><Brand/><button className="text-link" onClick={signOut}>Sign out</button></div></header><div className="setup-layout frame"><section className="setup-main"><h1>Which business are you working in?</h1><p>You belong to more than one. You can switch at any time from the business name at the top.</p><div className="org-list">{organizations.map(org => <button key={org.id} className="org-option" onClick={() => selectOrganization(org.id)}><span><b>{org.name}</b><small>{org.roles.map(role => role === 'OWNER' ? 'Owner' : workspaceRoleDetails(role)?.label ?? role.charAt(0) + role.slice(1).toLowerCase()).join(' · ')}</small></span><ArrowRight size={18}/></button>)}<button className="org-option" onClick={() => navigate(ADD_BUSINESS_PATH)}><span><b>Add a business</b><small>Set up another business you run</small></span><Plus size={18}/></button></div></section></div></main>;

  if (path.startsWith('/workspace') && !organizationId) return <Navigate to="/onboarding" replace />;
  if (/^\/workspace\/(?:intake|inbox|new)\/?$/.test(path)) return <Navigate to="/workspace" replace />;

  // Google comes back to Settings; anyone who started on another screen goes straight back to it.
  const startedElsewhere = path.startsWith('/workspace/settings/connections') ? connectionReturnScreen(new URL(window.location.href), window.sessionStorage) : null;
  if (startedElsewhere) return <Navigate to={startedElsewhere} replace />;
  // An old or mistyped settings address opens the settings list instead of an empty page.
  const settingsAddress = /^\/workspace\/settings\/([^/]+)/.exec(path)?.[1];
  if (settingsAddress && !['organisation', 'people', 'capabilities', 'connections', 'ellie', 'audit', 'approvals', 'notifications', 'preferences', 'security', 'sessions', 'billing'].includes(settingsAddress)) return <Navigate to="/workspace/settings" replace />;
  if (/^\/workspace\/connections\/?$/.test(path)) return <Navigate to={{ pathname: '/workspace/settings/connections', search: location.search, hash: location.hash }} replace />;

  const nav = (screen: Screen) => { if (screen === 'activity') navigate('/workspace/messages'); else if (screen === 'connections') navigate('/workspace/settings/connections'); else if (screen === 'automation') navigate('/workspace/automation'); else if (screen === 'overview') navigate('/workspace'); else if (screen === 'ellie') navigate('/workspace/ellie'); else if (screen === 'more') navigate('/workspace/more'); else if (screen === 'customers') navigate('/workspace/capabilities/CUSTOMER_MANAGEMENT'); else if (screen === 'settings') navigate('/workspace/settings'); else if (selectedSituation) navigate('/workspace/' + (screen === 'detail' ? 'situation/' : screen === 'work' ? 'work/' : 'verify/') + selectedSituation.id); };
  const toolKey = path.split('/').filter(Boolean).pop() || '';
  const openWorkspaceTool = (key: string, kind: 'NATIVE' | 'CONNECTED', connectionId?: string) => { if (kind === 'NATIVE') { navigate('/workspace/capabilities/' + encodeURIComponent(key)); return; } const source = workspaceCapabilities.find(item => item.key === key && (!connectionId || item.connectionId === connectionId)); if (source) { navigate('/workspace/' + (isWorkspaceMessageCapability(source) ? 'messages/' : 'tools/') + encodeURIComponent(source.key) + '?connection=' + encodeURIComponent(source.connectionId)); return; } const pending = workspaceCapabilityRegistry.find(item => item.kind === 'CONNECTED' && item.enabled && item.authorized && item.readiness === 'PARTIAL' && item.key === key && item.connectionId === connectionId && permissions.includes(item.requiredPermission)); if (!canManage || !pending || !connectionId) return; if (key === 'google.gmail') navigate('/workspace/messages/google.gmail?connection=' + encodeURIComponent(connectionId)); if (key === 'google.sheets') navigate('/workspace/tools/google.sheets?connection=' + encodeURIComponent(connectionId)); };
  const settingsSection = path.split('/workspace/settings/')[1]?.split('/')[0] || '';
  const settingsDetailOpen = Boolean(settingsSection);
  const quickBusinessProfile = settingsSection === 'organisation' && searchParams.get('from') === 'first-work' &&
    Boolean(pendingFirstWork) && organizations.some(org => org.id === organizationId && org.roles.includes('OWNER'));
  const settingsUsesWorkspaceAccess = ['organisation', 'people', 'capabilities', 'connections', 'ellie', 'audit', 'approvals', 'notifications'].includes(settingsSection);
  const settingsAccess = settingsSection === 'notifications' && awaitingNotificationCapability && permissionStatus === 'ready' ? 'loading' : permissionStatus;
  const openSettingsSection = (section: string) => navigate('/workspace/settings' + (section ? '/' + section : ''));
  const currentOrg = organizations.find(org => org.id === organizationId);

  const homeSelected = ['overview', 'tools', 'messages', 'activity', 'capability', 'customers', 'customer-detail', 'detail', 'work', 'verify'].includes(activeScreen);
  const workspacePicker = <div className="org-switcher-wrap" onKeyDown={event => precisionMenuKeys(event, () => setOrganizationSwitcherOpen(false))} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOrganizationSwitcherOpen(false); }}><button type="button" className="org-switcher" aria-haspopup="menu" aria-expanded={organizationSwitcherOpen} aria-label="Switch organisation" title={currentOrg?.name} onClick={() => setOrganizationSwitcherOpen(open => !open)}><span className="org-avatar">{(currentOrg?.name || 'E').slice(0,1).toUpperCase()}</span><span><b>{currentOrg?.name || 'Organisation'}</b></span><ChevronDown size={15}/></button>{organizationSwitcherOpen && <div className="org-switcher-menu" role="menu" aria-label="Your organisations">{organizations.map(org => <button type="button" role="menuitem" key={org.id} className={org.id === organizationId ? 'active' : ''} aria-current={org.id === organizationId ? 'true' : undefined} onClick={() => selectOrganization(org.id)}><span className="org-switcher-option-avatar">{org.name.slice(0,1).toUpperCase()}</span><span><b>{org.name}</b><small>{org.roles.length ? org.roles.join(' · ') : 'Member'}</small></span>{org.id === organizationId ? <Check size={15}/> : null}</button>)}<button type="button" role="menuitem" onClick={() => { setOrganizationSwitcherOpen(false); navigate(ADD_BUSINESS_PATH); }}><Plus size={17}/><span><b>Add a business</b><small>Set up another business you run</small></span></button><button type="button" role="menuitem" onClick={() => { setOrganizationSwitcherOpen(false); openSettingsSection('security'); }}><ShieldCheck size={17}/><span><b>Security & access</b><small>Your access and organisation controls</small></span></button></div>}</div>;

  if (path === '/workspace' && pendingFirstWork === 'CHOOSE' && currentOrg?.roles.includes('OWNER')) {
    if (permissionStatus === 'error') return <main className="loading-screen"><p role="alert">We couldn’t load your business setup.</p><button type="button" className="button button-dark" onClick={() => void loadOperatingContext()}>Try again</button></main>;
    if (permissionStatus === 'loading' || !context) return <AppLoading message={OPENING_MESSAGE}/>;
    const stepKey = SETUP_STEP_KEY + firstWorkScope;
    const saved = Number(localStorage.getItem(stepKey));
    const remember = (step: number) => localStorage.setItem(stepKey, String(step));
    const finishSetup = () => { localStorage.removeItem(stepKey); dismissFirstWork(); };
    const saveWorkspaceSetup = async (input: WorkspaceSetupSaveInput) => {
      const savingOrganizationId = organizationId;
      const savingUserId = session?.user.id;
      if (!savingUserId) throw new Error('Sign in again before saving.');
      const scope = { organizationId: savingOrganizationId, userId: savingUserId };
      const before = await getOrganizationContext(scope);
      const { data: auth } = await supabase.auth.getSession();
      if (!before.canManage) throw new Error('Your role cannot change this business setup. Ask a workspace administrator.');
      if (before.organizationId !== savingOrganizationId || getActiveOrganizationId() !== savingOrganizationId || auth.session?.user.id !== savingUserId) throw new Error('Your workspace or sign-in changed. Reopen setup before saving.');
      const current = before.operatingContext;
      const cfg = (current.profileConfiguration || {}) as Record<string, unknown>;
      const draftCurrency = (() => {
        try { return sessionStorage.getItem(SETUP_CURRENCY_KEY + organizationId) || ''; } catch { return ''; }
      })();
      const chosenTeam: TeamStructure = input.teamStructure ?? (cfg.team_structure === 'SOLO' ? 'SOLO' : 'TEAM');
      const chosenFocus: WorkspaceRoleKey = input.primaryRoleFocus
        ?? (typeof cfg.primary_role_focus === 'string' && WORKSPACE_ROLE_KEYS.includes(cfg.primary_role_focus as WorkspaceRoleKey)
          ? (cfg.primary_role_focus as WorkspaceRoleKey)
          : 'OWNER');
      const roleBlueprint = roleBlueprintForKey(chosenFocus, input.models, chosenTeam);
      const chosenPlanned: WorkspaceRoleKey[] = input.plannedRoles
        ?? (Array.isArray(cfg.planned_roles)
          ? cfg.planned_roles.filter((r): r is WorkspaceRoleKey => typeof r === 'string' && WORKSPACE_ROLE_KEYS.includes(r as WorkspaceRoleKey))
          : []);
      const modelLabels = input.models
        .map(key => BUSINESS_MODELS.find(item => item.key === key)?.label)
        .filter((label): label is string => Boolean(label));
      const nextCfg: Record<string, unknown> = {
        ...cfg,
        business_models: input.models,
        businessModels: input.models,
        team_structure: chosenTeam,
        primary_role_focus: chosenFocus,
        primary_role_title: roleBlueprint?.label ?? 'Owner',
        planned_roles: chosenTeam === 'SOLO' ? [] : chosenPlanned,
        ...(draftCurrency && !cfg.currency ? { currency: draftCurrency } : {}),
        ...(input.setupCompleted ? { setup_completed_at: new Date().toISOString() } : {}),
      };
      const payloadCapabilities = capabilitySelectionPayload(
        capabilities.map(([key]) => key),
        [...new Set([...selectedEnabledCapabilities(current), ...input.workAreas])],
        current.capabilityConfiguration || {},
      );
      const savedContext = await updateOrganizationContext({
        profileName: modelLabels.length ? profileNameForModels(modelLabels) : (current.profileName || 'Operating profile'),
        profileConfiguration: nextCfg,
        capabilities: payloadCapabilities,
      }, scope);
      const { data: afterAuth } = await supabase.auth.getSession();
      if (savedContext.organizationId !== savingOrganizationId || getActiveOrganizationId() !== savingOrganizationId || afterAuth.session?.user.id !== savingUserId) throw new Error('Your workspace or sign-in changed while saving. Reopen setup.');
      if (!savedContext.permissions.includes('organization.manage')) throw new Error('Your role cannot change this business setup.');
      // The saved response is authoritative. Do not leave setup waiting on unrelated
      // connection discovery or let an older context read overwrite this save.
      contextRequest.current += 1;
      setPermissionLookup({ scope: permissionScope, status: 'ready', permissions: savedContext.permissions, canManage: true, canReadNotifications: savedContext.canReadNotifications });
      if (input.setupCompleted) {
        try { sessionStorage.removeItem(SETUP_CURRENCY_KEY + organizationId); } catch { /* Storage is optional. */ }
      }
      setContext(savedContext.operatingContext);
      setCapabilityActivation(savedContext.capabilityActivation || []);
      setSelectedCapabilities(selectedEnabledCapabilities(savedContext.operatingContext));
      setBusinessModels(savedBusinessModels(savedContext.operatingContext.profileConfiguration?.business_models ?? savedContext.operatingContext.profileConfiguration?.businessModels));
      setTeamStructure(chosenTeam);
      setPlannedRoles(chosenTeam === 'SOLO' ? [] : chosenPlanned);
      if (typeof nextCfg.setup_completed_at === 'string') setSetupCompletedAt(nextCfg.setup_completed_at);
      void loadWorkspaceCapabilities();
    };
    return <WorkspaceSetup businessName={currentOrg.name} offeredWorkAreas={capabilities.map(([key]) => key)}
      initialModels={businessModels}
      initialWorkAreas={selectedCapabilities}
      initialTeamStructure={context?.profileConfiguration?.team_structure === 'TEAM' ? 'TEAM' : 'SOLO'}
      initialStep={saved === 3 || saved === 4 || saved === 5 ? saved : 2} onStep={remember}
      onSaveSetup={saveWorkspaceSetup}
      onConnectTools={() => { remember(5); navigate('/workspace/settings/connections'); }}
      onStartJob={async (job, input) => {
        if (!canManage || !mayStartFirstWork(job, permissions)) return 'Your role can’t start this job here. A workspace administrator can check your access.';
        const nextAreas = input.workAreas.includes(job) ? input.workAreas : [...input.workAreas, job];
        await saveWorkspaceSetup({ ...input, workAreas: nextAreas, setupCompleted: true });
        finishSetup();
        navigate(firstWorkHref(job));
      }}
      onFinish={async input => {
        await saveWorkspaceSetup({ ...input, setupCompleted: true });
        finishSetup();
      }}/>;
  }

  const settingsMenuGroups: readonly { title: string; items: readonly (readonly [string, string, string, typeof Home])[] }[] = [
    { title: 'Your business', items: [['organisation', 'Business profile', 'Name, contact details and what you do', Building2], ['capabilities', 'Work areas', 'Choose the work Enerlectra handles for you', LayoutGrid], ['connections', 'Connections', 'Connect WhatsApp, Google and other apps, and manage access', Plug], ['billing', 'Billing', 'Your plan and invoices', CreditCard]] },
    { title: 'Your team', items: [['people', 'Team', 'Invite people and choose what they can do', Users], ['approvals', 'Approvals', 'Requests waiting for a decision', ClipboardCheck]] },
    { title: 'Ellie', items: [['ellie', 'Ellie', 'What Ellie can suggest and do, and her voice', MessageCircle]] },
    { title: 'Security', items: [['security', 'Security', 'Who can see and change what', ShieldCheck], ['sessions', 'Signed-in devices', 'Phones and computers signed in to your account', Smartphone], ['audit', 'Activity log', 'Everything that changed, and who changed it', History]] },
    { title: 'You', items: [['notifications', 'Notifications', 'What you’re told about', Bell], ['preferences', 'Preferences', 'Your name, time zone and clock', SlidersHorizontal]] },
  ];
  // Each page is listed only for people who can use it; the pages still check access themselves.
  const settingsSectionAllowed = (section: string) => {
    if (section === 'organisation') return canManage;
    if (['capabilities', 'connections', 'security'].includes(section)) return canManage;
    if (section === 'people') return canManage || permissions.includes('organization.members.manage');
    if (section === 'billing') return permissions.includes('billing.read') || permissions.includes('billing.manage');
    if (section === 'approvals') return permissions.includes('action.authorize');
    if (section === 'audit') return permissions.includes('audit.read');
    return true;
  };
  const visibleSettingsGroups = settingsMenuGroups
    .map(group => ({ ...group, items: group.items.filter(([section]) => settingsSectionAllowed(section)) }))
    .filter(group => group.items.length > 0);
  const settingsMenu = (withSignOut: boolean) => <nav className="settings-rail settings-hub-list" aria-label="Settings">
    {visibleSettingsGroups.map(group => <section key={group.title} className="settings-hub-section" aria-label={group.title}>
      <h2>{group.title}</h2>
      <ul>{group.items.map(([section, label, detail, Icon]) => <li key={section}><button type="button" onClick={() => openSettingsSection(section)}>
        <Icon size={19} aria-hidden="true"/><span><strong>{label}</strong><small>{detail}</small></span><ArrowRight size={16} aria-hidden="true"/>
      </button></li>)}</ul>
    </section>)}
    {withSignOut && <section className="settings-hub-section" aria-label="Account"><ul><li><button type="button" onClick={signOut}><LogOut size={19} aria-hidden="true"/><span><strong>Sign out</strong></span><span/></button></li></ul></section>}
  </nav>;

  return <div className="app-shell cp-workspace"><a className="cp-skip" href="#workspace-content" onClick={event => { event.preventDefault(); document.getElementById("workspace-content")?.focus(); }}>Skip to work</a><aside className="sidebar"><Brand/><div className="side-label">Workspace</div><nav className="side-nav" aria-label="Main navigation"><button type="button" className={homeSelected ? 'active' : ''} aria-current={activeScreen === 'overview' ? 'page' : undefined} onClick={() => nav('overview')}><HousePlug size={22} strokeWidth={1.8} aria-hidden="true"/><span>Home</span></button>{permissions.includes('recommendation.read')&&<button type="button" className={activeScreen === 'ellie' ? 'active' : ''} aria-current={activeScreen === 'ellie' ? 'page' : undefined} onClick={() => nav('ellie')}><EllieFlowmark className="workspace-nav-flowmark" compact/><span>Ellie</span></button>}<button type="button" onClick={() => nav('more')} className={['more','settings','connections','automation'].includes(activeScreen) ? 'active' : ''} aria-current={activeScreen === 'more' ? 'page' : undefined}><LayoutGrid size={22} strokeWidth={1.8} aria-hidden="true"/><span>More</span></button></nav></aside><main className="main-area"><header className="app-topbar">{path !== '/workspace' && <button type="button" className="icon-button workspace-back-button" aria-label="Go back" title="Go back" onClick={() => { if (window.history.state?.idx > 0) navigate(-1); else navigate('/workspace'); }}><ArrowLeft size={18}/></button>}<div className="topbar-identity"><div className="mobile-workspace-picker cp-workspace-picker">{workspacePicker}</div></div><div className="topbar-actions"><WorkspaceSearch key={'search:' + session.user.id + ':' + organizationId} organizationId={organizationId} permissions={permissions} capabilityInventory={workspaceCapabilityRegistry} connectedCapabilities={workspaceCapabilities} canManageConnections={canManage} onNavigate={to => navigate(to)}/>{notificationAccess === 'allowed' && <WorkspaceNotificationBell key={session.user.id + ':' + organizationId} feed={notificationFeed}/>}<div className="account-menu-wrap" onKeyDown={event => precisionMenuKeys(event, () => setAccountMenuOpen(false))} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setAccountMenuOpen(false); }}><button type="button" className="user-chip organization-profile-chip" aria-label="Open profile and account options" aria-haspopup="menu" aria-expanded={accountMenuOpen} title="Profile and account options" data-tooltip="Profile and account options" onClick={() => setAccountMenuOpen(open => !open)}><UserRound size={18} strokeWidth={1.8}/><span>Profile</span></button>{accountMenuOpen && <div className="account-menu" role="menu" aria-label="Your profile"><div className="account-menu-who"><b>{typeof session.user.user_metadata?.full_name === 'string' && session.user.user_metadata.full_name.trim() ? session.user.user_metadata.full_name : session.user.email}</b>{typeof session.user.user_metadata?.full_name === 'string' && session.user.user_metadata.full_name.trim() && <small>{session.user.email}</small>}<small>{currentOrg?.name}</small></div>{settingsSectionAllowed('organisation') && <button type="button" role="menuitem" onClick={() => { setAccountMenuOpen(false); openSettingsSection('organisation'); }}><Building2 size={15}/>Business profile</button>}<button type="button" role="menuitem" onClick={() => { setAccountMenuOpen(false); openSettingsSection('preferences'); }}><SlidersHorizontal size={15}/>Preferences</button></div>}</div></div></header><div className="content-area" id="workspace-content" tabIndex={-1}><FinishConnecting /><Suspense fallback={screenLoading}>
    {activeScreen === 'notifications' && <OrganizationNotificationHistory key={session.user.id + ':' + organizationId} feed={notificationFeed} onRetryAccess={() => { setPermissionLookup(undefined); void loadOperatingContext(); void loadWorkspaceCapabilities(); }}/> }
    {queueError && (activeScreen === 'detail' || activeScreen === 'work' || activeScreen === 'verify') && <Panel><p role="alert">{queueError}</p><button type="button" className={secondaryClass} onClick={() => void loadQueue()}>Retry situations</button></Panel>}
    {activeScreen === 'capability' && (() => { const rawKey = path.split('/').pop() || ''; if (!isNativeCapabilityKey(rawKey)) return <Panel><h2>Page not found</h2><p className="muted">This work area doesn’t exist.</p><button className={secondaryClass} onClick={() => nav('overview')}>Return to Home</button></Panel>; const activation = capabilityActivation.find(item => item.key === rawKey); const entry = workspaceCapabilityRegistry.find(item => item.kind === 'NATIVE' && item.key === rawKey); if (!activation || !entry) return <div className="home-empty"><span className="home-loader"/><p>Opening…</p></div>; return <NativeCapabilityWorkspace key={organizationId + ':' + rawKey} capabilityKey={rawKey} organizationName={currentOrg?.name || 'your organisation'} activation={activation} enabled={entry.enabled} authorized={entry.authorized} permissions={permissions} collectionsOn={workspaceCapabilityRegistry.some(item => item.key === 'COLLECTIONS' && item.enabled && item.authorized)} onBack={() => navigate('/workspace')} onOpenWork={item => navigate('/workspace/work/' + item.id)} onOpenSituation={item => { setSelectedSituation(item); navigate('/workspace/situation/' + item.id); }} onOpenCustomer={customerId => navigate('/workspace/customers/' + customerId, { state: { customerList: rawKey === 'CUSTOMER_MANAGEMENT' ? window.location.search : '' } })} />; })()}
    {(activeScreen === 'messages' || (activeScreen === 'tools' && ['whatsapp.inbox','google.gmail'].includes(path.split('/').filter(Boolean).pop() || ''))) && (permissionStatus === 'loading' ? <p className="muted" role="status">Checking your workspace access…</p> : permissionStatus === 'error' ? <Panel><p role="alert">We couldn’t check your message access.</p><button className={secondaryClass} type="button" onClick={() => { setPermissionLookup(undefined); void loadOperatingContext(); }}>Try again</button></Panel> : <WorkspaceMessages key={organizationId+':'+session?.user.id} userId={session?.user.id ?? ''} organizationId={organizationId} permissions={permissions} capabilities={workspaceCapabilities} connections={workspaceConnectionInventory} status={workspaceCapabilityInventoryStatus} canManage={canManage} capabilityKey={path.split('/').filter(Boolean)[2]} connectionId={new URLSearchParams(location.search).get('connection')} onRetry={loadWorkspaceCapabilities} onRefresh={() => loadWorkspaceCapabilities(true)}/>)}
    {activeScreen === 'tools' && path.split('/').filter(Boolean).pop() === 'google.sheets' && <GoogleSheetWorkspace key={session.user.id+':'+organizationId+':'+location.search} scope={{organizationId,userId:session.user.id}} canRead={permissions.includes('organization.read')} canManage={canManage} capabilities={workspaceCapabilities} connections={workspaceConnectionInventory} registry={workspaceCapabilityRegistry} onSyncComplete={loadWorkspaceCapabilities}/>}
    {activeScreen === 'tools' && toolKey === 'tools' && <Navigate to="/workspace" replace/>}
    {activeScreen === 'tools' && toolKey === 'google.calendar' && <CalendarTool key={permissionScope} scope={{organizationId,userId:session.user.id}} permissions={permissions}/>}
    {activeScreen === 'tools' && toolKey === 'map' && <MapTool key={organizationId} permissions={permissions}/>}
    {activeScreen==='tools'&&['microsoft.outlook','microsoft.excel','microsoft.onedrive','microsoft.calendar'].includes(toolKey)&&<Microsoft365Tools key={session.user.id+':'+organizationId+':'+toolKey+':'+location.search} scope={{organizationId,userId:session.user.id}} toolKey={toolKey} connectionId={new URLSearchParams(location.search).get('connection')} permissions={permissions} authorized={workspaceCapabilities.some(item=>item.key===toolKey&&item.connectionId===new URLSearchParams(location.search).get('connection'))}/>}
    {activeScreen === 'tools' && !['tools','map','google.calendar','whatsapp.inbox','google.gmail','google.sheets','microsoft.outlook','microsoft.excel','microsoft.onedrive','microsoft.calendar'].includes(toolKey) && <ConnectedWorkspaceTools key={organizationId+':'+path+':'+location.search} organizationId={organizationId} capabilities={workspaceCapabilities.filter(item=>!new URLSearchParams(location.search).get('connection')||item.connectionId===new URLSearchParams(location.search).get('connection'))} capabilityKey={path.split('/').filter(Boolean).pop() || ''} connections={workspaceConnectionInventory} canManage={canManage} onSyncComplete={loadWorkspaceCapabilities}/>}
    {activeScreen === 'automation' && <AutomationCenter canManage={canManage} />}
    {activeScreen === 'customer-detail' && <div className="cp-native-surface" data-native-capability="CUSTOMER_MANAGEMENT" data-native-view="customer"><CustomerExperience permissions={permissions} key={JSON.stringify([session.user.id,organizationId,selectedId,permissions])} customerId={selectedId} onBack={() => navigate('/workspace/capabilities/CUSTOMER_MANAGEMENT' + (typeof location.state?.customerList === 'string' ? location.state.customerList : ''))} /></div>}
    {activeScreen === 'customers' && <><PageTitle eyebrow="CUSTOMER RECORDS" title="Customers" description="Keep your customer details together so your team can find them when work comes in." action={<button className={secondaryClass} onClick={() => void loadCustomers()} disabled={customersBusy}><RefreshCw size={15}/> Refresh</button>} /><div className="workspace-grid"><Panel><div className="panel-head"><div><div className="eyebrow">ORGANIZATION DIRECTORY</div><h2>Customer records</h2></div><span className="count-pill">{customerTotal} {customerTotal === 1 ? 'record' : 'records'}</span></div><label className="field-wrap"><span className="field-label">Search customers</span><input className="field" value={customerSearch} onChange={event => { setCustomerSearch(event.target.value); setCustomerPage(1); }} placeholder="Search by name, email or phone" /></label><label className="field-wrap"><span className="field-label">Filter by group</span><input className="field" value={customerGroupFilter} onChange={event => { setCustomerGroupFilter(event.target.value); setCustomerPage(1); }} placeholder="Enter a customer group"/></label>{customersBusy ? <div className="empty-state">Loading customer records…</div> : <div className="queue-list">{customers.map(customer => <div className="queue-row" key={customer.id}><span className="queue-severity"><Activity size={18}/></span><button className="customer-open-link" type="button" onClick={() => navigate('/workspace/customers/' + customer.id)}><span className="queue-copy"><b>{customer.name}</b><small>{customer.email || 'No email'} · {customer.phone || 'No phone'}</small>{Array.isArray(customer.metadata?.customerGroups)&&customer.metadata.customerGroups.length>0&&<small>Groups: {(customer.metadata.customerGroups as string[]).join(', ')}</small>}<span className="queue-meta"><Status value={customer.status}/></span></span></button></div>)}{customers.length === 0 && <div className="empty-state">{customerSearch.trim() ? 'No customers match that search.' : 'No customer records yet. Add the first customer using the form.'}</div>}{customerTotal > customerPageSize && <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:'.75rem',marginTop:'1rem'}}><button className={secondaryClass} type="button" disabled={customerPage <= 1 || customersBusy} onClick={() => setCustomerPage(page => Math.max(1, page - 1))}>Previous</button><span className="muted">Page {customerPage} of {Math.max(1, Math.ceil(customerTotal / customerPageSize))}</span><button className={secondaryClass} type="button" disabled={customerPage >= Math.ceil(customerTotal / customerPageSize) || customersBusy} onClick={() => setCustomerPage(page => page + 1)}>Next</button></div>}</div>}</Panel><Panel><div className="eyebrow">NEW CUSTOMER</div><h2>Add a customer</h2>{customersCanWrite ? <form className="form-stack" onSubmit={saveCustomer}><Field label="Customer or organisation name" value={customerName} onChange={setCustomerName} placeholder="Name" required/><Field label="Email address" value={customerEmail} onChange={setCustomerEmail} placeholder="name@example.com" type="email"/><Field label="Phone number" value={customerPhone} onChange={setCustomerPhone} placeholder="+260…"/><Field label="Customer groups (comma separated)" value={customerGroupsInput} onChange={setCustomerGroupsInput} placeholder="Active, Priority"/><button className={buttonClass} disabled={customerCreateBusy || !customerName.trim()}>{customerCreateBusy ? 'Saving…' : 'Create customer'} <ArrowRight size={15}/></button></form> : <p className="muted">Your role can’t add customers.</p>}</Panel></div><Panel>{customersCanWrite ? <CustomerImport onImported={()=>{setCustomerPage(1);void loadCustomers();}}/> : <p className="muted">Your membership does not grant permission to import customer records.</p>}</Panel></>}
    {activeScreen === 'ellie' && (permissionStatus === 'loading' ? <p className="muted" role="status">Checking your workspace access…</p> : permissionStatus === 'error' ? <Panel><p role="alert">We couldn’t check your Ellie access.</p><button className={secondaryClass} type="button" onClick={() => { setPermissionLookup(undefined); void loadOperatingContext(); }}>Try again</button></Panel> : permissions.includes('recommendation.read') ? <EllieConversationPage key={session.user.id + ':' + organizationId} organizationId={organizationId} canApprove={permissions.includes('action.authorize')} canReadSituations={permissions.includes('situation.read')} canReadMessageLinks={permissions.includes('communication.read') && permissions.includes('customer.read')} canSend={permissions.includes('recommendation.generate')}/> : <Panel><h2>Ellie access required</h2><p className="muted">Your role cannot read Ellie conversations in this organisation.</p><Link className={secondaryClass} to="/workspace">Back to Home</Link></Panel>)}
    {activeScreen === 'overview' && visibleFirstWork && currentOrg?.roles.includes('OWNER') && <FirstWorkGuide key={firstWorkScope} job={visibleFirstWork}
      capabilityStatus={workspaceCapabilityInventoryStatus} permissionStatus={permissionStatus} permissions={permissions} capabilities={workspaceCapabilityRegistry}
      canManage={canManage} activating={firstSetup?.scope === firstWorkScope && firstSetup.busy} activationError={firstSetup?.scope === firstWorkScope ? firstSetup.error : ''} onActivate={job => void startFirstWork(job)} onDismiss={dismissFirstWork} onPause={() => selectWorkspaceFirstWork('CHOOSE')} onRetry={() => { void loadWorkspaceCapabilities(); void loadOperatingContext(); }}/>}
    {activeScreen === 'overview' && <HomeExperience organizationId={organizationId} organizationName={currentOrg?.name || 'your organisation'} userName={typeof session?.user?.user_metadata?.full_name === 'string' ? session.user.user_metadata.full_name : undefined} onRetryCapabilities={() => void loadWorkspaceCapabilities()} onRetryPermissions={loadOperatingContext} permissionStatus={permissionStatus} capabilityInventory={workspaceCapabilityRegistry} capabilityInventoryStatus={workspaceCapabilityInventoryStatus} permissions={permissions} roles={currentOrg?.roles ?? []} businessModels={businessModels} teamStructure={teamStructure} plannedRoles={plannedRoles} setupCompletedAt={setupCompletedAt} onResumeSetup={currentOrg?.roles.includes('OWNER') && permissionStatus === 'ready' && !setupCompletedAt ? resumeSetup : undefined} onOpenMessages={() => navigate('/workspace/messages')} onOpenCapability={openWorkspaceTool} connections={workspaceConnectionInventory}/> }
    {activeScreen === 'detail' && <><button className="back-link" onClick={()=>nav('overview')}><ArrowLeft size={15}/> Back to workspace</button>{activeSituation ? <><PageTitle eyebrow="SITUATION / DETAIL" title={activeSituation.title} description={activeSituation.summary || 'Review the evidence, recommendation and work connected to this situation.'} action={<Status value={activeSituation.severity}/>}/><div className="detail-grid"><Panel><div className="panel-head"><div><div className="eyebrow">SITUATION RECORD</div><h2>What we know</h2></div><Status value={activeSituation.status}/></div><div className="detail-facts"><div><span>Situation type</span><b>{activeSituation.situation_type.replaceAll('_',' ')}</b></div><div><span>Opened</span><b>{activeSituation.opened_at ? new Date(activeSituation.opened_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : 'Not provided'}</b></div><div><span>Customer reference</span><b>{activeSituation.customer_id || 'Not linked'}</b></div><div><span>Site reference</span><b>{activeSituation.site_id || 'Not linked'}</b></div><div><span>Asset reference</span><b>{activeSituation.asset_id || 'Not linked'}</b></div></div><div className="form-divider"/><div className="eyebrow">RECOMMENDATIONS</div>{activeSituation.recommendations.length ? activeSituation.recommendations.map(rec=><div className="recommendation" key={rec.id}><b>{rec.summary}</b><small>{rec.rationale || 'No rationale supplied.'}</small><span>{rec.confidence == null ? 'Confidence not provided' : Math.round(rec.confidence*100)+'% confidence'}</span></div>) : <p className="muted">No recommendation is recorded for this situation.</p>}</Panel><Panel><div className="eyebrow">WORK ITEMS</div><h2>What needs to happen</h2>{activeSituation.workItems.length ? activeSituation.workItems.map(work=><div className="work-card" key={work.id}><div className="work-card-head"><b>{work.title || work.work_type.replaceAll('_',' ')}</b><Status value={work.status}/></div><p>{work.priority} priority · {work.assigned_actor_id ? 'Assigned' : 'Unassigned'} · {work.due_at ? 'Due '+new Date(work.due_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : 'No due time'}</p>{work.actions.map(action=><div className="action-row" key={action.id}><span><b>{action.action_type.replaceAll('_',' ')}</b><small>{action.consequence_class} · {action.status}</small></span>{action.status === 'PROPOSED' && permissions.includes('action.authorize') ? <button className={secondaryClass} disabled={actionBusy===action.id} onClick={()=>void runAction(action)}>Authorize</button> : action.status !== 'SUCCEEDED' && permissions.includes('work.execute') ? <button className={secondaryClass} disabled={actionBusy===action.id} onClick={()=>void runAction(action)}>{actionBusy===action.id?'Updating…':action.status==='AUTHORIZED'?'Start work':'Update work'}</button> : <Status value={action.status}/>}</div>)}<button className={buttonClass} onClick={()=>nav('work')}>Open field investigation <ArrowRight size={15}/></button></div>) : <><p className="muted">No work item is attached yet.</p><button className={buttonClass} disabled={actionBusy!==''} onClick={()=>void propose(activeSituation)}>{actionBusy?'Proposing…':'Propose investigation'} <ArrowRight size={15}/></button></>}</Panel></div><Panel className="next-step-panel"><div><div className="eyebrow">NEXT STEP</div><h3>Keep the outcome connected to its evidence.</h3><p className="muted">When work is complete, record what was observed and submit it for verification. Evidence alone does not silently close a situation.</p></div><button className={buttonClass} onClick={()=>nav('verify')}>Record verification <ClipboardCheck size={16}/></button></Panel></> : <div className="empty-state">This situation is not in the current organization queue. Refresh or return to the workspace.</div>}</>}
    {activeScreen === 'work' && workCentreError && <Panel><p role="alert">{workCentreError}</p><button className={secondaryClass} onClick={() => void loadWorkCentre()}>Retry record</button></Panel>}
    {activeScreen === 'work' && workCentreBusy && !activeSituation && !activeWorkItem && <p role="status">Loading record…</p>}
    {activeScreen === 'work' && (!workCentreBusy || activeSituation || activeWorkItem) && (activeSituation ? <><button className="back-link" onClick={()=>nav('overview')}><ArrowLeft size={15}/> Back to workspace</button><PageTitle eyebrow="WORK / FIELD INVESTIGATION" title={activeSituation.title || 'Assigned field work'} description="Record what was checked, what was found and what action was taken. Work completion and situation verification are separate steps."/><Panel><div className="eyebrow">FIELD CHECKLIST</div><h2>Investigation record</h2><div className="checklist">{['Confirm the reported condition at the site','Inspect the relevant equipment and connections','Capture readings, photographs or technician notes','Record the action taken and any remaining uncertainty'].map((label,index)=><label key={label}><input type="checkbox"/><span><b>0{index+1}</b>{label}</span></label>)}</div><p className="muted">The checklist is a working aid. Use the action record and verification workflow to persist operational evidence.</p>{activeSituation.workItems[0]?.actions?.length ? activeSituation.workItems[0].actions.map(action=><div className="action-row" key={action.id}><span><b>{action.action_type.replaceAll('_',' ')}</b><small>{action.status}</small></span><button className={secondaryClass} disabled={actionBusy===action.id} onClick={()=>void runAction(action)}>{actionBusy===action.id?'Updating…':'Advance work state'}</button></div>) : <p className="muted">No authorized action exists yet. Propose an investigation from the situation detail and obtain approval first.</p>}<button className={buttonClass} onClick={()=>nav('verify')}>Continue to verification <ArrowRight size={16}/></button></Panel></> : <><button className="back-link" onClick={()=>nav('overview')}><ArrowLeft size={15}/> Back to work</button><PageTitle eyebrow="WORK" title={workCentreItems.find(item=>item.id===selectedId)?.title || 'Work item'} description="One piece of work, from start to finish."/><Panel><h2>About this work</h2><p>{workDescription(workCentreItems.find(item=>item.id===selectedId)?.description)}</p><div className="queue-meta"><Status value={workCentreItems.find(item=>item.id===selectedId)?.priority || 'NORMAL'}/><Status value={workCentreItems.find(item=>item.id===selectedId)?.status || 'OPEN'}/></div>{activeWorkItem?.evidence?.length ? <div className="work-evidence-list"><div className="eyebrow">WHAT WAS DONE</div>{activeWorkItem.evidence.map(entry=><article className="work-evidence-card" key={entry.id}><small>{new Date(entry.recorded_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})} · {entry.source.replaceAll('_',' ')}</small><p>{entry.statement}</p></article>)}</div> : null}{activeWorkItem?.history?.length ? <div className="work-evidence-list"><div className="eyebrow">HISTORY</div>{activeWorkItem.history.map(entry=><article className="work-evidence-card" key={entry.id}><small>{new Date(entry.occurred_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})} </small><p>{workHistorySentence(entry)}</p></article>)}</div> : null}<p className="muted">{workCentreItems.find(item=>item.id===selectedId)?.customer?.name || 'No customer linked'} · {workCentreItems.find(item=>item.id===selectedId)?.assigned_actor_id ? 'Assigned' : 'Unassigned'} · {workCentreItems.find(item=>item.id===selectedId)?.due_at ? 'Due '+new Date(workCentreItems.find(item=>item.id===selectedId)!.due_at!).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : 'No due date'}</p><div className="form-divider"/>{activeWorkItem&&<WorkResourceContext work={activeWorkItem}/>}{activeWorkItem?.customer_id&&<CustomerConversation key={'messages:'+activeWorkItem.id} customerId={activeWorkItem.customer_id} permissions={permissions}/>}{activeWorkItem&&<WorkFieldVisit key={activeWorkItem.id+':'+activeWorkItem.updated_at} work={activeWorkItem} canDispatch={['work.assign','work.execute','site.read'].every(permission=>permissions.includes(permission))} fieldServiceEnabled={Boolean(context?.capabilities?.includes('FIELD_SERVICE'))} onChanged={()=>void loadWorkCentre()}/>}{activeWorkItem?.maintenanceSource&&<div className="form-stack"><button className={secondaryClass} onClick={()=>navigate('/workspace/capabilities/MAINTENANCE?recordId='+activeWorkItem.maintenanceSource!.planId)}>Return to maintenance plan</button><p className="muted">This task records work for {new Date(activeWorkItem.maintenanceSource.scheduledFor).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}. Review the plan separately before closing it.</p></div>}{activeWorkItem?.contractSource&&<div className="form-stack"><button className={secondaryClass} onClick={()=>navigate('/workspace/capabilities/CONTRACT_MANAGEMENT?recordId='+activeWorkItem.contractSource!.contractId+'&actionId='+activeWorkItem.contractSource!.actionId)}>Return to agreed action</button><p className="muted">Completing this task records its outcome. Review the agreement action separately before marking it complete.</p></div>}{['OPEN','ASSIGNED','IN_PROGRESS'].includes(activeWorkItem?.status || '') && <><div className="eyebrow">NEXT STEP</div><p className="muted">When you complete this work, what you write is saved with it as proof of what was done.</p></>}{workCentreItems.find(item=>item.id===selectedId)?.status === "OPEN" && !permissions.includes("work.assign") && <p className="muted">Nobody has been given this yet. Your role can’t take it on yourself; ask whoever assigns the work.</p>}{(workCentreItems.find(item=>item.id===selectedId)?.status === 'ASSIGNED' || workCentreItems.find(item=>item.id===selectedId)?.status === 'OPEN' && permissions.includes('work.assign')) && <button className={buttonClass} disabled={workTransitionBusy} onClick={()=>void transitionIndependentWork(selectedId,'IN_PROGRESS')}>{workTransitionBusy?'Updating…':workCentreItems.find(item=>item.id===selectedId)?.status==='OPEN'?'Assign to me and start':'Start work'}</button>}{workCentreItems.find(item=>item.id===selectedId)?.status === 'IN_PROGRESS' && <><label className="field-wrap"><span className="field-label">What was done? (needed to complete)</span><textarea className="field textarea" rows={4} value={workTransitionReason} onChange={event=>setWorkTransitionReason(event.target.value)} placeholder="Describe what was done, what changed and any readings, customer confirmation or remaining uncertainty." maxLength={4000}/></label><button className={buttonClass} disabled={workTransitionBusy || workTransitionReason.trim().length<10} onClick={()=>void transitionIndependentWork(selectedId,'COMPLETED')}>{workTransitionBusy?'Recording…':'Complete work'}</button></>}{['OPEN','ASSIGNED','IN_PROGRESS'].includes(workCentreItems.find(item=>item.id===selectedId)?.status || '') && <details className="work-cancel"><summary>Cancel this work instead</summary><label className="field-wrap"><span className="field-label">Why is it being cancelled?</span><textarea className="field textarea" rows={2} value={workCancelReason} onChange={event=>setWorkCancelReason(event.target.value)} placeholder="For example: the customer fixed it themselves." maxLength={1000}/></label><button className={secondaryClass} disabled={workTransitionBusy || workCancelReason.trim().length<10} onClick={()=>void transitionIndependentWork(selectedId,'CANCELLED')}>Cancel work</button></details>}</Panel></>)}{activeScreen === 'verify' && <><button className="back-link" onClick={()=>activeSituation ? nav('detail') : nav('overview')}><ArrowLeft size={15}/> Back</button><PageTitle eyebrow="VERIFICATION / PROOF OF RESULT" title="Confirm what changed." description="Record the evidence that supports the result. A verification statement is not treated as a successful resolution unless the backend confirms it."/><div className="form-layout"><Panel><form className="form-stack" onSubmit={verifySituation}><div className="eyebrow">ACTION COMPLETED</div><p className="muted">{activeSituation?.title || 'Select a situation from your workspace to attach verification evidence.'}</p><label className="field-wrap"><span className="field-label">Proof of result</span><textarea className="field textarea" rows={6} value={evidence} onChange={e=>setEvidence(e.target.value)} placeholder="What was observed after the work? Include readings, test results, customer confirmation or remaining issues." required/></label><div className="notice"><ShieldCheck size={17}/> Evidence is recorded against the selected situation and work item. The API decides the verification state.</div><button className={buttonClass} disabled={verifyBusy || !activeSituation?.workItems[0]}>{verifyBusy?'Recording evidence…':'Submit verification evidence'} <ArrowRight size={16}/></button></form></Panel><aside className="guidance-panel"><div className="eyebrow">VERIFICATION STANDARD</div><h3>Close the loop with proof.</h3><ol><li><b>State the result</b><span>Describe what changed, not what you hoped would happen.</span></li><li><b>Attach supporting evidence</b><span>Measurements, photographs, service notes or customer confirmation.</span></li><li><b>Keep uncertainty visible</b><span>Partial or inconclusive evidence must not be presented as a verified fix.</span></li></ol></aside></div></>}
    

    {activeScreen === 'more' && <section className="workspace-more" aria-labelledby="workspace-more-title">
      <h1 id="workspace-more-title">More</h1>
      {settingsMenu(true)}
    </section>}
    {activeScreen === 'settings' && <>
      {!settingsDetailOpen && <PageTitle eyebrow="" title="Settings" description=""/>}
      <div className={`settings-layout ${settingsDetailOpen ? 'settings-layout-detail' : 'settings-layout-overview'}`}>
        <div className="settings-content">
      {settingsDetailOpen && <div className="settings-back-row"><button type="button" className="button button-light" onClick={() => openSettingsSection('')} aria-label="Back to all settings"><ArrowLeft size={15}/> All settings</button></div>}
      {settingsDetailOpen && !quickBusinessProfile && <h1 className="settings-detail-title">{settingsMenuGroups.flatMap(group => group.items).find(([section]) => section === settingsSection)?.[1] ?? 'Settings'}</h1>}
      {!settingsSection && activeScreen === 'settings' && settingsMenu(false)}
      {settingsSection === 'security' ? <OrganizationSecurityCenter onNavigate={openSettingsSection}/> : null}
      {settingsSection === 'sessions' ? <SecuritySessionsSettings/> : null}
      {settingsSection === 'preferences' ? <PersonalPreferencesSettings/> : null}
      {settingsSection === 'billing' ? <OrganizationBillingSettings/> : null}
      {settingsUsesWorkspaceAccess && (settingsAccess === 'loading' ? <p role="status" className="muted">Checking your settings access…</p>
        : settingsAccess === 'error' ? <Panel><p role="alert">We couldn’t check your settings access.</p><button type="button" className={secondaryClass} onClick={() => { setPermissionLookup(undefined); void loadOperatingContext(); }}>Try again</button></Panel>
        : <>
      {((settingsSection === 'people' && !canManage && !permissions.includes('organization.members.manage'))
        || (settingsSection === 'organisation' && !canManage)
        || (settingsSection === 'capabilities' && !canManage)
        || (settingsSection === 'ellie' && !canManage && !permissions.includes('recommendation.read')))
        && <Panel><p>You don’t have access to these settings. Ask your organisation admin if you need access.</p></Panel>}
      {settingsSection === 'audit' && !permissions.includes('audit.read') ? <Panel><div className="notice"><ShieldCheck size={18}/> Your membership does not grant permission to read organisation audit history.</div></Panel> : null}
      {settingsSection === 'audit' && permissions.includes('audit.read') ? <OrganizationAuditSettings/> : null}
      {settingsSection === 'approvals' && canManage ? <SmallTeamSignoffSettings/> : null}
      {settingsSection === 'approvals' && permissions.includes('action.authorize') ? <OrganizationApprovalsSettings key={organizationId} organizationId={organizationId}/> : null}
      {settingsSection === 'approvals' && !permissions.includes('action.authorize') ? <Panel><div className="notice"><ShieldCheck size={18}/> Your membership does not grant permission to review or decide approvals.</div></Panel> : null}
      {settingsSection === 'ellie' && <>{permissions.includes('recommendation.read') && <EllieVoiceSettings/>}{canManage && <EllieGovernanceSettings/>}</>}
      {settingsSection === 'notifications' && !canReadNotificationFeed ? <Panel><div className="notice"><ShieldCheck size={18}/> Your membership does not grant permission to read organisation notifications.</div></Panel> : null}
      {settingsSection === 'notifications' && canReadNotificationFeed ? <><OrganizationNotificationSettings key={session.user.id + ':' + organizationId}/><div className="button-row" style={{ marginTop: 16 }}><Link className={secondaryClass} to={NOTIFICATION_HISTORY}>View notification history</Link></div></> : null}
      {settingsSection === 'connections' && searchParams.get('firstWork') === '1' && visibleFirstWork === 'CUSTOMER_SUPPORT' && canManage && <p className="muted">Connecting WhatsApp or Gmail is optional for support work. <Link to="/workspace" replace>Back to your first job</Link></p>}
      {settingsSection === 'connections' ? <ConnectionsCenter key={permissionScope} userId={session.user.id} organizationId={organizationId} canManage={canManage} onConnectionsChanged={loadWorkspaceCapabilities} onOpenWhatsApp={id=>navigate('/workspace/messages/whatsapp.inbox?connection='+encodeURIComponent(id))} onOpenGoogleReader={id=>navigate('/workspace/messages/google.gmail?connection='+encodeURIComponent(id))}/> : null}
      {settingsSection === 'people' && (canManage || permissions.includes('organization.members.manage')) ? <PeopleTeamsSettings key={permissionScope} organizationId={organizationId} userId={session.user.id} businessModels={businessModels} teamStructure={teamStructure} plannedRoles={plannedRoles}/> : null}
      {settingsSection === 'organisation' && (canManage) ? (
        <BusinessProfileConfigurator
          organizationName={currentOrg?.name || 'Your business'}
          canManage={canManage}
          quickBusinessProfile={quickBusinessProfile}
          workAreas={capabilities}
          enabledCapabilities={context ? selectedEnabledCapabilities(context) : []}
          savedBusinessModels={savedProfileModels}
          businessModels={businessModels}
          onBusinessModelsChange={setBusinessModels}
          operatingModelDescription={operatingModelDescription}
          onOperatingModelDescriptionChange={setOperatingModelDescription}
          profileName={profileName}
          onProfileNameChange={setProfileName}
          operatingActivities={operatingActivities}
          onOperatingActivitiesChange={setOperatingActivities}
          customerSegments={customerSegments}
          onCustomerSegmentsChange={setCustomerSegments}
          serviceResponsibilities={serviceResponsibilities}
          onServiceResponsibilitiesChange={setServiceResponsibilities}
          paymentModels={paymentModels}
          onPaymentModelsChange={setPaymentModels}
          textProfileDirty={textProfileDirty}
          profileDirty={profileDirty}
          saveBusy={saveBusy}
          onSaveProfile={saveProfileFromConfigurator}
          onDiscardProfile={discardProfileChanges}
          onManageWorkAreas={() => openSettingsSection('capabilities')}
        />
      ) : null}
      {settingsSection === 'capabilities' && canManage ? <form onSubmit={saveContext} className="settings-single-column">
        {returningToTask ? <div className="notice">You opened this from a task in your workspace. Saving returns you straight back to that task.</div> : null}
        {firstWorkFocus && <p className="muted">Choose {firstWorkJobs[firstWorkFocus].workArea}, then save to open that work area.</p>}
        <Panel><p className="muted">Switch on the work your team does. You can change this at any time.</p>
          <p className="capability-summary"><b>{selectedCapabilities.length} of {capabilities.length} on</b></p>
          {capabilityGroups.map(group => <section className="capability-group settings-capability-group" key={group.title} aria-labelledby={'work-area-group-'+group.title.replace(/\W+/g,'-')}>
            <h3 id={'work-area-group-'+group.title.replace(/\W+/g,'-')}>{group.title}</h3>
            <div className="capability-list">{capabilities.filter(([key])=>group.keys.includes(key as never)).map(([key,label])=>{const selected=selectedCapabilities.includes(key);return <button type="button" key={key} aria-pressed={selected} className={selected?'capability enabled':'capability'} disabled={saveBusy} onClick={()=>setSelectedCapabilities(current=>selected?current.filter(item=>item!==key):[...current,key])}>
              <span className="capability-copy"><b>{label}</b><small>{capabilityGuidance[key]}</small></span>
              <span className="capability-switch" aria-hidden="true"><span/></span><span className="capability-switch-label">{selected?'On':'Off'}</span>
            </button>;})}</div>
          </section>)}
        </Panel>
        <button className={buttonClass} disabled={saveBusy}>{saveBusy ? 'Saving…' : 'Save'}</button>
      </form> : null}
        </>)}
        </div>
      </div>
    </>}

  </Suspense></div></main></div>;
}
