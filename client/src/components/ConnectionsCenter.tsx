import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import ConnectorJobs from './ConnectorJobs';
import { ConnectedAppsSettings } from './ConnectedApps';
import toast from 'react-hot-toast';
import './connection-catalogue.css';
import { ArrowLeft, Plug, ShieldCheck, Play, Pause } from 'lucide-react';
import LinkedRecordsReview from './LinkedRecordsReview';
import GoogleSheetConnectionSetup from './GoogleSheetConnectionSetup';
import Microsoft365Settings from './Microsoft365Settings';
import GoogleDataUseConsent from './GoogleDataUseConsent';
import EquipmentConnectionSetup from './EquipmentConnectionSetup';
import PawapayConnectionPanel from './PawapayConnectionPanel';
import { BusinessPhoneSetup, SmsConnectionSetup, WhatsAppTestNumberConnect } from './CustomerMessagingSettings';
import ProviderIcon, { hasProviderLogo } from '@/components/ProviderIcon';
import GoogleToolIcon from '@/components/GoogleToolIcon';
import { subscribeToVisibleRecordReads } from '@/lib/visible-record-revalidation';
import { getActiveOrganizationId } from '@/lib/api';
import { connectionSetupFocus, dropConnectionAttempt, getConnectionAttempt, resolveConnectionReturn, saveConnectionAttempt, setConnectionSetupFocus, settingsTool } from '@/lib/connection-return';
import { canOpenGmailReader, canOpenWhatsAppHistory, googleSignInNeeded, googleAccountAccessLabel, googleCompletionFailure, googleConsentCapabilities, connectionStatusLabel as describeConnectionStatus, connectionStatusDetail as describeConnectionStatusDetail, connectionScopeLabel } from '@/lib/connection-status';
import TaxConnectionSetup from './TaxConnectionSetup';
import { Link } from 'react-router-dom';
import {
  getByocCatalogue, listIntegrationConnections, createByocConnection, saveByocCredentials,
  startGoogleOAuth, completeGoogleConnection, startWhatsAppEmbeddedSignup, completeWhatsAppEmbeddedSignup, setIntegrationConnectionStatus,
  listIntegrationEvents, listIntegrationSourceRecords, type ByocCatalogueItem,
  type IntegrationConnection, type IntegrationEventRecord, getIntegrationReconciliation, decideIntegrationIdentityLink,
  resolveIntegrationReconciliationCase, type IntegrationIdentityLink, type IntegrationReconciliationCase,
} from '@/lib/operational-api';

type ProviderKey = ByocCatalogueItem['providerKey'];
const providerNames: Partial<Record<ProviderKey, string>> = {
  LENCO_MOBILE_MONEY: 'Lenco',
  MICROSOFT_365: 'Microsoft 365',
  CUSTOM_WEBHOOK: 'Signed webhook',
};
/** Equipment makers share one sign-in screen, which also shows their account and its equipment. */
const isEquipmentMaker = (key: ProviderKey | null) => key === 'VICTRON_VRM' || key === 'DEYE_CLOUD' || key === 'SOLARMAN';
const canOpenProviderSetup = (app: ByocCatalogueItem) => app.availability !== 'COMING_SOON'
  && (app.providerKey === 'DIGITAX' || app.providerKey === 'MICROSOFT_365' || app.providerKey === 'GOOGLE_WORKSPACE' || app.providerKey === 'WHATSAPP_BUSINESS' || app.providerKey === 'AFRICAS_TALKING_SMS' || app.providerKey === 'PHONE_SMS_GATEWAY' || app.providerKey === 'PAWAPAY_MOBILE_MONEY' || app.providerKey === 'MCP_APP' || isEquipmentMaker(app.providerKey));

let metaSdkLoadPromise: Promise<void> | null = null;
function loadMetaSdk(): Promise<void> {
  const w = window as Window & { FB?: any };
  if (w.FB) return Promise.resolve();
  if (metaSdkLoadPromise) return metaSdkLoadPromise;
  metaSdkLoadPromise = new Promise<void>((resolve, reject) => {
    document.querySelector<HTMLScriptElement>('script[data-meta-sdk="true"]')?.remove();
    const script = document.createElement('script');
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      if (error) {
        script.remove();
        metaSdkLoadPromise = null;
        reject(error);
      } else {
        script.dataset.metaLoaded = 'true';
        resolve();
      }
    };
    const timeout = window.setTimeout(() => finish(new Error('Meta SDK did not load within 15 seconds. Check whether connect.facebook.net is blocked by the network, browser or content-security policy.')), 15000);
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.defer = true;
    script.dataset.metaSdk = 'true';
    script.dataset.metaLoading = 'true';
    script.onload = () => finish(w.FB ? undefined : new Error('Meta SDK script loaded but did not initialize. Check the Meta app ID and allowed domains.'));
    script.onerror = () => finish(new Error('Meta SDK request failed. The browser could not load connect.facebook.net; check network filtering and the app Content-Security-Policy.'));
    document.head.appendChild(script);
  });
  return metaSdkLoadPromise;
}
function connectionStatusLabel(item: IntegrationConnection): string {
  if (item.status === 'ACTIVE' && item.authorization_required && !item.configuration?.provider_identity) return 'Sign-in not finished';
  return describeConnectionStatus(item);
}

function connectionStatusDetail(item: IntegrationConnection): string {
  return describeConnectionStatusDetail(item);
}
const plainEvent = (value: string) => { const text = value.replace(/[._-]+/g, ' ').toLowerCase().trim(); return text.charAt(0).toUpperCase() + text.slice(1); };
function ProviderMark({provider}: {provider: ProviderKey}) {
  return <ProviderIcon providerKey={provider}/>;
}

const credentialFields: Partial<Record<ProviderKey, Array<{key:string;label:string;secret?:boolean}>>> = {
  LENCO_MOBILE_MONEY: [],
};

