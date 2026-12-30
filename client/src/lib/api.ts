import { supabase } from './supabase';
import { apiErrorMessage } from './api-error-message';

type ApiErrorPayload = { error?: string; message?: string; code?: string; confirmedNotSent?: boolean };

export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly confirmedNotSent = false) {
    super(message);
  }
}
export type ApiWriteScope = { userId: string; organizationId: string; timeoutMs?: number };

const ACTIVE_ORGANIZATION_KEY = 'enerlectra.activeOrganizationId';

export function getActiveOrganizationId(): string | null {
  return typeof window === 'undefined' ? null : window.sessionStorage.getItem(ACTIVE_ORGANIZATION_KEY);
}

export function setActiveOrganizationId(organizationId: string): void {
  if (!organizationId.trim()) throw new Error('A valid organization is required.');
  window.sessionStorage.setItem(ACTIVE_ORGANIZATION_KEY, organizationId);
  window.dispatchEvent(new CustomEvent('enerlectra:organization-changed', { detail: organizationId }));
}

export function clearActiveOrganizationId(): void {
  window.sessionStorage.removeItem(ACTIVE_ORGANIZATION_KEY);
  window.dispatchEvent(new CustomEvent('enerlectra:organization-changed', { detail: null }));
}

function isOrganizationDiscoveryPath(path: string): boolean {
  return path === '/onboarding/organizations';
}

// Provider failures are reported to workspace members as a next step rather
// than as a raw server message. Recovered from !90.
function presentApiError(details: ApiErrorPayload | undefined, status: number): ApiRequestError {
  if (details?.code === 'ELLIE_PROVIDER_NOT_CONFIGURED') {
    return new ApiRequestError('Ellie is not ready yet. A workspace administrator must configure an AI provider in the server environment before chat can be used.', status, details.code);
  }
  if (details?.code === 'ELLIE_PROVIDER_REQUEST_FAILED') {
    return new ApiRequestError('Ellie could not reach its configured AI provider. Please try again shortly; if this continues, contact your workspace administrator.', status, details.code);
  }
  return new ApiRequestError(apiErrorMessage(details, status), status, details?.code, details?.confirmedNotSent === true);
}

// Browsers say "Failed to fetch" or "Load failed" when nothing answered. Stopped requests keep their own error.
async function reach(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(`/api${path}`, init);
  } catch (cause) {
    if (!(cause instanceof TypeError)) throw cause;
    throw new Error(init.method === 'GET'
      ? 'We couldn’t reach Enerlectra. Check your connection and try again.'
      : 'We couldn’t reach Enerlectra, so this may not have saved. Check your connection and try again.');
  }
}

