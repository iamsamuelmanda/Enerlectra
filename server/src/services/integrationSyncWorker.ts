import {googleSheetsEnabled,sheetsSelection} from './googleSheetsRange.js';
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { claimGmailSync, finishGmailSync, gmailDurableScheduleEnabled, type GmailSyncLease } from './gmailDurableSchedule.js';
import { GOOGLE_SIGN_IN_AGAIN_CODES } from './googleSignIn.js';
import { decryptConnectorCredentials, encryptConnectorCredentials } from './integrationCredentialVault.js';
import { processPendingIntegrationIdentityJobs } from './integrationIdentityResolutionWorker.js';
import type { ConnectorAdapter, ConnectorResource, NormalizedConnectorRecord } from './integrationConnectorContract.ts';

export type SyncAdapterRegistry = Readonly<Record<string, ConnectorAdapter>>;
type ConnectionRow = {
  id: string; organization_id: string; provider_key: string; connector_key: string;
  status: string; sync_status: string; configuration: Record<string, unknown>; access_scopes?: {read?:boolean}; credential_ciphertext: string | null;
};
type CursorRow = { cursor_value: string | null; watermark_at: string | null };

function safeCode(error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  return /^[A-Z0-9_]{3,80}$/.test(code) ? code : 'CONNECTOR_SYNC_FAILED';
}
function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function asIso(value?: string | null): string | null {
  return value && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null;
}
function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
async function readPageWithRetry(adapter: ConnectorAdapter, input: {
  credentialRef: string; resource: ConnectorResource; cursor: string | null; pageSize: number; organizationId: string;
}, maxRetries = 3) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await adapter.readPage(input);
    } catch (error) {
      if (attempt >= maxRetries) throw error;
      const message = safeCode(error);
      const retryable = ['RATE_LIMITED', 'PROVIDER_UNAVAILABLE', 'NETWORK_ERROR', 'UPSTREAM_TIMEOUT'].includes(message);
      if (!retryable) throw error;
      const waitMs = Math.min(1000 * (2 ** attempt), 15000);
      await delay(waitMs);
    }
  }
}

async function persistPage(db: SupabaseClient, input: {
  organizationId: string; connectionId: string; runId: string; resource: ConnectorResource;
  records: NormalizedConnectorRecord[]; rawRecords: Record<string, unknown>[];
  adapterKey: string; adapterVersion: string; nextCursor: string | null; watermark: string | null; gmailLease?: GmailSyncLease; credentialCiphertext?: string | null;
}) {
  const payload = input.records.map((record, index) => ({
    externalRecordId: record.externalRecordId,
    entityType: record.entityType,
    sourceUri: record.sourceUri ?? null,
    sourceCreatedAt: asIso(record.sourceCreatedAt),
    sourceUpdatedAt: asIso(record.sourceUpdatedAt),
    payloadHash: record.payloadHash || hash(input.rawRecords[index]),
    raw: input.rawRecords[index],
    normalized: record.normalized,
    fieldProvenance: record.fieldProvenance,
    adapterKey: input.adapterKey,
    adapterVersion: input.adapterVersion,
    transformationVersion: record.transformationVersion,
  }));
  if(input.gmailLease) {
    if(input.resource.key!=='gmail_messages'||!input.credentialCiphertext) throw new Error('GMAIL_SYNC_LEASE_INVALID');
    const {error}=await db.rpc('persist_gmail_sync_page_fenced',{p_organization_id:input.organizationId,p_connection_id:input.connectionId,p_lease_token:input.gmailLease.lease_token,p_sync_run_id:input.runId,p_credential_hash:createHash('sha256').update(input.credentialCiphertext).digest('hex'),p_records:payload,p_next_cursor:input.nextCursor,p_watermark_at:asIso(input.watermark)});
    if(error)throw new Error('GMAIL_SYNC_PAGE_FENCE_FAILED');
    return;
  }
  const { error } = await db.rpc('persist_integration_sync_page', {
    p_organization_id: input.organizationId,
    p_connection_id: input.connectionId,
    p_sync_run_id: input.runId,
    p_resource_key: input.resource.key,
    p_records: payload,
    p_next_cursor: input.nextCursor,
    p_watermark_at: asIso(input.watermark),
  });
  if (error) throw new Error('INTEGRATION_SYNC_PAGE_PERSIST_FAILED');
}

