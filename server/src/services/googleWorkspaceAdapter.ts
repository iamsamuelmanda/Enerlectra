import {googleSheetsEnabled, parseGoogleSheetsRange, sheetsValuesUrl, normalizeSheetsSnapshot} from './googleSheetsRange.js';
import { createHash } from 'node:crypto';
import type { ConnectorAdapter, ConnectorAuthState, ConnectorHealth, ConnectorPage, ConnectorResource, NormalizedConnectorRecord } from './integrationConnectorContract.js';

type GoogleCredentials = { access_token: string; refresh_token?: string; expires_at?: number; scope?: string };
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const SHEETS_API = 'https://sheets.googleapis.com/v4';
const GOOGLE_SCOPES = { gmailRead: 'https://www.googleapis.com/auth/gmail.readonly', driveMetadata: 'https://www.googleapis.com/auth/drive.metadata.readonly', sheetsRead: 'https://www.googleapis.com/auth/spreadsheets.readonly' } as const;
function scopesOf(c: GoogleCredentials): string[] { return (c.scope ?? '').split(/\s+/).filter(Boolean); }
function hasScope(c: GoogleCredentials, scope: string): boolean { return scopesOf(c).includes(scope); }

function parse(ref: string): GoogleCredentials {
  try {
    const value: unknown = JSON.parse(ref);
    if (!value || typeof value !== 'object' || typeof (value as GoogleCredentials).access_token !== 'string') throw new Error();
    return value as GoogleCredentials;
  } catch { throw new Error('GOOGLE_CREDENTIAL_REFERENCE_INVALID'); }
}
async function tokenRequest(body: URLSearchParams): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(15000) });
  } catch { throw new Error('PROVIDER_UNAVAILABLE'); }
  if (!response.ok) {
    if (response.status === 429) throw new Error('RATE_LIMITED');
    if (response.status >= 500) throw new Error('PROVIDER_UNAVAILABLE');
    const refused = await response.json().catch(() => null) as { error?: unknown } | null;
    throw new Error(refused?.error === 'invalid_grant' ? 'GOOGLE_PERMISSION_ENDED' : 'GOOGLE_TOKEN_EXCHANGE_FAILED');
  }
  return await response.json() as Record<string, unknown>;
}
async function googleGet(url: string, token: string, maxBytes?: number): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
  } catch (error) {
    throw new Error(error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name) ? 'UPSTREAM_TIMEOUT' : 'NETWORK_ERROR');
  }
  if (response.status === 401) throw new Error('CREDENTIAL_EXPIRED');
  if (response.status === 429) throw new Error('RATE_LIMITED');
  if (!response.ok) {
    let payload: Record<string, unknown> = {};
    try { const value: unknown = await response.json(); if (value && typeof value === 'object' && !Array.isArray(value)) payload = value as Record<string, unknown>; } catch { /* Preserve the safe fallback code. */ }
    const error = payload.error && typeof payload.error === 'object' ? payload.error as Record<string, unknown> : {};
    const errors = Array.isArray(error.errors) ? error.errors : [];
    const first = errors.find((item) => item && typeof item === 'object') as Record<string, unknown> | undefined;
    const reason = typeof first?.reason === 'string' ? first.reason : '';
    const message = typeof error.message === 'string' ? error.message.toLowerCase() : '';
    if (response.status === 403 && ['rateLimitExceeded', 'userRateLimitExceeded'].includes(reason)) throw new Error('RATE_LIMITED');
    if (response.status === 400 && url.startsWith(`${API}/messages?`) && /page[ _-]?token/.test(message) &&
        (reason === 'invalidArgument' || reason === 'invalid' || /invalid|expired/.test(message))) {
      throw new Error('GOOGLE_GMAIL_PAGE_TOKEN_INVALID');
    }
    const service = url.startsWith(`${DRIVE_API}/`) ? 'GOOGLE_DRIVE'
      : url.startsWith(`${SHEETS_API}/`) ? 'GOOGLE_SHEETS' : 'GOOGLE_GMAIL';
    if (response.status === 403 && (reason === 'accessNotConfigured' || message.includes('has not been used in project') || message.includes('has not been used in this project'))) {
      throw new Error(`${service}_API_NOT_ENABLED`);
    }
    if (response.status === 403 && (reason === 'insufficientPermissions' || reason === 'insufficient_scope')) throw new Error(`${service}_SCOPE_REQUIRED`);
    if (response.status === 403 && reason === 'domainPolicy') throw new Error('GOOGLE_ACCESS_BLOCKED_BY_ADMIN');
    if (response.status === 403 && service === 'GOOGLE_GMAIL' && /(?:gmail.{0,60}(?:not enabled|disabled).{0,60}(?:user|account)|(?:user|account).{0,60}gmail.{0,40}(?:not enabled|disabled)|not enabled for this user)/i.test(message)) {
      throw new Error('GOOGLE_GMAIL_ACCOUNT_NOT_ENABLED');
    }
    if (response.status === 404) throw new Error('GOOGLE_RESOURCE_NOT_FOUND');
    throw new Error('PROVIDER_UNAVAILABLE');
  }
  if (!maxBytes) return await response.json() as Record<string, unknown>;
  const reader=response.body?.getReader();
  if (!reader) throw new Error('GOOGLE_SHEETS_INVALID_RESPONSE');
  const bytes:Uint8Array[]=[];
  let total=0;
  while (true) {
    const chunk=await reader.read();
    if (chunk.done) break;
    total+=chunk.value.byteLength;
    if (total>maxBytes) { await reader.cancel().catch(()=>undefined); throw new Error('GOOGLE_SHEETS_RESPONSE_LIMIT'); }
    bytes.push(chunk.value);
  }
  let parsed:unknown;
  try { parsed=JSON.parse(Buffer.concat(bytes).toString('utf8')); } catch { throw new Error('GOOGLE_SHEETS_INVALID_RESPONSE'); }
  if (!parsed || typeof parsed!=='object' || Array.isArray(parsed)) throw new Error('GOOGLE_SHEETS_INVALID_RESPONSE');
  return parsed as Record<string,unknown>;
}

