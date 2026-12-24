import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { encryptConnectorCredentials, decryptConnectorCredentials } from '../services/integrationCredentialVault.js';
import {
  initiatePawapayDeposit, isPawapayDepositId, isPawapayEnvironment, pawapayDepositIdFor,
  verifyPawapayAccount, type ZambiaOperator,
} from '../services/pawapayMobileMoneyAdapter.js';
import {
  PAWAPAY_COLLECTION_COLUMNS, PAWAPAY_PROVIDER_KEY, pawapayEnvironmentAllowed, pawapayEnvironmentOf,
  reconcilePawapayCollection, type PawapayConnectionRow,
} from '../services/pawapayCollections.js';

import type { FetchLike } from '../services/pawapayMobileMoneyAdapter.js';
type Tenant = { organizationId: string; permissions: readonly string[]; actorId?: string };
export type PawapayRouterOptions = {
  /** Test seam: resolve the tenant without Supabase auth. */
  resolveTenant?: (req: Request) => Promise<Tenant>;
  /** Test seam: replace the HTTP client used to reach pawaPay. */
  fetchImpl?: FetchLike;
  env?: NodeJS.ProcessEnv;
};

const KEY = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONNECTION_COLUMNS = 'id,organization_id,connector_key,provider_key,status,credential_ciphertext,access_scopes,configuration';
const PUBLIC_COLUMNS = 'id,organization_id,connector_key,provider_key,status,configuration,display_name,access_scopes,sync_status,last_error_code,created_at,updated_at';

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function errorCode(error: unknown, fallback: string): string {
  return error instanceof Error && /^[A-Z0-9_]{3,80}$/.test(error.message) ? error.message : fallback;
}

export function pawapayCallbackPath(connectionId: string): string {
  return `/api/integrations/mobile-money/pawapay/${connectionId}`;
}

/**
 * pawaPay connections. Each operator brings its own pawaPay merchant account:
 * customers pay into that account and pawaPay settles to the operator.
 * Enerlectra stores only the operator's API token and never holds funds.
 */
