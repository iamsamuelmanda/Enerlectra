import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { encryptConnectorCredentials } from '../services/integrationCredentialVault.js';
import { signalWork } from '../services/workSignal.js';
import { EQUIPMENT_ADAPTERS, equipmentConnectionsEnabled } from '../services/equipment/index.js';
import { EquipmentConnectionError, type EquipmentAdapter, type EquipmentReader } from '../services/equipment/contract.js';
import { equipmentReader, requestQueue } from '../services/equipment/http.js';
import type { EquipmentAdapters } from '../services/equipment/checker.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
/** A check saves devices just before it finishes; a device not seen by then was not in the account's latest list. */
const SEEN_IN_LAST_LIST_MS = 15 * 60_000;
export const EQUIPMENT_SIGN_IN_WAKE = 'equipment-sign-in';

const signInProblems = (maker: string): Record<string, { status: number; error: string }> => ({
  EQUIPMENT_DETAILS_INVALID: { status: 400, error: 'Check the details and enter them exactly as ' + maker + ' shows them.' },
  EQUIPMENT_SIGN_IN_REFUSED: { status: 400, error: maker + ' did not accept these details. Copy them again and try once more.' },
  EQUIPMENT_ACCESS_DENIED: { status: 400, error: maker + ' accepted the sign-in but does not let it see any systems. Give it permission to view your systems, then try again.' },
  EQUIPMENT_COMPANY_NEEDED: { status: 400, error: 'Enter your company name exactly as it appears in your ' + maker + ' account.' },
  EQUIPMENT_RATE_LIMITED: { status: 503, error: maker + ' is asking us to slow down. Try again in a few minutes.' },
});

const problemText = (code: string | null, maker: string) => !code ? null
  : code === 'EQUIPMENT_SIGN_IN_REFUSED' ? maker + ' ended the sign-in. Faults are not coming in until you sign in again.'
  : code === 'EQUIPMENT_ACCESS_DENIED' ? maker + ' no longer lets this sign-in see your systems.'
  : 'The last check of ' + maker + ' did not finish. Enerlectra keeps trying by itself.';

