import { postProviderCollection } from '../services/providerPayments.js';
import { GOOGLE_SIGN_IN_AGAIN_CODES } from '../services/googleSignIn.js';
import { GMAIL_SEND_SCOPE, GMAIL_READ_SCOPE, gmailSendingEnabled } from '../services/gmailOutbound.js';
import {GOOGLE_SHEETS_READ_SCOPE,googleSheetsEnabled,parseGoogleSheetsRange,sheetsSelection,succeededSheetsSelection,sheetsSnapshotId} from '../services/googleSheetsRange.js';
import { providerAuthorizationMissing } from '../services/workspaceCapabilityDiscovery.js';
import { GOOGLE_CALENDAR_SCOPE, googleCalendarEnabled } from '../services/googleCalendar.js';
import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { normalizeExcelInventoryRows } from '../services/excelInventoryBridge.js';
import { encryptConnectorCredentials, decryptConnectorCredentials } from '../services/integrationCredentialVault.js';
import { normalizeMobileNumber, parseAfricasTalkingCredentials } from '../services/smsOutboundMessaging.js';
import { isSmsProvider, sendSmsThroughConnection, smsEnvironment } from '../services/smsDispatch.js';
import { enablePhoneHeartbeat, listPhoneGatewayDevices, parsePhoneGatewayCredentials, PHONE_SMS_PROVIDER_KEY, phoneWebhookUrl, registerPhoneGatewayWebhooks, storedPhoneGatewayCredentials } from '../services/phoneSmsGateway.js';
import { credentialFingerprint, LIVE_TEST_ATTEMPTS, LIVE_TEST_MINUTES, liveTestDigest, liveTestMatches, newLiveTestCode, platformStopped, smsLiveVerified } from '../services/liveSending.js';
import { googleWorkspaceAdapter } from '../services/googleWorkspaceAdapter.js';
import { syncIntegrationConnection } from '../services/integrationSyncWorker.js';
import { processPendingIntegrationIdentityJobs } from '../services/integrationIdentityResolutionWorker.js';
import { initiateLencoMobileMoneyCollection, getLencoCollectionStatus, type ZambiaOperator } from '../services/lencoMobileMoneyAdapter.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { getMarketplaceCatalogue, listMarketplaceProviders } from '../services/integrationMarketplaceCatalog.js';
import { connectorJobsFor, withConnectorActionEvidence, type ConnectionRow } from '../services/connectorJobs.js';
import { connectionAuthorizationReturnUrl, isConnectionAttemptId, publicConnectionConfiguration } from '../services/connectionAuthorizationReturn.js';
import { createGoogleSheetsPickerRouter } from './googleSheetsPicker.js';
import { initiateWhatsAppCoexistenceSync } from '../services/whatsappCoexistenceSync.js';
import { provisionStandardTemplates } from '../services/whatsappTemplates.js';

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
const KEY = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const SCOPES = ['read', 'proposed_write'] as const;
// Retain only scopes we actually support and that Google previously granted.
// Never carry arbitrary configured scopes (e.g. legacy Drive access) into a new request.
const GOOGLE_WORKSPACE_RETAINABLE_SCOPES = [GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE, GOOGLE_SHEETS_READ_SCOPE, GOOGLE_CALENDAR_SCOPE] as const;
function previouslyGrantedGoogleScopes(configuration: Record<string, unknown>): string[] {
  const granted = configuration.granted_provider_scopes;
  return Array.isArray(granted) ? GOOGLE_WORKSPACE_RETAINABLE_SCOPES.filter(scope => granted.includes(scope)) : [];
}
const GOOGLE_COMPLETION_FAILURES = {
  GOOGLE_RETURN_RETRY_REQUIRED: { status: 502, error: 'Google did not authorize the connection. Restart consent.' },
  GOOGLE_CALENDAR_CONSENT_MISMATCH: { status: 409, error: 'Use the same Google account, keep what it already allows, and tick calendar access.' },
  GMAIL_SEND_CONSENT_MISMATCH: { status: 409, error: 'Use the same verified Google account and keep existing access while allowing sending.' },
  GOOGLE_SHEETS_CONSENT_MISMATCH: { status: 409, error: 'Use the same Google account and grant the requested read access while keeping existing permissions.' },
  GOOGLE_OAUTH_CALLBACK_FAILED: { status: 503, error: 'Google authorization could not be completed. Continue the connection again.' },
} as const;
type GoogleCompletionFailureCode = keyof typeof GOOGLE_COMPLETION_FAILURES;
const SAFE_GOOGLE_ADAPTER_FAILURES = new Set(['GOOGLE_OAUTH_NOT_CONFIGURED', 'GOOGLE_TOKEN_RESPONSE_INVALID', 'GOOGLE_WORKSPACE_SCOPE_REQUIRED', 'GOOGLE_REFRESH_TOKEN_REQUIRED', 'GOOGLE_ACCOUNT_IDENTITY_MISSING', 'GOOGLE_OAUTH_EXCHANGE_FAILED']);
function googleCompletionFailure(res: Response, code: unknown) {
  const safeCode: GoogleCompletionFailureCode = typeof code === 'string' && Object.hasOwn(GOOGLE_COMPLETION_FAILURES, code)
    ? code as GoogleCompletionFailureCode : 'GOOGLE_RETURN_RETRY_REQUIRED';
  const failure = GOOGLE_COMPLETION_FAILURES[safeCode];
  return res.status(failure.status).json({ error: failure.error, code: safeCode });
}

type VerifiedOAuthState = { connectionId: string; organizationId: string; expiresAt: number; nonce: string; actorId?: string; attemptId?: string; provider?: 'GOOGLE_WORKSPACE'|'WHATSAPP_BUSINESS' };