async function request<T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: unknown, scope?: ApiWriteScope, readSignal?: AbortSignal): Promise<T> {
  const organizationId = getActiveOrganizationId();
  const { data, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;

  readSignal?.throwIfAborted();
  const accessToken = data.session?.access_token;
  if (!accessToken) throw new ApiRequestError('Your session has expired. Sign in again.', 401, 'UNAUTHENTICATED');
  if (scope && (scope.userId !== data.session?.user.id || scope.organizationId !== organizationId || organizationId !== getActiveOrganizationId())) {
    throw new ApiRequestError(method === 'GET' ? 'The signed-in account or organisation changed. Reopen the case before checking.' : 'The signed-in account or organisation changed. Reopen the case before saving.', 409, 'REQUEST_SCOPE_CHANGED');
  }

  if (!isOrganizationDiscoveryPath(path) && !organizationId) {
    throw new ApiRequestError('Choose a workspace before continuing.', 400, 'ORGANIZATION_CONTEXT_REQUIRED');
  }

  const requestId = crypto.randomUUID();
  const response = await reach(path, {
    method,
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'X-Request-ID': requestId,
      'X-Correlation-ID': requestId,
      ...(organizationId ? { 'X-Organization-ID': organizationId } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    credentials: 'same-origin',
    ...(readSignal ? { signal: readSignal } : scope?.timeoutMs ? { signal: AbortSignal.timeout(scope.timeoutMs) } : {}),
  });

  const responseText = await response.text();
  let payload: unknown;
  if (responseText) {
    try { payload = JSON.parse(responseText); } catch { payload = undefined; }
  }

  if (!response.ok) {
    const details = payload && typeof payload === 'object' ? payload as ApiErrorPayload : undefined;
    if (details?.code === 'MEMBERSHIP_NOT_FOUND' || details?.code === 'ORGANIZATION_INACTIVE') {
      clearActiveOrganizationId();
    }
    throw presentApiError(details, response.status);
  }
  if (payload === undefined) throw new Error('The API returned an empty or invalid JSON response.');
  return payload as T;
}

export function apiGet<T>(path: string, scope?: ApiWriteScope, signal?: AbortSignal): Promise<T> { return request<T>(path, 'GET', undefined, scope, signal); }
export function apiPost<T>(path: string, body: unknown, scope?: ApiWriteScope): Promise<T> { return request<T>(path, 'POST', body, scope); }
export function apiPut<T>(path: string, body: unknown, scope?: ApiWriteScope): Promise<T> { return request<T>(path, 'PUT', body, scope); }
export function apiPatch<T>(path: string, body: unknown, scope?: ApiWriteScope): Promise<T> { return request<T>(path, 'PATCH', body, scope); }
export function apiDelete<T>(path: string): Promise<T> { return request<T>(path, 'DELETE'); }

export async function apiPostBinary<T>(path: string, blob: Blob, fallbackContentType = 'application/octet-stream'): Promise<T> {
  const { data, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  const accessToken = data.session?.access_token;
  if (!accessToken) throw new ApiRequestError('Your session has expired. Sign in again.', 401, 'UNAUTHENTICATED');
  const organizationId = getActiveOrganizationId();
  if (!organizationId) throw new ApiRequestError('Choose a workspace before continuing.', 400, 'ORGANIZATION_CONTEXT_REQUIRED');
  const requestId = crypto.randomUUID();
  const response = await reach(path, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'X-Request-ID': requestId,
      'X-Correlation-ID': requestId,
      'X-Organization-ID': organizationId,
      'Content-Type': blob.type || fallbackContentType,
    },
    body: blob,
    credentials: 'same-origin',
  });
  const payload = await response.json().catch(() => undefined);
  if (!response.ok) {
    const details = payload && typeof payload === 'object' ? payload as ApiErrorPayload : undefined;
    throw presentApiError(details, response.status);
  }
  if (!payload) throw new Error('The API returned an empty or invalid response.');
  return payload as T;
}

export async function apiPostAudio<T>(path: string, audio: Blob): Promise<T> {
  return apiPostBinary<T>(path, audio, 'audio/webm');
}

/** Authenticated, tenant-pinned media access; never put bearer tokens in an attachment URL. */
async function mediaScope(scope:ApiWriteScope){
  const organizationId=getActiveOrganizationId();
  const {data,error}=await supabase.auth.getSession();
  if(error)throw error;
  if(!data.session?.access_token)throw new ApiRequestError('Your session has expired. Sign in again.',401,'UNAUTHENTICATED');
  if(scope.userId!==data.session.user.id||scope.organizationId!==organizationId||organizationId!==getActiveOrganizationId())
    throw new ApiRequestError('The signed-in account or business changed. Reopen the conversation.',409,'REQUEST_SCOPE_CHANGED');
  const id=crypto.randomUUID();
  return {Authorization:'Bearer '+data.session.access_token,'X-Organization-ID':organizationId,'X-Request-ID':id,'X-Correlation-ID':id};
}
export async function apiSendWhatsAppMedia<T>(attachment:Blob,metadata:{contactId:string;idempotencyKey:string;kind:string;mimeType:string;filename:string;caption:string;voice:boolean},scope:ApiWriteScope):Promise<T>{
  const header=encodeURIComponent(JSON.stringify(metadata));
  if(header.length>6000)throw new ApiRequestError('The attachment name or caption is too long. Shorten it and send again.',400,'WHATSAPP_MEDIA_INVALID',true);
  const headers=await mediaScope(scope);
  const response=await reach('/communications/whatsapp/media/send',{method:'POST',headers:{...headers,Accept:'application/json','Content-Type':'application/octet-stream','X-WhatsApp-Media':header},body:attachment,credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(65000)});
  const payload=await response.json().catch(()=>undefined);
  if(!response.ok)throw presentApiError(payload,response.status);
  if(!payload)throw new Error('Could not confirm the attachment status. Check the conversation before retrying.');
  return payload as T;
}
export async function apiOpenWhatsAppMedia(messageId:string,scope:ApiWriteScope,signal?:AbortSignal):Promise<Blob>{
  const headers=await mediaScope(scope);
  const response=await reach('/communications/whatsapp/media/'+encodeURIComponent(messageId),{method:'GET',headers:{...headers,Accept:'*/*'},credentials:'same-origin',cache:'no-store',signal:signal??AbortSignal.timeout(25000)});
  if(!response.ok){const payload=await response.json().catch(()=>undefined);throw presentApiError(payload,response.status);}
  const blob=await response.blob();
  await mediaScope(scope);signal?.throwIfAborted();
  return blob;
}