function decodeGmailBody(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  try { return Buffer.from(value, 'base64url').toString('utf8').slice(0, 50000); }
  catch { return ''; }
}
function extractGmailContent(payload: unknown): { textBody: string; attachments: Array<{ filename:string; mimeType:string; attachmentId:string|null }> } {
  const textParts: string[] = [];
  const htmlParts: string[] = [];
  const attachments: Array<{ filename:string; mimeType:string; attachmentId:string|null }> = [];
  const visit = (part: unknown) => {
    if (!part || typeof part !== 'object' || Array.isArray(part)) return;
    const item = part as Record<string, unknown>;
    const mimeType = typeof item.mimeType === 'string' ? item.mimeType.toLowerCase() : '';
    const filename = typeof item.filename === 'string' ? item.filename.slice(0,255) : '';
    const body = item.body && typeof item.body === 'object' ? item.body as Record<string,unknown> : {};
    if (filename) attachments.push({
      filename, mimeType: mimeType.slice(0,100),
      attachmentId: typeof body.attachmentId === 'string' ? body.attachmentId : null,
    });
    const decoded = mimeType === 'text/plain' || mimeType === 'text/html' ? decodeGmailBody(body.data) : '';
    if (decoded && mimeType === 'text/plain') textParts.push(decoded);
    else if (decoded && mimeType === 'text/html') htmlParts.push(decoded.replace(/<script[\s\S]*?<\/script>/gi,' ').replace(/<style[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').replace(/&lt;/gi,'<').replace(/&gt;/gi,'>').replace(/&quot;/gi,'"'));
    if (Array.isArray(item.parts)) item.parts.forEach(visit);
  };
  visit(payload);
  const textBody = (textParts.join('\n\n') || htmlParts.join('\n\n')).replace(/\s{3,}/g,'  ').trim().slice(0,50000);
  return { textBody, attachments: attachments.slice(0,100) };
}

function header(headers: unknown, name: string): string {
  if (!Array.isArray(headers)) return '';
  const found = headers.find((item: any) => item?.name?.toLowerCase() === name.toLowerCase());
  return typeof found?.value === 'string' ? found.value : '';
}

export const googleWorkspaceAdapter: ConnectorAdapter<Record<string, unknown>> = {
  key: 'GOOGLE_WORKSPACE', version: '1.0.0', authMode: 'OAUTH2',
  capabilities: { inboundWebhook: false, incrementalRead: true, writeOperations: [] },
  async authorize({ authorizationCode, redirectUri, codeVerifier }): Promise<ConnectorAuthState> {
    if (!authorizationCode || !redirectUri || !process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) return { status: 'REVOKED', reasonCode: 'GOOGLE_OAUTH_NOT_CONFIGURED' };
    try {
      const token = await tokenRequest(new URLSearchParams({ code: authorizationCode, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri, grant_type: 'authorization_code', ...(codeVerifier ? { code_verifier: codeVerifier } : {}) }));
      if (typeof token.access_token !== 'string') return { status: 'REVOKED', reasonCode: 'GOOGLE_TOKEN_RESPONSE_INVALID' };
      const scopes = typeof token.scope === 'string' ? token.scope.split(' ') : [];
      if (!scopes.some((scope) => [GOOGLE_SCOPES.gmailRead, GOOGLE_SCOPES.driveMetadata, GOOGLE_SCOPES.sheetsRead, 'https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/drive.readonly'].includes(scope))) return { status: 'INSUFFICIENT_SCOPE', reasonCode: 'GOOGLE_WORKSPACE_SCOPE_REQUIRED' };
      const credential: GoogleCredentials = { access_token: token.access_token, refresh_token: typeof token.refresh_token === 'string' ? token.refresh_token : undefined, expires_at: Date.now() + Number(token.expires_in ?? 3600) * 1000, scope: typeof token.scope === 'string' ? token.scope : '' };
      if (!credential.refresh_token) return { status: 'REVOKED', reasonCode: 'GOOGLE_REFRESH_TOKEN_REQUIRED' };
      const profile = await googleGet('https://openidconnect.googleapis.com/v1/userinfo', credential.access_token);
      if (typeof profile.sub !== 'string' || !profile.sub) return { status: 'REVOKED', reasonCode: 'GOOGLE_ACCOUNT_IDENTITY_MISSING' };
      return { status: 'CONNECTED', credentialRef: JSON.stringify(credential), grantedScopes: (credential.scope ?? '').split(' ').filter(Boolean), expiresAt: new Date(credential.expires_at!).toISOString(), providerIdentity: { subject: profile.sub, ...(typeof profile.email === 'string' ? { email: profile.email } : {}), ...(typeof profile.email_verified === 'boolean' ? { emailVerified: profile.email_verified } : {}) } };
    } catch { return { status: 'REVOKED', reasonCode: 'GOOGLE_OAUTH_EXCHANGE_FAILED' }; }
  },
  async revokeCredentials(credentialRef) {
    const current = parse(credentialRef);
    const token = current.refresh_token || current.access_token;
    const response = await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok && response.status !== 400) throw new Error('GOOGLE_TOKEN_REVOCATION_FAILED');
  },
  async refreshCredentials(credentialRef) {
    const current = parse(credentialRef);
    if (!current.refresh_token) return { status: 'REVOKED', reasonCode: 'GOOGLE_REFRESH_TOKEN_MISSING' };
    try {
      const token = await tokenRequest(new URLSearchParams({ refresh_token: current.refresh_token, client_id: process.env.GOOGLE_CLIENT_ID ?? '', client_secret: process.env.GOOGLE_CLIENT_SECRET ?? '', grant_type: 'refresh_token' }));
      if (typeof token.access_token !== 'string') return { status: 'REVOKED', reasonCode: 'GOOGLE_REFRESH_RESPONSE_INVALID' };
      const next = { ...current, access_token: token.access_token, expires_at: Date.now() + Number(token.expires_in ?? 3600) * 1000 };
      return { status: 'CONNECTED', credentialRef: JSON.stringify(next), grantedScopes: (next.scope ?? '').split(' '), expiresAt: new Date(next.expires_at!).toISOString() };
    } catch (error) {
      // Only Google saying the permission has ended needs a person to sign in again. Anything else can be retried.
      const code = error instanceof Error ? error.message : '';
      if (code === 'GOOGLE_PERMISSION_ENDED') return { status: 'EXPIRED', reasonCode: 'GOOGLE_REFRESH_FAILED' };
      return { status: 'EXPIRED', reasonCode: ['RATE_LIMITED', 'GOOGLE_TOKEN_EXCHANGE_FAILED'].includes(code) ? code : 'PROVIDER_UNAVAILABLE' };
    }
  },
  async discover(credentialRef, context) { const c = parse(credentialRef); const scopes = scopesOf(c); const resources: ConnectorResource[] = []; if (scopes.includes(GOOGLE_SCOPES.gmailRead)) resources.push({ key: 'gmail_messages', entityType: 'ACTIVITY', supportsIncrementalRead: true }); if (scopes.includes(GOOGLE_SCOPES.driveMetadata) || scopes.includes('https://www.googleapis.com/auth/drive') || scopes.includes('https://www.googleapis.com/auth/drive.readonly')) resources.push({ key: 'google_drive_files', entityType: 'UNKNOWN', supportsIncrementalRead: true }); if (googleSheetsEnabled(context?.organizationId) && scopes.includes(GOOGLE_SCOPES.sheetsRead)) resources.push({ key: 'google_sheets', entityType: 'UNKNOWN', supportsIncrementalRead: false }); return resources; },
  async healthCheck(credentialRef): Promise<ConnectorHealth> {
    try { const c = parse(credentialRef); await googleGet('https://openidconnect.googleapis.com/v1/userinfo', c.access_token); return { status: 'HEALTHY' }; }
    catch (e) { const code = e instanceof Error ? e.message : ''; return code === 'CREDENTIAL_EXPIRED' ? { status: 'ERROR', code: 'CREDENTIAL_EXPIRED' } : { status: 'DEGRADED', code: code === 'RATE_LIMITED' ? 'RATE_LIMITED' : 'PROVIDER_UNAVAILABLE' }; }
  },
  async readPage({ credentialRef, resource, cursor, pageSize, organizationId }): Promise<ConnectorPage<Record<string, unknown>>> {
    const c = parse(credentialRef);
    if (resource.key === 'google_drive_files') {
      if (!hasScope(c, GOOGLE_SCOPES.driveMetadata) && !hasScope(c, 'https://www.googleapis.com/auth/drive') && !hasScope(c, 'https://www.googleapis.com/auth/drive.readonly')) throw new Error('GOOGLE_DRIVE_SCOPE_REQUIRED');
      const query = new URLSearchParams({ pageSize: String(Math.max(1, Math.min(pageSize, 100))), fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,webViewLink,description)', orderBy: 'modifiedTime desc', ...(cursor ? { pageToken: cursor } : {}) });
      const list = await googleGet(`${DRIVE_API}/files?${query}`, c.access_token);
      const records = Array.isArray(list.files) ? list.files as Array<Record<string, unknown>> : [];
      return { records, nextCursor: typeof list.nextPageToken === 'string' ? list.nextPageToken : null, watermark: new Date().toISOString(), hasMore: typeof list.nextPageToken === 'string' };
    }
    if (resource.key === 'google_sheets') {
      const config=parseGoogleSheetsRange(resource.configuredRange);
      if (!googleSheetsEnabled(organizationId) || !config || !resource.rangeRevision || !resource.syncRunId) throw new Error('GOOGLE_SHEETS_RANGE_REQUIRED');
      if (!hasScope(c, GOOGLE_SCOPES.sheetsRead)) throw new Error('GOOGLE_SHEETS_SCOPE_REQUIRED');
      const data=await googleGet(sheetsValuesUrl(config),c.access_token,1_048_576);
      return {records:[normalizeSheetsSnapshot(config,data.values,resource.rangeRevision,resource.syncRunId)],nextCursor:null,watermark:new Date().toISOString(),hasMore:false};
    }
    if (resource.key !== 'gmail_messages') throw new Error('GOOGLE_RESOURCE_UNSUPPORTED');
    if (!hasScope(c, GOOGLE_SCOPES.gmailRead)) throw new Error('GOOGLE_GMAIL_READ_SCOPE_REQUIRED');
    // A Gmail list token is a historical position, not an incremental checkpoint.
    // Track the live history stream independently of the historical list.
    const size = Math.max(1, Math.min(pageSize, 100));
    type Checkpoint = { v: 2; historyId: string; historyPage: string | null; endId: string | null;
      pending: string[]; tail: string | null; tailDone: boolean };
    let checkpoint: Checkpoint | undefined;
    try {
      const value = JSON.parse(cursor ?? 'null');
      if (value?.v === 2 && typeof value.historyId === 'string' && Array.isArray(value.pending)) checkpoint = value;
    } catch { /* legacy list cursor: restart safely from current head */ }
    const bootstrap = async (): Promise<Checkpoint> => {
      const profile = await googleGet(`${API}/profile`, c.access_token);
      if (typeof profile.historyId !== 'string' || !/^\d+$/.test(profile.historyId)) throw new Error('GOOGLE_GMAIL_HISTORY_ID_MISSING');
      return { v: 2, historyId: profile.historyId, historyPage: null, endId: null, pending: [], tail: null, tailDone: false };
    };
    const ids: Array<{id:string}> = [];
    if (!checkpoint) checkpoint = await bootstrap();
    else {
      let state = checkpoint;
      // Read one history page only, never advance its checkpoint before every
      // associated message is persisted. Persist pending IDs atomically with records.
      if (!state.pending.length) {
        const query = new URLSearchParams({ startHistoryId: state.historyId, historyTypes: 'messageAdded', maxResults: '25' });
        if (state.historyPage) query.set('pageToken', state.historyPage);
        try {
          const data = await googleGet(`${API}/history?${query}`, c.access_token);
          if (typeof data.historyId !== 'string' || !/^\d+$/.test(data.historyId)) throw new Error('GOOGLE_GMAIL_HISTORY_ID_MISSING');
          const additions = Array.isArray(data.history) ? data.history.flatMap((entry:any) =>
            Array.isArray(entry.messagesAdded) ? entry.messagesAdded.map((event:any)=>event.message?.id) : []) : [];
          state.pending = [...new Set<string>(additions.filter((id:unknown):id is string=>typeof id==='string'&&!!id))];
          state.historyPage = typeof data.nextPageToken === 'string' ? data.nextPageToken : null;
          state.endId = state.historyPage ? null : data.historyId;
        } catch (error) {
          if (!(error instanceof Error) || !['GOOGLE_RESOURCE_NOT_FOUND','GOOGLE_GMAIL_PAGE_TOKEN_INVALID'].includes(error.message)) throw error;
          checkpoint = state = await bootstrap();
        }
      }
      ids.push(...state.pending.splice(0,size).map(id=>({id})));
      if (!state.pending.length && state.endId) { state.historyId = state.endId; state.endId = null; }
    }
    // Reserve an independent bounded historical page each pass. New messages
    // always come from history first, even while a many-page import is unfinished.
    if (!checkpoint.tailDone) {
      const query = new URLSearchParams({maxResults:String(size)});
      if (checkpoint.tail) query.set('pageToken',checkpoint.tail);
      let list: Record<string,unknown>;
      try { list = await googleGet(`${API}/messages?${query}`, c.access_token); }
      catch (error) {
        if (!checkpoint.tail || !(error instanceof Error) || error.message !== 'GOOGLE_GMAIL_PAGE_TOKEN_INVALID') throw error;
        query.delete('pageToken');
        list = await googleGet(`${API}/messages?${query}`, c.access_token);
      }
      if (Array.isArray(list.messages)) ids.push(...list.messages.slice(0,size).filter((entry:any)=>typeof entry.id==='string'));
      checkpoint.tail = typeof list.nextPageToken==='string' ? list.nextPageToken : null;
      checkpoint.tailDone = !checkpoint.tail;
    }
    const uniqueIds = [...new Map(ids.map(entry=>[entry.id,entry])).values()];
    const records: Record<string, unknown>[] = [];
    const fetchMessage = async ({ id }: { id: string }) => {
      const message = await googleGet(`${API}/messages/${encodeURIComponent(id)}?format=full`, c.access_token);
      const payload = message.payload && typeof message.payload === 'object' ? message.payload as Record<string,unknown> : {};
      const extracted = extractGmailContent(payload);
      return {
        id, threadId:message.threadId, labelIds:Array.isArray(message.labelIds)?message.labelIds:[],
        internalDate:message.internalDate, snippet:typeof message.snippet==='string'?message.snippet:'',
        payload:{ headers:Array.isArray(payload.headers)?payload.headers:[], mimeType:payload.mimeType ?? null },
        textBody:extracted.textBody, attachments:extracted.attachments,
      };
    };
    for (let offset = 0; offset < uniqueIds.length; offset += 4) {
      // Drain all in-flight reads before retrying: Promise.all rejection otherwise
      // starts the retry while sibling detail requests are still using the provider.
      const batch = await Promise.allSettled(uniqueIds.slice(offset, offset + 4).map(fetchMessage));
      for (const result of batch) {
        if (result.status === 'rejected') {
          // A message may have been permanently deleted since the list/history read.
          if (result.reason instanceof Error && result.reason.message === 'GOOGLE_RESOURCE_NOT_FOUND') continue;
          throw result.reason;
        }
        // Gmail's normal message listing omits Spam and Trash. History may
        // include newly added messages carrying those labels; keep the same scope.
        if (!result.value.labelIds.some(label => label === 'SPAM' || label === 'TRASH')) records.push(result.value);
      }
    }
    return { records, nextCursor: JSON.stringify(checkpoint), watermark: new Date().toISOString(), hasMore: !checkpoint.tailDone || !!checkpoint.historyPage || checkpoint.pending.length > 0 };
  },
  normalize({ resource, record, observedAt }): NormalizedConnectorRecord {
    const id = String(record.id ?? '');
    if (!id) throw new Error('GOOGLE_RECORD_ID_MISSING');
    if (resource.key === 'google_sheets') {
      const config=parseGoogleSheetsRange(resource.configuredRange);
      if (!config) throw new Error('GOOGLE_SHEETS_RANGE_REQUIRED');
      const {id:_id,sourceUri,...normalized}=record;
      return {resourceKey:resource.key,externalRecordId:id,entityType:'UNKNOWN',sourceUri:typeof sourceUri==='string'?sourceUri:undefined,
        normalized,raw:record,fieldProvenance:{rows:{sourceField:'configured-range:'+config.range,observedAt,confidence:1}},
        payloadHash:createHash('sha256').update(JSON.stringify(record)).digest('hex'),transformationVersion:'google-sheets-range-v1'};
    }
    if (resource.key === 'google_drive_files') {
      const normalized = { name: String(record.name ?? ''), mimeType: String(record.mimeType ?? ''), modifiedTime: String(record.modifiedTime ?? ''), webViewLink: String(record.webViewLink ?? ''), description: String(record.description ?? ''), resourceKind: resource.key };
      return { resourceKey: resource.key, externalRecordId: id, entityType: 'UNKNOWN', sourceUri: typeof record.webViewLink === 'string' ? record.webViewLink : `https://drive.google.com/open?id=${encodeURIComponent(id)}`, sourceUpdatedAt: typeof record.modifiedTime === 'string' ? record.modifiedTime : undefined, normalized, raw: record, fieldProvenance: Object.fromEntries(Object.keys(normalized).map(key => [key, { sourceField: key, observedAt, confidence: 1 }])), payloadHash: createHash('sha256').update(JSON.stringify(record)).digest('hex'), transformationVersion: 'google-drive-v1' };
    }
    const headers = (record.payload as any)?.headers;
    const labelIds = Array.isArray(record.labelIds) ? record.labelIds.filter((value): value is string => typeof value === 'string') : [];
    const internalDateValue = Number(record.internalDate);
    const internalDate = Number.isFinite(internalDateValue) && internalDateValue > 0 ? new Date(internalDateValue).toISOString() : '';
    const dateHeader = header(headers, 'date');
    const occurredAt = internalDate || (dateHeader && !Number.isNaN(Date.parse(dateHeader)) ? new Date(dateHeader).toISOString() : observedAt);
    const normalized = {
      subject: header(headers, 'subject'), from: header(headers, 'from'), to: header(headers, 'to'),
      cc: header(headers, 'cc'), date: dateHeader, snippet: typeof record.snippet === 'string' ? record.snippet : '',
      threadId: String(record.threadId ?? ''), direction: labelIds.includes('SENT') ? 'OUTBOUND' : 'INBOUND',
      occurredAt, textBody: typeof record.textBody === 'string' ? record.textBody.slice(0,50000) : '',
      attachments: Array.isArray(record.attachments) ? record.attachments.slice(0,100) : [],
    };
    return { resourceKey: 'gmail_messages', externalRecordId: id, entityType: 'ACTIVITY', sourceUri: `https://mail.google.com/mail/u/0/#all/${id}`, sourceCreatedAt: occurredAt, normalized, raw: record, fieldProvenance: Object.fromEntries(Object.keys(normalized).map(key => [key, { sourceField: key, observedAt, confidence: 1 }])), payloadHash: createHash('sha256').update(JSON.stringify(record)).digest('hex'), transformationVersion: 'google-gmail-v2' };
  },
};