export function createIntegrationConnectionsRouter(authDb: SupabaseClient, serviceDb: SupabaseClient, options: { fetcher?: typeof fetch } = {}): Router {
  const smsFetcher = options.fetcher ?? fetch;
  const router = Router();
  router.use(createGoogleSheetsPickerRouter(authDb,serviceDb));
  const resolver = createTenantContextResolver(authDb);
  async function tenant(req: Request) {
    return resolver.resolve({
      accessToken: bearer(req),
      organizationId: req.header('x-organization-id') || undefined,
      correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
      requestId: req.header('x-request-id') || crypto.randomUUID(),
      source: 'api',
    });
  }
  function canManage(permissions: readonly string[], res: Response): boolean {
    if (permissions.includes('organization.manage')) return true;
    res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'organization.manage' });
    return false;
  }
  function tenantError(error: unknown, res: Response, fallback: string) {
    if (error instanceof TenantContextError) {
      return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
    }
    return res.status(500).json({ error: fallback });
  }

  // Only adapters that are implemented are executable; catalogue entries may also describe planned capabilities.
  // Marketplace catalogue is descriptive: a provider is listed once, with
  // independently stated capability readiness and its supported connection model.
  router.get('/catalogue', async (req, res) => {
    // Anonymous listings retain their generic shape. Never trust an organization header
    // alone when adding the restricted Sheets preview to a personalized listing.
    res.set('Cache-Control', 'private, no-store');
    if (!bearer(req)) return res.json(getMarketplaceCatalogue());
    try {
      const t = await tenant(req);
      return res.json(getMarketplaceCatalogue(t.organizationId));
    } catch (error) { return tenantError(error, res, 'Failed to load the connected tools catalogue'); }
  });

  // Connected tools by job: what already works with nothing connected, and which tools can
  // do the job automatically, with this company's own state for each.
  router.get('/jobs', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const { data, error } = await serviceDb.from('integration_connections')
        .select('id,provider_key,status,configuration,credential_ciphertext,sync_status,last_sync_at,last_event_at,last_error_code,access_scopes')
        .eq('organization_id', t.organizationId).limit(100);
      if (error) return res.status(500).json({ error: 'Failed to load connected tools', code: 'CONNECTOR_JOBS_FAILED' });
      const apps = await serviceDb.from('connected_apps').select('id').eq('organization_id', t.organizationId).limit(1);
      const providers = listMarketplaceProviders(t.organizationId);
      const connections = await withConnectorActionEvidence(serviceDb, t.organizationId, (data ?? []) as ConnectionRow[]);
      const jobs = connectorJobsFor({
        connectedApps: apps.error ? 0 : (apps.data ?? []).length,
        enabledWorkAreas: t.operatingContext.capabilities,
        connections,
        listedProviders: providers.map(provider => provider.providerKey),
        listedCapabilities: providers.flatMap(provider => provider.capabilities.filter(capability => capability.availability === 'AVAILABLE').map(capability => provider.providerKey + ':' + capability.key)),
      });
      return res.json({ organizationId: t.organizationId, jobs });
    } catch (error) { return tenantError(error, res, 'Failed to load connected tools'); }
  });

  router.get('/', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const { data, error } = await serviceDb.from('integration_connections')
        .select('id,organization_id,connector_key,provider_key,status,configuration,display_name,data_categories,field_mappings,access_scopes,sync_status,last_sync_at,last_event_at,last_error_code,created_at,updated_at,credential_ciphertext')
        .eq('organization_id', t.organizationId).order('created_at', { ascending: false }).limit(100);
      if (error) return res.status(500).json({ error: 'Failed to load connections', code: 'INTEGRATION_CONNECTION_LIST_FAILED' });
      const connections = (data ?? []).map(({ credential_ciphertext, ...connection }) => ({
        ...connection, configuration: publicConnectionConfiguration(connection.configuration), authorization_required: providerAuthorizationMissing({ ...connection, credential_ciphertext }),
      }));
      return res.json({ connections, organizationId: t.organizationId });
    } catch (error) { return tenantError(error, res, 'Failed to load connections'); }
  });

  router.post('/', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const body = req.body ?? {};
      if (!object(body) || Object.keys(body).some((key) => !['connectorKey', 'displayName', 'dataCategories', 'accessScopes', 'providerKey'].includes(key))) {
        return res.status(400).json({ error: 'Unknown connection fields are not accepted', code: 'INVALID_INTEGRATION_CONNECTION' });
      }
      const connectorKey = typeof body.connectorKey === 'string' ? body.connectorKey.trim().toLowerCase() : '';
      const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
      if (!KEY.test(connectorKey) || !displayName || displayName.length > 120) {
        return res.status(400).json({ error: 'A valid connector key and display name are required', code: 'INVALID_INTEGRATION_CONNECTION' });
      }
      const dataCategories = Array.isArray(body.dataCategories)
        ? [...new Set(body.dataCategories.filter((x: unknown) => typeof x === 'string' && /^[a-z][a-z0-9_.-]{0,49}$/.test(x)))]
        : [];
      if (dataCategories.length > 30) return res.status(400).json({ error: 'Too many data categories', code: 'INVALID_INTEGRATION_CONNECTION' });
      const requestedScopes = object(body.accessScopes) ? body.accessScopes : {};
      if (Object.keys(requestedScopes).some((key) => !SCOPES.includes(key as typeof SCOPES[number]) || typeof requestedScopes[key] !== 'boolean')) {
        return res.status(400).json({ error: 'Access scopes are invalid', code: 'INVALID_INTEGRATION_SCOPES' });
      }
      // Connection does not imply external write or execution authority.
      const accessScopes = {
        read: requestedScopes.read === true,
        proposed_write: requestedScopes.proposed_write === true,
        execute: false,
      };
      const providerKey = body.providerKey ?? 'CUSTOM_WEBHOOK';
      if (providerKey !== 'CUSTOM_WEBHOOK' && providerKey !== 'GOOGLE_WORKSPACE' && providerKey !== 'WHATSAPP_BUSINESS' && providerKey !== 'AFRICAS_TALKING_SMS' && providerKey !== PHONE_SMS_PROVIDER_KEY) {
        const error = providerKey === 'LENCO_MOBILE_MONEY' ? 'New Lenco connections are no longer offered.' : 'This provider cannot be connected yet.';
        return res.status(400).json({ error, code: 'INTEGRATION_PROVIDER_UNAVAILABLE' });
      }
      // Africa's Talking gets a delivery-report token: only its digest is stored
      // and the callback URL is returned once, like a webhook credential.
      const isSms = providerKey === 'AFRICAS_TALKING_SMS';
      // The business phone has no bearer token: its notifications use a per-connection key set when it connects.
      const isPhone = providerKey === PHONE_SMS_PROVIDER_KEY;
      const credential = providerKey === 'CUSTOM_WEBHOOK' || isSms ? crypto.randomBytes(32).toString('base64url') : null;
      const credentialDigest = credential ? crypto.createHash('sha256').update(credential, 'utf8').digest('hex') : null;
      const { data, error } = await serviceDb.from('integration_connections').insert({
        organization_id: t.organizationId,
        connector_key: connectorKey,
        provider_key: providerKey,
        auth_method: providerKey === 'CUSTOM_WEBHOOK' ? 'BEARER_SHA256' : isSms || isPhone ? 'API_KEY' : 'OAUTH2',
        credential_digest: credentialDigest,
        status: 'ACTIVE',
        configuration: isPhone ? { connection_method: 'business_phone', provider: 'sms_gateway_for_android', environment: 'live', resources: ['sms_outbound', 'sms_inbound', 'sms_delivery_reports'] } : isSms ? { connection_method: 'api_key', provider: 'africas_talking', environment: 'sandbox', resources: ['sms_outbound', 'sms_delivery_reports'] } : providerKey === 'CUSTOM_WEBHOOK' ? { connection_method: 'signed_webhook', signature: 'HMAC-SHA256', timestamp_header: 'x-enerlectra-timestamp', signature_header: 'x-enerlectra-signature' } : providerKey === 'GOOGLE_WORKSPACE' ? { connection_method: 'oauth2', resources: ['gmail_messages'] } : { connection_method: 'META_EMBEDDED_SIGNUP_V4', preferred_mode: 'WHATSAPP_BUSINESS_COEXISTENCE', available_modes: ['WHATSAPP_BUSINESS_COEXISTENCE'], resources: ['messages', 'statuses', 'contacts', 'history', 'message_echoes'] },
        display_name: displayName,
        data_categories: dataCategories,
        field_mappings: {},
        // SMS sending reads no records, so its token can never feed record ingress.
        access_scopes: isSms || isPhone ? { read: false, proposed_write: false, execute: false } : accessScopes,
        sync_status: providerKey === 'GOOGLE_WORKSPACE' || providerKey === 'WHATSAPP_BUSINESS' || isSms || isPhone ? 'PENDING_AUTH' : 'PENDING',
      }).select('id,organization_id,connector_key,provider_key,status,configuration,display_name,data_categories,field_mappings,access_scopes,sync_status,last_sync_at,last_event_at,last_error_code,created_at,updated_at').single();
      if (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'A connection with this key already exists in this organisation', code: 'INTEGRATION_CONNECTION_EXISTS' });
        return res.status(500).json({ error: 'Failed to create connection', code: 'INTEGRATION_CONNECTION_CREATE_FAILED' });
      }
      // Webhook credentials are returned once.
      if (isPhone) return res.status(201).json({ connection: data, connectUrl: `/api/integrations/connections/${data.id}/phone/connect` });
      if (isSms) return res.status(201).json({ connection: data, deliveryReportUrl: `/api/customer-messages/sms/delivery-reports/${credential}`, credentialsRequired: ['username', 'api_key', 'sender_id', 'environment'] });
      return res.status(201).json(providerKey === 'CUSTOM_WEBHOOK' ? { connection: data, credential, webhookUrl: '/api/integrations/events', signatureInstructions: 'Sign timestamp + "." + the exact raw request body bytes with HMAC-SHA256 using the one-time credential.' } : providerKey === 'GOOGLE_WORKSPACE' ? { connection: data, oauthUrl: `/api/integrations/connections/${data.id}/google/oauth-url` } : { connection: data, embeddedSignupUrl: `/api/integrations/connections/${data.id}/whatsapp/embedded-signup`, connectionMethods: ['WHATSAPP_BUSINESS_COEXISTENCE'] });
    } catch (error) { return tenantError(error, res, 'Failed to create connection'); }
  });

  // Enerlectra's own WhatsApp test number (Meta's developer test number) connected to
  // Enerlectra's own workspace, for testing and the Meta review. Not offered to customers:
  // only the workspaces listed in WHATSAPP_DEVELOPER_ORGS (default: Claude Test Workspace)
  // can use it. Customers connect through Meta's sign-in above.
  const developerOrgs = () => new Set((process.env.WHATSAPP_DEVELOPER_ORGS ?? '7a1aa3ad-0aa2-4dde-b500-0e6af8faa70f')
    .split(',').map(value => value.trim()).filter(Boolean));
  router.get('/whatsapp/developer-connect', async (req, res) => {
    try {
      const t = await tenant(req);
      return res.set('Cache-Control', 'no-store').json({ available: t.permissions.includes('organization.manage') && developerOrgs().has(t.organizationId) });
    } catch (error) { return tenantError(error, res, 'Could not check'); }
  });
  router.post('/whatsapp/developer-connect', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      if (!developerOrgs().has(t.organizationId)) return res.status(404).json({ error: 'Not available' });
      const body = req.body;
      if (!object(body) || Object.keys(body).some(key => !['phoneNumberId', 'wabaId', 'accessToken'].includes(key)) ||
          typeof body.phoneNumberId !== 'string' || !/^[0-9]{5,30}$/.test(body.phoneNumberId.trim()) ||
          typeof body.wabaId !== 'string' || !/^[0-9]{5,30}$/.test(body.wabaId.trim()) ||
          typeof body.accessToken !== 'string' || body.accessToken.trim().length < 20 || body.accessToken.length > 2000 || /\s/.test(body.accessToken.trim())) {
        return res.status(400).json({ error: 'Enter the phone number ID, WhatsApp account ID and access token from Meta’s API Setup page.', code: 'WHATSAPP_DEVELOPER_INPUT_INVALID' });
      }
      const phoneNumberId = body.phoneNumberId.trim(), wabaId = body.wabaId.trim(), accessToken = body.accessToken.trim();
      const graphVersion = process.env.META_GRAPH_API_VERSION ?? 'v24.0';
      const graph = async (path: string, init: RequestInit = {}) => {
        const response = await smsFetcher('https://graph.facebook.com/' + graphVersion + '/' + path, { ...init,
          headers: { authorization: 'Bearer ' + accessToken, ...(init.body ? { 'content-type': 'application/json' } : {}) }, signal: AbortSignal.timeout(15000) });
        const payload = await response.json().catch(() => null) as Record<string, any> | null;
        return { ok: response.ok, payload: payload ?? {} };
      };
      let phone: Record<string, any>;
      try {
        const numbers = await graph(encodeURIComponent(wabaId) + '/phone_numbers?fields=id,display_phone_number,verified_name');
        const found = Array.isArray(numbers.payload.data) ? numbers.payload.data.find((row: any) => row?.id === phoneNumberId) : null;
        if (!numbers.ok || !found) return res.status(400).json({ error: 'Meta did not confirm that phone number on that WhatsApp account with this token.', code: 'WHATSAPP_DEVELOPER_NOT_CONFIRMED' });
        phone = found;
        const subscribed = await graph(encodeURIComponent(wabaId) + '/subscribed_apps', { method: 'POST' });
        if (!subscribed.ok || subscribed.payload.success !== true) return res.status(502).json({ error: 'Meta did not let Enerlectra receive this account’s messages. Check the token has both WhatsApp permissions.', code: 'WHATSAPP_META_WEBHOOK_SUBSCRIPTION_FAILED' });
      } catch { return res.status(502).json({ error: 'Could not reach Meta. Try again.', code: 'WHATSAPP_META_UNREACHABLE' }); }
      const configuration = {
        connection_method: 'DEVELOPER_TEST_NUMBER', waba_id: wabaId, phone_number_id: phoneNumberId,
        provider_phone_number: typeof phone.display_phone_number === 'string' ? phone.display_phone_number : null,
        provider_verified_name: typeof phone.verified_name === 'string' ? phone.verified_name : null,
        granted_provider_scopes: ['whatsapp_business_management', 'whatsapp_business_messaging'],
        authorized_at: new Date().toISOString(), webhook_subscription: 'ACTIVE',
      };
      const fields = { credential_ciphertext: encryptConnectorCredentials({ access_token: accessToken, token_type: 'bearer' }), auth_method: 'OAUTH2',
        configuration, access_scopes: { read: true, proposed_write: false, execute: false }, sync_status: 'HEALTHY', last_error_code: null, updated_at: new Date().toISOString() };
      const { data: existing, error: lookupError } = await serviceDb.from('integration_connections').select('id')
        .eq('organization_id', t.organizationId).eq('provider_key', 'WHATSAPP_BUSINESS').eq('status', 'ACTIVE').limit(2);
      if (lookupError) return res.status(500).json({ error: 'Connection lookup failed' });
      if ((existing ?? []).length > 1) return res.status(409).json({ error: 'Disconnect the extra WhatsApp connections first.', code: 'WHATSAPP_CONNECTION_AMBIGUOUS' });
      const saved = existing?.length
        ? await serviceDb.from('integration_connections').update(fields).eq('organization_id', t.organizationId).eq('id', existing[0].id).select('id').maybeSingle()
        : await serviceDb.from('integration_connections').insert({ organization_id: t.organizationId, connector_key: 'whatsapp-test-number', provider_key: 'WHATSAPP_BUSINESS',
            display_name: 'WhatsApp (test number)', status: 'ACTIVE', data_categories: ['messages'], field_mappings: {}, ...fields }).select('id').maybeSingle();
      if (saved.error || !saved.data) return res.status(503).json({ error: 'Secure credential storage is unavailable', code: 'INTEGRATION_CREDENTIAL_SAVE_FAILED' });
      let templates: Record<string, string> = {};
      try {
        const provisioned = await provisionStandardTemplates({ wabaId, accessToken, graphApiVersion: graphVersion }, smsFetcher);
        templates = provisioned.statuses;
        await serviceDb.from('integration_connections').update({ configuration: { ...configuration, message_templates: provisioned.mapping,
          template_provisioning: { at: new Date().toISOString(), statuses: provisioned.statuses } } }).eq('organization_id', t.organizationId).eq('id', saved.data.id);
      } catch { /* Replies still work inside the 24-hour window; templates can be set up again by connecting again. */ }
      return res.json({ connected: true, connectionId: saved.data.id, number: configuration.provider_phone_number, templates });
    } catch (error) { return tenantError(error, res, 'Could not connect the test number'); }
  });

  // Meta Embedded Signup v4: the customer authorizes their own business assets in Meta's
  // hosted flow. Enerlectra exchanges the one-time code and performs all platform setup.
  router.post('/:connectionId/whatsapp/embedded-signup', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const appId = process.env.META_APP_ID;
      const configId = process.env.META_EMBEDDED_SIGNUP_CONFIG_ID;
      const frontendUrl = process.env.FRONTEND_URL;
      const systemUserToken = process.env.META_SYSTEM_USER_ACCESS_TOKEN ?? process.env.META_SYSTEM_USER_TOKEN;
      if (!appId || !configId || !frontendUrl || !process.env.META_APP_SECRET ||
          !systemUserToken ||
          !process.env.BYOC_OAUTH_STATE_SECRET || !process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY) {
        return res.status(503).json({ error: 'WhatsApp authorization is not configured by Enerlectra yet', code: 'WHATSAPP_EMBEDDED_SIGNUP_NOT_CONFIGURED' });
      }
      const { data: connection, error } = await serviceDb.from('integration_connections')
        .select('id,provider_key,status,configuration').eq('id', req.params.connectionId)
        .eq('organization_id', t.organizationId).maybeSingle();
      if (error) return res.status(500).json({ error: 'Connection lookup failed' });
      if (!connection) return res.status(404).json({ error: 'Connection not found' });
      if (connection.provider_key !== 'WHATSAPP_BUSINESS' || connection.status !== 'ACTIVE') {
        return res.status(409).json({ error: 'Active WhatsApp connection required' });
      }
      const nonce = crypto.randomUUID();
      const expiresAt = Date.now() + 10 * 60 * 1000;
      const configuration = object(connection.configuration) ? connection.configuration : {};
      const { error: updateError } = await serviceDb.from('integration_connections').update({
        configuration: { ...configuration, connection_method: 'META_EMBEDDED_SIGNUP_V4', pending_meta_signup: { nonce, expires_at: expiresAt, actor_id: t.actorId, phase: 'AWAITING_PROVIDER' } },
        sync_status: 'PENDING_AUTH', last_error_code: null, updated_at: new Date().toISOString(),
      }).eq('id', connection.id).eq('organization_id', t.organizationId);
      if (updateError) return res.status(500).json({ error: 'Could not prepare WhatsApp authorization' });
      const state = signOAuthState({ connectionId: connection.id, organizationId: t.organizationId, actorId: t.actorId, provider: 'WHATSAPP_BUSINESS', expiresAt, nonce });
      return res.json({ appId, configurationId: configId, state, returnMode: 'SETTINGS_BOUND', graphApiVersion: process.env.META_GRAPH_API_VERSION ?? null, expiresInSeconds: 600, preferredConnectionMethod: 'WHATSAPP_BUSINESS_COEXISTENCE', alternativeConnectionMethod: null });
    } catch (error) { return tenantError(error, res, 'Could not start WhatsApp authorization'); }
  });

  router.post('/whatsapp/embedded-signup/callback', async (req, res) => {
    const body = req.body;
    if (!object(body) || typeof body.state !== 'string' || typeof body.code !== 'string' ||
        typeof body.wabaId !== 'string' || !/^[0-9]{5,30}$/.test(body.wabaId) ||
        (body.phoneNumberId != null && (typeof body.phoneNumberId !== 'string' || !/^[0-9]{5,30}$/.test(body.phoneNumberId))) ||
        body.code.length > 4096) {
      return res.status(400).json({ error: 'Invalid Meta authorization response', code: 'WHATSAPP_EMBEDDED_SIGNUP_RESPONSE_INVALID' });
    }
    const state = verifyOAuthState(body.state);
    if (!state || state.provider !== 'WHATSAPP_BUSINESS' || !state.actorId) return res.status(400).json({ error: 'WhatsApp authorization state is invalid or expired', code: 'WHATSAPP_EMBEDDED_SIGNUP_STATE_INVALID' });
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      if (t.actorId !== state.actorId || t.organizationId !== state.organizationId) {
        return res.status(403).json({ error: 'Return to the account and workspace that started this connection.', code: 'WHATSAPP_RETURN_SCOPE_MISMATCH' });
      }
      const { data: connection, error: lookupError } = await serviceDb.from('integration_connections')
        .select('id,configuration,status').eq('id', state.connectionId)
        .eq('organization_id', state.organizationId).eq('provider_key', 'WHATSAPP_BUSINESS').maybeSingle();
      if (lookupError) return res.status(500).json({ error: 'Could not verify pending WhatsApp connection' });
      if (!connection || connection.status !== 'ACTIVE') return res.status(409).json({ error: 'WhatsApp connection is no longer active' });
      const configuration = object(connection.configuration) ? connection.configuration : {};
      const pending = object(configuration.pending_meta_signup) ? configuration.pending_meta_signup : null;
      if (!pending || pending.nonce !== state.nonce || pending.actor_id !== state.actorId || typeof pending.expires_at !== 'number' || pending.expires_at < Date.now()) {
        return res.status(400).json({ error: 'WhatsApp authorization state was already used or expired', code: 'WHATSAPP_EMBEDDED_SIGNUP_STATE_REPLAYED' });
      }
      const appId = process.env.META_APP_ID;
      const appSecret = process.env.META_APP_SECRET;
      const systemUserToken = process.env.META_SYSTEM_USER_ACCESS_TOKEN ?? process.env.META_SYSTEM_USER_TOKEN;
      const graphVersion = process.env.META_GRAPH_API_VERSION;
      const frontendUrl = process.env.FRONTEND_URL;
      if (!appId || !appSecret || !systemUserToken || !graphVersion || !frontendUrl) return res.status(503).json({ error: 'Enerlectra Meta platform configuration is incomplete', code: 'WHATSAPP_META_PLATFORM_NOT_CONFIGURED' });
      const { data: claimed, error: claimError } = await serviceDb.from('integration_connections').update({
        configuration: { ...configuration, pending_meta_signup: { ...pending, phase: 'FINISHING' } },
      }).eq('id', state.connectionId).eq('organization_id', state.organizationId).eq('provider_key', 'WHATSAPP_BUSINESS').eq('status', 'ACTIVE')
        .eq('configuration->pending_meta_signup->>nonce', state.nonce)
        .eq('configuration->pending_meta_signup->>phase', 'AWAITING_PROVIDER').select('id').maybeSingle();
      if (claimError || !claimed) return res.status(409).json({ error: 'WhatsApp authorization was already used. Continue from Settings.', code: 'WHATSAPP_EMBEDDED_SIGNUP_STATE_REPLAYED' });
      const tokenUrl = new URL('https://graph.facebook.com/' + graphVersion + '/oauth/access_token');
      tokenUrl.search = new URLSearchParams({ client_id: appId, client_secret: appSecret, code: body.code }).toString();
      const tokenResponse = await fetch(tokenUrl, { signal: AbortSignal.timeout(15000) });
      const tokenPayload: unknown = await tokenResponse.json();
      if (!tokenResponse.ok || !object(tokenPayload) || typeof tokenPayload.access_token !== 'string') {
        return res.status(502).json({ error: 'Meta authorization code exchange failed', code: 'WHATSAPP_META_CODE_EXCHANGE_FAILED' });
      }
      const accessToken = tokenPayload.access_token;
      const graphBase = 'https://graph.facebook.com/' + graphVersion + '/';
      const wabaUrl = new URL(graphBase + encodeURIComponent(body.wabaId) + '/phone_numbers');
      wabaUrl.search = new URLSearchParams({ fields: 'id', access_token: accessToken }).toString();
      const wabaResponse = await fetch(wabaUrl, { signal: AbortSignal.timeout(15000) });
      const wabaPayload: unknown = await wabaResponse.json();
      const phoneNumbers = object(wabaPayload) && Array.isArray(wabaPayload.data) ? wabaPayload.data : [];
      const phoneNumberIds = phoneNumbers
        .filter((item: unknown) => object(item) && typeof item.id === 'string' && /^[0-9]{5,30}$/.test(item.id))
        .map((item: unknown) => (item as Record<string, unknown>).id as string);
      if (!wabaResponse.ok || phoneNumberIds.length === 0) {
        return res.status(403).json({ error: 'Meta did not return phone numbers for the authorized WhatsApp Business Account', code: 'WHATSAPP_META_ASSET_RELATIONSHIP_INVALID' });
      }
      const requestedPhoneNumberId = typeof body.phoneNumberId === 'string' ? body.phoneNumberId : null;
      if (requestedPhoneNumberId && !phoneNumberIds.includes(requestedPhoneNumberId)) {
        return res.status(403).json({ error: 'Selected phone number is not part of the authorized WhatsApp Business Account', code: 'WHATSAPP_META_ASSET_RELATIONSHIP_INVALID' });
      }
      // Coexistence session events can contain only the WABA ID. Resolve phone assets
      // against Meta and accept only a single number explicitly confirmed as on the app.
      const idsToCheck = requestedPhoneNumberId ? [requestedPhoneNumberId] : phoneNumberIds;
      const phoneChecks = await Promise.all(idsToCheck.map(async (id) => {
        try {
          const phoneUrl = new URL(graphBase + encodeURIComponent(id));
          phoneUrl.search = new URLSearchParams({ fields: 'id,display_phone_number,verified_name,platform_type,is_on_biz_app', access_token: accessToken }).toString();
          const response = await fetch(phoneUrl, { signal: AbortSignal.timeout(15000) });
          const payload: unknown = await response.json();
          return { ok: response.ok && object(payload) && payload.id === id, id, payload };
        } catch { return { ok: false, id, payload: null }; }
      }));
      const eligiblePhones = phoneChecks.filter((item) => item.ok && object(item.payload) &&
        item.payload.is_on_biz_app === true && item.payload.platform_type === 'CLOUD_API');
      if (eligiblePhones.length !== 1) {
        return res.status(eligiblePhones.length > 1 ? 409 : 403).json({
          error: eligiblePhones.length > 1
            ? 'More than one Coexistence phone number is attached; select the intended number explicitly'
            : 'Meta did not confirm an eligible WhatsApp Business App Coexistence phone number',
          code: eligiblePhones.length > 1 ? 'WHATSAPP_META_PHONE_ASSET_AMBIGUOUS' : 'WHATSAPP_META_COEXISTENCE_NOT_CONFIRMED',
        });
      }
      const phoneNumberId = eligiblePhones[0].id;
      const phonePayload = eligiblePhones[0].payload as Record<string, unknown>;
      // Assign Enerlectra's platform system user to the customer WABA before subscribing.
      // The platform token is never persisted or returned; the customer BISU token remains
      // the tenant credential used for customer-authorized WhatsApp operations.
      const systemUserUrl = new URL(graphBase + 'me');
      systemUserUrl.search = new URLSearchParams({ fields: 'id' }).toString();
      const systemUserResponse = await fetch(systemUserUrl, {
        headers: { authorization: 'Bearer ' + systemUserToken },
        signal: AbortSignal.timeout(15000),
      });
      const systemUserPayload: unknown = await systemUserResponse.json();
      const systemUserId = object(systemUserPayload) && typeof systemUserPayload.id === 'string'
        ? systemUserPayload.id : null;
      if (!systemUserResponse.ok || !systemUserId || !/^[0-9]{5,30}$/.test(systemUserId)) {
        return res.status(502).json({ error: 'Enerlectra could not identify its configured Meta system user', code: 'WHATSAPP_META_SYSTEM_USER_LOOKUP_FAILED' });
      }
      const assignedUsersUrl = new URL(graphBase + encodeURIComponent(body.wabaId) + '/assigned_users');
      assignedUsersUrl.search = new URLSearchParams({
        user: systemUserId,
        tasks: JSON.stringify(['MANAGE']),
      }).toString();
      const assignedUsersResponse = await fetch(assignedUsersUrl, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + systemUserToken },
        signal: AbortSignal.timeout(15000),
      });
      const assignedUsersPayload: unknown = await assignedUsersResponse.json();
      if (!assignedUsersResponse.ok || !object(assignedUsersPayload) || assignedUsersPayload.success !== true) {
        return res.status(502).json({ error: 'Enerlectra could not assign its system user to the authorized WhatsApp account', code: 'WHATSAPP_META_SYSTEM_USER_ASSIGNMENT_FAILED' });
      }
      const subscribeUrl = new URL(graphBase + encodeURIComponent(body.wabaId) + '/subscribed_apps');
      const subscribeResponse = await fetch(subscribeUrl, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + accessToken },
        signal: AbortSignal.timeout(15000),
      });
      const subscribePayload: unknown = await subscribeResponse.json();
      if (!subscribeResponse.ok || !object(subscribePayload) || subscribePayload.success !== true) {
        return res.status(502).json({ error: 'Enerlectra could not subscribe to the authorized WhatsApp account webhooks', code: 'WHATSAPP_META_WEBHOOK_SUBSCRIPTION_FAILED' });
      }
      const { pending_meta_signup: _pending, ...restConfiguration } = configuration;
      const credentialCiphertext = encryptConnectorCredentials({
        access_token: accessToken,
        token_type: typeof tokenPayload.token_type === 'string' ? tokenPayload.token_type : 'bearer',
        expires_in: typeof tokenPayload.expires_in === 'number' ? tokenPayload.expires_in : null,
      });
      const { data: consumed, error: persistError } = await serviceDb.from('integration_connections').update({
        auth_method: 'OAUTH2', credential_ciphertext: credentialCiphertext,
        configuration: {
          ...restConfiguration, connection_method: 'META_EMBEDDED_SIGNUP_V4',
          whatsapp_connection_mode: 'WHATSAPP_BUSINESS_COEXISTENCE',
          waba_id: body.wabaId, phone_number_id: phoneNumberId,
          provider_phone_number: typeof phonePayload.display_phone_number === 'string' ? phonePayload.display_phone_number : null,
          provider_verified_name: typeof phonePayload.verified_name === 'string' ? phonePayload.verified_name : null,
          granted_provider_scopes: ['whatsapp_business_management', 'whatsapp_business_messaging'],
          meta_system_user_assigned: true, meta_system_user_assigned_at: new Date().toISOString(),
          authorized_at: new Date().toISOString(), webhook_subscription: 'ACTIVE',
        },
        sync_status: 'SYNCING', last_error_code: null, updated_at: new Date().toISOString(),
      }).eq('id', state.connectionId).eq('organization_id', state.organizationId)
        .eq('provider_key', 'WHATSAPP_BUSINESS').eq('status', 'ACTIVE')
        .eq('configuration->pending_meta_signup->>nonce', state.nonce)
        .eq('configuration->pending_meta_signup->>phase', 'FINISHING').select('id').maybeSingle();
      if (persistError) return res.status(500).json({ error: 'WhatsApp was authorized but Enerlectra could not persist the connection', code: 'WHATSAPP_CREDENTIAL_PERSIST_FAILED' });
      if (!consumed) return res.status(409).json({ error: 'WhatsApp authorization response was already consumed', code: 'WHATSAPP_EMBEDDED_SIGNUP_STATE_REPLAYED' });
      const syncOutcomes = await initiateWhatsAppCoexistenceSync(serviceDb, {
        organizationId: state.organizationId, connectionId: state.connectionId,
        phoneNumberId, accessToken, graphApiVersion: graphVersion, onboardedAt: new Date().toISOString(),
      });
      // Enerlectra sets up its standard messages on the company's account; the company writes no templates.
      try {
        const provisioned = await provisionStandardTemplates({ wabaId: body.wabaId, accessToken, graphApiVersion: graphVersion }, smsFetcher);
        const { data: current } = await serviceDb.from('integration_connections').select('configuration')
          .eq('id', state.connectionId).eq('organization_id', state.organizationId).maybeSingle();
        const currentConfiguration = object(current?.configuration) ? current.configuration : {};
        await serviceDb.from('integration_connections').update({ configuration: { ...currentConfiguration,
          message_templates: { ...(object(currentConfiguration.message_templates) ? currentConfiguration.message_templates : {}), ...provisioned.mapping },
          template_provisioning: { at: new Date().toISOString(), statuses: provisioned.statuses } } })
          .eq('id', state.connectionId).eq('organization_id', state.organizationId);
      } catch { /* Messages still work inside the 24-hour reply window; templates can be set up again later. */ }
      const syncFailed = syncOutcomes.some(item => item.status === 'FAILED');
      const { error: syncStatusError } = await serviceDb.from('integration_connections').update({
        sync_status: syncFailed ? 'DEGRADED' : 'SYNCING',
        last_error_code: syncFailed ? 'WHATSAPP_INITIAL_SYNC_REQUEST_FAILED' : null,
        updated_at: new Date().toISOString(),
      }).eq('id', state.connectionId).eq('organization_id', state.organizationId);
      const finalSyncFailed = syncFailed || Boolean(syncStatusError);
      return res.json({ connected: true, connectionId: state.connectionId, syncStatus: finalSyncFailed ? 'DEGRADED' : 'SYNCING', initialSync: syncOutcomes, ...(syncStatusError ? { warningCode: 'WHATSAPP_SYNC_STATUS_PERSIST_FAILED' } : {}) });
    } catch (error) {
      if (error instanceof TenantContextError) return tenantError(error, res, 'Could not verify connection access');
      return res.status(503).json({ error: 'WhatsApp authorization could not be completed; retry the connection flow', code: 'WHATSAPP_EMBEDDED_SIGNUP_FAILED' });
    }
  });

  function signOAuthState(payload: Record<string, unknown>): string {
    const secret = process.env.BYOC_OAUTH_STATE_SECRET;
    if (!secret || secret.length < 32) throw new Error('BYOC_OAUTH_STATE_SECRET_MISSING');
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = createHmac('sha256', secret).update(encoded).digest('base64url');
    return encoded + '.' + signature;
  }
  function verifyOAuthState(value: string): VerifiedOAuthState | null {
    const secret = process.env.BYOC_OAUTH_STATE_SECRET;
    if (!secret || secret.length < 32) return null;
    if (value.length > 4096) return null;
    const [encoded, signature, extra] = value.split('.');
    if (!encoded || !signature || extra) return null;
    const expected = createHmac('sha256', secret).update(encoded).digest();
    const supplied = Buffer.from(signature, 'base64url');
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
    try {
      const parsed: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      if (!object(parsed) || typeof parsed.connectionId !== 'string' || !parsed.connectionId || typeof parsed.organizationId !== 'string' || !parsed.organizationId || typeof parsed.expiresAt !== 'number' || !Number.isFinite(parsed.expiresAt) || parsed.expiresAt < Date.now() || typeof parsed.nonce !== 'string' || !parsed.nonce) return null;
      if (parsed.actorId !== undefined && !isConnectionAttemptId(parsed.actorId)) return null;
      if (parsed.attemptId !== undefined && !isConnectionAttemptId(parsed.attemptId)) return null;
      if (parsed.provider !== undefined && parsed.provider !== 'GOOGLE_WORKSPACE' && parsed.provider !== 'WHATSAPP_BUSINESS') return null;
      return parsed as unknown as VerifiedOAuthState;
    } catch { return null; }
  }

  router.post('/:connectionId/google/oauth-url', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const redirectUri = process.env.GOOGLE_REDIRECT_URI;
      const clientId = process.env.GOOGLE_CLIENT_ID;
      const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
      const frontendUrl = process.env.FRONTEND_URL;
      const stateSecret = process.env.BYOC_OAUTH_STATE_SECRET;
      const credentialKey = process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY;
      const missingConfiguration = [
        !clientId ? 'GOOGLE_CLIENT_ID' : null,
        !clientSecret ? 'GOOGLE_CLIENT_SECRET' : null,
        !redirectUri ? 'GOOGLE_REDIRECT_URI' : null,
        !frontendUrl ? 'FRONTEND_URL' : null,
        !stateSecret || stateSecret.length < 32 ? 'BYOC_OAUTH_STATE_SECRET (minimum 32 characters)' : null,
        !credentialKey ? 'BYOC_CREDENTIAL_ENCRYPTION_KEY' : null,
      ].filter((key): key is string => key !== null);
      if (missingConfiguration.length > 0) {
        return res.status(503).json({
          error: 'Google account connection is not configured. Check the named Render environment settings.',
          code: 'GOOGLE_OAUTH_NOT_CONFIGURED',
          missingConfiguration,
        });
      }
      if (!connectionAuthorizationReturnUrl(frontendUrl, 'retry')) {
        return res.status(503).json({ error: 'Google account connection return URL is invalid', code: 'GOOGLE_RETURN_URL_INVALID' });
      }
      const attempt = req.body?.attemptId;
      if (attempt === undefined) return res.status(409).json({ error: 'Reload Enerlectra before continuing Google connection.', code: 'GOOGLE_CONNECTION_RELOAD_REQUIRED' });
      if (!isConnectionAttemptId(attempt)) return res.status(400).json({ error: 'Invalid connection request', code: 'GOOGLE_RETURN_ATTEMPT_INVALID' });
      if(req.body?.dataUseNotice!=='google-workspace-data-use-v1')return res.status(409).json({error:'Review and agree to how Enerlectra uses Google data before connecting.',code:'GOOGLE_DATA_USE_NOTICE_REQUIRED'});
      const dataUseConsent={version:'google-workspace-data-use-v1',accepted_at:new Date().toISOString(),actor_id:t.actorId};
      const requestedCapabilities = req.body?.capabilities ?? ['gmail_read'];
      const supportedCapabilities = ['gmail_read',...(googleSheetsEnabled(t.organizationId)?['sheets_read']:[]),...(gmailSendingEnabled(t.organizationId)?['gmail_send']:[]),...(googleCalendarEnabled(t.organizationId)?['calendar']:[])];
      if (!Array.isArray(requestedCapabilities) || requestedCapabilities.length === 0 ||
          requestedCapabilities.some((capability: unknown) => typeof capability !== 'string' || !supportedCapabilities.includes(capability)) ||
          new Set(requestedCapabilities).size !== requestedCapabilities.length || (['gmail_send','calendar'].some(key => requestedCapabilities.includes(key)) && !requestedCapabilities.includes('gmail_read'))) {
        return res.status(400).json({ error: 'Only enabled Google capabilities can be authorized. Send permission requires Gmail read access.', code: 'GOOGLE_CAPABILITIES_NOT_ENABLED' });
      }
      const { data: connection, error } = await serviceDb.from('integration_connections').select('id,provider_key,status,credential_ciphertext,sync_status').eq('id', req.params.connectionId).eq('organization_id', t.organizationId).maybeSingle();
      if (error) return res.status(500).json({ error: 'Connection lookup failed' });
      if (!connection) return res.status(404).json({ error: 'Connection not found' });
      if (connection.provider_key !== 'GOOGLE_WORKSPACE' || connection.status !== 'ACTIVE') return res.status(409).json({ error: 'Active Google Workspace connection required' });
      const nonce = crypto.randomUUID();
      const codeVerifier = crypto.randomBytes(32).toString('base64url');
      const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
      const expiresAt = Date.now() + 10 * 60 * 1000;
      const { data: latest, error: latestError } = await serviceDb.from('integration_connections')
        .select('configuration').eq('id', connection.id).eq('organization_id', t.organizationId).single();
      if (latestError) return res.status(500).json({ error: 'Could not prepare account authorization' });
      const configuration = object(latest?.configuration) ? latest.configuration : {};
      const { error: pendingError } = await serviceDb.from('integration_connections').update({
        configuration: { ...configuration, pending_google_oauth: { nonce, expires_at: expiresAt, code_verifier_ciphertext: encryptConnectorCredentials({ code_verifier: codeVerifier }), attempt_id: attempt, actor_id: t.actorId, phase: 'AWAITING_PROVIDER', data_use_consent:dataUseConsent, sheets_requested: requestedCapabilities.includes('sheets_read'), gmail_send_requested: requestedCapabilities.includes('gmail_send'), calendar_requested: requestedCapabilities.includes('calendar') } },
        ...(connection.credential_ciphertext ? {} : { sync_status: 'PENDING_AUTH' }),
        updated_at: new Date().toISOString(),
      }).eq('id', connection.id).eq('organization_id', t.organizationId);
      if (pendingError) return res.status(500).json({ error: 'Could not prepare account authorization' });
      const state = signOAuthState({ connectionId: connection.id, organizationId: t.organizationId, provider: 'GOOGLE_WORKSPACE', expiresAt, nonce, attemptId: attempt, actorId: t.actorId });
      const googleScopes = new Set(['openid','email']);
      if (requestedCapabilities.includes('gmail_read')) googleScopes.add('https://www.googleapis.com/auth/gmail.readonly');
      if (requestedCapabilities.includes('sheets_read')) googleScopes.add(GOOGLE_SHEETS_READ_SCOPE);
      if (requestedCapabilities.includes('gmail_send')) googleScopes.add(GMAIL_SEND_SCOPE);
      if (requestedCapabilities.includes('calendar')) googleScopes.add(GOOGLE_CALENDAR_SCOPE);
      // Incremental consent cannot rely on include_granted_scopes alone: the token
      // response may omit a previously granted permission. Explicitly ask Google
      // to retain the existing verified account's supported grants on expansion.
      // Reconnecting after permission ended is still a fresh authorization.
      const existingGoogleSubject = object(configuration.provider_identity) ? configuration.provider_identity.subject : undefined;
      const expandingAccess = requestedCapabilities.some(capability => capability !== 'gmail_read');
      if (expandingAccess && connection.credential_ciphertext && connection.sync_status !== 'ERROR' && typeof existingGoogleSubject === 'string' && existingGoogleSubject) {
        for (const scope of previouslyGrantedGoogleScopes(configuration)) googleScopes.add(scope);
      }

      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        access_type: 'offline',
        prompt: 'consent',
        include_granted_scopes: 'true',
        scope: [...googleScopes].join(' '),
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state,
      }).toString();
      return res.json({
        authorizationUrl: url.toString(),
        returnMode: 'SETTINGS_BOUND',
        expiresInSeconds: 600,
        requestedCapabilities,
      });
    } catch (error) { return tenantError(error, res, 'Could not start Google authorization'); }
  });

  function returnToConnection(res: Response, result: 'pending' | 'cancelled' | 'retry', attemptId?: string) {
    const target = connectionAuthorizationReturnUrl(process.env.FRONTEND_URL, result, attemptId);
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
    if (target) return res.redirect(303, target);
    return res.status(503).json({ error: 'Return to Enerlectra Settings and retry the connection.', code: 'GOOGLE_RETURN_UNAVAILABLE' });
  }

  router.get('/oauth/google/callback', async (req, res) => {
    const state = typeof req.query.state === 'string' ? verifyOAuthState(req.query.state) : null;
    if (!state || state.provider !== 'GOOGLE_WORKSPACE' || !state.attemptId || !state.actorId) return returnToConnection(res, 'retry');
    const attemptId = state.attemptId;
    try {
      const { data: connection, error: lookupError } = await serviceDb.from('integration_connections')
        .select('id,configuration,status').eq('id', state.connectionId).eq('organization_id', state.organizationId)
        .eq('provider_key', 'GOOGLE_WORKSPACE').maybeSingle();
      if (lookupError || !connection || connection.status !== 'ACTIVE') return returnToConnection(res, 'retry', attemptId);
      const configuration = object(connection.configuration) ? connection.configuration : {};
      const pending = object(configuration.pending_google_oauth) ? configuration.pending_google_oauth : null;
      if (!pending || pending.nonce !== state.nonce || typeof pending.expires_at !== 'number' || pending.expires_at < Date.now()) {
        return returnToConnection(res, 'retry', attemptId);
      }
      if (pending.attempt_id !== attemptId || pending.actor_id !== state.actorId) return returnToConnection(res, 'retry');

      const code = typeof req.query.code === 'string' && req.query.code.length <= 4096 && req.query.code.length
        ? req.query.code : null;
      const providerError = typeof req.query.error === 'string';
      const cancelled = req.query.error === 'access_denied';
      if (pending.phase === 'RETURNED' && code && !providerError) return returnToConnection(res, 'pending', attemptId);
      if (pending.phase !== 'AWAITING_PROVIDER') return returnToConnection(res, 'retry', attemptId);
      const { pending_google_oauth: _pending, ...rest } = configuration;
      if (!code || providerError) {
        const { data: cleared, error } = await serviceDb.from('integration_connections').update({ configuration: rest })
          .eq('id', state.connectionId).eq('organization_id', state.organizationId)
          .eq('provider_key', 'GOOGLE_WORKSPACE').eq('status', 'ACTIVE')
          .eq('configuration->pending_google_oauth->>nonce', state.nonce)
          .eq('configuration->pending_google_oauth->>phase', 'AWAITING_PROVIDER').select('id').maybeSingle();
        return returnToConnection(res, cancelled && cleared && !error ? 'cancelled' : 'retry', attemptId);
      }
      const { data: staged, error } = await serviceDb.from('integration_connections').update({
        configuration: { ...rest, pending_google_oauth: { ...pending, phase: 'RETURNED',
          authorization_code_ciphertext: encryptConnectorCredentials({ code }) } },
      }).eq('id', state.connectionId).eq('organization_id', state.organizationId)
        .eq('provider_key', 'GOOGLE_WORKSPACE').eq('status', 'ACTIVE')
        .eq('configuration->pending_google_oauth->>nonce', state.nonce)
        .eq('configuration->pending_google_oauth->>phase', 'AWAITING_PROVIDER').select('id').maybeSingle();
      return returnToConnection(res, staged && !error ? 'pending' : 'retry', attemptId);
    } catch { return returnToConnection(res, 'retry', attemptId); }
  });

  router.post('/:connectionId/google/complete', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const attemptId = req.body?.attemptId;
      if (!isConnectionAttemptId(attemptId)) return res.status(400).json({ error: 'Invalid connection request', code: 'GOOGLE_RETURN_ATTEMPT_INVALID' });
      const { data: connection, error } = await serviceDb.from('integration_connections')
        .select('id,configuration,status,sync_status,credential_ciphertext').eq('id', req.params.connectionId)
        .eq('organization_id', t.organizationId).eq('provider_key', 'GOOGLE_WORKSPACE').maybeSingle();
      if (error) return res.status(503).json({ error: 'Could not check the connection. Try again.' });
      if (!connection || connection.status !== 'ACTIVE') return res.status(404).json({ error: 'Connection not found' });
      const configuration = object(connection.configuration) ? connection.configuration : {};
      const completed = object(configuration.latest_google_oauth_attempt) ? configuration.latest_google_oauth_attempt : null;
      if (completed?.attempt_id === attemptId && completed.actor_id === t.actorId && connection.credential_ciphertext) {
        return res.json({ connected: true, syncStatus: connection.sync_status });
      }
      const pending = object(configuration.pending_google_oauth) ? configuration.pending_google_oauth : null;
      if (!pending || pending.attempt_id !== attemptId || pending.actor_id !== t.actorId ||
          typeof pending.expires_at !== 'number' || pending.expires_at < Date.now() || typeof pending.nonce !== 'string') {
        return res.status(409).json({ error: 'This connection attempt expired or belongs to another session. Continue the connection again.', code: 'GOOGLE_RETURN_NOT_CURRENT' });
      }
      if(pending.calendar_requested===true&&!googleCalendarEnabled(t.organizationId))return res.status(409).json({error:'Google Calendar is no longer enabled for this workspace.',code:'GOOGLE_CALENDAR_NOT_ENABLED'});
      if (pending.gmail_send_requested===true && !gmailSendingEnabled(t.organizationId)) return res.status(409).json({error:'Gmail sending is no longer enabled.'});
      if (pending.sheets_requested === true && !googleSheetsEnabled(t.organizationId)) {
        return res.status(409).json({ error: 'Google Sheets is no longer enabled for this workspace.', code: 'GOOGLE_SHEETS_NOT_ENABLED' });
      }
      if (pending.phase === 'RETRY_REQUIRED') return googleCompletionFailure(res, pending.failure_code);
      if (pending.phase === 'FINISHING') return res.status(409).json({ error: 'Finishing the connection. Check again shortly.', code: 'GOOGLE_RETURN_STILL_FINISHING' });
      if (pending.phase !== 'RETURNED' || typeof pending.authorization_code_ciphertext !== 'string') {
        return res.status(409).json({ error: 'Google authorization has not finished. Continue the connection.', code: 'GOOGLE_RETURN_NOT_CURRENT' });
      }
      if(!object(pending.data_use_consent)||pending.data_use_consent.version!=='google-workspace-data-use-v1'||pending.data_use_consent.actor_id!==t.actorId)return res.status(409).json({error:'Review and agree to how Enerlectra uses Google data before restarting authorization.',code:'GOOGLE_DATA_USE_NOTICE_REQUIRED'});
      const { code } = decryptConnectorCredentials(pending.authorization_code_ciphertext);
      if (typeof code !== 'string') return res.status(409).json({ error: 'Authorization expired. Continue the connection again.' });
      const state: VerifiedOAuthState = { connectionId: connection.id, organizationId: t.organizationId,
        actorId: t.actorId, attemptId, nonce: pending.nonce, expiresAt: pending.expires_at, provider: 'GOOGLE_WORKSPACE' };
      const { authorization_code_ciphertext: _code, ...withoutCode } = pending;
      const { data: claimed, error: claimError } = await serviceDb.from('integration_connections').update({
        configuration: { ...configuration, pending_google_oauth: { ...withoutCode, phase: 'FINISHING' } },
      }).eq('id', connection.id).eq('organization_id', t.organizationId).eq('provider_key', 'GOOGLE_WORKSPACE').eq('status', 'ACTIVE')
        .eq('configuration->pending_google_oauth->>nonce', state.nonce)
        .eq('configuration->pending_google_oauth->>phase', 'RETURNED').select('id').maybeSingle();
      if (!claimed || claimError) return res.status(409).json({ error: 'Finishing the connection. Check again shortly.', code: 'GOOGLE_RETURN_STILL_FINISHING' });
      return finishGoogleAuthorization(res, state, configuration, pending, code, connection.credential_ciphertext ? connection.sync_status : null);
    } catch (error) { return tenantError(error, res, 'Could not finish Google authorization. Continue the connection again.'); }
  });

  async function finishGoogleAuthorization(
    res: Response, state: VerifiedOAuthState, configuration: Record<string, unknown>,
    pending: Record<string, unknown>, authorizationCode: string, previousSyncStatus: string | null,
  ) {
    async function markFailed(code: GoogleCompletionFailureCode, adapterReason?: unknown) {
      const { pending_google_oauth: _pending, ...rest } = configuration;
      // Record a finite, non-sensitive reason even if the user immediately restarts.
      // Never save Google's raw error description, authorization code, or tokens here.
      const safeAdapterReason = typeof adapterReason === 'string' && SAFE_GOOGLE_ADAPTER_FAILURES.has(adapterReason) ? adapterReason : undefined;
      await serviceDb.from('integration_connections').update({
        configuration: { ...rest, last_google_oauth_failure: { code, ...(safeAdapterReason ? { adapter_reason: safeAdapterReason } : {}), at: new Date().toISOString() }, pending_google_oauth: {
          nonce: state.nonce, actor_id: state.actorId, attempt_id: state.attemptId, expires_at: state.expiresAt, phase: 'RETRY_REQUIRED', failure_code: code,
        } },
      }).eq('id', state.connectionId).eq('organization_id', state.organizationId)
        .eq('provider_key', 'GOOGLE_WORKSPACE').eq('status', 'ACTIVE')
        .eq('configuration->pending_google_oauth->>nonce', state.nonce)
        .eq('configuration->pending_google_oauth->>phase', 'FINISHING');
    }
    try {
      const verifierCiphertext = typeof pending.code_verifier_ciphertext === 'string' ? pending.code_verifier_ciphertext : '';
      if (!verifierCiphertext) return res.status(400).json({ error: 'Google PKCE verifier is missing', code: 'GOOGLE_PKCE_VERIFIER_MISSING' });
      const verifierCredentials = decryptConnectorCredentials(verifierCiphertext);
      if (typeof verifierCredentials.code_verifier !== 'string') return res.status(400).json({ error: 'Google PKCE verifier is invalid', code: 'GOOGLE_PKCE_VERIFIER_INVALID' });
      const redirectUri = process.env.GOOGLE_REDIRECT_URI;
      const auth = await googleWorkspaceAdapter.authorize({ authorizationCode, redirectUri, codeVerifier: verifierCredentials.code_verifier });
      if (auth.status !== 'CONNECTED') {
        await markFailed('GOOGLE_RETURN_RETRY_REQUIRED', auth.reasonCode);
        return googleCompletionFailure(res, 'GOOGLE_RETURN_RETRY_REQUIRED');
      }
      if (!auth.providerIdentity?.subject) throw new Error('GOOGLE_ACCOUNT_IDENTITY_MISSING');
      const sheetsRequested = pending.sheets_requested === true;
      const existingSubject = object(configuration.provider_identity) ? configuration.provider_identity.subject : undefined;
      const gmailSendRequested = pending.gmail_send_requested===true;
      // First sign-in asks for everything at once. Whatever the person leaves unticked in Google simply stays off;
      // reading Gmail is the only part required. Adding access later must keep the account and what it already allows.
      // When Google ended the old permission, coming back is a fresh sign-in, not adding to what is already allowed.
      const signingInAgain = previousSyncStatus === 'ERROR';
      const addingAccess = Boolean(existingSubject) && !signingInAgain;
      const calendarRequested = pending.calendar_requested === true;
      const sendingAllowed = gmailSendRequested && gmailSendingEnabled(state.organizationId) && auth.providerIdentity.emailVerified===true &&
        Boolean(auth.providerIdentity.email) && [GMAIL_SEND_SCOPE,GMAIL_READ_SCOPE].every(scope => auth.grantedScopes.includes(scope));
      const lostExistingAccess = previouslyGrantedGoogleScopes(configuration).some(scope => !auth.grantedScopes.includes(scope));
      if (calendarRequested && addingAccess && (existingSubject !== auth.providerIdentity.subject || !auth.grantedScopes.includes(GOOGLE_CALENDAR_SCOPE) || lostExistingAccess)) {
        await markFailed('GOOGLE_CALENDAR_CONSENT_MISMATCH');
        return googleCompletionFailure(res, 'GOOGLE_CALENDAR_CONSENT_MISMATCH');
      }
      if(gmailSendRequested && addingAccess && (!gmailSendingEnabled(state.organizationId) || existingSubject!==auth.providerIdentity.subject ||
          auth.providerIdentity.emailVerified!==true || !auth.providerIdentity.email || !auth.grantedScopes.includes(GMAIL_SEND_SCOPE) ||
          !auth.grantedScopes.includes(GMAIL_READ_SCOPE) || lostExistingAccess)){
        await markFailed('GMAIL_SEND_CONSENT_MISMATCH');
        return googleCompletionFailure(res, 'GMAIL_SEND_CONSENT_MISMATCH');
      }
      if (sheetsRequested && ((previousSyncStatus && (!existingSubject || existingSubject !== auth.providerIdentity.subject)) ||
          !auth.grantedScopes.includes(GOOGLE_SHEETS_READ_SCOPE) ||
          (addingAccess && lostExistingAccess) ||
          (Array.isArray(configuration.granted_provider_scopes) &&
            configuration.granted_provider_scopes.includes(GMAIL_READ_SCOPE) && !auth.grantedScopes.includes(GMAIL_READ_SCOPE)))) {
        await markFailed('GOOGLE_SHEETS_CONSENT_MISMATCH');
        return googleCompletionFailure(res, 'GOOGLE_SHEETS_CONSENT_MISMATCH');
      }
      const { pending_google_oauth: _pending, last_google_oauth_failure: _lastFailure, ...restConfiguration } = configuration;
      const { data: consumed, error } = await serviceDb.from('integration_connections').update({
        credential_ciphertext: encryptConnectorCredentials(JSON.parse(auth.credentialRef)),
        configuration: { ...restConfiguration, ...(object(pending.data_use_consent)&&pending.data_use_consent.version==='google-workspace-data-use-v1'&&pending.data_use_consent.actor_id===state.actorId?{google_data_use_consent:pending.data_use_consent}:{}), ...(sendingAllowed?{gmail_send_authorized_subject:auth.providerIdentity.subject}:{}), ...(state.attemptId ? { latest_google_oauth_attempt: { attempt_id: state.attemptId, actor_id: state.actorId } } : {}), provider_identity: { subject: auth.providerIdentity.subject, ...(auth.providerIdentity.email ? { email: auth.providerIdentity.email } : {}), ...(typeof auth.providerIdentity.emailVerified === 'boolean' ? { email_verified: auth.providerIdentity.emailVerified } : {}) }, granted_provider_scopes: auth.grantedScopes, authorized_at: new Date().toISOString() },
        ...((sheetsRequested || (addingAccess && (gmailSendRequested || calendarRequested))) && previousSyncStatus && !signingInAgain ? {} : { sync_status: 'CONNECTED', last_error_code: null }),
        updated_at: new Date().toISOString(),
      }).eq('id', state.connectionId).eq('organization_id', state.organizationId).eq('provider_key', 'GOOGLE_WORKSPACE').eq('status', 'ACTIVE')
              .eq('configuration->pending_google_oauth->>nonce', String(state.nonce))
        .eq('configuration->pending_google_oauth->>phase', 'FINISHING').select('id').maybeSingle();
      if (error) throw new Error('GOOGLE_CREDENTIAL_PERSIST_FAILED');
      if (!consumed) return res.status(409).json({ error: 'Google authorization state was already consumed', code: 'GOOGLE_OAUTH_STATE_REPLAYED' });
      // Adding Sheets access does not run Gmail or import new records. The first Sheets
      // read needs a deliberate, identity-bound, bounded range selected by the user.
      if (addingAccess && (gmailSendRequested || calendarRequested)) return res.json({connected:true,syncStatus:previousSyncStatus??'CONNECTED'});
      if (sheetsRequested && !signingInAgain) return res.json({ connected: true, syncStatus: previousSyncStatus ?? 'CONNECTED', sheetsRangeRequired: true });
      let initialSync: Awaited<ReturnType<typeof syncIntegrationConnection>> | null = null;
      try {
        initialSync = await syncIntegrationConnection(serviceDb, state.connectionId, { GOOGLE_WORKSPACE: googleWorkspaceAdapter }, { pageSize: 25, maxPagesPerResource: 1, resourceKey: 'gmail_messages' });
      } catch (syncError) {
        const code = syncError instanceof Error && /^[A-Z0-9_]{3,80}$/.test(syncError.message) ? syncError.message : 'GOOGLE_INITIAL_SYNC_FAILED';
        if (code === 'GMAIL_SYNC_IN_PROGRESS') return res.json({ connected: true, syncStatus: 'CONNECTED' });
        await serviceDb.from('integration_connections').update({
          sync_status: 'DEGRADED', last_error_code: code, updated_at: new Date().toISOString(),
        }).eq('id', state.connectionId).eq('organization_id', state.organizationId);
      }
      return res.json({
        connected: true,
        syncStatus: !initialSync || (initialSync.identityResolution?.failed ?? 0) > 0 ? 'DEGRADED' : initialSync.status,
        ...(initialSync ? { initialGmail: { recordsSeen: initialSync.recordsSeen, moreAvailable: initialSync.moreAvailable === true } } : {}),
      });
    } catch { await markFailed('GOOGLE_OAUTH_CALLBACK_FAILED').catch(() => undefined); return googleCompletionFailure(res, 'GOOGLE_OAUTH_CALLBACK_FAILED'); }
  }

  router.post('/:connectionId/mobile-money/collections', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      // Keep collection initiation off until this deployment has verified
      // credential-change invalidation (migration 221) and settlement routing.
      // Status reads stay available to recover already-issued requests.
      if (process.env.LENCO_COLLECTION_INITIATION_ENABLED !== 'true') {
        return res.status(409).json({
          error: 'Starting mobile-money collections is not available. Existing requests can still be checked.',
          code: 'LENCO_COLLECTION_INITIATION_UNAVAILABLE',
        });
      }
      const body = req.body ?? {};
      if (!object(body) || Object.keys(body).some(key => !['requestKey','amountZmw','phone','operator'].includes(key)) ||
          typeof body.requestKey !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(body.requestKey) ||
          typeof body.amountZmw !== 'number' || !Number.isFinite(body.amountZmw) ||
          body.amountZmw <= 0 || body.amountZmw > 1000000 || Number(body.amountZmw.toFixed(2)) !== body.amountZmw ||
          typeof body.phone !== 'string' || !['mtn','airtel','zamtel'].includes(String(body.operator))) {
        return res.status(400).json({ error: 'Provide a stable request key, amount to two decimal places, Zambian phone and operator', code: 'INVALID_MOBILE_MONEY_REQUEST' });
      }
      const phone = body.phone.replace(/[\s-]/g, '').replace(/^\+/, '');
      if (!/^260[0-9]{9}$/.test(phone)) return res.status(400).json({error:'A Zambian mobile phone is required',code:'INVALID_ZAMBIAN_MOBILE_NUMBER'});
      const { data: connection, error } = await serviceDb.from('integration_connections')
        .select('id,provider_key,status,credential_ciphertext,access_scopes,configuration')
        .eq('id', req.params.connectionId).eq('organization_id', t.organizationId).maybeSingle();
      if (error) return res.status(500).json({ error: 'Connection lookup failed' });
      if (!connection) return res.status(404).json({ error: 'Connection not found' });
      if (connection.provider_key !== 'LENCO_MOBILE_MONEY' || connection.status !== 'ACTIVE') return res.status(409).json({ error: 'Active Lenco mobile-money connection required' });
      
      // Check merchant verification status
      const configuration = connection.configuration ?? {};
      const merchantVerified = configuration.merchant_verified === true;
      if (!merchantVerified) {
        return res.status(409).json({ 
          error: 'Mobile-money collection is not enabled until this organisation has an independently verified Lenco merchant identity and direct settlement route. Enerlectra will not route collections through EDE\'s master account.', 
          code: 'LENCO_TENANT_MERCHANT_ROUTING_NOT_VERIFIED',
          requiresMerchantVerification: true
        });
      }
      
      if (!connection.credential_ciphertext) return res.status(409).json({ error: 'Save Lenco API credentials first', code: 'LENCO_CREDENTIALS_MISSING' });
      if (connection.access_scopes?.proposed_write !== true) return res.status(403).json({ error: 'Explicit mobile-money collection scope is not enabled', code: 'CONNECTOR_PROPOSED_WRITE_SCOPE_NOT_GRANTED' });
      if (connection.access_scopes?.read !== true) return res.status(403).json({ error: 'Enable payment status access before starting collections so an interrupted request can be recovered', code: 'CONNECTOR_COLLECTION_STATUS_SCOPE_REQUIRED' });
      
      const credentials = decryptConnectorCredentials(connection.credential_ciphertext);
      if (typeof credentials.api_token !== 'string') return res.status(409).json({ error: 'Lenco API token is unavailable' });
      
      // The same key always points to the same tenant/connection reference.
      // Only the transaction that creates the reservation may send to Lenco.
      const reference = 'ene-' + crypto.createHash('sha256').update(
        JSON.stringify([t.organizationId, connection.id, body.requestKey.toLowerCase()]),
      ).digest('hex');
      const { data: reserved, error: reserveError } = await serviceDb.from('integration_mobile_money_collections').upsert({
        organization_id: t.organizationId, connection_id: connection.id, reference,
        amount: body.amountZmw, currency: 'ZMW', phone, operator: body.operator, status: 'pending',
      }, {onConflict:'organization_id,connection_id,reference',ignoreDuplicates:true}).select('id').maybeSingle();
      if (reserveError) return res.status(503).json({ error: 'Could not confirm the payment reservation; retry with the same request key', code: 'MOBILE_MONEY_REFERENCE_RESERVATION_UNCONFIRMED', reference });
      const response = (status: string, providerReference: string | null, confirmationRequired: boolean) => ({
        reference, providerReference, status, currency: 'ZMW', amount: body.amountZmw,
        operator: body.operator, customerActionRequired: status === 'pay-offline', confirmationRequired,
      });
      if (!reserved) {
        const {data: previous,error: readError}=await serviceDb.from('integration_mobile_money_collections')
          .select('amount,phone,operator,status,provider_reference').eq('organization_id',t.organizationId)
          .eq('connection_id',connection.id).eq('reference',reference).maybeSingle();
        if (readError || !previous) return res.status(503).json({error:'Could not confirm the original payment request',code:'MOBILE_MONEY_RESERVATION_READ_FAILED',reference});
        if (Number(previous.amount) !== body.amountZmw || previous.phone !== phone || previous.operator !== body.operator) {
          return res.status(409).json({error:'This request key already belongs to a different collection',code:'MOBILE_MONEY_REQUEST_KEY_CONFLICT'});
        }
        const pending = previous.status === 'pending';
        return res.status(pending ? 202 : 200).json(response(previous.status,previous.provider_reference,pending));
      }
      try {
        const initiated = await initiateLencoMobileMoneyCollection({ token: credentials.api_token, amountZmw: body.amountZmw, phone, operator: body.operator as ZambiaOperator, reference });
        const data = initiated.data as Record<string, unknown>;
        const providerReference = typeof data.lencoReference === 'string' ? data.lencoReference : typeof data.id === 'string' ? data.id : null;
        const status = ['pending','successful','failed','pay-offline'].includes(String(data.status)) ? String(data.status) : 'pending';
        const { data: updated, error: updateError } = await serviceDb.from('integration_mobile_money_collections').update({
          provider_reference: providerReference, status, provider_payload: data,
          completed_at: data.completedAt ?? null, updated_at: new Date().toISOString(),
        }).eq('organization_id', t.organizationId).eq('connection_id', connection.id).eq('reference', reference).eq('status','pending').select('id').maybeSingle();
        if (updateError || !updated) return res.status(202).json(response('pending',null,true));
        return res.status(201).json(response(status,providerReference,status==='pending'));
      } catch {
        // The provider may have accepted the request even though we did not
        // receive its response. Reconcile the saved reference; never resend.
        return res.status(202).json(response('pending',null,true));
      }
    } catch (error) {
      const code = error instanceof Error && /^[A-Z0-9_]{3,80}$/.test(error.message) ? error.message : 'MOBILE_MONEY_COLLECTION_FAILED';
      return res.status(502).json({ error: 'Mobile-money collection could not be initiated', code });
    }
  });

  router.get('/:connectionId/mobile-money/collections/:reference', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const { data: connection, error } = await serviceDb.from('integration_connections')
        .select('id,provider_key,status,credential_ciphertext,access_scopes,configuration').eq('id', req.params.connectionId).eq('organization_id', t.organizationId).maybeSingle();
      if (error) return res.status(500).json({ error: 'Connection lookup failed' });
      if (!connection) return res.status(404).json({ error: 'Connection not found' });
      if (connection.provider_key !== 'LENCO_MOBILE_MONEY' || !connection.credential_ciphertext) return res.status(409).json({ error: 'Lenco mobile-money credentials required' });
      if (connection.status !== 'ACTIVE' || connection.configuration?.merchant_verified !== true || connection.access_scopes?.read !== true) {
        return res.status(409).json({error:'Reconnect and verify this merchant before reconciling collections',code:'LENCO_TENANT_MERCHANT_ROUTING_NOT_VERIFIED'});
      }
      const {data: saved,error: savedError}=await serviceDb.from('integration_mobile_money_collections')
        .select('id,status,amount').eq('connection_id',connection.id).eq('organization_id',t.organizationId).eq('reference',req.params.reference).maybeSingle();
      if (savedError) return res.status(503).json({error:'Could not read the saved payment reference',code:'MOBILE_MONEY_RESERVATION_READ_FAILED'});
      if (!saved) return res.status(404).json({error:'Collection reference not found locally'});
      const credentials = decryptConnectorCredentials(connection.credential_ciphertext);
      if (typeof credentials.api_token !== 'string') return res.status(409).json({ error: 'Lenco API token unavailable' });
      const provider = await getLencoCollectionStatus(credentials.api_token, req.params.reference) as Record<string, unknown>;
      const status = ['pending','successful','failed','pay-offline'].includes(String(provider.status)) ? String(provider.status) : 'pending';
      // Final answers stay final, and a paid answer must be for the amount this business asked for.
      const open = ['pending', 'pay-offline'].includes(String(saved.status));
      const agrees = status !== 'successful' || provider.amount === undefined || Number(provider.amount) === Number(saved.amount);
      const { data: local } = await serviceDb.from('integration_mobile_money_collections').update({
        ...(open ? { status: agrees ? status : 'pending', provider_payload: provider, completed_at: agrees ? provider.completedAt ?? null : null, ...(agrees ? {} : { failure_reason: 'LENCO_AMOUNT_MISMATCH' }) } : {}),
        last_reconciled_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq('connection_id', connection.id).eq('organization_id', t.organizationId).eq('reference', req.params.reference)
        .select('reference,amount,currency,phone,operator,status,provider_reference,completed_at').maybeSingle();
      if (!local) return res.status(404).json({ error: 'Collection reference not found locally' });
      if (['successful', 'failed'].includes(local.status)) await postProviderCollection(serviceDb, { organizationId: t.organizationId, connectionId: connection.id, reference: req.params.reference, environment: 'production' });
      return res.json({ collection: local });
    } catch (error) {
      const code = error instanceof Error && /^[A-Z0-9_]{3,80}$/.test(error.message) ? error.message : 'MOBILE_MONEY_STATUS_FAILED';
      return res.status(502).json({ error: 'Could not reconcile mobile-money collection', code });
    }
  });

  router.post('/:connectionId/sync', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      if (object(req.body) && Object.keys(req.body).length) return res.status(400).json({ error: 'Request body must be empty' });
      const { data: connection, error } = await serviceDb.from('integration_connections').select('id,provider_key,status,credential_ciphertext,access_scopes').eq('id', req.params.connectionId).eq('organization_id', t.organizationId).maybeSingle();
      if (error) return res.status(500).json({ error: 'Connection lookup failed' });
      if (!connection) return res.status(404).json({ error: 'Connection not found' });
      if (connection.provider_key !== 'GOOGLE_WORKSPACE') return res.status(409).json({ error: 'This connector does not support API synchronisation' });
      if (connection.access_scopes?.read !== true) return res.status(403).json({ error: 'Google Workspace read access is not enabled', code: 'CONNECTOR_READ_SCOPE_NOT_GRANTED' });
      if (!connection.credential_ciphertext) return res.status(409).json({ error: 'Authorize Google Workspace before syncing', code: 'INTEGRATION_CREDENTIALS_MISSING' });
      const resource = req.query?.resource;
      if (resource!==undefined && resource!=='google_sheets') return res.status(400).json({error:'Unsupported sync resource'});
      if (resource==='google_sheets' && !googleSheetsEnabled(t.organizationId)) return res.status(404).json({error:'Google Sheets sync is not enabled.',code:'GOOGLE_SHEETS_NOT_ENABLED'});
      const result = await syncIntegrationConnection(serviceDb, connection.id, { GOOGLE_WORKSPACE: googleWorkspaceAdapter },
        resource==='google_sheets'?{resourceKey:'google_sheets',maxPagesPerResource:1}:{resourceKey:'gmail_messages',pageSize:25,maxPagesPerResource:1});
      return res.json(result);
    } catch (error) {
      const code = error instanceof Error && /^[A-Z0-9_]{3,80}$/.test(error.message) ? error.message : 'INTEGRATION_SYNC_FAILED';
      if (code === 'GMAIL_SYNC_IN_PROGRESS') return res.status(409).json({ error: 'Gmail is already being checked.', code });
      console.warn('[integrations] sync did not finish', { code });
      if (GOOGLE_SIGN_IN_AGAIN_CODES.has(code)) return res.status(409).json({ error: 'Google needs you to sign in again.', code });
      return res.status(502).json({ error: 'New messages couldn’t be checked. Try again in a moment.', code });
    }
  });

  // Live test for an SMS account: a code goes from the company's own account to a phone
  // the owner holds, and typing it back switches that account to live for this company.
  async function liveSmsConnection(req: Request, res: Response, organizationId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.connectionId)) { res.status(404).json({ error: 'Connection not found' }); return null; }
    const { data, error } = await serviceDb.from('integration_connections').select('id,provider_key,status,configuration,credential_ciphertext')
      .eq('id', req.params.connectionId).eq('organization_id', organizationId).maybeSingle();
    if (error) { res.status(500).json({ error: 'Connection lookup failed' }); return null; }
    if (!data || !isSmsProvider(data.provider_key) || data.status !== 'ACTIVE' || !data.credential_ciphertext) {
      res.status(404).json({ error: 'Save an SMS account first', code: 'SMS_ACCOUNT_REQUIRED' }); return null;
    }
    if (smsEnvironment(data) !== 'live') {
      res.status(409).json({ error: 'This is a test (sandbox) account. Save your live account details to go live.', code: 'SMS_LIVE_ACCOUNT_REQUIRED' }); return null;
    }
    return data as { id: string; provider_key: string; configuration: Record<string, unknown> | null; credential_ciphertext: string };
  }
  router.post('/:connectionId/sms/live-test', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      if (platformStopped('SMS')) return res.status(409).json({ error: 'Live SMS is paused for everyone right now. Try again later.', code: 'SMS_LIVE_STOPPED' });
      const connection = await liveSmsConnection(req, res, t.organizationId);
      if (!connection) return;
      const phone = normalizeMobileNumber(typeof req.body?.phone === 'string' ? req.body.phone : '');
      if (!phone) return res.status(400).json({ error: 'Enter a Zambian mobile number you have with you', code: 'SMS_LIVE_TEST_PHONE_INVALID' });
      const code = newLiveTestCode();
      const configuration = connection.configuration ?? {};
      const { data: saved, error: saveError } = await serviceDb.from('integration_connections').update({
        configuration: { ...configuration, live_test: { code_digest: liveTestDigest(connection.id, code), phone_e164: phone, attempts: 0,
          expires_at: new Date(Date.now() + LIVE_TEST_MINUTES * 60_000).toISOString(), credential_fingerprint: credentialFingerprint(connection.credential_ciphertext) } },
        updated_at: new Date().toISOString(),
      }).eq('id', connection.id).eq('organization_id', t.organizationId).eq('credential_ciphertext', connection.credential_ciphertext).select('id').maybeSingle();
      if (saveError || !saved) return res.status(409).json({ error: 'The SMS account changed. Try again.', code: 'SMS_CREDENTIALS_CHANGED' });
      try {
        await sendSmsThroughConnection({ connection, recipientE164: phone, messageId: crypto.randomUUID(),
          text: 'Enerlectra test code: ' + code + '. Type it in Enerlectra to switch on SMS to your customers.' }, smsFetcher);
      } catch (error) {
        const reason = error instanceof Error && /^[A-Z0-9_]{3,80}$/.test(error.message) ? error.message : 'SMS_PROVIDER_FAILED';
        if (reason === 'SMS_CREDENTIALS_INVALID' || reason === 'PHONE_GATEWAY_CREDENTIALS_INVALID') return res.status(409).json({ error: 'Save the SMS account details again', code: 'SMS_CREDENTIALS_INVALID' });
        const phoneTool = connection.provider_key === PHONE_SMS_PROVIDER_KEY;
        return res.status(502).json({ error: phoneTool
          ? 'Your business phone could not send the test. Check it is switched on, online, and has airtime, then try again.'
          : 'Your SMS account could not send the test. Check its balance and sender name, then try again.', code: reason });
      }
      return res.json({ sent: true, phone: phone.slice(0, 6) + '••• ' + phone.slice(-4), expiresInMinutes: LIVE_TEST_MINUTES });
    } catch (error) { return tenantError(error, res, 'Could not send the live test'); }
  });
  router.post('/:connectionId/sms/live-test/confirm', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const connection = await liveSmsConnection(req, res, t.organizationId);
      if (!connection) return;
      const configuration = connection.configuration ?? {};
      const test = configuration.live_test as Record<string, unknown> | undefined;
      const code = typeof req.body?.code === 'string' ? req.body.code.replace(/\s/g, '') : '';
      if (!test || typeof test.expires_at !== 'string' || Date.parse(test.expires_at) < Date.now() ||
          test.credential_fingerprint !== credentialFingerprint(connection.credential_ciphertext)) {
        return res.status(409).json({ error: 'That test has expired. Send a new code.', code: 'SMS_LIVE_TEST_EXPIRED' });
      }
      const attempts = Number(test.attempts ?? 0);
      if (attempts >= LIVE_TEST_ATTEMPTS) return res.status(429).json({ error: 'Too many wrong codes. Send a new one.', code: 'SMS_LIVE_TEST_LOCKED' });
      if (!liveTestMatches(connection.id, code, test.code_digest)) {
        await serviceDb.from('integration_connections').update({ configuration: { ...configuration, live_test: { ...test, attempts: attempts + 1 } } })
          .eq('id', connection.id).eq('organization_id', t.organizationId).eq('credential_ciphertext', connection.credential_ciphertext);
        return res.status(400).json({ error: 'That code is not right. Check the SMS and try again.', code: 'SMS_LIVE_TEST_CODE_WRONG' });
      }
      const { live_test: _used, ...rest } = configuration;
      const proof = { verified_at: new Date().toISOString(), verified_by: t.actorId, method: 'SMS_CODE_TO_OWN_PHONE',
        phone_last4: String(test.phone_e164 ?? '').slice(-4), credential_fingerprint: credentialFingerprint(connection.credential_ciphertext) };
      const { data, error } = await serviceDb.from('integration_connections').update({ configuration: { ...rest, live_verification: proof }, sync_status: 'CONNECTED', updated_at: new Date().toISOString() })
        .eq('id', connection.id).eq('organization_id', t.organizationId).eq('credential_ciphertext', connection.credential_ciphertext).select('id').maybeSingle();
      if (error || !data) return res.status(409).json({ error: 'The SMS account changed. Send a new code.', code: 'SMS_CREDENTIALS_CHANGED' });
      return res.json({ live: smsLiveVerified({ id: connection.id, configuration: { live_verification: proof }, credential_ciphertext: connection.credential_ciphertext }), verifiedAt: proof.verified_at });
    } catch (error) { return tenantError(error, res, 'Could not confirm the live test'); }
  });

  // Business phone: check the phone app's login, point the phone's notifications at
  // Enerlectra with a fresh per-connection key, then store the login encrypted.
  // Connecting again replaces the key and the notifications; the live test must be redone.
  router.post('/:connectionId/phone/connect', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      if (!/^[0-9a-f-]{36}$/i.test(req.params.connectionId)) return res.status(404).json({ error: 'Connection not found' });
      const body = req.body;
      if (!object(body) || Object.keys(body).some(key => !['username', 'password', 'signingKey', 'simNumber', 'serverUrl', 'matchCustomerReplies', 'keepUnknownSenders'].includes(key))) {
        return res.status(400).json({ error: 'Unknown fields are not accepted', code: 'PHONE_GATEWAY_CREDENTIALS_INVALID' });
      }
      if (body.matchCustomerReplies !== true) return res.status(400).json({ error: 'Confirm that texts from your customers’ saved numbers may be shown on their records', code: 'PHONE_REPLY_MATCHING_REQUIRED' });
      let credentials: ReturnType<typeof parsePhoneGatewayCredentials>;
      try {
        credentials = parsePhoneGatewayCredentials({ username: body.username, password: body.password, signing_key: body.signingKey,
          sim_number: body.simNumber, server_url: body.serverUrl });
      } catch (error) {
        const code = error instanceof Error && /^[A-Z0-9_]{3,80}$/.test(error.message) ? error.message : 'PHONE_GATEWAY_CREDENTIALS_INVALID';
        const message: Record<string, string> = {
          PHONE_GATEWAY_SIGNING_KEY_INVALID: 'The signing key should be the code shown in the app under Settings › Webhooks › Signing key.',
          PHONE_GATEWAY_SIM_INVALID: 'Choose SIM 1, 2 or 3, or leave it on the phone’s default SIM.',
          PHONE_GATEWAY_SERVER_URL_INVALID: 'A private server address must start with https:// and use a public name.',
        };
        return res.status(400).json({ error: message[code] ?? 'Enter the username and password shown in the app under Home › Cloud server.', code });
      }
      const { data: connection, error } = await serviceDb.from('integration_connections').select('id,provider_key,status,configuration,updated_at')
        .eq('id', req.params.connectionId).eq('organization_id', t.organizationId).maybeSingle();
      if (error) return res.status(500).json({ error: 'Connection lookup failed' });
      if (!connection || connection.provider_key !== PHONE_SMS_PROVIDER_KEY || connection.status !== 'ACTIVE') return res.status(404).json({ error: 'Connection not found' });
      const key = crypto.randomBytes(32).toString('base64url');
      const webhookUrl = phoneWebhookUrl(key);
      if (!webhookUrl) return res.status(503).json({ error: 'Enerlectra’s public address is not set up yet. Try again later.', code: 'PHONE_WEBHOOK_BASE_URL_MISSING' });
      let devices: Awaited<ReturnType<typeof listPhoneGatewayDevices>>;
      let heartbeat = false;
      try {
        devices = await listPhoneGatewayDevices(credentials, smsFetcher);
        if (!devices.length) return res.status(409).json({ error: 'No phone is signed in to this login yet. Open the app on the business phone, turn on Cloud server, and try again.', code: 'PHONE_GATEWAY_NO_DEVICE' });
        await registerPhoneGatewayWebhooks(credentials, webhookUrl, smsFetcher);
        heartbeat = await enablePhoneHeartbeat(credentials, smsFetcher);
      } catch (gatewayError) {
        const code = gatewayError instanceof Error && /^[A-Z0-9_]{3,80}$/.test(gatewayError.message) ? gatewayError.message : 'PHONE_GATEWAY_UNREACHABLE';
        return res.status(code === 'PHONE_GATEWAY_AUTH_REJECTED' ? 400 : 502).json({ code, error: code === 'PHONE_GATEWAY_AUTH_REJECTED'
          ? 'That username and password were not accepted. Copy them again from the app under Home › Cloud server.'
          : 'Could not reach the phone service. Check your internet connection and try again.' });
      }
      const newest = [...devices].sort((a, b) => Date.parse(b.lastSeen ?? '0') - Date.parse(a.lastSeen ?? '0'))[0];
      const { live_verification: _proof, live_test: _test, ...kept } = object(connection.configuration) ? connection.configuration : {};
      const { data: saved, error: saveError } = await serviceDb.from('integration_connections').update({
        credential_ciphertext: encryptConnectorCredentials(storedPhoneGatewayCredentials(credentials)),
        sms_inbound_digest: crypto.createHash('sha256').update(key).digest('hex'),
        configuration: { ...kept, environment: 'live', connection_method: 'business_phone',
          phone: { name: newest.name, last_seen: newest.lastSeen, phones_on_login: devices.length },
          sim_number: credentials.simNumber, signed_notifications: Boolean(credentials.signingKey),
          private_server: credentials.serverUrl !== 'https://api.sms-gate.app/3rdparty/v1',
          inbound_matching_approved_by: t.actorId, inbound_matching_approved_at: new Date().toISOString(),
          keep_unknown_senders: body.keepUnknownSenders === true, heartbeat, heartbeat_since: new Date().toISOString() },
        sync_status: 'CONNECTED', last_error_code: null, updated_at: new Date().toISOString(),
      }).eq('id', connection.id).eq('organization_id', t.organizationId).eq('updated_at', connection.updated_at).select('id').maybeSingle();
      if (saveError) return res.status(503).json({ error: 'Secure credential storage is unavailable', code: 'INTEGRATION_CREDENTIAL_SAVE_FAILED' });
      if (!saved) return res.status(409).json({ error: 'The connection changed. Try again.', code: 'PHONE_CONNECTION_CHANGED' });
      return res.json({ connected: true, phone: { name: newest.name, lastSeen: newest.lastSeen }, phonesOnLogin: devices.length,
        signedNotifications: Boolean(credentials.signingKey), heartbeat, keepUnknownSenders: body.keepUnknownSenders === true });
    } catch (error) { return tenantError(error, res, 'Could not connect the business phone'); }
  });

  router.put('/:connectionId/credentials', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const credentials = req.body?.credentials;
      if (!object(req.body) || Object.keys(req.body).length !== 1 || !object(credentials) || Object.keys(credentials).length < 1 || Object.keys(credentials).length > 20) {
        return res.status(400).json({ error: 'Provide a credentials object with 1–20 fields', code: 'INVALID_CONNECTOR_CREDENTIALS' });
      }
      if (Object.entries(credentials).some(([key, value]) => !/^[a-z][a-z0-9_]{0,49}$/.test(key) || typeof value !== 'string' || value.length < 1 || value.length > 10000)) {
        return res.status(400).json({ error: 'Credential values must be bounded strings', code: 'INVALID_CONNECTOR_CREDENTIALS' });
      }
      const { data: existing, error: lookupError } = await serviceDb.from('integration_connections')
        .select('provider_key,configuration').eq('id', req.params.connectionId).eq('organization_id', t.organizationId).maybeSingle();
      if (lookupError) return res.status(500).json({ error: 'Connection lookup failed' });
      if (!existing) return res.status(404).json({ error: 'Connection not found' });
      if (existing.provider_key === 'MICROSOFT_365') return res.status(409).json({error:'Use Microsoft sign-in.',code:'MICROSOFT_OAUTH_REQUIRED'});
      if (existing.provider_key === PHONE_SMS_PROVIDER_KEY) return res.status(409).json({ error: 'Connect the business phone from its own setup panel', code: 'PHONE_USE_CONNECT_ROUTE' });
      if (existing.provider_key === 'PAWAPAY_MOBILE_MONEY') return res.status(409).json({ error: 'Save pawaPay tokens from the pawaPay connection panel', code: 'PAWAPAY_USE_DEDICATED_CREDENTIALS_ROUTE' });
      if (existing.provider_key === 'LENCO_MOBILE_MONEY' && typeof credentials.api_token !== 'string') return res.status(400).json({ error: 'Lenco requires api_token', code: 'LENCO_API_TOKEN_REQUIRED' });
      if (existing.provider_key === 'WHATSAPP_BUSINESS' &&
          (typeof credentials.phone_number_id !== 'string' || typeof credentials.waba_id !== 'string' || typeof credentials.verify_token !== 'string' || typeof credentials.access_token !== 'string')) {
        return res.status(400).json({ error: 'WhatsApp Cloud API requires phone_number_id, waba_id, verify_token and access_token', code: 'WHATSAPP_CREDENTIALS_INCOMPLETE' });
      }
      let smsCredentials: ReturnType<typeof parseAfricasTalkingCredentials> | null = null;
      if (existing.provider_key === 'AFRICAS_TALKING_SMS') {
        try { smsCredentials = parseAfricasTalkingCredentials(credentials as Record<string, unknown>); }
        catch (parseError) {
          const code = parseError instanceof Error && /^[A-Z0-9_]{3,80}$/.test(parseError.message) ? parseError.message : 'SMS_CREDENTIALS_INVALID';
          return res.status(400).json({ error: "Africa's Talking needs a username, an API key and an environment (sandbox or live). The sandbox username is always \"sandbox\".", code });
        }
      }
      const storedCredentials = smsCredentials
        ? { username: smsCredentials.username, api_key: smsCredentials.apiKey, environment: smsCredentials.environment, ...(smsCredentials.senderId ? { sender_id: smsCredentials.senderId } : {}), ...(smsCredentials.replyShortcode ? { reply_shortcode: smsCredentials.replyShortcode } : {}) }
        : credentials as Record<string, unknown>;
      const ciphertext = encryptConnectorCredentials(storedCredentials);
      const configuration = existing.provider_key === 'WHATSAPP_BUSINESS'
        ? { ...(existing.configuration ?? {}), phone_number_id: credentials.phone_number_id, waba_id: credentials.waba_id }
        : smsCredentials
          ? (({ live_verification: _proof, live_test: _test, ...kept }) => ({ ...kept, environment: smsCredentials!.environment, sender_id: smsCredentials!.senderId, reply_shortcode: smsCredentials!.replyShortcode ?? null }))(existing.configuration ?? {})
          : existing.configuration;
      const { data, error } = await serviceDb.from('integration_connections')
        .update({ credential_ciphertext: ciphertext, configuration,
          ...(smsCredentials && (existing.configuration?.environment !== smsCredentials.environment ||
            (existing.configuration?.reply_shortcode ?? null) !== (smsCredentials.replyShortcode ?? null)) ? { sms_inbound_digest: null } : {}),
          updated_at: new Date().toISOString(), sync_status: smsCredentials ? 'CONNECTED' : 'PENDING', last_error_code: null })
        .eq('id', req.params.connectionId).eq('organization_id', t.organizationId)
        .select('id,provider_key,status,sync_status,updated_at').maybeSingle();
      if (error) return res.status(500).json({ error: 'Could not securely save connector credentials', code: 'INTEGRATION_CREDENTIAL_SAVE_FAILED' });
      if (!data) return res.status(404).json({ error: 'Connection not found' });
      return res.json({ connection: data, credentialsStored: true });
    } catch (error) {
      const code = error instanceof Error && /^[A-Z0-9_]{3,80}$/.test(error.message) ? error.message : 'INTEGRATION_CREDENTIAL_SAVE_FAILED';
      return res.status(503).json({ error: 'Secure credential storage is unavailable', code });
    }
  });

  router.put('/:connectionId/mappings', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const mappings = req.body?.fieldMappings;
      if (!object(req.body) || Object.keys(req.body).length !== 1 || !object(mappings) || Object.keys(mappings).length > 50) return res.status(400).json({ error: 'Invalid field mappings', code: 'INVALID_FIELD_MAPPINGS' });
      const validTarget = /^[a-z][a-z0-9_.-]{0,79}$/;
      const validSource = /^[a-zA-Z][a-zA-Z0-9 _.-]{0,79}$/;
      if (Object.entries(mappings).some(([target, source]) => !validTarget.test(target) || typeof source !== 'string' || !validSource.test(source))) return res.status(400).json({ error: 'Mapping targets must be canonical field identifiers and source headers must be valid spreadsheet column names', code: 'INVALID_FIELD_MAPPINGS' });
      const { data, error } = await serviceDb.from('integration_connections').update({ field_mappings: mappings, updated_at: new Date().toISOString() }).eq('id', req.params.connectionId).eq('organization_id', t.organizationId).select('id,connector_key,field_mappings').maybeSingle();
      if (error) return res.status(500).json({ error: 'Failed to save field mappings', code: 'INTEGRATION_FIELD_MAPPING_UPDATE_FAILED' });
      if (!data) return res.status(404).json({ error: 'Connection not found' });
      return res.json({ connection: data, organizationId: t.organizationId });
    } catch (error) { return tenantError(error, res, 'Failed to save field mappings'); }
  });
  router.put('/:connectionId/scopes', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const scopes = req.body?.accessScopes;
      if (!object(req.body) || Object.keys(req.body).length !== 1 || !object(scopes) || Object.keys(scopes).some(key => !['read', 'proposed_write'].includes(key) || typeof scopes[key] !== 'boolean')) return res.status(400).json({ error: 'Only boolean read and proposed_write scopes are configurable', code: 'INVALID_INTEGRATION_SCOPES' });
      const { data, error } = await serviceDb.from('integration_connections').update({ access_scopes: { read: scopes.read === true, proposed_write: scopes.proposed_write === true, execute: false }, updated_at: new Date().toISOString() }).eq('id', req.params.connectionId).eq('organization_id', t.organizationId).select('id,organization_id,connector_key,provider_key,status,display_name,data_categories,field_mappings,access_scopes,sync_status,last_sync_at,last_event_at,last_error_code,created_at,updated_at').maybeSingle();
      if (error) return res.status(500).json({ error: 'Failed to update connection scopes', code: 'INTEGRATION_SCOPES_UPDATE_FAILED' });
      if (!data) return res.status(404).json({ error: 'Connection not found' });
      return res.json({ connection: data, organizationId: t.organizationId });
    } catch (error) { return tenantError(error, res, 'Failed to update connection scopes'); }
  });
  router.put('/:connectionId/google/sheets-range', async (req,res)=>{
    res.set('Cache-Control','private, no-store');
    try {
      const t=await tenant(req);
      if (!canManage(t.permissions,res)) return;
      if (!googleSheetsEnabled(t.organizationId)) return res.status(404).json({error:'Google Sheets sync is not enabled.',code:'GOOGLE_SHEETS_NOT_ENABLED'});
      const range=parseGoogleSheetsRange(req.body);
      if (!range) return res.status(400).json({error:'Choose a spreadsheet ID, tab name and bounded range with a header (up to 26 columns and 100 data rows).',code:'GOOGLE_SHEETS_RANGE_INVALID'});
      const {data:connection,error}=await serviceDb.from('integration_connections')
        .select('id,status,provider_key,configuration,access_scopes,updated_at')
        .eq('id',req.params.connectionId).eq('organization_id',t.organizationId).maybeSingle();
      if (error) return res.status(503).json({error:'Could not check the Google connection.'});
      if (!connection || connection.status!=='ACTIVE' || connection.provider_key!=='GOOGLE_WORKSPACE' || connection.access_scopes?.read!==true)
        return res.status(404).json({error:'Active Google connection with read access required.'});
      const configuration=object(connection.configuration)?connection.configuration:{};
      const subject=object(configuration.provider_identity)?configuration.provider_identity.subject:undefined;
      if (typeof subject!=='string'||!subject||!Array.isArray(configuration.granted_provider_scopes)||!configuration.granted_provider_scopes.includes(GOOGLE_SHEETS_READ_SCOPE))
        return res.status(409).json({error:'Authorize Google Sheets read access before saving a range.',code:'GOOGLE_SHEETS_SCOPE_REQUIRED'});
      const prior=sheetsSelection(configuration);
      if (!prior || sheetsSnapshotId(prior.config,prior.revision)!==sheetsSnapshotId(range,prior.revision)) {
        const {data:updated,error:updateError}=await serviceDb.from('integration_connections')
          .update({configuration:{...configuration,google_sheets_range:range,google_sheets_range_revision:crypto.randomUUID(),google_sheets_range_subject:subject},updated_at:new Date().toISOString()})
          .eq('id',connection.id).eq('organization_id',t.organizationId).eq('updated_at',connection.updated_at).eq('status','ACTIVE')
          .select('id').maybeSingle();
        if (updateError || !updated) return res.status(409).json({error:'The connection changed. Reload it and try again.',code:'GOOGLE_SHEETS_RANGE_CONFLICT'});
      }
      return res.json({organizationId:t.organizationId,connectionId:connection.id,rangeConfigured:true});
    } catch(error) { return tenantError(error,res,'Could not save the spreadsheet range'); }
  });
  router.get('/:connectionId/records', async (req, res) => {
    try {
      const t = await tenant(req);
      const requestedResourceKeys = typeof req.query.resourceKeys === 'string'
        ? [...new Set(req.query.resourceKeys.split(',').map((value) => value.trim()).filter(Boolean))]
        : [];
      if (requestedResourceKeys.length > 10 || requestedResourceKeys.some((key) => !/^[a-z][a-z0-9_]{0,49}$/.test(key))) {
        return res.status(400).json({ error: 'Invalid connected resource selection', code: 'INVALID_RESOURCE_SELECTION' });
      }
      // Workspace reads use resource-level permissions. The legacy unfiltered
      // Connections Centre route remains organization.manage guarded.
      const resourcePermissions: Record<string, string> = {
        gmail_messages: 'communication.read',
        whatsapp_messages: 'communication.read',
        google_drive_files: 'organization.read',
        google_sheets: 'organization.read',
      };
      if (requestedResourceKeys.length > 0 && !t.permissions.includes('organization.manage')) {
        const missing = requestedResourceKeys.find((key) => !resourcePermissions[key] || !t.permissions.includes(resourcePermissions[key]));
        if (missing) return res.status(403).json({
          error: 'You do not have permission to read one or more selected connected resources',
          code: 'MISSING_PERMISSION',
          resourceKey: missing,
          permission: resourcePermissions[missing] ?? null,
        });
      } else if (requestedResourceKeys.length === 0 && !canManage(t.permissions, res)) return;
      const { data: connection, error: connectionError } = await serviceDb.from('integration_connections')
        .select('id,provider_key,status,sync_status,access_scopes,configuration')
        .eq('id', req.params.connectionId).eq('organization_id', t.organizationId).maybeSingle();
      if (connectionError) return res.status(500).json({ error: 'Failed to load connection', code: 'INTEGRATION_CONNECTION_LOOKUP_FAILED' });
      if (!connection || connection.status !== 'ACTIVE') return res.status(404).json({ error: 'Connection not found' });
      if (connection.access_scopes?.read !== true) return res.status(403).json({ error: 'Read access is not enabled for this connection', code: 'CONNECTOR_READ_SCOPE_NOT_GRANTED' });
      if (requestedResourceKeys.some(key=>key!=='google_sheets') && !['CONNECTED', 'HEALTHY'].includes(String(connection.sync_status))) {
        return res.status(409).json({ error: 'Connected source is not synchronized', code: 'CONNECTOR_NOT_SYNCHRONIZED' });
      }
      const query = serviceDb.from('integration_source_records')
        .select('id,resource_key,external_record_id,entity_type,source_uri,current_normalized,last_seen_at')
        .eq('organization_id', t.organizationId).eq('connection_id', connection.id);
      const selection=succeededSheetsSelection(connection.configuration);
      const sheetsReadable=googleSheetsEnabled(t.organizationId) && connection.provider_key==='GOOGLE_WORKSPACE' && selection
        && Array.isArray(connection.configuration?.granted_provider_scopes) && connection.configuration.granted_provider_scopes.includes(GOOGLE_SHEETS_READ_SCOPE);
      if (requestedResourceKeys.includes('google_sheets') && !sheetsReadable)
        return res.status(409).json({error:'This spreadsheet range has not synced with a currently authorized account.',code:'GOOGLE_SHEETS_RANGE_NOT_SYNCHRONIZED'});
      if (!sheetsReadable) query.neq('resource_key','google_sheets');
      else if (selection) query.or('resource_key.neq.google_sheets,external_record_id.eq.'+sheetsSnapshotId(selection.config,selection.revision,selection.runId));
      if (requestedResourceKeys.length > 0) query.in('resource_key', requestedResourceKeys);
      // The published WhatsApp workspace capability is inbound-only; outbound echoes remain source evidence, not inbox records.
      if (connection.provider_key === 'WHATSAPP_BUSINESS' && requestedResourceKeys.includes('whatsapp_messages')) {
        query.eq('current_normalized->>direction', 'INBOUND');
      }
      const { data, error } = await query.order('last_seen_at', { ascending: false }).limit(100);
      if (error) return res.status(500).json({ error: 'Failed to load connected tool records', code: 'INTEGRATION_RECORD_LIST_FAILED' });
      return res.json({ records: data ?? [], providerKey: connection.provider_key, organizationId: t.organizationId });
    } catch (error) { return tenantError(error, res, 'Failed to load connected tool records'); }
  });

  router.get('/:connectionId/events', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const { data: connection, error: connectionError } = await serviceDb.from('integration_connections')
        .select('connector_key').eq('id', req.params.connectionId).eq('organization_id', t.organizationId).maybeSingle();
      if (connectionError) return res.status(500).json({ error: 'Failed to load connection', code: 'INTEGRATION_CONNECTION_LOOKUP_FAILED' });
      if (!connection) return res.status(404).json({ error: 'Connection not found' });
      const { data, error } = await serviceDb.from('integration_event_inbox')
        .select('id,source_event_id,event_type,occurred_at,received_at,status,attempt_count,processed_at,last_error_code')
        .eq('organization_id', t.organizationId).eq('connector_key', connection.connector_key)
        .order('received_at', { ascending: false }).limit(50);
      if (error) return res.status(500).json({ error: 'Failed to load event history', code: 'INTEGRATION_EVENT_HISTORY_FAILED' });
      return res.json({ events: data ?? [], organizationId: t.organizationId });
    } catch (error) { return tenantError(error, res, 'Failed to load event history'); }
  });

  router.put('/:connectionId/status', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      if (!object(req.body) || Object.keys(req.body).length !== 1 || !['ACTIVE', 'SUSPENDED', 'REVOKED'].includes(req.body.status as string)) {
        return res.status(400).json({ error: 'Status must be ACTIVE, SUSPENDED or REVOKED', code: 'INVALID_CONNECTION_STATUS' });
      }
      const { data: existing, error: lookupError } = await serviceDb.from('integration_connections')
        .select('id,provider_key,credential_ciphertext,configuration').eq('id', req.params.connectionId)
        .eq('organization_id', t.organizationId).maybeSingle();
      if (lookupError) return res.status(500).json({ error: 'Connection lookup failed' });
      if (!existing) return res.status(404).json({ error: 'Connection not found' });
      if (existing.provider_key === 'MICROSOFT_365') return res.status(409).json({error:'Manage Microsoft from its own connection panel.',code:'MICROSOFT_OAUTH_REQUIRED'});
      let providerAuthorizationRevoked: boolean | null = null;
      if (req.body.status === 'REVOKED') {
        if (existing.provider_key === 'GOOGLE_WORKSPACE' && existing.credential_ciphertext) {
          try {
            const credentials = decryptConnectorCredentials(existing.credential_ciphertext);
            await googleWorkspaceAdapter.revokeCredentials?.(JSON.stringify(credentials));
            providerAuthorizationRevoked = true;
          } catch {
            providerAuthorizationRevoked = false;
          }
        }
        const configuration = object(existing.configuration) ? existing.configuration : {};
        const { pending_google_oauth: _pending, ...restConfiguration } = configuration;
        const { data, error } = await serviceDb.from('integration_connections')
          .update({ status: 'REVOKED', credential_ciphertext: null, sync_status: 'REVOKED', configuration: { ...restConfiguration, disconnected_at: new Date().toISOString() }, updated_at: new Date().toISOString() })
          .eq('id', req.params.connectionId).eq('organization_id', t.organizationId)
          .select('id,organization_id,connector_key,provider_key,status,configuration,display_name,data_categories,field_mappings,access_scopes,sync_status,last_sync_at,last_event_at,last_error_code,created_at,updated_at').maybeSingle();
        if (error) return res.status(500).json({ error: 'Failed to disconnect connection', code: 'INTEGRATION_CONNECTION_UPDATE_FAILED' });
        if (!data) return res.status(404).json({ error: 'Connection not found' });
        return res.json({ connection: data, organizationId: t.organizationId, providerAuthorizationRevoked });
      }
      const { data, error } = await serviceDb.from('integration_connections')
        .update({ status: req.body.status, updated_at: new Date().toISOString() })
        .eq('id', req.params.connectionId).eq('organization_id', t.organizationId)
        .select('id,organization_id,connector_key,provider_key,status,configuration,display_name,data_categories,field_mappings,access_scopes,sync_status,last_sync_at,last_event_at,last_error_code,created_at,updated_at').maybeSingle();
      if (error) return res.status(500).json({ error: 'Failed to update connection', code: 'INTEGRATION_CONNECTION_UPDATE_FAILED' });
      if (!data) return res.status(404).json({ error: 'Connection not found' });
      return res.json({ connection: data, organizationId: t.organizationId, providerAuthorizationRevoked });
    } catch (error) { return tenantError(error, res, 'Failed to update connection'); }
  });

  router.post('/:connectionId/rotate-credential', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      if (object(req.body) && Object.keys(req.body).length) return res.status(400).json({ error: 'Request body must be empty' });
      const existing = await serviceDb.from('integration_connections').select('provider_key').eq('id',req.params.connectionId).eq('organization_id',t.organizationId).maybeSingle();
      if(existing.error) return res.status(500).json({error:'Connection lookup failed'});
      if(existing.data?.provider_key==='MICROSOFT_365')return res.status(409).json({error:'Use Microsoft sign-in.',code:'MICROSOFT_OAUTH_REQUIRED'});
      const credential = crypto.randomBytes(32).toString('base64url');
      const credentialDigest = crypto.createHash('sha256').update(credential, 'utf8').digest('hex');
      const { data, error } = await serviceDb.from('integration_connections')
        .update({ credential_digest: credentialDigest, status: 'ACTIVE', updated_at: new Date().toISOString() })
        .eq('id', req.params.connectionId).eq('organization_id', t.organizationId)
        .select('id,organization_id,connector_key,provider_key,status,display_name,data_categories,access_scopes,sync_status,last_sync_at,last_event_at,last_error_code,created_at,updated_at').maybeSingle();
      if (error) return res.status(500).json({ error: 'Failed to rotate connection credential', code: 'INTEGRATION_CREDENTIAL_ROTATION_FAILED' });
      if (!data) return res.status(404).json({ error: 'Connection not found' });
      return res.json({ connection: data, credential, organizationId: t.organizationId });
    } catch (error) { return tenantError(error, res, 'Failed to rotate connection credential'); }
  });

  // Excel is the spreadsheet bridge for customers who track inventory in workbooks.
  // The client parses an Excel-exported CSV and submits bounded row batches here.
  router.post('/:connectionId/excel-inventory-import', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const body = req.body ?? {};
      if (!object(body) || Object.keys(body).some(key => !['rows', 'sourceName'].includes(key)) ||
          !Array.isArray(body.rows) || body.rows.length === 0 || body.rows.length > 500 ||
          (body.sourceName != null && typeof body.sourceName !== 'string')) {
        return res.status(400).json({ error: 'Submit 1–500 parsed spreadsheet rows and an optional sourceName', code: 'INVALID_SPREADSHEET_IMPORT' });
      }
      const { data: connection, error: connectionError } = await serviceDb.from('integration_connections')
        .select('id,organization_id,provider_key,connector_key,status,field_mappings,access_scopes')
        .eq('id', req.params.connectionId).eq('organization_id', t.organizationId).maybeSingle();
      if (connectionError) return res.status(500).json({ error: 'Connection lookup failed', code: 'SPREADSHEET_CONNECTION_LOOKUP_FAILED' });
      if (!connection) return res.status(404).json({ error: 'Connection not found' });
      if (connection.status !== 'ACTIVE') return res.status(409).json({ error: 'Connection is not active', code: 'INTEGRATION_CONNECTION_NOT_ACTIVE' });
      if (connection.provider_key !== 'EXCEL_INVENTORY') return res.status(409).json({ error: 'This connection is not an Excel inventory bridge', code: 'WRONG_SPREADSHEET_CONNECTOR' });
      if (connection.access_scopes?.read !== true) return res.status(403).json({ error: 'Excel inventory read access is not enabled', code: 'CONNECTOR_READ_SCOPE_NOT_GRANTED' });
      const normalized = normalizeExcelInventoryRows({
        rows: body.rows as Array<Record<string, unknown>>,
        fieldMappings: connection.field_mappings ?? {},
        sourceName: body.sourceName as string | undefined,
      });
      if (!normalized.records.length) return res.status(422).json({ error: 'No valid inventory rows. Each row needs a mapped SKU, item code, product code or ID.', code: 'NO_VALID_INVENTORY_ROWS', rejectedRows: normalized.rejectedRows });
      const { data: run, error: runError } = await serviceDb.from('integration_sync_runs')
        .insert({ organization_id: t.organizationId, connection_id: connection.id, run_kind: 'IMPORT', status: 'RUNNING', started_at: new Date().toISOString() })
        .select('id').single();
      if (runError || !run) return res.status(500).json({ error: 'Could not start spreadsheet import', code: 'SPREADSHEET_IMPORT_RUN_CREATE_FAILED' });
      const { error: persistError } = await serviceDb.rpc('persist_integration_sync_page', {
        p_organization_id: t.organizationId, p_connection_id: connection.id, p_sync_run_id: run.id,
        p_resource_key: 'inventory', p_records: normalized.records.map(record => ({
          externalRecordId: record.externalRecordId, entityType: record.entityType,
          sourceUri: record.sourceUri, sourceCreatedAt: null, sourceUpdatedAt: null,
          payloadHash: record.payloadHash, raw: record.raw, normalized: record.normalized,
          fieldProvenance: record.fieldProvenance, adapterKey: 'EXCEL_INVENTORY',
          adapterVersion: '1', transformationVersion: record.transformationVersion,
        })), p_next_cursor: null, p_watermark_at: new Date().toISOString(),
      });
      if (persistError) {
        await serviceDb.from('integration_sync_runs').update({ status: 'FAILED', error_code: 'SPREADSHEET_IMPORT_PERSIST_FAILED', completed_at: new Date().toISOString() }).eq('id', run.id).eq('organization_id', t.organizationId);
        return res.status(500).json({ error: 'Spreadsheet rows could not be persisted', code: 'SPREADSHEET_IMPORT_PERSIST_FAILED' });
      }
      const identityResolution = process.env.ENABLE_INTEGRATION_IDENTITY_WORKER === 'true'
        ? await processPendingIntegrationIdentityJobs(serviceDb, t.organizationId, 100).catch(() => ({ claimed: 0, completed: 0, failed: 1 }))
        : { claimed: 0, completed: 0, failed: 0, disabled: true };
      const { error: finishError } = await serviceDb.from('integration_sync_runs')
        .update({ status: identityResolution.failed > 0 ? 'PARTIAL' : 'SUCCEEDED', records_seen: normalized.records.length, error_code: identityResolution.failed > 0 ? 'IDENTITY_RESOLUTION_PENDING' : null, completed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', run.id).eq('organization_id', t.organizationId);
      if (finishError) return res.status(500).json({ error: 'Import persisted but run finalization failed', code: 'SPREADSHEET_IMPORT_FINALIZE_FAILED', runId: run.id });
      return res.status(201).json({ runId: run.id, imported: normalized.records.length, rejectedRows: normalized.rejectedRows, entityType: 'ASSET', source: 'EXCEL_INVENTORY', identityResolution });
    } catch (error) {
      if (error instanceof TenantContextError) return tenantError(error, res, 'Spreadsheet import failed');
      const code = error instanceof Error && /^[A-Z0-9_]{3,80}$/.test(error.message) ? error.message : 'SPREADSHEET_IMPORT_FAILED';
      return res.status(400).json({ error: 'Spreadsheet import was rejected', code });
    }
  });

  router.get('/:connectionId/reconciliation', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      const { data: connection, error: connectionError } = await serviceDb.from('integration_connections')
        .select('id').eq('id', req.params.connectionId).eq('organization_id', t.organizationId).maybeSingle();
      if (connectionError) return res.status(500).json({ error: 'Connection lookup failed', code: 'INTEGRATION_CONNECTION_LOOKUP_FAILED' });
      if (!connection) return res.status(404).json({ error: 'Connection not found' });
      const { data: sourceRecords, error: sourceError } = await serviceDb.from('integration_source_records')
        .select('id,entity_type').eq('organization_id', t.organizationId).eq('connection_id', connection.id).limit(500);
      if (sourceError) return res.status(500).json({ error: 'Could not load source records', code: 'INTEGRATION_SOURCE_RECORD_LOOKUP_FAILED' });
      const entityTypes = new Map((sourceRecords ?? []).map((record: any) => [record.id, record.entity_type]));
      const sourceIds = (sourceRecords ?? []).map((record: any) => record.id);
      if (!sourceIds.length) return res.json({ cases: [], identityLinks: [], organizationId: t.organizationId });
      const [{ data: cases, error: casesError }, { data: identityLinks, error: linksError }] = await Promise.all([
        serviceDb.from('integration_reconciliation_cases')
          .select('id,source_record_id,canonical_entity_type,canonical_entity_id,conflict_key,conflict_kind,source_value,canonical_value,evidence,status,resolution,created_at,updated_at')
          .eq('organization_id', t.organizationId).in('source_record_id', sourceIds)
          .in('status', ['OPEN', 'IN_REVIEW']).order('created_at', { ascending: false }).limit(100),
        serviceDb.from('integration_identity_links')
          .select('id,source_record_id,canonical_entity_type,canonical_entity_id,match_method,confidence,status,evidence,created_at,updated_at')
          .eq('organization_id', t.organizationId).in('source_record_id', sourceIds)
          .in('status', ['PROPOSED', 'REVIEW']).order('created_at', { ascending: false }).limit(100),
      ]);
      if (casesError) return res.status(500).json({ error: 'Could not load reconciliation cases', code: 'INTEGRATION_RECONCILIATION_LOOKUP_FAILED' });
      if (linksError) return res.status(500).json({ error: 'Could not load identity proposals', code: 'INTEGRATION_IDENTITY_LINK_LOOKUP_FAILED' });
      const links = identityLinks ?? [];
      const customerIds = links.filter((link: any) => link.canonical_entity_type === 'CUSTOMER').map((link: any) => link.canonical_entity_id);
      const assetIds = links.filter((link: any) => link.canonical_entity_type === 'ASSET').map((link: any) => link.canonical_entity_id);
      const siteIds = links.filter((link: any) => link.canonical_entity_type === 'SITE').map((link: any) => link.canonical_entity_id);
      const [customers, assets, sites] = await Promise.all([
        customerIds.length ? serviceDb.from('customers').select('id,name,email,phone').eq('organization_id', t.organizationId).in('id', customerIds) : Promise.resolve({ data: [], error: null }),
        assetIds.length ? serviceDb.from('assets').select('id,asset_type,manufacturer,model,serial_number').eq('organization_id', t.organizationId).in('id', assetIds) : Promise.resolve({ data: [], error: null }),
        siteIds.length ? serviceDb.from('sites').select('id,name,address').eq('organization_id', t.organizationId).in('id', siteIds) : Promise.resolve({ data: [], error: null }),
      ]);
      if (customers.error || assets.error || sites.error) return res.status(500).json({ error: 'Could not load canonical identity details', code: 'INTEGRATION_CANONICAL_IDENTITY_LOOKUP_FAILED' });
      const canonicalById = new Map<string, any>();
      for (const row of customers.data ?? []) canonicalById.set('CUSTOMER:' + row.id, row);
      for (const row of assets.data ?? []) canonicalById.set('ASSET:' + row.id, row);
      for (const row of sites.data ?? []) canonicalById.set('SITE:' + row.id, row);
      const enrichedLinks = links.map((link: any) => ({
        ...link,
        canonicalRecord: canonicalById.get(link.canonical_entity_type + ':' + link.canonical_entity_id) ?? null,
      }));
      return res.json({ cases: (cases ?? []).map((item: any) => ({ ...item, entity_type: entityTypes.get(item.source_record_id) ?? null })), identityLinks: enrichedLinks, organizationId: t.organizationId });
    } catch (error) { return tenantError(error, res, 'Could not load identity review'); }
  });

  router.put('/:connectionId/reconciliation/:caseId', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      if (!object(req.body) || typeof req.body.action !== 'string' ||
          Object.keys(req.body).some(key => !['action', 'canonicalEntityId'].includes(key))) {
        return res.status(400).json({ error: 'Provide a supported reconciliation action', code: 'INVALID_RECONCILIATION_DECISION' });
      }
      const { data: connection, error: connectionError } = await serviceDb.from('integration_connections')
        .select('id').eq('id', req.params.connectionId).eq('organization_id', t.organizationId).maybeSingle();
      if (connectionError) return res.status(500).json({ error: 'Connection lookup failed' });
      if (!connection) return res.status(404).json({ error: 'Connection not found' });
      const { data: caseRecord, error: caseError } = await serviceDb.from('integration_reconciliation_cases')
        .select('id,source_record_id,canonical_entity_type,canonical_entity_id,conflict_key,conflict_kind,source_value,status')
        .eq('id', req.params.caseId).eq('organization_id', t.organizationId).maybeSingle();
      if (caseError) return res.status(500).json({ error: 'Reconciliation case lookup failed' });
      if (!caseRecord) return res.status(404).json({ error: 'Reconciliation case not found' });
      if (!['OPEN', 'IN_REVIEW'].includes(caseRecord.status)) return res.status(409).json({ error: 'Reconciliation case is already closed' });
      const { data: sourceRecord, error: sourceError } = await serviceDb.from('integration_source_records')
        .select('id,entity_type').eq('id', caseRecord.source_record_id)
        .eq('organization_id', t.organizationId).eq('connection_id', connection.id).maybeSingle();
      if (sourceError) return res.status(500).json({ error: 'Source record lookup failed' });
      if (!sourceRecord) return res.status(404).json({ error: 'Source record is not part of this connection' });

      const action = req.body.action;
      if (action === 'LINK') {
        const entityType = sourceRecord.entity_type as 'CUSTOMER' | 'ASSET' | 'SITE';
        const tableByEntity: Record<string, string> = { CUSTOMER: 'customers', ASSET: 'assets', SITE: 'sites' };
        const table = tableByEntity[entityType];
        if (!['IDENTITY_AMBIGUITY', 'MAPPING_REQUIRED'].includes(caseRecord.conflict_kind) ||
            !table || typeof req.body.canonicalEntityId !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.body.canonicalEntityId)) {
          return res.status(400).json({ error: 'A valid canonical record for this entity type is required', code: 'INVALID_CANONICAL_IDENTITY' });
        }
        const { data: canonical, error: canonicalError } = await serviceDb.from(table as any)
          .select('id').eq('id', req.body.canonicalEntityId).eq('organization_id', t.organizationId).maybeSingle();
        if (canonicalError) return res.status(500).json({ error: 'Canonical entity lookup failed' });
        if (!canonical) return res.status(404).json({ error: 'Canonical entity does not belong to this organization' });
        const { error: supersedeError } = await serviceDb.from('integration_identity_links')
          .update({ status: 'SUPERSEDED', updated_at: new Date().toISOString() })
          .eq('organization_id', t.organizationId).eq('source_record_id', sourceRecord.id)
          .in('status', ['PROPOSED', 'REVIEW']);
        if (supersedeError) return res.status(500).json({ error: 'Could not supersede previous identity proposals' });
        const { error: linkError } = await serviceDb.from('integration_identity_links').upsert({
          organization_id: t.organizationId, source_record_id: sourceRecord.id,
          canonical_entity_type: entityType, canonical_entity_id: canonical.id,
          match_method: 'MANUAL', confidence: 1, status: 'CONFIRMED',
          evidence: { decision: 'MANUAL_LINK', reconciliationCaseId: caseRecord.id },
          decided_by_actor_id: t.actorId, decided_at: new Date().toISOString(),
        }, { onConflict: 'organization_id,source_record_id,canonical_entity_type,canonical_entity_id' });
        if (linkError) return res.status(500).json({ error: 'Could not persist manual identity link' });
        const { error: resolveError } = await serviceDb.from('integration_reconciliation_cases').update({
          status: 'RESOLVED', resolution: { action: 'LINK', canonicalEntityType: entityType, canonicalEntityId: canonical.id },
          resolved_by_actor_id: t.actorId, resolved_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        }).eq('id', caseRecord.id).eq('organization_id', t.organizationId);
        if (resolveError) return res.status(500).json({ error: 'Identity link saved but case finalization failed' });
        return res.json({ resolved: true, action: 'LINK', canonicalEntityId: canonical.id, canonicalEntityType: entityType });
      }

      if (action === 'APPLY_SOURCE') {
        const fieldConfig: Record<string, { entityType: string; table: string; field: string; valueKey: string; kind: 'EMAIL' | 'PHONE' | 'SERIAL' | 'TEXT' }> = {
          'customer.email': { entityType: 'CUSTOMER', table: 'customers', field: 'email', valueKey: 'email', kind: 'EMAIL' },
          'customer.phone': { entityType: 'CUSTOMER', table: 'customers', field: 'phone', valueKey: 'phone', kind: 'PHONE' },
          'asset.serial_number': { entityType: 'ASSET', table: 'assets', field: 'serial_number', valueKey: 'serial_number', kind: 'SERIAL' },
          'site.name': { entityType: 'SITE', table: 'sites', field: 'name', valueKey: 'name', kind: 'TEXT' },
          'site.address': { entityType: 'SITE', table: 'sites', field: 'address', valueKey: 'address', kind: 'TEXT' },
        };
        const config = fieldConfig[caseRecord.conflict_key];
        if (caseRecord.conflict_kind !== 'FIELD_VALUE_MISMATCH' || !caseRecord.canonical_entity_id ||
            !config || config.entityType !== caseRecord.canonical_entity_type) {
          return res.status(400).json({ error: 'This conflict cannot apply source values automatically', code: 'UNSUPPORTED_SOURCE_RESOLUTION' });
        }
        const { data: confirmedLink, error: confirmedLinkError } = await serviceDb.from('integration_identity_links')
          .select('id').eq('organization_id', t.organizationId).eq('source_record_id', caseRecord.source_record_id)
          .eq('canonical_entity_type', config.entityType).eq('canonical_entity_id', caseRecord.canonical_entity_id)
          .eq('status', 'CONFIRMED').maybeSingle();
        if (confirmedLinkError) return res.status(500).json({ error: 'Confirmed identity lookup failed' });
        if (!confirmedLink) return res.status(409).json({ error: 'Confirm the identity link before applying source values', code: 'IDENTITY_CONFIRMATION_REQUIRED' });
        const sourceValue = object(caseRecord.source_value) ? caseRecord.source_value[config.valueKey] : undefined;
        const value = typeof sourceValue === 'string' ? sourceValue.trim() : '';
        const valid = config.kind === 'EMAIL' ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
          : config.kind === 'PHONE' ? /^\+[1-9]\d{7,14}$/.test(value)
          : config.kind === 'SERIAL' ? value.length >= 3 && value.length <= 120
          : value.length >= 2 && value.length <= 300;
        if (!valid) return res.status(422).json({ error: 'Source value is missing or invalid', code: 'SOURCE_VALUE_INVALID' });
        const { error: updateError } = await serviceDb.from(config.table as any)
          .update({ [config.field]: value, updated_at: new Date().toISOString() })
          .eq('id', caseRecord.canonical_entity_id).eq('organization_id', t.organizationId);
        if (updateError) return res.status(500).json({ error: 'Could not apply the approved source value' });
      } else if (action === 'KEEP_CANONICAL' && caseRecord.conflict_kind !== 'FIELD_VALUE_MISMATCH') {
        return res.status(400).json({ error: 'KEEP_CANONICAL is only valid for field conflicts', code: 'UNSUPPORTED_RECONCILIATION_ACTION' });
      } else if (action !== 'KEEP_CANONICAL' && action !== 'DISMISS') {
        return res.status(400).json({ error: 'Unsupported reconciliation action', code: 'INVALID_RECONCILIATION_DECISION' });
      }
      const nextStatus = action === 'DISMISS' ? 'DISMISSED' : 'RESOLVED';
      const { error: resolveError } = await serviceDb.from('integration_reconciliation_cases').update({
        status: nextStatus, resolution: { action },
        resolved_by_actor_id: t.actorId, resolved_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq('id', caseRecord.id).eq('organization_id', t.organizationId);
      if (resolveError) return res.status(500).json({ error: 'Could not finalize reconciliation decision' });
      return res.json({ resolved: true, action, status: nextStatus });
    } catch (error) { return tenantError(error, res, 'Could not resolve reconciliation case'); }
  });


  router.put('/:connectionId/identity-links/:linkId', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res)) return;
      if (!object(req.body) || Object.keys(req.body).length !== 1 ||
          !['CONFIRMED', 'REJECTED'].includes(req.body.status as string)) {
        return res.status(400).json({ error: 'Identity decision must be CONFIRMED or REJECTED', code: 'INVALID_IDENTITY_DECISION' });
      }
      const { data: connection, error: connectionError } = await serviceDb.from('integration_connections')
        .select('id').eq('id', req.params.connectionId).eq('organization_id', t.organizationId).maybeSingle();
      if (connectionError) return res.status(500).json({ error: 'Connection lookup failed' });
      if (!connection) return res.status(404).json({ error: 'Connection not found' });
      const { data: link, error: linkError } = await serviceDb.from('integration_identity_links')
        .select('id,source_record_id,canonical_entity_type,canonical_entity_id,status')
        .eq('id', req.params.linkId).eq('organization_id', t.organizationId).maybeSingle();
      if (linkError) return res.status(500).json({ error: 'Identity proposal lookup failed' });
      if (!link) return res.status(404).json({ error: 'Identity proposal not found' });
      if (!['PROPOSED', 'REVIEW'].includes(link.status)) return res.status(409).json({ error: 'Identity proposal is already decided' });
      const { data: sourceRecord, error: sourceError } = await serviceDb.from('integration_source_records')
        .select('id').eq('id', link.source_record_id).eq('organization_id', t.organizationId)
        .eq('connection_id', connection.id).maybeSingle();
      if (sourceError) return res.status(500).json({ error: 'Source record lookup failed' });
      if (!sourceRecord) return res.status(404).json({ error: 'Identity proposal is not part of this connection' });
      if (req.body.status === 'CONFIRMED') {
        const tableByEntity: Record<string, string> = { CUSTOMER: 'customers', ASSET: 'assets', SITE: 'sites' };
        const table = tableByEntity[link.canonical_entity_type];
        if (!table) return res.status(409).json({ error: 'This entity type is not supported by the identity reviewer' });
        const { data: canonical, error: canonicalError } = await serviceDb.from(table as any)
          .select('id').eq('id', link.canonical_entity_id).eq('organization_id', t.organizationId).maybeSingle();
        if (canonicalError) return res.status(500).json({ error: 'Canonical entity lookup failed' });
        if (!canonical) return res.status(404).json({ error: 'Canonical entity not found in this organization' });
      }
      const { data: updated, error: updateError } = await serviceDb.from('integration_identity_links')
        .update({ status: req.body.status, decided_by_actor_id: t.actorId, decided_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', link.id).eq('organization_id', t.organizationId)
        .select('id,source_record_id,canonical_entity_type,canonical_entity_id,match_method,confidence,status,decided_by_actor_id,decided_at')
        .maybeSingle();
      if (updateError) return res.status(500).json({ error: 'Could not save identity decision' });
      return res.json({ identityLink: updated, organizationId: t.organizationId });
    } catch (error) { return tenantError(error, res, 'Could not decide identity proposal'); }
  });

  return router;
}