export function createPawapayConnectionsRouter(authDb: SupabaseClient, serviceDb: SupabaseClient, options: PawapayRouterOptions = {}): Router {
  const router = Router();
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl;
  const resolver = options.resolveTenant ? null : createTenantContextResolver(authDb);
  async function tenant(req: Request): Promise<Tenant> {
    if (options.resolveTenant) return options.resolveTenant(req);
    return resolver!.resolve({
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
  function connectionsEnabled(res: Response): boolean {
    if (env.PAWAPAY_STOP !== 'true') return true;
    res.status(404).json({ error: 'pawaPay is paused for everyone right now', code: 'PAWAPAY_CONNECTIONS_NOT_ENABLED' });
    return false;
  }
  async function loadConnection(req: Request, res: Response, organizationId: string): Promise<PawapayConnectionRow | null> {
    if (!UUID.test(req.params.connectionId)) { res.status(404).json({ error: 'Connection not found' }); return null; }
    const { data, error } = await serviceDb.from('integration_connections').select(CONNECTION_COLUMNS)
      .eq('id', req.params.connectionId).eq('organization_id', organizationId).maybeSingle();
    if (error) { res.status(500).json({ error: 'Connection lookup failed' }); return null; }
    if (!data) { res.status(404).json({ error: 'Connection not found' }); return null; }
    if (data.provider_key !== PAWAPAY_PROVIDER_KEY || data.status !== 'ACTIVE') {
      res.status(409).json({ error: 'Active pawaPay connection required', code: 'PAWAPAY_CONNECTION_REQUIRED' }); return null;
    }
    return data as PawapayConnectionRow;
  }
  function tokenOf(connection: PawapayConnectionRow, res: Response): string | null {
    if (!connection.credential_ciphertext) {
      res.status(409).json({ error: 'Save the pawaPay API token first', code: 'PAWAPAY_CREDENTIALS_MISSING' }); return null;
    }
    const credentials = decryptConnectorCredentials(connection.credential_ciphertext);
    if (typeof credentials.api_token !== 'string') {
      res.status(409).json({ error: 'pawaPay API token is unavailable', code: 'PAWAPAY_CREDENTIALS_MISSING' }); return null;
    }
    return credentials.api_token;
  }
  function usableEnvironment(connection: PawapayConnectionRow, res: Response) {
    const environment = pawapayEnvironmentOf(connection);
    if (!environment) { res.status(409).json({ error: 'Save the pawaPay API token first', code: 'PAWAPAY_CREDENTIALS_MISSING' }); return null; }
    if (!pawapayEnvironmentAllowed(environment, env)) {
      res.status(409).json({ error: 'Live pawaPay payments are paused for everyone right now', code: 'PAWAPAY_PRODUCTION_NOT_ENABLED' }); return null;
    }
    return environment;
  }

  router.post('/pawapay', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res) || !connectionsEnabled(res)) return;
      const body = req.body ?? {};
      if (!object(body) || Object.keys(body).some(key => !['connectorKey', 'displayName', 'allowCollections'].includes(key))) {
        return res.status(400).json({ error: 'Unknown connection fields are not accepted', code: 'INVALID_INTEGRATION_CONNECTION' });
      }
      const connectorKey = typeof body.connectorKey === 'string' ? body.connectorKey.trim().toLowerCase() : '';
      const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
      if (!KEY.test(connectorKey) || !displayName || displayName.length > 120 || (body.allowCollections !== undefined && typeof body.allowCollections !== 'boolean')) {
        return res.status(400).json({ error: 'A valid connector key and display name are required', code: 'INVALID_INTEGRATION_CONNECTION' });
      }
      const { data, error } = await serviceDb.from('integration_connections').insert({
        organization_id: t.organizationId,
        connector_key: connectorKey,
        provider_key: PAWAPAY_PROVIDER_KEY,
        auth_method: 'API_KEY',
        status: 'ACTIVE',
        configuration: { connection_method: 'OPERATOR_OWNED_PAWAPAY_ACCOUNT', environment: 'sandbox', account_verified: false },
        display_name: displayName,
        data_categories: ['payments'],
        field_mappings: {},
        // Payment status is always readable so an interrupted request can be recovered.
        // Requesting payments is a separate, explicit grant.
        access_scopes: { read: true, proposed_write: body.allowCollections === true, execute: false },
        sync_status: 'PENDING',
      }).select(PUBLIC_COLUMNS).single();
      if (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'A connection with this key already exists in this organisation', code: 'INTEGRATION_CONNECTION_EXISTS' });
        return res.status(500).json({ error: 'Failed to create connection', code: 'INTEGRATION_CONNECTION_CREATE_FAILED' });
      }
      return res.status(201).json({ connection: data, callbackPath: pawapayCallbackPath(data.id) });
    } catch (error) { return tenantError(error, res, 'Failed to create connection'); }
  });

  router.put('/:connectionId/pawapay/credentials', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res) || !connectionsEnabled(res)) return;
      const body = req.body;
      if (!object(body) || Object.keys(body).some(key => !['apiToken', 'environment'].includes(key)) ||
          typeof body.apiToken !== 'string' || body.apiToken.trim().length < 20 || body.apiToken.length > 10000 ||
          !isPawapayEnvironment(body.environment)) {
        return res.status(400).json({ error: 'Provide the pawaPay API token and whether it is a sandbox or production token', code: 'INVALID_PAWAPAY_CREDENTIALS' });
      }
      if (!pawapayEnvironmentAllowed(body.environment, env)) {
        return res.status(409).json({ error: 'Live pawaPay payments are paused for everyone right now', code: 'PAWAPAY_PRODUCTION_NOT_ENABLED' });
      }
      const connection = await loadConnection(req, res, t.organizationId);
      if (!connection) return;
      const { data, error } = await serviceDb.from('integration_connections').update({
        credential_ciphertext: encryptConnectorCredentials({ api_token: body.apiToken.trim() }),
        configuration: { ...(connection.configuration ?? {}), environment: body.environment, account_verified: false, enabled_operators: [] },
        sync_status: 'PENDING', last_error_code: null, updated_at: new Date().toISOString(),
      }).eq('id', connection.id).eq('organization_id', t.organizationId).select('id,provider_key,status,sync_status,updated_at').maybeSingle();
      if (error) return res.status(500).json({ error: 'Could not securely save connector credentials', code: 'INTEGRATION_CREDENTIAL_SAVE_FAILED' });
      if (!data) return res.status(404).json({ error: 'Connection not found' });
      return res.json({ connection: data, credentialsStored: true, callbackPath: pawapayCallbackPath(connection.id) });
    } catch (error) {
      if (error instanceof TenantContextError) return tenantError(error, res, '');
      return res.status(503).json({ error: 'Secure credential storage is unavailable', code: errorCode(error, 'INTEGRATION_CREDENTIAL_SAVE_FAILED') });
    }
  });

  router.post('/:connectionId/pawapay/verify', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res) || !connectionsEnabled(res)) return;
      const connection = await loadConnection(req, res, t.organizationId);
      if (!connection) return;
      const token = tokenOf(connection, res);
      if (!token) return;
      const environment = usableEnvironment(connection, res);
      if (!environment) return;
      let operators: ZambiaOperator[];
      try {
        ({ operators } = await verifyPawapayAccount({ token, environment, fetchImpl }));
      } catch (error) {
        const code = errorCode(error, 'PAWAPAY_PROVIDER_REQUEST_FAILED');
        await serviceDb.from('integration_connections').update({ sync_status: 'ERROR', last_error_code: code, updated_at: new Date().toISOString() })
          .eq('id', connection.id).eq('organization_id', t.organizationId).eq('credential_ciphertext', connection.credential_ciphertext);
        return res.status(code === 'PAWAPAY_CREDENTIALS_INVALID' ? 409 : 502).json({ error: 'pawaPay did not confirm this account', code });
      }
      // Only mark verified if the token we checked is still the stored one.
      const { data, error } = await serviceDb.from('integration_connections').update({
        configuration: { ...(connection.configuration ?? {}), account_verified: true, enabled_operators: operators, verified_at: new Date().toISOString() },
        sync_status: 'HEALTHY', last_error_code: null, updated_at: new Date().toISOString(),
      }).eq('id', connection.id).eq('organization_id', t.organizationId).eq('credential_ciphertext', connection.credential_ciphertext)
        .select('id,sync_status,configuration').maybeSingle();
      if (error) return res.status(500).json({ error: 'Could not record the verification' });
      if (!data) return res.status(409).json({ error: 'The token changed while it was being checked. Verify again.', code: 'PAWAPAY_CREDENTIALS_CHANGED' });
      return res.json({ verified: true, environment, operators, callbackPath: pawapayCallbackPath(connection.id) });
    } catch (error) { return tenantError(error, res, 'Could not verify the pawaPay account'); }
  });

  router.post('/:connectionId/pawapay/collections', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res) || !connectionsEnabled(res)) return;
      if (env.PAWAPAY_COLLECTION_STOP === 'true') {
        return res.status(409).json({ error: 'Requesting payments is paused for everyone right now. Existing requests can still be checked.', code: 'PAWAPAY_COLLECTION_INITIATION_UNAVAILABLE' });
      }
      const body = req.body ?? {};
      if (!object(body) || Object.keys(body).some(key => !['requestKey', 'amountZmw', 'phone', 'operator'].includes(key)) ||
          typeof body.requestKey !== 'string' || !UUID_V4.test(body.requestKey) ||
          typeof body.amountZmw !== 'number' || !Number.isFinite(body.amountZmw) ||
          body.amountZmw <= 0 || body.amountZmw > 1000000 || Number(body.amountZmw.toFixed(2)) !== body.amountZmw ||
          typeof body.phone !== 'string' || !['mtn', 'airtel', 'zamtel'].includes(String(body.operator))) {
        return res.status(400).json({ error: 'Provide a stable request key, amount to two decimal places, Zambian phone and operator', code: 'INVALID_MOBILE_MONEY_REQUEST' });
      }
      const phone = body.phone.replace(/[\s-]/g, '').replace(/^\+/, '');
      if (!/^260[0-9]{9}$/.test(phone)) return res.status(400).json({ error: 'A Zambian mobile phone is required', code: 'INVALID_ZAMBIAN_MOBILE_NUMBER' });
      const operator = body.operator as ZambiaOperator;
      const connection = await loadConnection(req, res, t.organizationId);
      if (!connection) return;
      if (connection.configuration?.account_verified !== true) {
        return res.status(409).json({ error: 'Verify this pawaPay account before requesting payments', code: 'PAWAPAY_ACCOUNT_NOT_VERIFIED' });
      }
      if (connection.access_scopes?.proposed_write !== true) return res.status(403).json({ error: 'Requesting payments is not enabled for this connection', code: 'CONNECTOR_PROPOSED_WRITE_SCOPE_NOT_GRANTED' });
      if (connection.access_scopes?.read !== true) return res.status(403).json({ error: 'Enable payment status access before starting collections so an interrupted request can be recovered', code: 'CONNECTOR_COLLECTION_STATUS_SCOPE_REQUIRED' });
      const enabled = Array.isArray(connection.configuration?.enabled_operators) ? connection.configuration.enabled_operators : [];
      if (!enabled.includes(operator)) return res.status(409).json({ error: 'This network is not enabled on the pawaPay account', code: 'PAWAPAY_OPERATOR_NOT_ENABLED' });
      const environment = usableEnvironment(connection, res);
      if (!environment) return;
      const token = tokenOf(connection, res);
      if (!token) return;

      // The same request key always maps to the same pawaPay depositId.
      // Only the request that creates the reservation may send to pawaPay.
      const depositId = pawapayDepositIdFor(t.organizationId, connection.id, body.requestKey);
      const { data: reserved, error: reserveError } = await serviceDb.from('integration_mobile_money_collections').upsert({
        organization_id: t.organizationId, connection_id: connection.id, reference: depositId,
        amount: body.amountZmw, currency: 'ZMW', phone, operator, status: 'pending',
      }, { onConflict: 'organization_id,connection_id,reference', ignoreDuplicates: true }).select('id').maybeSingle();
      if (reserveError) return res.status(503).json({ error: 'Could not confirm the payment reservation; retry with the same request key', code: 'MOBILE_MONEY_REFERENCE_RESERVATION_UNCONFIRMED', reference: depositId });
      const response = (status: string, failureReason: string | null, confirmationRequired: boolean) => ({
        reference: depositId, status, failureReason, currency: 'ZMW', amount: body.amountZmw, operator, environment,
        customerActionRequired: status === 'pending', confirmationRequired,
      });
      if (!reserved) {
        const { data: previous, error: readError } = await serviceDb.from('integration_mobile_money_collections')
          .select('amount,phone,operator,status,failure_reason').eq('organization_id', t.organizationId)
          .eq('connection_id', connection.id).eq('reference', depositId).maybeSingle();
        if (readError || !previous) return res.status(503).json({ error: 'Could not confirm the original payment request', code: 'MOBILE_MONEY_RESERVATION_READ_FAILED', reference: depositId });
        if (Number(previous.amount) !== body.amountZmw || previous.phone !== phone || previous.operator !== operator) {
          return res.status(409).json({ error: 'This request key already belongs to a different collection', code: 'MOBILE_MONEY_REQUEST_KEY_CONFLICT' });
        }
        return res.status(previous.status === 'pending' ? 202 : 200).json(response(previous.status, previous.failure_reason ?? null, previous.status === 'pending'));
      }
      try {
        const initiated = await initiatePawapayDeposit({ token, environment, depositId, amountZmw: body.amountZmw, phone, operator, fetchImpl });
        const failureReason = initiated.localStatus === 'failed' ? (initiated.failureCode ?? 'PAWAPAY_DEPOSIT_REJECTED') : null;
        const { data: updated, error: updateError } = await serviceDb.from('integration_mobile_money_collections').update({
          status: initiated.localStatus, failure_reason: failureReason, provider_payload: initiated.payload,
          completed_at: initiated.localStatus === 'failed' ? new Date().toISOString() : null, updated_at: new Date().toISOString(),
        }).eq('organization_id', t.organizationId).eq('connection_id', connection.id).eq('reference', depositId).eq('status', 'pending').select('id').maybeSingle();
        if (updateError || !updated) return res.status(202).json(response('pending', null, true));
        const unknown = initiated.initiationStatus === 'UNKNOWN';
        return res.status(initiated.localStatus === 'failed' ? 200 : unknown ? 202 : 201).json(response(initiated.localStatus, failureReason, initiated.localStatus === 'pending'));
      } catch (error) {
        const code = errorCode(error, 'PAWAPAY_PROVIDER_REQUEST_FAILED');
        if (code === 'INVALID_ZAMBIAN_MOBILE_NUMBER' || code === 'INVALID_MOBILE_MONEY_AMOUNT') {
          await serviceDb.from('integration_mobile_money_collections').update({ status: 'failed', failure_reason: code, updated_at: new Date().toISOString() })
            .eq('organization_id', t.organizationId).eq('connection_id', connection.id).eq('reference', depositId).eq('status', 'pending');
          return res.status(400).json({ error: 'The payment details were not accepted', code });
        }
        // pawaPay may have accepted the deposit even though we did not get its
        // answer. Keep the reservation and reconcile it; never resend a new id.
        return res.status(202).json(response('pending', null, true));
      }
    } catch (error) {
      if (error instanceof TenantContextError) return tenantError(error, res, '');
      return res.status(502).json({ error: 'Mobile-money collection could not be initiated', code: errorCode(error, 'MOBILE_MONEY_COLLECTION_FAILED') });
    }
  });

  router.get('/:connectionId/pawapay/collections', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res) || !connectionsEnabled(res)) return;
      const connection = await loadConnection(req, res, t.organizationId);
      if (!connection) return;
      if (connection.access_scopes?.read !== true) return res.status(403).json({ error: 'Payment status access is not enabled', code: 'CONNECTOR_READ_SCOPE_NOT_GRANTED' });
      const { data, error } = await serviceDb.from('integration_mobile_money_collections').select(PAWAPAY_COLLECTION_COLUMNS)
        .eq('organization_id', t.organizationId).eq('connection_id', connection.id).order('initiated_at', { ascending: false }).limit(50);
      if (error) return res.status(500).json({ error: 'Could not load payments' });
      return res.json({ collections: data ?? [], environment: pawapayEnvironmentOf(connection) });
    } catch (error) { return tenantError(error, res, 'Could not load payments'); }
  });

  router.get('/:connectionId/pawapay/collections/:depositId', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!canManage(t.permissions, res) || !connectionsEnabled(res)) return;
      if (!isPawapayDepositId(req.params.depositId)) return res.status(404).json({ error: 'Collection reference not found locally' });
      const connection = await loadConnection(req, res, t.organizationId);
      if (!connection) return;
      if (connection.access_scopes?.read !== true) return res.status(403).json({ error: 'Payment status access is not enabled', code: 'CONNECTOR_READ_SCOPE_NOT_GRANTED' });
      const environment = usableEnvironment(connection, res);
      if (!environment) return;
      const token = tokenOf(connection, res);
      if (!token) return;
      const outcome = await reconcilePawapayCollection(serviceDb, {
        organizationId: t.organizationId, connectionId: connection.id, depositId: req.params.depositId, token, environment, fetchImpl,
      });
      if (!outcome.collection) return res.status(404).json({ error: 'Collection reference not found locally' });
      return res.json({ collection: outcome.collection, providerStatus: outcome.state.providerStatus, foundAtProvider: outcome.state.found, mismatch: outcome.mismatch });
    } catch (error) {
      if (error instanceof TenantContextError) return tenantError(error, res, '');
      return res.status(502).json({ error: 'Could not reconcile mobile-money collection', code: errorCode(error, 'MOBILE_MONEY_STATUS_FAILED') });
    }
  });

  return router;
}