export default function ConnectionsCenter({ canManage, userId, organizationId, onOpenWhatsApp, onOpenGoogleReader, onConnectionsChanged }: { canManage: boolean; userId: string; organizationId: string; onOpenWhatsApp?: (connectionId: string) => void; onOpenGoogleReader?: (connectionId: string) => void; onConnectionsChanged?: () => void }) {
  // Someone who pressed "Sign in to Google again" elsewhere goes straight there.
  const [signIn] = useState(() => new URL(window.location.href).searchParams.get('signIn') === '1');
  const [catalogue,setCatalogue]=useState<ByocCatalogueItem[]>([]);
  const [items,setItems]=useState<IntegrationConnection[]>([]);
  const [busy,setBusy]=useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const readVersion = useRef(0);
  const foregroundRead = useRef<number | null>(null);
  const pickerOffered=catalogue.some(entry=>entry.providerKey==='GOOGLE_WORKSPACE' && entry.capabilities?.some(capability=>typeof capability!=='string' && capability.key==='sheets_picker' && capability.availability==='AVAILABLE'));
  const gmailSendOffered=catalogue.some(entry=>entry.providerKey==='GOOGLE_WORKSPACE' && entry.capabilities?.some(capability=>typeof capability!=='string' && capability.key==='gmail_send' && capability.availability==='AVAILABLE'));
  const sheetsReadOffered=catalogue.some(entry=>entry.providerKey==='GOOGLE_WORKSPACE' && entry.capabilities?.some(capability=>typeof capability!=='string' && capability.key==='sheets_read' && capability.availability==='AVAILABLE'));
  const calendarOffered=catalogue.some(entry=>entry.providerKey==='GOOGLE_WORKSPACE' && entry.capabilities?.some(capability=>typeof capability!=='string' && capability.key==='calendar' && capability.availability==='AVAILABLE'));
  // One sign-in covers everything this workspace can use. Google lets the person untick what they don't want.
  const googleAccess:Array<'gmail_read'|'gmail_send'|'calendar'>=['gmail_read',...(gmailSendOffered?['gmail_send' as const]:[]),...(calendarOffered?['calendar' as const]:[])];
  const allows=(item:IntegrationConnection,scope:string)=>Array.isArray(item.configuration?.granted_provider_scopes)&&(item.configuration!.granted_provider_scopes as unknown[]).includes('https://www.googleapis.com/auth/'+scope);
  const [jobProviders,setJobProviders]=useState<string[]|null|undefined>(undefined);
  const [activeProvider,setActiveProvider]=useState<ProviderKey|null>(() => new URL(window.location.href).searchParams.has('microsoft')?'MICROSOFT_365':settingsTool(new URL(window.location.href)));
  const [read,setRead]=useState(true);
  const [credentials,setCredentials]=useState<Record<string,string>>({});
  const [selected,setSelected]=useState<IntegrationConnection|null>(null);
    const [notice,setNotice]=useState('');
    const [history,setHistory]=useState<Record<string,IntegrationEventRecord[]>>({});
  const [records,setRecords]=useState<Record<string,Array<{id:string;resource_key:string;external_record_id:string;entity_type:string;source_uri:string|null;current_normalized:Record<string,unknown>;last_seen_at:string}>>>({});
  const [review,setReview]=useState<Record<string,{cases:IntegrationReconciliationCase[];identityLinks:IntegrationIdentityLink[]}>>({});
  const [reviewBusy,setReviewBusy]=useState('');
  const finishingGoogle = useRef<string | null>(null);
  const scopeActive = useRef(false);
  const statusWrite = useRef<string | null>(null);
  const [statusPending, setStatusPending] = useState('');
  const [confirmDisconnect, setConfirmDisconnect] = useState('');
  const [statusFeedback, setStatusFeedback] = useState<{id: string; message: string; uncertain?: boolean} | null>(null);
  const [startingGoogle, setStartingGoogle] = useState(false);
  const [googleConsent,setGoogleConsent]=useState<{connectionId:string;noticeCapabilities:string[];capabilities:Array<'gmail_read'|'drive_files'|'sheets_read'|'gmail_send'|'calendar'>}|null>(null);
  const googleSetupWrite = useRef(false);
  const load = useCallback(async (quiet = false) => {
    if (!canManage || getActiveOrganizationId() !== organizationId ||
        (quiet && foregroundRead.current !== null)) return;
    const version = ++readVersion.current;
    if (!quiet) {
      foregroundRead.current = version;
      setBusy(true);
    }
    const isCurrent = () => readVersion.current === version && getActiveOrganizationId() === organizationId;
    try {
      const [catalogueResult, connectionsResult] = await Promise.all([getByocCatalogue(), listIntegrationConnections()]);
      if (!isCurrent()) return;
      if (connectionsResult.organizationId !== organizationId) {
        setLoadFailed(true);
        return;
      }
      setCatalogue(catalogueResult.integrations);
      setItems(connectionsResult.connections);
      setLoaded(true);
      setLoadFailed(false);
      return connectionsResult.connections;
    } catch {
      if (isCurrent()) setLoadFailed(true);
    } finally {
      if (foregroundRead.current === version) {
        foregroundRead.current = null;
        if (getActiveOrganizationId() === organizationId) setBusy(false);
      }
    }
  }, [canManage, organizationId]);
  useEffect(() => {
    scopeActive.current = canManage;
    if (!canManage) return;
    void load();
    const stop = subscribeToVisibleRecordReads({
      document, window,
      isSafe: () => foregroundRead.current === null && !finishingGoogle.current && !statusWrite.current && getActiveOrganizationId() === organizationId,
      read: async () => { await load(true); },
    });
    return () => {
      stop();
      scopeActive.current = false;
      ++readVersion.current;
      foregroundRead.current = null;
    };
  }, [canManage, organizationId, load]);
  const rememberNewAccount = (connection: IntegrationConnection) => {
    // A list request that began before a completed create cannot hide the pending account.
    ++readVersion.current;
    setItems(current => [connection, ...current.filter(item => item.id !== connection.id)]);
  };
  const currentScopeForRefresh = useCallback(() => scopeActive.current && getActiveOrganizationId() === organizationId, [organizationId]);
  const finishGoogle = useCallback(async (attempt: { attemptId: string; userId: string; organizationId: string; connectionId: string; expiresAt: number; provider: 'GOOGLE_WORKSPACE' | 'WHATSAPP_BUSINESS' }) => {
    if (finishingGoogle.current || getActiveOrganizationId() !== organizationId ||
        attempt.userId !== userId || attempt.organizationId !== organizationId || attempt.expiresAt <= Date.now()) return;
    finishingGoogle.current = attempt.attemptId;
    setNotice('Finishing Google authorization…');
    try {
      const result = await completeGoogleConnection(attempt.connectionId, attempt.attemptId);
      if (getActiveOrganizationId() !== organizationId) return;
      if (!result.connected) throw new Error('Google has not been connected');
      dropConnectionAttempt(window.sessionStorage, attempt);
      setConnectionSetupFocus('GOOGLE_WORKSPACE');
      setNotice(result.sheetsRangeRequired ? 'Google Sheets authorized. Choose the spreadsheet range you want to read.'
        : result.syncStatus === 'DEGRADED'
        ? 'Google authorized. The first Gmail sync needs attention; review the connection below.'
        : result.initialGmail?.moreAvailable
          ? 'Google authorized. Recent messages are ready in Gmail Reader. More messages are available to sync.'
          : 'Google authorized. Review the account and Gmail sync status below.');
      await load();
      if (currentScopeForRefresh()) onConnectionsChanged?.();
    } catch (error) {
      if (getActiveOrganizationId() !== organizationId) return;
      const failure = googleCompletionFailure(error);
      if (!failure.canCheck) dropConnectionAttempt(window.sessionStorage, attempt);
      setNotice(failure.message);
      await load();
    } finally {
      finishingGoogle.current = null;
    }
  }, [userId, organizationId, load, currentScopeForRefresh, onConnectionsChanged]);
  useEffect(() => {
    if (!canManage || !userId || !organizationId) return;
    const url = new URL(window.location.href);
    const result = resolveConnectionReturn(url, window.sessionStorage, { userId, organizationId });
    if (result.kind === 'NONE') {
      const focus = connectionSetupFocus(url);
      const google = getConnectionAttempt(window.sessionStorage, 'GOOGLE_WORKSPACE');
      if ((!focus || focus === 'GOOGLE_WORKSPACE') && google?.userId === userId && google.organizationId === organizationId && google.expiresAt > Date.now()) {
        setActiveProvider('GOOGLE_WORKSPACE');
        setNotice('Google sign-in was started but not finished. Check connection status before starting again.');
      }
      if (focus === 'WHATSAPP_BUSINESS') {
        const inProgress = getConnectionAttempt(window.sessionStorage, focus);
        if (inProgress?.userId === userId && inProgress.organizationId === organizationId) {
          setNotice('If you left the Meta window, continue the connection here. Account setup on its own does not connect WhatsApp.');
        }
      }
      return;
    }
    if (result.kind === 'OTHER_SCOPE' || result.kind === 'OTHER_TAB') {
      setNotice(result.kind === 'OTHER_SCOPE'
        ? 'Return to the account and workspace where you started this connection. No connection was completed here.'
        : 'Continue from the Enerlectra tab where you started, or start a new connection here.');
      return;
    }
    if (!result.attempt) return;
    setActiveProvider('GOOGLE_WORKSPACE');
    if (result.kind === 'pending') {
      void finishGoogle(result.attempt);
    } else {
      dropConnectionAttempt(window.sessionStorage, result.attempt);
      setConnectionSetupFocus('GOOGLE_WORKSPACE');
      setNotice(result.kind === 'cancelled'
        ? 'Google authorization was cancelled. No new access was granted. Continue when you’re ready.'
        : 'This Google connection attempt was not completed. Continue to try again.');
    }
  }, [canManage, userId, organizationId, finishGoogle]);
  const beginGoogleAuthorization = async (connectionId: string, capabilities: Array<'gmail_read'|'drive_files'|'sheets_read'|'gmail_send'|'calendar'> = ['gmail_read']) => {
    if (!scopeActive.current || getActiveOrganizationId() !== organizationId) return;
    setGoogleConsent({connectionId,capabilities,noticeCapabilities:googleConsentCapabilities(capabilities, items.find(item => item.id === connectionId)?.configuration?.granted_provider_scopes)});
  };
  const confirmGoogleAuthorization = async () => {
    const request=googleConsent;
    setGoogleConsent(null);
    if(!request||!scopeActive.current||getActiveOrganizationId()!==organizationId)return;
    setStartingGoogle(true);
    try {
    const {connectionId,capabilities}=request;
    const attemptId = window.crypto.randomUUID();
    if (!saveConnectionAttempt(window.sessionStorage, { userId, organizationId }, 'GOOGLE_WORKSPACE', connectionId, attemptId, Date.now() + 10 * 60 * 1000)) {
      throw new Error('This browser could not save your connection progress. Enable session storage to continue.');
    }
    setConnectionSetupFocus('GOOGLE_WORKSPACE');
    const authorization = await startGoogleOAuth(connectionId, capabilities, attemptId, { userId, organizationId });
    if (!scopeActive.current || getActiveOrganizationId() !== organizationId) return;
    if (authorization.returnMode !== 'SETTINGS_BOUND') throw new Error('Google connection setup is updating. Try again shortly.');
    window.location.assign(authorization.authorizationUrl);
    } catch(error) {
      if(scopeActive.current&&getActiveOrganizationId()===organizationId)toast.error(error instanceof Error?error.message:'Could not start Google authorization');
    } finally {
      if(scopeActive.current&&getActiveOrganizationId()===organizationId)setStartingGoogle(false);
    }
  };
  useLayoutEffect(()=>{if(activeProvider){window.scrollTo({top:0,left:0,behavior:'auto'});document.querySelector<HTMLElement>('.main-area')?.scrollTo({top:0,left:0,behavior:'auto'});}},[activeProvider]);
  const connectGoogle = async (requested:Array<'gmail_read'|'sheets_read'|'gmail_send'|'calendar'>=['gmail_read']) => {
    if (!canManage || googleSetupWrite.current || statusWrite.current || getActiveOrganizationId() !== organizationId) return;
    googleSetupWrite.current = true;
    setStartingGoogle(true);
    try {
      // A tenant has one Google provider identity. Resume pending authorization;
      // never create another connection when an account is already connected.
      const existing = items.find(item =>
        item.provider_key === 'GOOGLE_WORKSPACE' &&
        item.status !== 'REVOKED' &&
        item.status !== 'SUSPENDED'
      );
      if (existing && (existing.configuration?.provider_identity || existing.sync_status === 'CONNECTED' || existing.sync_status === 'HEALTHY')) {
        setSelected(existing);
        setNotice('Google is already connected. Manage it below.');
        return;
      }
      const connection = existing ?? (await createByocConnection({
        providerKey: 'GOOGLE_WORKSPACE',
        connectorKey: 'google-' + window.crypto.randomUUID(),
        displayName: 'Google account',
        dataCategories: requested.includes('sheets_read')?['spreadsheet']:['email'],
        accessScopes: { read: true, proposed_write: false },
      }, { userId, organizationId })).connection;
      if (!scopeActive.current || getActiveOrganizationId() !== organizationId) return;
      if (!existing) rememberNewAccount(connection);
      setSelected(connection);
      await beginGoogleAuthorization(connection.id,requested);
    } catch (error) {
      if (!scopeActive.current || getActiveOrganizationId() !== organizationId) return;
      toast.error(error instanceof Error ? error.message : 'Could not connect the existing Google account');
      await load();
    } finally {
      googleSetupWrite.current = false;
      if (scopeActive.current && getActiveOrganizationId() === organizationId) setStartingGoogle(false);
    }
  };
  const connectWhatsApp = async (connectionId: string) => {
    const attemptId = window.crypto.randomUUID();
    if (!saveConnectionAttempt(window.sessionStorage, { userId, organizationId }, 'WHATSAPP_BUSINESS', connectionId, attemptId, Date.now() + 10 * 60 * 1000)) {
      throw new Error('This browser could not save your connection progress. Enable session storage to continue.');
    }
    setConnectionSetupFocus('WHATSAPP_BUSINESS');
    const config = await startWhatsAppEmbeddedSignup(connectionId);
    if (config.returnMode !== 'SETTINGS_BOUND') throw new Error('WhatsApp connection setup is updating. Reload Enerlectra and try again.');
    const w = window as Window & { FB?: any };
    if (!w.FB) await loadMetaSdk();
    if (!w.FB) throw new Error('Meta login is unavailable in this browser');
    w.FB.init({ appId: config.appId, autoLogAppEvents: true, xfbml: false, version: config.graphApiVersion || 'v24.0' });
    setNotice('Continue in Meta to authorize the WhatsApp Business account you already use. You can keep using your WhatsApp Business app if Meta allows it for your number.');
    const session = await new Promise<{ code: string; wabaId: string; phoneNumberId?: string }>((resolve, reject) => {
      let code = '';
      let assets: { wabaId?: string; phoneNumberId?: string } = {};
      let settled = false;
      const finish = () => {
        if (!settled && code && assets.wabaId) {
          settled = true; window.removeEventListener('message', onMessage);
          resolve({ code, wabaId: assets.wabaId, phoneNumberId: assets.phoneNumberId });
        }
      };
      const onMessage = (event: MessageEvent) => {
        try {
          const messageOrigin = new URL(event.origin);
          if (messageOrigin.protocol !== 'https:' || !(messageOrigin.hostname === 'facebook.com' || messageOrigin.hostname.endsWith('.facebook.com')) || typeof event.data !== 'string') return;
          const message = JSON.parse(event.data);
          if (message?.type !== 'WA_EMBEDDED_SIGNUP' || !message.data) return;
          const data = message.data;
          if (data.event === 'FINISH' || data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
            assets = { wabaId: String(data.waba_id || data.messaging_account_ids?.[0] || ''), phoneNumberId: typeof data.phone_number_id === 'string' ? data.phone_number_id : undefined };
            finish();
          } else if (data.event === 'CANCEL' || data.event === 'ERROR') {
            settled = true; window.removeEventListener('message', onMessage);
            reject(new Error('WhatsApp authorization was not completed in Meta'));
          }
        } catch { /* Ignore unrelated cross-window messages. */ }
      };
      window.addEventListener('message', onMessage);
      w.FB!.login((response: any) => {
        if (response?.authResponse?.code) { code = response.authResponse.code; finish(); }
        else if (!settled) { settled = true; window.removeEventListener('message', onMessage); reject(new Error('Meta authorization was cancelled or did not return a code')); }
      }, {
        config_id: config.configurationId,
        response_type: 'code',
        override_default_response_type: true,
        // Embedded Signup v4 selects products and permissions in the Meta Login for Business
        // configuration. Coexistence remains a launch-time choice: this featureType is required
        // to surface WhatsApp Business App onboarding for an eligible existing Business App number.
        // Do not send the retired v2/v3 sessionInfoVersion override; v4 supplies session logging.
        extras: {
          setup: {},
          featureType: 'whatsapp_business_app_onboarding',
        },
      });
      window.setTimeout(() => {
        if (!settled) { settled = true; window.removeEventListener('message', onMessage); reject(new Error('Meta authorization timed out. You can safely retry the connection.')); }
      }, 10 * 60 * 1000);
    });
    const attempt = getConnectionAttempt(window.sessionStorage, 'WHATSAPP_BUSINESS');
    if (getActiveOrganizationId() !== organizationId || !attempt || attempt.attemptId !== attemptId ||
        attempt.userId !== userId || attempt.organizationId !== organizationId || attempt.expiresAt <= Date.now()) {
      throw new Error('Return to the account and workspace that started the connection, then continue setup.');
    }
    const result = await completeWhatsAppEmbeddedSignup({ state: config.state, code: session.code, wabaId: session.wabaId, phoneNumberId: session.phoneNumberId });
    if (!result.connected || result.connectionId !== connectionId || getActiveOrganizationId() !== organizationId) return;
    dropConnectionAttempt(window.sessionStorage, attempt);
    const syncFailed = result.syncStatus === 'DEGRADED' || result.initialSync?.some(item => item.status === 'FAILED') === true || Boolean(result.warningCode);
    if (syncFailed) {
      toast.error('WhatsApp connected, but earlier messages didn’t all come across');
      setNotice('WhatsApp is connected, but your earlier contacts or messages didn’t all come across. New messages can still arrive. You don’t need to connect again.');
    } else {
      toast.success('WhatsApp Business connected');
      setNotice('Meta is sending your contacts and earlier messages. They will appear in Messages as they arrive.');
    }
    await load();
    if (currentScopeForRefresh()) onConnectionsChanged?.();
  };
  const create=async(e:React.FormEvent)=>{
    e.preventDefault();
    if (activeProvider !== 'WHATSAPP_BUSINESS') return;
    try {
      const existing=items.find(item=>item.provider_key==='WHATSAPP_BUSINESS'&&item.status!=='REVOKED'&&item.status!=='SUSPENDED');
      if(existing){
        setSelected(existing);
        if(existing.sync_status!=='CONNECTED'&&existing.sync_status!=='HEALTHY'){
          await connectWhatsApp(existing.id);
        } else {
          setNotice('WhatsApp Business already has a connection for this organisation. Manage the existing account below.');
        }
        return;
      }
      const result=await createByocConnection({providerKey:'WHATSAPP_BUSINESS',connectorKey:'whatsapp-business-primary',displayName:'WhatsApp Business',dataCategories:['messages'],accessScopes:{read,proposed_write:false}});
      rememberNewAccount(result.connection);setSelected(result.connection);
      await connectWhatsApp(result.connection.id);
    }catch(e){
      if (getActiveOrganizationId() !== organizationId) return;
      toast.error(e instanceof Error?e.message:'Connection creation failed');
      setNotice('WhatsApp authorization was not confirmed. Setting up an account in Meta is not the same as connecting it. Continue the connection when you’re ready.');
    }
  };
  const storeCredentials=async()=>{
    if(!selected)return;
    if(selected.provider_key==='WHATSAPP_BUSINESS') { toast.error('WhatsApp is connected through Meta authorization. Manual credentials are not accepted in the customer flow.'); return; }
    try{await saveByocCredentials(selected.id,credentials);setCredentials({});setNotice('Credentials encrypted and stored.');toast.success('Credentials stored securely');await load();}
    catch(e){toast.error(e instanceof Error?e.message:'Could not store credentials');}
  };
  const google=async(item:IntegrationConnection,capabilities:Array<'gmail_read'|'drive_files'|'sheets_read'|'gmail_send'|'calendar'>=['gmail_read'])=>{
    try{await beginGoogleAuthorization(item.id,capabilities);}
    catch(e){toast.error(e instanceof Error?e.message:'Couldn’t open Google sign-in. Try again.');}
  };
  // Ask for what this account already allowed, so signing in again brings everything back in one go.
  const signInAgain=(item:IntegrationConnection)=>google(item,['gmail_read',
    ...(gmailSendOffered&&allows(item,'gmail.send')?['gmail_send' as const]:[]),
    ...(calendarOffered&&allows(item,'calendar.events.owned')?['calendar' as const]:[]),
    ...(sheetsReadOffered&&allows(item,'spreadsheets.readonly')?['sheets_read' as const]:[])]);
  const signInStarted = useRef(false);
  const toSignIn = signIn && loaded ? items.filter(googleSignInNeeded) : [];
  useEffect(() => {
    if (toSignIn.length !== 1 || signInStarted.current) return;
    signInStarted.current = true;
    const url = new URL(window.location.href); url.searchParams.delete('signIn'); window.history.replaceState(window.history.state, '', url);
    void signInAgain(toSignIn[0]);
  });
  const currentScope = () => scopeActive.current && getActiveOrganizationId() === organizationId;
  const describeStatusCheck = (items: IntegrationConnection[] | undefined, id: string) => {
    const connection = items?.find(row => row.id === id);
    if (!connection) return { id, uncertain: true, message: 'The change is not confirmed. Check this connection before trying again.' };
    const message = connection.status === 'REVOKED'
      ? 'Disconnected from Enerlectra. We could not verify whether the provider removed its authorization. Check the provider’s security settings if you need to remove it there too.'
      : connection.status === 'SUSPENDED' ? 'The latest check shows the connection is paused.'
      : 'The latest check shows the connection is active. Check its access and sync status below.';
    return { id, message };
  };
  async function verifyConnection(id: string) {
    if (!currentScope() || statusWrite.current) return;
    const connections = await load();
    if (currentScope()) setStatusFeedback(describeStatusCheck(connections, id));
  }
  async function updateStatus(item: IntegrationConnection, status: IntegrationConnection['status']) {
    if (!canManage || !currentScope() || statusWrite.current || googleSetupWrite.current || item.status === 'REVOKED' ||
      (status === 'REVOKED' && confirmDisconnect !== item.id) ||
      (statusFeedback?.id === item.id && statusFeedback.uncertain)) return;
    statusWrite.current = item.id;
    setStatusPending(item.id);
    setConfirmDisconnect('');
    setStatusFeedback(null);
    // Prevent an older list request from putting a changed connection back.
    ++readVersion.current;
    try {
      const result = await setIntegrationConnectionStatus(item.id, status, { userId, organizationId, timeoutMs: 30_000 });
      if (!currentScope()) return;
      if (result.organizationId !== organizationId || result.connection.id !== item.id || result.connection.status !== status) {
        throw new Error('Connection state was not confirmed');
      }
      setItems(current => current.map(row => row.id === item.id ? { ...row, ...result.connection } : row));
      if (status === 'REVOKED') {
        setSelected(current => current?.id === item.id ? null : current);
        const message = item.provider_key === 'GOOGLE_WORKSPACE'
          ? result.providerAuthorizationRevoked === true
            ? 'Disconnected from Enerlectra. Google confirmed that access was removed.'
            : 'Disconnected from Enerlectra. Google did not confirm that access was removed. Check your Google Account security settings.'
          : item.provider_key === 'WHATSAPP_BUSINESS'
            ? 'Disconnected from Enerlectra. This does not remove access in Meta. Manage that in your Meta Business settings.'
            : 'Disconnected from Enerlectra.';
        setStatusFeedback({id: item.id, message});
      } else {
        setStatusFeedback({id: item.id, message: status === 'SUSPENDED'
          ? 'Connection paused.' : 'Connection resumed. Check account access and sync status below.'});
      }
      await load();
    } catch {
      if (!currentScope()) return;
      // A lost response does not mean the disconnect failed. Re-read, never
      // replay the write or claim that a provider changed its access.
      setStatusFeedback({id: item.id, uncertain: true, message: 'The change is not confirmed. Checking the current connection…'});
      const connections = await load();
      if (currentScope()) setStatusFeedback(describeStatusCheck(connections, item.id));
    } finally {
      statusWrite.current = null;
      if (currentScope()) setStatusPending('');
    }
  }
  const historyFor=async(item:IntegrationConnection)=>{
    try{const r=await listIntegrationEvents(item.id);setHistory(x=>({...x,[item.id]:r.events}));}
    catch(e){toast.error(e instanceof Error?e.message:'Could not load event history');}
  };
  const openTool=async(item:IntegrationConnection)=>{
    setSelected(item);
    try{const result=await listIntegrationSourceRecords(item.id);setRecords(x=>({...x,[item.id]:result.records}));}
    catch(e){toast.error(e instanceof Error?e.message:'Could not open connected tool');}
  };
  const reviewFor=async(item:IntegrationConnection)=>{
    setReviewBusy(item.id);
    try{const result=await getIntegrationReconciliation(item.id);setReview(x=>({...x,[item.id]:result}));}
    catch(e){toast.error(e instanceof Error?e.message:'Couldn’t load linked records');}
    finally{setReviewBusy('');}
  };
  const decideLink=async(item:IntegrationConnection,link:IntegrationIdentityLink,status:'CONFIRMED'|'REJECTED')=>{
    try{await decideIntegrationIdentityLink(item.id,link.id,status);toast.success(status==='CONFIRMED'?'Records linked':'Kept separate');await reviewFor(item);}
    catch(e){toast.error(e instanceof Error?e.message:'Couldn’t save your choice');}
  };
  const resolveCase=async(item:IntegrationConnection,caseItem:IntegrationReconciliationCase,decision:{action:'LINK';canonicalEntityId:string}|{action:'APPLY_SOURCE'|'KEEP_CANONICAL'|'DISMISS'})=>{
    try{await resolveIntegrationReconciliationCase(item.id,caseItem.id,decision);toast.success('Choice saved');await reviewFor(item);}
    catch(e){toast.error(e instanceof Error?e.message:'Couldn’t save your choice');}
  };
  const uniqueApps = [...new Map(catalogue.map(app => [app.providerKey, app])).values()];
  // No fallback catalogue. Existing accounts remain reachable on error or
  // when a provider is no longer advertised for new setup.
  const existingProviders = jobProviders === undefined ? [] :
    [...new Set(items.filter(item => item.status !== 'REVOKED').map(item => item.provider_key as ProviderKey))]
      .filter(key => !Array.isArray(jobProviders) || !jobProviders.includes(key));
  // One plain sentence on what the provider last reported, for the row that needs attention.
  const problemFor = (connectionId: string | null) => {
    const item = connectionId ? items.find(row => row.id === connectionId) : undefined;
    return item && (item.last_error_code || item.sync_status === 'DEGRADED' || item.sync_status === 'ERROR') ? connectionStatusDetail(item) : null;
  };
  const providerName = (key: ProviderKey) => providerNames[key] ?? uniqueApps.find(app => app.providerKey === key)?.name ?? key;
  const openProvider = (key: ProviderKey) => {
    setActiveProvider(key);
    setConnectionSetupFocus(key==='GOOGLE_WORKSPACE' || key==='WHATSAPP_BUSINESS' ? key : null);
    setNotice('');
  };
  const activeApp = uniqueApps.find(app => app.providerKey === activeProvider);
  const viewingExistingOnly = activeApp !== undefined && !canOpenProviderSetup(activeApp);
  const providerItems = items.filter(item=>item.provider_key===activeProvider);
  const verifiedGoogleItems = providerItems.filter(item=>item.provider_key==='GOOGLE_WORKSPACE' && Boolean(item.configuration?.provider_identity));
  const pendingGoogleItems = providerItems.filter(item=>item.provider_key==='GOOGLE_WORKSPACE' && !item.configuration?.provider_identity && item.status==='ACTIVE');
  const hasCurrentVerifiedGoogle = verifiedGoogleItems.some(item => item.status !== 'REVOKED');
  const canStartGoogle = !providerItems.some(item => item.status !== 'REVOKED');
  const pendingGoogleAttempt = getConnectionAttempt(window.sessionStorage, 'GOOGLE_WORKSPACE');
  const canCheckGoogleReturn = Boolean(pendingGoogleAttempt && pendingGoogleAttempt.userId === userId &&
    pendingGoogleAttempt.organizationId === organizationId && pendingGoogleAttempt.expiresAt > Date.now() &&
    !finishingGoogle.current);
  const visibleProviderItems = activeProvider==='GOOGLE_WORKSPACE'
    ? [...(hasCurrentVerifiedGoogle ? [] : pendingGoogleItems.slice(0,1)), ...verifiedGoogleItems]
    : providerItems;
  const hiddenGoogleAttempts = activeProvider==='GOOGLE_WORKSPACE' && !hasCurrentVerifiedGoogle ? Math.max(0,pendingGoogleItems.length-1) : 0;

  if(!canManage)return <div className="panel"><p>You don’t have access to manage tools. Ask your workspace administrator.</p></div>;
  return <div className="connections-center" aria-busy={busy}>
    {googleConsent&&<GoogleDataUseConsent capabilities={googleConsent.noticeCapabilities} onCancel={()=>setGoogleConsent(null)} onConfirm={()=>void confirmGoogleAuthorization()}/> }
    {!loaded && !loadFailed && <p role="status">Loading connected apps…</p>}
    {loadFailed && <div className="notice"><p role="alert">{loaded ? 'Could not check for updates. Showing the last loaded connections.' : 'Could not load connected apps.'}</p><button type="button" className="button button-light" onClick={() => void load()} disabled={busy}>Try again</button></div>}
    {loaded && <>
    {!activeProvider && <ConnectorJobs key={organizationId} organizationId={organizationId} onOpenProvider={key=>openProvider(key as ProviderKey)} onShown={setJobProviders} problemFor={problemFor}/>}
    {!activeProvider && existingProviders.length > 0 && <section className="connections-catalogue-category" aria-labelledby="tools-existing"><div className="connections-catalogue-heading"><h2 id="tools-existing">Existing connections</h2><p className="muted">Connected earlier. We no longer offer these to new workspaces.</p></div>
        <ul className="connections-catalogue-list">{existingProviders.map(key => <li className="connections-catalogue-row" key={key}>
          <span className="connections-catalogue-icon" aria-hidden="true"><Plug size={19}/></span>
          <div className="connections-catalogue-copy"><strong>{providerName(key)}</strong><p className="muted">You can still manage or disconnect it.</p></div>
          <div className="connections-catalogue-actions"><button className="connections-catalogue-action" type="button" aria-label={`Manage existing ${providerName(key)} connections`} onClick={()=>openProvider(key)}>Manage</button></div>
        </li>)}</ul>
      </section>}
    {activeProvider && <div className="settings-back-row"><button type="button" className="button button-light" onClick={()=>{setActiveProvider(null);setConnectionSetupFocus(null);const clearMicrosoft=new URL(window.location.href);clearMicrosoft.searchParams.delete('microsoft');clearMicrosoft.searchParams.delete('microsoft_attempt');window.history.replaceState(window.history.state,'',clearMicrosoft);setSelected(null);setNotice('');setConfirmDisconnect('');window.scrollTo({top:0,left:0,behavior:'auto'});document.querySelector<HTMLElement>('.main-area')?.scrollTo({top:0,left:0,behavior:'auto'});}}><ArrowLeft size={15}/> All tools</button><span className="settings-back-tool">{hasProviderLogo(activeProvider) && <span aria-hidden="true"><ProviderIcon providerKey={activeProvider}/></span>}{providerName(activeProvider)}</span></div>}
    {activeProvider==='LENCO_MOBILE_MONEY'&&<div className="panel connections-provider-detail"><div className="connections-provider-heading"><ProviderMark provider="LENCO_MOBILE_MONEY"/><div><h2>Existing Lenco connections</h2></div></div><p>New Lenco connections are no longer offered. Review the activity and records for this organisation’s existing connections below.</p></div>}
    {activeProvider==='MICROSOFT_365'&&<Microsoft365Settings key={userId+':'+organizationId} scope={{userId,organizationId}} onChanged={()=>load(true)}/>}
    {activeProvider==='PAWAPAY_MOBILE_MONEY'&&!viewingExistingOnly&&<PawapayConnectionPanel items={items} onChanged={()=>load(true)}/>}
    {viewingExistingOnly && <p className="muted">Review this organisation’s existing account. New connections aren’t available.</p>}
    {activeProvider==='GOOGLE_WORKSPACE'&&!viewingExistingOnly&&canStartGoogle&&<div className="panel connections-provider-detail">
      <div className="connections-provider-heading"><GoogleToolIcon tool="gmail"/><div><h2>{calendarOffered?'Gmail and Google Calendar':'Gmail'}</h2></div></div>
      <p>{gmailSendOffered ? 'Sign in with Google and allow reading and sending. Your recent emails open from Home, and staff with access can reply. Nothing is sent until someone presses Send.' + (calendarOffered ? ' Allow the calendar too, and your visits and events sit side by side.' : '') : 'Sign in with Google and allow reading. Your recent emails open from Home. Enerlectra can’t send, change or delete them.'}</p>
      <div className="connection-actions"><button type="button" className="button button-dark" onClick={()=>void connectGoogle(googleAccess)} disabled={busy || startingGoogle || Boolean(statusPending)}><span className="google-tool-action-label"><GoogleToolIcon tool="gmail"/> {startingGoogle?'Starting Google connection…':verifiedGoogleItems.length?'Connect Google again':calendarOffered?'Connect Google':'Connect Gmail'}</span></button>
      {pickerOffered && <p className="muted">Connect the Google account first, then choose spreadsheets inside Enerlectra.</p>}</div>
    </div>}
    {activeProvider==='WHATSAPP_BUSINESS' && !viewingExistingOnly && !providerItems.some(item=>item.status!=='REVOKED' && (item.status==='SUSPENDED' || ['CONNECTED','HEALTHY','DEGRADED'].includes(item.sync_status || ''))) &&
      <form className="panel settings-grid" onSubmit={create}>
        <div className="connections-provider-heading"><ProviderMark provider="WHATSAPP_BUSINESS"/><h2>Connect WhatsApp Business</h2></div>
        <p className="muted">Sign in with Meta and choose an eligible WhatsApp Business number. Connecting doesn’t send messages.</p>
        <label><input type="checkbox" checked={read} onChange={e=>setRead(e.target.checked)}/> Allow Enerlectra to read permitted records</label>
        <button className="button button-dark" disabled={busy}>Continue WhatsApp connection</button>
      </form>}
    {activeProvider==='PHONE_SMS_GATEWAY' && !viewingExistingOnly && <BusinessPhoneSetup connections={providerItems} scope={{ userId, organizationId }} onChanged={async () => { await load(); }}/>}
    {activeProvider && isEquipmentMaker(activeProvider) && !viewingExistingOnly && <EquipmentConnectionSetup key={activeProvider} providerKey={activeProvider} scope={{ userId, organizationId }} onChanged={async () => { await load(); }}/>}
    {activeProvider==='DIGITAX' && !viewingExistingOnly && <TaxConnectionSetup scope={{ userId, organizationId }} onChanged={async () => { await load(); }}/>}
    {activeProvider==='WHATSAPP_BUSINESS' && <WhatsAppTestNumberConnect onChanged={async () => { await load(); }}/>}
    {activeProvider==='MCP_APP' && <ConnectedAppsSettings key={organizationId}/>}
    {activeProvider==='AFRICAS_TALKING_SMS' && !viewingExistingOnly && <SmsConnectionSetup connections={providerItems} scope={{ userId, organizationId }} onChanged={async () => { await load(); }}/>}
    {notice&&<div className="panel" role="status"><p>{notice}</p>{activeProvider==='GOOGLE_WORKSPACE' && canCheckGoogleReturn && <button type="button" className="button button-light" onClick={()=>{
      const attempt = getConnectionAttempt(window.sessionStorage, 'GOOGLE_WORKSPACE');
      if (attempt?.userId === userId && attempt.organizationId === organizationId && attempt.expiresAt > Date.now()) void finishGoogle(attempt);
      else setNotice('No current Google attempt. Continue the connection to start again.');
    }}>Check connection status</button>}</div>}
    {selected&&credentialFields[selected.provider_key as ProviderKey]&&<div className="panel"><h2>{selected.display_name}</h2>{credentialFields[selected.provider_key as ProviderKey]!.map(f=><label className="field-wrap" key={f.key}><span>{f.label}</span><input className="field" type={f.secret?'password':'text'} value={credentials[f.key]||''} onChange={e=>setCredentials(x=>({...x,[f.key]:e.target.value}))}/></label>)}<button className="button button-dark" onClick={()=>void storeCredentials()}>Save connection securely</button></div>}
    {activeProvider && activeProvider!=='MICROSOFT_365' && !((isEquipmentMaker(activeProvider) || activeProvider==='DIGITAX') && !viewingExistingOnly) && visibleProviderItems.length > 0 && <div className="panel">
      <div className="panel-head"><div><h2>{activeProvider==='GOOGLE_WORKSPACE'?'Google account':'Accounts'}</h2></div></div>
      {visibleProviderItems.map(item=>{
        const isGoogle = item.provider_key==='GOOGLE_WORKSPACE';
        const canOpenGmail = isGoogle && canOpenGmailReader(item);
        const canOpenWhatsApp = item.provider_key==='WHATSAPP_BUSINESS' && canOpenWhatsAppHistory(item);
        const active = item.status==='ACTIVE';
        const blocked = Boolean(statusPending) || Boolean(statusFeedback?.id===item.id && statusFeedback.uncertain);
        const accountEmail = item.configuration?.provider_identity as {email?:unknown}|undefined;
        const googleNeedsSignIn = isGoogle && active && (googleSignInNeeded(item) || item.authorization_required || !accountEmail);
        const googlePending = isGoogle && active && item.sync_status==='PENDING_AUTH';
        const googleScopeMissing = item.last_error_code==='GOOGLE_GMAIL_SCOPE_REQUIRED';
        const googleReady = isGoogle && active && Boolean(accountEmail) && !googleNeedsSignIn;
        const manage = <details className="connection-diagnostics connection-account-options">
              <summary>Manage connection</summary>
              <div className="connection-actions">
                {active && isGoogle && Boolean(item.configuration?.provider_identity) && !googleNeedsSignIn && <button className="button button-light" disabled={blocked} onClick={()=>void signInAgain(item)}>Review Google access</button>}
                <button className="button button-light" onClick={()=>void historyFor(item)}>Recent activity</button>
                <button className="button button-light" onClick={()=>void reviewFor(item)} disabled={reviewBusy===item.id}>{reviewBusy===item.id?'Loading review…':'Review linked records'}</button>
              </div>
              <div className="connection-actions">
                {active && <button className="button button-light" disabled={blocked} onClick={()=>void updateStatus(item,'SUSPENDED')}><Pause size={14}/> Pause</button>}
                {item.status!=='REVOKED' && confirmDisconnect!==item.id && <button type="button" className="button button-light" disabled={blocked} onClick={()=>setConfirmDisconnect(item.id)}>Disconnect</button>}
              </div>
              {item.status!=='REVOKED' && Array.isArray(item.configuration?.granted_provider_scopes) && item.configuration!.granted_provider_scopes.length>0 &&
                <p className="muted">Approved access: {(item.configuration!.granted_provider_scopes as unknown[]).map(connectionScopeLabel).join(', ')}</p>}
              <small>Last checked: {item.last_sync_at?new Date(item.last_sync_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}):'Not yet'}{item.last_event_at?' · Last activity: '+new Date(item.last_event_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}):''}</small>
            </details>;
        const account = <article className={'connection-row connection-account-row'+(isGoogle?' google-account':'')} key={item.id}>
          {isGoogle ? <>
            <div className="google-account-heading">
              <div><b>{typeof accountEmail?.email==='string'?accountEmail.email:item.display_name}</b>
                {typeof accountEmail?.email==='string' && item.display_name && item.display_name!==accountEmail.email && !['Google account','Google','Gmail'].includes(item.display_name) && <p className="muted">{item.display_name}</p>}
                <p className="muted">{googleAccountAccessLabel(item)}</p>
              </div>
              {googleNeedsSignIn && !viewingExistingOnly && <button className="button button-dark" disabled={blocked||startingGoogle} onClick={()=>void (item.configuration?.provider_identity?signInAgain(item):google(item,googleAccess))}>{item.configuration?.provider_identity?'Sign in to Google again':'Continue Google connection'}</button>}
              {item.status==='SUSPENDED' && !viewingExistingOnly && <button className="button button-dark" disabled={blocked} onClick={()=>void updateStatus(item,'ACTIVE')}><Play size={14}/> Resume</button>}
            </div>
            {active && (googlePending || item.last_error_code || item.sync_status==='DEGRADED' || item.sync_status==='ERROR') && <p className="muted google-account-notice">{connectionStatusDetail(item)}</p>}
            {active && <div className="google-app-list" aria-label="Google applications">
              <section className="google-app-row" aria-label="Gmail">
                <GoogleToolIcon tool="gmail"/>
                <div className="google-app-copy"><h3>Gmail</h3>
                  <p className="muted">{googleNeedsSignIn?'Account sign-in required':googleScopeMissing||!canOpenGmail?'Read access not granted':allows(item,'gmail.send')&&gmailSendOffered?'Read and send access':'Read access'}</p>
                  {googleReady && canOpenGmail && gmailSendOffered && !allows(item,'gmail.send') && <details className="google-app-permissions"><summary>Email permissions</summary><p>Allow staff with permission to send email. Nothing is sent until they press Send.</p><button className="button button-light" disabled={blocked||startingGoogle} onClick={()=>void google(item,['gmail_read','gmail_send'])}>Allow staff to send email</button></details>}
                </div>
                {canOpenGmail && !googleScopeMissing && <button className={'button '+(googleNeedsSignIn?'button-light':'button-dark')} onClick={()=>onOpenGoogleReader?onOpenGoogleReader(item.id):void openTool(item)} disabled={blocked}>Open Gmail</button>}
                {googleReady && (!canOpenGmail||googleScopeMissing) && <button className="button button-light" disabled={blocked||startingGoogle} onClick={()=>void google(item,['gmail_read'])}>Allow Gmail access</button>}
              </section>
              {(pickerOffered || Boolean(item.configuration?.google_sheets_range)) && <GoogleSheetConnectionSetup key={item.id} connection={item} scope={{organizationId,userId}} pickerOffered={pickerOffered} accountReady={Boolean(accountEmail)&&!statusPending}/>}
              {calendarOffered && <section className="google-app-row" aria-label="Google Calendar">
                <GoogleToolIcon tool="calendar"/>
                <div className="google-app-copy"><h3>Google Calendar</h3><p className="muted">{googleNeedsSignIn?'Account sign-in required':allows(item,'calendar.events.owned')?'Calendar access granted':'Calendar access not granted'}</p></div>
                {googleReady && (allows(item,'calendar.events.owned')
                  ? <Link className="button button-dark" to={'/workspace/tools/google.calendar?connection='+encodeURIComponent(item.id)}>Open Google Calendar</Link>
                  : <button className="button button-light" disabled={blocked||startingGoogle} onClick={()=>void google(item,['gmail_read','calendar'])}>Add Google Calendar</button>)}
              </section>}
            </div>}
            {manage}
          </> : <>
          <div>
            <b>{item.display_name}</b>
            {typeof accountEmail?.email === 'string' && <p className="muted">{accountEmail.email}</p>}
            <p><span className="status">{connectionStatusLabel(item)}</span></p>
            {active && (item.last_error_code || item.sync_status==='DEGRADED' || item.sync_status==='ERROR') && <p className="muted">{connectionStatusDetail(item)}</p>}
          </div>
          <div className="connection-actions">
            {active && canOpenWhatsApp && <button className="button button-dark" onClick={()=>onOpenWhatsApp?onOpenWhatsApp(item.id):void openTool(item)} disabled={blocked}>Open WhatsApp messages</button>}
            {item.status==='SUSPENDED' && !viewingExistingOnly && <button className="button button-dark" disabled={blocked} onClick={()=>void updateStatus(item,'ACTIVE')}><Play size={14}/> Resume</button>}
            {manage}
          </div>
          </>}
{confirmDisconnect===item.id&&item.status!=='REVOKED'&&<div className="connection-history" role="group" aria-label={'Disconnect '+item.display_name}>
  <p>Disconnect <strong>{item.display_name}</strong> from this organisation? Enerlectra will stop using this account. This does not delete anything at the provider.</p>
  <div className="connection-actions">
    <button type="button" className="button button-light" onClick={()=>setConfirmDisconnect('')}>Keep connected</button>
    <button type="button" className="button button-dark" disabled={Boolean(statusPending)} onClick={()=>void updateStatus(item,'REVOKED')}>Confirm disconnect</button>
  </div>
</div>}
{statusPending===item.id&&<p role="status">Updating connection…</p>}
{statusFeedback?.id===item.id&&<div className="connection-history"><p role="status">{statusFeedback.message}</p>{statusFeedback.uncertain&&!statusPending&&<button type="button" className="button button-light" onClick={()=>void verifyConnection(item.id)} disabled={busy}>Check connection status</button>}</div>}
{history[item.id]&&<div className="connection-history"><b>Recent activity</b>{history[item.id].map(e=><p key={e.id}>{plainEvent(e.event_type)} · {plainEvent(e.status)} · {new Date(e.received_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</p>)}</div>}
{review[item.id]&&<LinkedRecordsReview links={review[item.id].identityLinks} cases={review[item.id].cases} onDecideLink={(link,status)=>void decideLink(item,link,status)} onResolveCase={(caseItem,decision)=>void resolveCase(item,caseItem,decision)}/>}</article>;
        return isGoogle && item.status==='REVOKED' ? <details key={item.id} className="google-account-history" open={statusFeedback?.id===item.id ? true : undefined}><summary>Disconnected account: {typeof accountEmail?.email==='string'?accountEmail.email:item.display_name}</summary>{account}</details> : account;})}{hiddenGoogleAttempts>0&&<p className="muted">{hiddenGoogleAttempts} earlier incomplete Google setup attempts are retained in the organisation record history and are not shown as separate accounts.</p>}</div>}
    {selected&&records[selected.id]&&<div className="panel"><h2>{selected.display_name}</h2><p className="muted">The latest records brought into Enerlectra.</p>{records[selected.id].length===0?<p className="muted">{selected.provider_key==='GOOGLE_WORKSPACE'?'No Gmail messages have synchronized yet. Check the status above, then sync after completing the listed step.':'No records are available yet. Complete this service’s setup, then run its supported sync.'}</p>:<div className="connection-history">{records[selected.id].map(record=><article className="connection-row" key={record.id}><div><b>{String(record.current_normalized.subject||record.current_normalized.name||record.current_normalized.title||record.external_record_id)}</b><p className="muted">{String(record.current_normalized.from||record.current_normalized.description||record.resource_key)} · {record.entity_type}</p>{typeof record.current_normalized.snippet === 'string' && <p>{record.current_normalized.snippet}</p>}<small>Updated {new Date(record.last_seen_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</small></div></article>)}</div>}</div>}

    </>}
    <p className="tools-assurance"><ShieldCheck size={17} aria-hidden="true"/> Only this workspace can use these connections. Keys and passwords are stored encrypted. Ellie can’t send or change anything in a connected tool.</p>
  </div>;
}