type SyncOptions = { pageSize?: number; maxPagesPerResource?: number; resourceKey?: 'google_sheets' | 'gmail_messages'; automatic?: boolean; gmailLease?: GmailSyncLease };

// Initial and manually triggered Gmail batches use the same cursor. Do not let
// double-clicks or concurrent requests compete over it within this server process.
const activeGmailBatches = new WeakMap<SupabaseClient, Set<string>>();
export async function syncIntegrationConnection(db: SupabaseClient, connectionId: string,
  adapters: SyncAdapterRegistry, options: SyncOptions = {}) {
  if (options.resourceKey !== 'gmail_messages') return syncConnectionOnce(db, connectionId, adapters, options);
  if (options.gmailLease || gmailDurableScheduleEnabled()) {
    let lease=options.gmailLease;
    if(!lease) {
      const {data,error}=await db.from('integration_connections').select('id,organization_id').eq('id',connectionId).maybeSingle();
      if(error||!data)throw new Error('INTEGRATION_CONNECTION_NOT_FOUND');
      lease=(await claimGmailSync(db,{limit:1,connectionId,organizationId:data.organization_id}))[0];
      if(!lease)throw new Error('GMAIL_SYNC_IN_PROGRESS');
    }
    if(lease.connection_id!==connectionId)throw new Error('GMAIL_SYNC_LEASE_INVALID');
    let active=false;let failed=false;
    try {
      const result=await syncConnectionOnce(db,connectionId,adapters,{...options,gmailLease:lease});
      active=Boolean(result.recordsSeen||result.moreAvailable);return result;
    } catch(error){failed=true;throw error;}
    finally {
      try{await finishGmailSync(db,lease,active);}
      catch(error){if(!failed)throw error;console.warn('[integrations] durable Gmail lease finish failed');}
    }
  }
  const active = activeGmailBatches.get(db) ?? new Set<string>();
  activeGmailBatches.set(db, active);
  if (active.has(connectionId)) throw new Error('GMAIL_SYNC_IN_PROGRESS');
  active.add(connectionId);
  try {
    return await syncConnectionOnce(db, connectionId, adapters, options);
  } finally {
    active.delete(connectionId);
  }
}