export function createEquipmentConnectionsRouter(authDb: SupabaseClient, db: SupabaseClient, options: {
  adapters?: EquipmentAdapters; reader?: (adapter: EquipmentAdapter) => EquipmentReader;
} = {}): Router {
  const router = Router();
  const adapters = options.adapters ?? EQUIPMENT_ADAPTERS;
  const readerFor = options.reader ?? ((adapter: EquipmentAdapter) => equipmentReader(adapter, { queue: requestQueue(adapter) }));
  const resolver = createTenantContextResolver(authDb);
  const tenant = (req: Request) => resolver.resolve({
    accessToken: req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7).trim() : '',
    organizationId: req.header('x-organization-id') || undefined,
    correlationId: req.header('x-correlation-id') || crypto.randomUUID(), requestId: req.header('x-request-id') || crypto.randomUUID(), source: 'api',
  });
  const run = (permission: string, work: (t: Awaited<ReturnType<typeof tenant>>, req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const t = await tenant(req);
      if (!equipmentConnectionsEnabled(t.organizationId)) return res.status(404).json({ error: 'Not available', code: 'EQUIPMENT_CONNECTIONS_OFF' });
      if (!t.permissions.includes(permission)) return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission });
      return await work(t, req, res);
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'That did not work. Try again.', code: 'EQUIPMENT_CONNECTION_FAILED' });
    }
  };

  // One maker's sign-in form, this business's account with it, and the devices it can see.
  router.get('/:providerKey', run('organization.manage', async (t, req, res) => {
    const adapter = Object.hasOwn(adapters, req.params.providerKey) ? adapters[req.params.providerKey] : null;
    if (!adapter) return res.status(404).json({ error: 'Not available', code: 'EQUIPMENT_MAKER_UNKNOWN' });
    const { data: connection, error } = await db.from('integration_connections')
      .select('id,configuration,sync_status,last_sync_at,last_error_code').eq('organization_id', t.organizationId).eq('provider_key', adapter.providerKey)
      .eq('status', 'ACTIVE').order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    const base = { organizationId: t.organizationId, providerKey: adapter.providerKey, maker: adapter.manufacturer, fields: adapter.credentialFields };
    if (!connection) return res.json({ ...base, connection: null, devices: [], deviceCount: 0 });
    const { data: checks, error: checksError } = await db.from('equipment_connection_checks').select('devices_checked_at')
      .eq('organization_id', t.organizationId).eq('connection_id', connection.id).maybeSingle();
    if (checksError) throw checksError;
    // Systems the maker no longer lists for this account are not shown. Their equipment records and faults stay.
    const seenSince = new Date(checks?.devices_checked_at ? Date.parse(checks.devices_checked_at) - SEEN_IN_LAST_LIST_MS : 0).toISOString();
    const { data: devices, error: deviceError, count } = await db.from('equipment_connection_devices')
      .select('id,site_name,manufacturer,model,serial_number,device_kind,online,last_reported_at,asset_id,asset:assets(id,asset_type,manufacturer,model,serial_number)', { count: 'exact' })
      .eq('organization_id', t.organizationId).eq('connection_id', connection.id).gte('last_seen_at', seenSince)
      .order('asset_id', { ascending: true, nullsFirst: true }).order('site_name').order('id').limit(200);
    if (deviceError) throw deviceError;
    const configuration = object(connection.configuration) ? connection.configuration : {};
    return res.json({ ...base,
      connection: { id: connection.id, account: configuration.account_label ?? adapter.manufacturer, lastCheckedAt: connection.last_sync_at,
        signInEndsAt: configuration.sign_in_ends_at ?? null, needsSignIn: connection.last_error_code === 'EQUIPMENT_SIGN_IN_REFUSED',
        problem: problemText(connection.last_error_code, adapter.manufacturer) },
      deviceCount: count ?? 0,
      devices: (devices ?? []).map((d: any) => ({ id: d.id, siteName: d.site_name, manufacturer: d.manufacturer, model: d.model, serialNumber: d.serial_number, kind: d.device_kind,
        online: d.online, lastReportedAt: d.last_reported_at, equipment: d.asset ? { id: d.asset.id, assetType: d.asset.asset_type, manufacturer: d.asset.manufacturer, model: d.asset.model, serialNumber: d.asset.serial_number } : null })),
    });
  }));

  // Sign in to the maker's system. The details are checked with the maker first; only what must be kept is stored, encrypted.
  router.post('/:providerKey/sign-in', run('organization.manage', async (t, req, res) => {
    const adapter = Object.hasOwn(adapters, req.params.providerKey) ? adapters[req.params.providerKey] : null;
    if (!adapter) return res.status(404).json({ error: 'Not available', code: 'EQUIPMENT_MAKER_UNKNOWN' });
    const body = req.body;
    const known = new Set(adapter.credentialFields.map(field => field.key));
    if (!object(body) || Object.entries(body).some(([key, value]) => !known.has(key) || typeof value !== 'string' || value.length > 2000)
      || adapter.credentialFields.some(field => !field.optional && !(typeof body[field.key] === 'string' && (body[field.key] as string).trim()))) {
      return res.status(400).json({ error: 'Fill in every box.', code: 'EQUIPMENT_DETAILS_INVALID' });
    }
    let account;
    try { account = await adapter.authorize(body as Record<string, string>, readerFor(adapter)); }
    catch (error) {
      const code = error instanceof EquipmentConnectionError ? error.code : 'EQUIPMENT_UNAVAILABLE';
      const problem = signInProblems(adapter.manufacturer)[code] ?? { status: 502, error: 'Could not reach ' + adapter.manufacturer + '. Try again in a few minutes.' };
      return res.status(problem.status).json({ error: problem.error, code });
    }
    const { data: rows, error: lookupError } = await db.from('integration_connections').select('id,status,configuration')
      .eq('organization_id', t.organizationId).eq('provider_key', adapter.providerKey).order('created_at', { ascending: false }).limit(20);
    if (lookupError) throw lookupError;
    const same = (rows ?? []).find((row: any) => row.configuration?.account_id === account.accountId);
    const other = (rows ?? []).find((row: any) => row.status === 'ACTIVE' && row.id !== same?.id);
    if (other) return res.status(409).json({ error: 'Another ' + adapter.manufacturer + ' account is connected. Disconnect it first.', code: 'EQUIPMENT_ACCOUNT_DIFFERENT' });
    const now = new Date().toISOString();
    const fields = { status: 'ACTIVE', auth_method: 'API_KEY', credential_ciphertext: encryptConnectorCredentials(account.credentials), sync_status: 'CONNECTED', last_error_code: null, updated_at: now,
      display_name: adapter.manufacturer, access_scopes: { read: true, proposed_write: false, execute: false },
      configuration: { connection_method: 'equipment_sign_in', account_id: account.accountId, account_label: account.label.slice(0, 120), sign_in_ends_at: account.signInEndsAt, authorized_at: now } };
    // The same account signing in again keeps its devices and the matches people already made.
    const saved = same
      ? await db.from('integration_connections').update(fields).eq('organization_id', t.organizationId).eq('id', same.id).select('id').maybeSingle()
      : await db.from('integration_connections').insert({ organization_id: t.organizationId, connector_key: adapter.providerKey.toLowerCase().replaceAll('_', '-') + '-' + crypto.randomBytes(4).toString('hex'),
          provider_key: adapter.providerKey, data_categories: ['equipment'], field_mappings: {}, ...fields }).select('id').maybeSingle();
    if (saved.error || !saved.data) throw saved.error ?? new Error('EQUIPMENT_CONNECTION_NOT_SAVED');
    const { error: dueError } = await db.from('equipment_connection_checks').upsert({ connection_id: saved.data.id, organization_id: t.organizationId,
      next_check_at: now, devices_checked_at: null, failure_count: 0 }, { onConflict: 'connection_id' });
    if (dueError) throw dueError;
    signalWork(EQUIPMENT_SIGN_IN_WAKE);
    return res.json({ connected: true, connectionId: saved.data.id, account: account.label, organizationId: t.organizationId });
  }));

  // Say which equipment record a device is, or take the match away.
  router.put('/devices/:deviceId/equipment', run('asset.write', async (t, req, res) => {
    const body = req.body, assetId = object(body) ? body.assetId : undefined;
    if (!UUID.test(req.params.deviceId) || !object(body) || Object.keys(body).length !== 1 || !(assetId === null || (typeof assetId === 'string' && UUID.test(assetId)))) {
      return res.status(400).json({ error: 'Choose the equipment this device is.', code: 'EQUIPMENT_LINK_INVALID' });
    }
    const { data, error } = await db.rpc('link_equipment_device', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_device_id: req.params.deviceId, p_asset_id: assetId });
    if (error) {
      const known: Record<string, [number, string]> = {
        EQUIPMENT_DEVICE_NOT_FOUND: [404, 'That device is no longer in the list. Refresh and try again.'],
        EQUIPMENT_EVENT_ASSET_NOT_FOUND: [404, 'That equipment was not found.'],
        EQUIPMENT_LINK_MAKER_MISMATCH: [409, 'That equipment is from a different maker.'],
        EQUIPMENT_LINK_SERIAL_MISMATCH: [409, 'The serial numbers are different, so this is a different unit.'],
      };
      const code = Object.keys(known).find(key => error.message?.includes(key));
      if (code) return res.status(known[code][0]).json({ error: known[code][1], code });
      throw error;
    }
    return res.json({ ...(data as object), organizationId: t.organizationId });
  }));
  return router;
}