async function syncConnectionOnce(db: SupabaseClient, connectionId: string,
  adapters: SyncAdapterRegistry, options: SyncOptions) {
  const { data: connection, error: connectionError } = await db.from('integration_connections')
    .select('id,organization_id,provider_key,connector_key,status,sync_status,configuration,access_scopes,credential_ciphertext')
    .eq('id', connectionId).maybeSingle();
  if (connectionError || !connection) throw new Error('INTEGRATION_CONNECTION_NOT_FOUND');
  const row = connection as ConnectionRow;
  if(options.gmailLease && options.gmailLease.organization_id!==row.organization_id)throw new Error('GMAIL_SYNC_LEASE_INVALID');
  let expectedCiphertext=row.credential_ciphertext;
  if (row.status !== 'ACTIVE') throw new Error('INTEGRATION_CONNECTION_NOT_ACTIVE');
  if ((options.automatic||options.gmailLease) && (row.provider_key !== 'GOOGLE_WORKSPACE' || row.access_scopes?.read !== true ||
    !Array.isArray(row.configuration?.granted_provider_scopes) || !row.configuration.granted_provider_scopes.includes('https://www.googleapis.com/auth/gmail.readonly')))
    throw new Error('CONNECTOR_READ_SCOPE_NOT_GRANTED');
  if (options.resourceKey === 'google_sheets' && (row.provider_key !== 'GOOGLE_WORKSPACE' || !googleSheetsEnabled(row.organization_id))) throw new Error('GOOGLE_SHEETS_NOT_ENABLED');
  let credentialRef = row.credential_ciphertext ? JSON.stringify(decryptConnectorCredentials(row.credential_ciphertext)) : '';
  // A cancelled scope update must not disable a previously authorized account.
  // New connections have no stored credential and remain blocked until OAuth completes.
  if (row.sync_status === 'PENDING_AUTH' && !row.credential_ciphertext) throw new Error('INTEGRATION_AUTHORIZATION_PENDING');
  if (!credentialRef) throw new Error('INTEGRATION_CREDENTIAL_REFERENCE_MISSING');
  const adapter = adapters[row.provider_key];
  if (!adapter) throw new Error('INTEGRATION_ADAPTER_NOT_REGISTERED');

  // No run exists yet, so a refused sign-in would leave no trace and the account would keep saying it works.
  const refuse = async (code: string): Promise<never> => {
    console.warn('[integrations] account could not be opened', { provider: row.provider_key, code });
    if (GOOGLE_SIGN_IN_AGAIN_CODES.has(code)) {
      let mark=db.from('integration_connections').update({sync_status:'ERROR',last_error_code:code,updated_at:new Date().toISOString()}).eq('id',row.id).eq('organization_id',row.organization_id).eq('credential_ciphertext',options.gmailLease?expectedCiphertext:row.credential_ciphertext);
      if(options.gmailLease) mark=mark.eq('gmail_sync_lease_token',options.gmailLease.lease_token).gt('gmail_sync_lease_expires_at',new Date().toISOString()).eq('status','ACTIVE');
      const {error}=await mark;
      if (error) console.warn('[integrations] account status was not saved', { provider: row.provider_key });
    }
    throw new Error(code);
  };
  let health = await adapter.healthCheck(credentialRef);
  if (health.status === 'ERROR' && health.code === 'CREDENTIAL_EXPIRED' && adapter.refreshCredentials) {
    const refreshed = await adapter.refreshCredentials(credentialRef);
    if (refreshed.status !== 'CONNECTED') return refuse(refreshed.reasonCode || 'CREDENTIAL_REFRESH_FAILED');
    credentialRef = refreshed.credentialRef;
    const refreshedCiphertext=encryptConnectorCredentials(JSON.parse(credentialRef));
    let update=db.from('integration_connections').update({credential_ciphertext:refreshedCiphertext,updated_at:new Date().toISOString()}).eq('id',row.id).eq('organization_id',row.organization_id).eq('credential_ciphertext',row.credential_ciphertext);
    if(options.gmailLease){update=update.eq('gmail_sync_lease_token',options.gmailLease.lease_token).gt('gmail_sync_lease_expires_at',new Date().toISOString()).eq('status','ACTIVE');
      const {data:changed,error:credentialUpdateError}=await update.select('id').maybeSingle();if(credentialUpdateError||!changed)throw new Error('CREDENTIAL_REFERENCE_UPDATE_FAILED');}
    else {const {error:credentialUpdateError}=await update;if(credentialUpdateError)throw new Error('CREDENTIAL_REFERENCE_UPDATE_FAILED');}
    expectedCiphertext=refreshedCiphertext;
    health = await adapter.healthCheck(credentialRef);
  }
  if (health.status === 'ERROR' || health.status === 'DEGRADED') return refuse(health.code);
  const sheetsOnly=options.resourceKey==='google_sheets';
  const gmailOnly=options.resourceKey==='gmail_messages';
  const sheetRange = sheetsSelection(row.configuration);
  const discovered = await adapter.discover(credentialRef, { organizationId: row.organization_id });
  const resources = (gmailOnly ? discovered.filter(resource => resource.key === 'gmail_messages') : discovered).flatMap(resource => resource.key !== 'google_sheets' ? (sheetsOnly ? [] : [resource]) :
    sheetsOnly && row.provider_key==='GOOGLE_WORKSPACE' && row.access_scopes?.read===true && sheetRange ? [{...resource,configuredRange:sheetRange.config,rangeRevision:sheetRange.revision}] : []);
  if (sheetsOnly && resources.length!==1) throw new Error('GOOGLE_SHEETS_RANGE_NOT_AUTHORIZED');
  if (gmailOnly && (row.provider_key !== 'GOOGLE_WORKSPACE' || resources.length !== 1)) throw new Error('GOOGLE_GMAIL_READ_SCOPE_REQUIRED');
  const { data: run, error: runError } = await db.from('integration_sync_runs')
    .insert({ organization_id: row.organization_id, connection_id: row.id, run_kind: 'INCREMENTAL', status: 'RUNNING', started_at: new Date().toISOString() })
    .select('id').single();
  if (runError || !run) throw new Error('INTEGRATION_SYNC_RUN_CREATE_FAILED');

  let seen = 0;
  let pages = 0;
  let moreAvailable = false;
  try {
    for (const discoveredResource of resources) {
      const resource = discoveredResource.key==='google_sheets' ? {...discoveredResource,syncRunId:run.id} : discoveredResource;
      let resourcePages = 0;
      while (resourcePages < (options.maxPagesPerResource ?? 20)) {
        const { data: cursorRow, error: cursorError } = await db.from('integration_sync_cursors')
          .select('cursor_value,watermark_at').eq('organization_id', row.organization_id)
          .eq('connection_id', row.id).eq('resource_key', resource.key).maybeSingle();
        if (cursorError) throw new Error('INTEGRATION_SYNC_CURSOR_LOOKUP_FAILED');
        const cursor = (cursorRow ?? null) as CursorRow | null;
        const page = await readPageWithRetry(adapter, {
          credentialRef, resource, cursor: cursor?.cursor_value ?? null, organizationId: row.organization_id,
          pageSize: Math.max(1, Math.min(options.pageSize ?? 100, 500)),
        });
        if (page.records.length > 500) throw new Error('CONNECTOR_PAGE_LIMIT_EXCEEDED');
        if (page.hasMore && !page.nextCursor) throw new Error('CONNECTOR_CURSOR_MISSING');
        const observedAt = new Date().toISOString();
        const normalized = page.records.map(record => adapter.normalize({ resource, record, observedAt }));
        await persistPage(db, {
          organizationId: row.organization_id, connectionId: row.id, runId: run.id,
          resource, records: normalized,
          rawRecords: page.records as Array<Record<string, unknown>>,
          adapterKey: adapter.key, adapterVersion: adapter.version,
          nextCursor: page.nextCursor, watermark: page.watermark, gmailLease:options.gmailLease,credentialCiphertext:expectedCiphertext,
        });
        seen += page.records.length; pages += 1; resourcePages += 1;
        if (!page.hasMore) break;
        if (resourcePages >= (options.maxPagesPerResource ?? 20)) {
          // A deliberate Gmail batch ends after the page and its resume cursor are committed.
          // Other resource syncs keep their original full-run completion semantics.
          if (!gmailOnly || row.provider_key !== 'GOOGLE_WORKSPACE') throw new Error('CONNECTOR_SYNC_PAGE_BUDGET_EXCEEDED');
          moreAvailable = true;
          break;
        }
        if (page.retryAfterSeconds && page.retryAfterSeconds > 0) {
          await delay(Math.min(page.retryAfterSeconds * 1000, 60000));
        }
      }
    }
    const identityResolution = !sheetsOnly && process.env.ENABLE_INTEGRATION_IDENTITY_WORKER === 'true'
      ? await processPendingIntegrationIdentityJobs(db, row.organization_id, 100).catch(() => ({ claimed: 0, completed: 0, failed: 1, disabled: false }))
      : { claimed: 0, completed: 0, failed: 0, disabled: true };
    const syncStatus = identityResolution.failed > 0 || moreAvailable ? 'PARTIAL' : 'SUCCEEDED';
    const { error: finishError } = await db.from('integration_sync_runs')
      .update({ status: syncStatus, completed_at: new Date().toISOString(), records_seen: seen, error_code: identityResolution.failed > 0 ? 'IDENTITY_RESOLUTION_PENDING' : null, updated_at: new Date().toISOString() })
      .eq('id', run.id).eq('organization_id', row.organization_id);
    if (finishError) throw new Error('INTEGRATION_SYNC_RUN_FINALIZE_FAILED');
    // Publish the exact persisted attempt only after successful finalization.
    if (sheetsOnly && sheetRange) {
      const latest=await db.from('integration_connections').select('id,configuration,status,access_scopes,updated_at')
        .eq('organization_id',row.organization_id).eq('id',row.id).maybeSingle();
      const current=sheetsSelection(latest.data?.configuration);
      if (latest.error || latest.data?.status!=='ACTIVE'||latest.data?.access_scopes?.read!==true||current?.revision!==sheetRange.revision)
        throw new Error('GOOGLE_SHEETS_RANGE_CHANGED');
      const succeededAt=new Date().toISOString();
      const mark=await db.from('integration_connections').update({
        configuration:{...latest.data.configuration,google_sheets_sync:{revision:sheetRange.revision,succeededAt,runId:run.id}},updated_at:succeededAt,
      }).eq('organization_id',row.organization_id).eq('id',row.id).eq('updated_at',latest.data.updated_at)
        .eq('status','ACTIVE').select('id').maybeSingle();
      if (mark.error || !mark.data) throw new Error('GOOGLE_SHEETS_RANGE_CHANGED');
    }
    if (!sheetsOnly) {
      let mark=db.from('integration_connections').update({sync_status:identityResolution.failed>0?'DEGRADED':'HEALTHY',last_sync_at:new Date().toISOString(),last_error_code:identityResolution.failed>0?'IDENTITY_RESOLUTION_PENDING':null,updated_at:new Date().toISOString()}).eq('id',row.id).eq('organization_id',row.organization_id);
      if(options.gmailLease)mark=mark.eq('gmail_sync_lease_token',options.gmailLease.lease_token).gt('gmail_sync_lease_expires_at',new Date().toISOString()).eq('status','ACTIVE').eq('credential_ciphertext',expectedCiphertext);
      await mark;
    }
    return { runId: run.id, recordsSeen: seen, pages, status: syncStatus as 'SUCCEEDED' | 'PARTIAL', ...(moreAvailable ? { moreAvailable: true as const } : {}), ...('disabled' in identityResolution && identityResolution.disabled ? {} : { identityResolution }) };
  } catch (error) {
    const code = safeCode(error);
    await db.from('integration_sync_runs').update({
      status: 'FAILED', error_code: code, retry_at: new Date(Date.now() + 60_000).toISOString(),
      completed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq('id', run.id).eq('organization_id', row.organization_id);
    if(!sheetsOnly){let mark=db.from('integration_connections').update({sync_status:code.includes('CREDENTIAL')||code.includes('SCOPE')?'ERROR':'DEGRADED',last_error_code:code,updated_at:new Date().toISOString()}).eq('id',row.id).eq('organization_id',row.organization_id);
      if(options.gmailLease)mark=mark.eq('gmail_sync_lease_token',options.gmailLease.lease_token).gt('gmail_sync_lease_expires_at',new Date().toISOString()).eq('status','ACTIVE').eq('credential_ciphertext',expectedCiphertext);
      await mark;
    }
    throw error;
  }
}
