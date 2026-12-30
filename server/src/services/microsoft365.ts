import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export const MS_PROVIDER = 'MICROSOFT_365';
export const MS_CONNECTOR_KEY = 'microsoft-365';
export const MS_NOTICE = 'microsoft-365-business-data-v1';
export const MS_SCOPES = {
  identity: 'User.Read', outlook: 'Mail.Read', send: 'Mail.Send', calendar: 'Calendars.ReadWrite',
  drive: 'Files.Read', excel: 'Files.ReadWrite',
} as const;
type Scope = typeof MS_SCOPES[keyof typeof MS_SCOPES];
export type MicrosoftCapability = 'outlook'|'send'|'calendar'|'drive'|'excel';
export const MICROSOFT_TOOLS = [
  { key: 'microsoft.outlook', label: 'Outlook', scope: MS_SCOPES.outlook, permission: 'communication.read', resource: 'microsoft_outlook' },
  { key: 'microsoft.excel', label: 'Excel', scope: MS_SCOPES.excel, permission: 'organization.read', resource: 'microsoft_excel' },
  { key: 'microsoft.onedrive', label: 'OneDrive', scope: MS_SCOPES.drive, permission: 'organization.read', resource: 'microsoft_onedrive' },
  { key: 'microsoft.calendar', label: 'Microsoft Calendar', scope: MS_SCOPES.calendar, permission: 'work.assign', resource: 'microsoft_calendar' },
] as const;
const CAPABILITIES: readonly MicrosoftCapability[] = ['outlook','send','calendar','drive','excel'];
export const MS_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LOGIN = 'https://login.microsoftonline.com/organizations/oauth2/v2.0';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const ALL_SCOPES = Object.values(MS_SCOPES);
export const msRecord = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export class MicrosoftError extends Error { constructor(readonly code: string, readonly status: number, readonly uncertain = false) { super(code); } }

function safeHttps(url: unknown, path?: string) {
  if (typeof url !== 'string') return null;
  try { const parsed = new URL(url); return (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && ['localhost','127.0.0.1'].includes(parsed.hostname))) &&
    !parsed.username && !parsed.password && !parsed.search && !parsed.hash && (!path || parsed.pathname === path) ? parsed : null; } catch { return null; }
}
export function microsoft365Configured() {
  return Boolean(process.env.MICROSOFT365_CLIENT_ID && process.env.MICROSOFT365_CLIENT_SECRET &&
    safeHttps(process.env.MICROSOFT365_REDIRECT_URI, '/api/microsoft/oauth/callback') && safeHttps(process.env.FRONTEND_URL) &&
    (process.env.BYOC_OAUTH_STATE_SECRET?.length ?? 0) >= 32 &&
    Buffer.from(process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY ?? '', 'base64').length === 32);
}
export function microsoft365Enabled(org?: string) {
  const preview = process.env.PLATFORM_MICROSOFT365_PREVIEW_ORGANIZATION_ID?.trim();
  return microsoft365Configured() && Boolean((preview && org && MS_UUID.test(preview) && org.toLowerCase() === preview.toLowerCase()) ||
    process.env.PLATFORM_MICROSOFT365_ENABLED === 'true');
}
export function msScopes(value: unknown): Scope[] {
  const input = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\s+/) : [];
  const lower = new Set(input.filter((item): item is string => typeof item === 'string').map(item => item.replace(/^https:\/\/graph\.microsoft\.com\//i, '').toLowerCase()));
  return ALL_SCOPES.filter(scope => lower.has(scope.toLowerCase()));
}
export const hasMsScope = (scopes: readonly string[], needed: Scope) =>
  scopes.includes(needed) || needed === MS_SCOPES.drive && scopes.includes(MS_SCOPES.excel);
export function requestedMsScopes(capabilities: unknown, prior: unknown): Scope[] {
  if (!Array.isArray(capabilities) || !capabilities.length || capabilities.some(c => !CAPABILITIES.includes(c)) || new Set(capabilities).size !== capabilities.length)
    throw new MicrosoftError('MICROSOFT_ACCESS_INVALID', 400);
  const result = new Set<Scope>([MS_SCOPES.identity, ...msScopes(prior)]);
  for (const capability of capabilities as MicrosoftCapability[]) {
    result.add(MS_SCOPES[capability]);
    if (capability === 'send') result.add(MS_SCOPES.outlook);
  }
  // Files.ReadWrite already covers the signed-in user's own files. Do not ask twice.
  if (result.has(MS_SCOPES.excel)) result.delete(MS_SCOPES.drive);
  return [...result];
}
export function msGrantsCover(granted: readonly Scope[], requested: readonly Scope[]) {
  return requested.every(scope => hasMsScope(granted, scope));
}
type State = { provider: typeof MS_PROVIDER; organizationId: string; connectionId: string; actorId: string; attemptId: string; nonce: string; expiresAt: number };
export function msSignState(state: State) {
  const secret = process.env.BYOC_OAUTH_STATE_SECRET;
  if (!secret || secret.length < 32) throw new MicrosoftError('MICROSOFT_NOT_CONFIGURED', 503);
  const data = Buffer.from(JSON.stringify(state)).toString('base64url');
  return data + '.' + createHmac('sha256', secret).update(data).digest('base64url');
}
export function msVerifyState(value: unknown): State | null {
  const secret = process.env.BYOC_OAUTH_STATE_SECRET;
  if (!secret || secret.length < 32 || typeof value !== 'string' || value.length > 4096) return null;
  const [data, sig, extra] = value.split('.');
  if (!data || !sig || extra) return null;
  const expected = createHmac('sha256', secret).update(data).digest();
  const got = Buffer.from(sig,'base64url');
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  try {
    const state = JSON.parse(Buffer.from(data,'base64url').toString('utf8')) as State;
    if (state.provider !== MS_PROVIDER || ![state.organizationId, state.connectionId, state.actorId, state.attemptId, state.nonce].every(id => typeof id === 'string' && MS_UUID.test(id)) ||
      !Number.isFinite(state.expiresAt) || state.expiresAt <= Date.now()) return null;
    return state;
  } catch { return null; }
}
export function microsoftAuthorization(input: Omit<State,'provider'|'nonce'|'expiresAt'>, scopes: Scope[]) {
  const state: State = { provider: MS_PROVIDER, ...input, nonce: randomUUID(), expiresAt: Date.now()+600_000 };
  const verifier = randomBytes(48).toString('base64url');
  const url = new URL(LOGIN + '/authorize');
  url.search = new URLSearchParams({ client_id: process.env.MICROSOFT365_CLIENT_ID!, redirect_uri: process.env.MICROSOFT365_REDIRECT_URI!,
    response_type: 'code', response_mode: 'query', prompt: 'select_account', scope: [...scopes, 'offline_access'].join(' '),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: msSignState(state) }).toString();
  return { state, verifier, authorizationUrl: url.toString() };
}
export function microsoftReturnUrl(result: 'pending'|'cancelled'|'retry', attemptId?: string) {
  const origin = safeHttps(process.env.FRONTEND_URL);
  if (!origin) return null;
  const target = new URL('/workspace/settings/connections', origin.origin);
  target.searchParams.set('microsoft', result);
  if (attemptId && MS_UUID.test(attemptId)) target.searchParams.set('microsoft_attempt', attemptId);
  return target.toString();
}
export type MsCredential = { access_token: string; refresh_token: string; expires_at: number; scopes: Scope[] };
async function msToken(params: Record<string,string>, fetcher: typeof fetch, oldRefresh?: string): Promise<MsCredential> {
  let response: Response;
  try { response = await fetcher(LOGIN+'/token', { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: process.env.MICROSOFT365_CLIENT_ID!, client_secret: process.env.MICROSOFT365_CLIENT_SECRET!, ...params }), signal: AbortSignal.timeout(12000) }); }
  catch { throw new MicrosoftError('MICROSOFT_UNAVAILABLE',503); }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new MicrosoftError(data?.error === 'invalid_grant' || data?.error === 'interaction_required' ? 'MICROSOFT_SIGN_IN_AGAIN' : 'MICROSOFT_UNAVAILABLE', data?.error === 'invalid_grant' ? 409 : 503);
  const seconds = Number(data?.expires_in);
  const refresh = typeof data?.refresh_token === 'string' ? data.refresh_token : oldRefresh;
  if (typeof data?.access_token !== 'string' || !data.access_token || !refresh || !Number.isFinite(seconds) || seconds < 60 || seconds > 86400 ||
    String(data?.token_type).toLowerCase() !== 'bearer' || !msScopes(data?.scope).includes(MS_SCOPES.identity))
    throw new MicrosoftError('MICROSOFT_INVALID_GRANT',409);
  return { access_token: data.access_token, refresh_token: refresh, expires_at: Date.now()+seconds*1000, scopes: msScopes(data.scope) };
}
export const exchangeMicrosoft = (code: string, codeVerifier: string, scopes: Scope[], fetcher = fetch) =>
  msToken({ grant_type: 'authorization_code', code, code_verifier: codeVerifier, redirect_uri: process.env.MICROSOFT365_REDIRECT_URI!,
    scope: [...scopes,'offline_access'].join(' ') },fetcher);
export const refreshMicrosoft = (credential: MsCredential, fetcher = fetch) =>
  msToken({ grant_type: 'refresh_token', refresh_token: credential.refresh_token, scope: [...credential.scopes,'offline_access'].join(' ') },fetcher,credential.refresh_token);
export function microsoftCredential(raw: Record<string,unknown>): MsCredential {
  if (typeof raw.access_token !== 'string' || !raw.access_token || typeof raw.refresh_token !== 'string' || !raw.refresh_token ||
    typeof raw.expires_at !== 'number' || !Number.isFinite(raw.expires_at) || !msScopes(raw.scopes).includes(MS_SCOPES.identity))
    throw new MicrosoftError('MICROSOFT_SIGN_IN_AGAIN',409);
  return { access_token: raw.access_token, refresh_token: raw.refresh_token, expires_at: raw.expires_at, scopes: msScopes(raw.scopes) };
}
export function msId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9_!={}-][a-z0-9_!={}-]{0,511}$/i.test(value)) throw new MicrosoftError('MICROSOFT_INPUT_INVALID',400);
  return encodeURIComponent(value);
}
const short = (value: unknown, max = 1000) => typeof value === 'string' ? value.slice(0,max) : '';
const object = (value: unknown) => msRecord(value);
const values = (value: unknown) => Array.isArray(value) ? value : [];
const mailAddress = (value: unknown) => typeof value === 'string' && /^[^\s@<>\x00-\x1f]+@[^\s@<>\x00-\x1f]+\.[^\s@<>\x00-\x1f]+$/.test(value) && value.length <= 254 ? value.toLowerCase() : '';
export const msMailbox = mailAddress;

export function microsoftGraph(token: string, fetcher = fetch) {
  async function call(path: string, method='GET', body?: unknown, headers: Record<string,string>={}, next?: string, expectedStatus?:number) {
    const base = new URL(GRAPH + path);
    const url = next ? new URL(next) : base;
    // A provider-controlled paging link is never an arbitrary network destination.
    if (url.origin !== 'https://graph.microsoft.com' || !url.pathname.startsWith('/v1.0/me/') && url.pathname !== '/v1.0/me' ||
      (next && url.pathname !== base.pathname) || url.username || url.password || url.hash)
      throw new MicrosoftError('MICROSOFT_UNAVAILABLE',503);
    let response: Response;
    try {
      response = await fetcher(url, {method,redirect:'error',headers:{ authorization:'Bearer '+token, accept:'application/json',
        ...(body === undefined ? {} : {'content-type':'application/json'}), ...headers },body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
    } catch { throw new MicrosoftError('MICROSOFT_UNAVAILABLE',503,method!=='GET'); }
    if (!response.ok) {
      if (response.status===401 || response.status===403) throw new MicrosoftError('MICROSOFT_SCOPE_OR_ACCESS_ENDED',409);
      if (response.status===404) throw new MicrosoftError('MICROSOFT_RECORD_NOT_FOUND',404);
      if (response.status===412 || response.status===409) throw new MicrosoftError('MICROSOFT_RECORD_CHANGED',409);
      if (response.status===400) throw new MicrosoftError('MICROSOFT_REQUEST_REJECTED',400);
      if (response.status===429) throw new MicrosoftError('MICROSOFT_RATE_LIMITED',429);
      throw new MicrosoftError('MICROSOFT_UNAVAILABLE',503,method!=='GET');
    }
    if(expectedStatus&&response.status!==expectedStatus)throw new MicrosoftError('MICROSOFT_WRITE_NOT_CONFIRMED',409,true);
    if ([202,204].includes(response.status)) return null;
    const data = await response.json().catch(() => null);
    if (!data || typeof data!=='object') throw new MicrosoftError('MICROSOFT_UNAVAILABLE',503,method!=='GET');
    return data;
  }
  const query = (params: Record<string,string>) => '?' + new URLSearchParams(params);
  async function page(path: string) {
    const records: any[] = [];
    let next: string|undefined;
    // Bounded live reads. Stop at the provider's actual page boundary.
    for (let i=0;i<3;i++) {
      const data=await call(path,'GET',undefined,{},next);
      if (!Array.isArray(data?.value)) throw new MicrosoftError('MICROSOFT_UNAVAILABLE',503);
      records.push(...data.value);
      next=typeof data['@odata.nextLink']==='string'?data['@odata.nextLink']:undefined;
      if (!next) break;
    }
    return {records,incomplete:Boolean(next)};
  }
  const messageFields = 'id,subject,from,replyTo,toRecipients,receivedDateTime,sentDateTime,bodyPreview,body,hasAttachments';
  const message = (raw: any, full: boolean) => {
    const replyTo=values(raw?.replyTo).map(rec=>mailAddress(rec?.emailAddress?.address));
    const from=mailAddress(raw?.from?.emailAddress?.address);
    const replyAddress=replyTo.length===1?replyTo[0]:replyTo.length===0?from:'';
    return {id:short(raw?.id,512),subject:short(raw?.subject,300),from,fromName:short(raw?.from?.emailAddress?.name,180),
      to:values(raw?.toRecipients).slice(0,20).map(rec=>mailAddress(rec?.emailAddress?.address)).filter(Boolean),
      when:short(raw?.receivedDateTime||raw?.sentDateTime,64),preview:short(raw?.bodyPreview,400),
      body: full && String(raw?.body?.contentType).toLowerCase()==='text'?short(raw?.body?.content,100000):'',
      replyTo:replyAddress,hasAttachments:raw?.hasAttachments===true};
  };
  const plain = { Prefer: 'outlook.body-content-type="text", IdType="ImmutableId"' };
  const folder = (sent: boolean) => '/me/mailFolders/' + (sent?'sentitems':'inbox') + '/messages';
  async function defaultDrive() {
    const d=await call('/me/drive'+query({'$select':'id,driveType'}));
    if (typeof d?.id!=='string'||d.driveType!=='business') throw new MicrosoftError('MICROSOFT_BUSINESS_DRIVE_REQUIRED',409);
    return d.id as string;
  }
  const driveFields='id,name,size,file,folder,remoteItem,parentReference,webUrl,lastModifiedDateTime';
  async function driveItem(id: string, expectedDrive?: string) {
    const owner=expectedDrive??await defaultDrive();
    const raw=await call('/me/drive/items/'+msId(id)+query({'$select':driveFields}));
    if (!raw || raw.remoteItem || raw.parentReference?.driveId!==owner || raw.id!==id) throw new MicrosoftError('MICROSOFT_RECORD_NOT_FOUND',404);
    return raw;
  }
  function file(raw: any) {
    let url='';
    try {const u=new URL(String(raw.webUrl??''));if(u.protocol==='https:'&& !u.username&&!u.password&&(/\.sharepoint\.com$/i.test(u.hostname)||/\.sharepoint\.us$/i.test(u.hostname))) url=u.toString();}catch{}
    return {id:short(raw.id,512),name:short(raw.name,300),folder:Boolean(raw.folder),excel:Boolean(raw.file)&&/\.xlsx$/i.test(String(raw.name)),size:typeof raw.size==='number'?raw.size:0,modified:short(raw.lastModifiedDateTime,64),webUrl:url};
  }
  const workbook = (id:string) => '/me/drive/items/'+msId(id)+'/workbook';
  const position = (raw: any) => {
    const dateTime=short(raw?.dateTime,64);
    // We request UTC explicitly. Graph returns its dateTimeTimeZone with no suffix.
    if (!dateTime || (raw?.timeZone??'UTC')!=='UTC') return '';
    const instant=Date.parse(/Z$|[+-]\d\d:\d\d$/.test(dateTime)?dateTime:dateTime+'Z');
    return Number.isFinite(instant)?new Date(instant).toISOString():'';
  };
  const eventFields='id,subject,start,end,isAllDay,isOrganizer,isCancelled,sensitivity,attendees,type,location,body,transactionId';
  const asEvent=(raw:any)=>{
    const hidden=String(raw?.sensitivity).toLowerCase()!=='normal';
    const start=position(raw?.start),end=position(raw?.end);
    if(!raw?.id||!start||!end||raw.isCancelled)return null;
    const etag=short(raw['@odata.etag'],256);
    const own=raw.isOrganizer===true && raw.type==='singleInstance' && Array.isArray(raw.attendees) && raw.attendees.length===0 &&
      !hidden && raw.isAllDay!==true && Boolean(etag);
    return {id:short(raw.id,512),title:hidden?'Busy':short(raw.subject,250)||'No title',start,end,
      allDay:raw.isAllDay===true,location:hidden?'':short(raw.location?.displayName,250),notes:hidden||String(raw.body?.contentType).toLowerCase()!=='text'?'':short(raw.body?.content,4000),
      canEdit:own,etag:own?etag:''};
  };
  const utc={ Prefer: 'outlook.timezone="UTC", outlook.body-content-type="text", IdType="ImmutableId"' };
  const eventBody=(input: EventInput) => ({subject:input.title,start:{dateTime:input.start.slice(0,-1),timeZone:'UTC'},end:{dateTime:input.end.slice(0,-1),timeZone:'UTC'},
    isAllDay:false,location:{displayName:input.location},body:{contentType:'text',content:input.notes}});
  async function editable(id:string, expectedEtag:string) {
    const raw=await call('/me/calendar/events/'+msId(id)+query({'$select':eventFields}),'GET',undefined,utc);
    const event=asEvent(raw);
    if(!event?.canEdit) throw new MicrosoftError('MICROSOFT_EVENT_LOCKED',409);
    if(event.etag!==expectedEtag) throw new MicrosoftError('MICROSOFT_RECORD_CHANGED',409);
    return event;
  }
  return {
    async identity() {
      const user=await call('/me'+query({'$select':'id,userPrincipalName,mail,displayName'}));
      if (typeof user?.id!=='string'||!user.id||!mailAddress(user.userPrincipalName)) throw new MicrosoftError('MICROSOFT_INVALID_GRANT',409);
      // Graph verified subject and UPN; no browser-provided account names or decoded/unverified JWT claims.
      return {subject:user.id as string,principal:mailAddress(user.userPrincipalName),email:mailAddress(user.mail)||mailAddress(user.userPrincipalName)};
    },
    async messages(sent:boolean) {
      const path=folder(sent)+query({'$select':messageFields.replace(',body,',','),'$orderby':(sent?'sentDateTime':'receivedDateTime')+' desc','$top':'30'});
      // Inbox/sent head only. Polling visible tool reads the newest messages automatically.
      const data=await call(path,'GET',undefined,plain);
      return {messages:values(data?.value).map(raw=>message(raw,false)),incomplete:Boolean(data?.['@odata.nextLink'])};
    },
    async message(id:string,sent:boolean) {return message(await call(folder(sent)+'/'+msId(id)+query({'$select':messageFields}),'GET',undefined,plain),true);},
    async send(to:string,subject:string,body:string) {
      await call('/me/sendMail','POST',{message:{subject,body:{contentType:'Text',content:body},toRecipients:[{emailAddress:{address:to}}]},saveToSentItems:true},{},undefined,202);
    },
    async reply(id:string,body:string) {await call(folder(false)+'/'+msId(id)+'/reply','POST',{comment:body},{},undefined,202);},
    async files(parent?:string) {
      const drive=await defaultDrive();
      if(parent) {const f=await driveItem(parent,drive);if(!f.folder)throw new MicrosoftError('MICROSOFT_RECORD_NOT_FOUND',404);}
      const result=await page((parent?'/me/drive/items/'+msId(parent):'/me/drive/root')+'/children'+query({'$select':driveFields,'$top':'100'}));
      return {files:result.records.filter(raw=>!raw.remoteItem && raw.parentReference?.driveId===drive).map(file),incomplete:result.incomplete};
    },
    async selectFile(id:string) {const raw=await driveItem(id);if(!raw.file||raw.folder)throw new MicrosoftError('MICROSOFT_RECORD_NOT_FOUND',404);return file(raw);},
    async worksheets(id:string) {
      const raw=await driveItem(id);
      if(!raw.file||!/\.xlsx$/i.test(raw.name))throw new MicrosoftError('MICROSOFT_WORKBOOK_REQUIRED',409);
      const result=await page(workbook(id)+'/worksheets'+query({'$select':'id,name','$top':'50'}));
      return {worksheets:result.records.map(raw=>({id:short(raw.id,512),name:short(raw.name,100)})),incomplete:result.incomplete};
    },
    async cells(id:string,sheet:string,range:string) {
      const file=await driveItem(id);if(!file.file||!/\.xlsx$/i.test(file.name))throw new MicrosoftError('MICROSOFT_WORKBOOK_REQUIRED',409);
      const addr=msRange(range);
      if(!addr) throw new MicrosoftError('MICROSOFT_RANGE_INVALID',400);
      const raw=await call(workbook(id)+'/worksheets/'+msId(sheet)+"/range(address='"+addr+"')");
      if(!Array.isArray(raw?.values)||!Array.isArray(raw?.formulas))throw new MicrosoftError('MICROSOFT_UNAVAILABLE',503);
      return {range:addr,values:raw.values,formulas:raw.formulas};
    },
    async changeCell(id:string,sheet:string,address:string,prior:CellValue,value:CellValue) {
      const file=await driveItem(id);if(!file.file||!/\.xlsx$/i.test(file.name))throw new MicrosoftError('MICROSOFT_WORKBOOK_REQUIRED',409);
      const addr=msRange(address);
      if(!addr||addr.includes(':'))throw new MicrosoftError('MICROSOFT_RANGE_INVALID',400);
      const path=workbook(id)+'/worksheets/'+msId(sheet)+"/range(address='"+addr+"')";
      const before=await call(path);
      if (!Array.isArray(before?.formulas?.[0]) || before?.values?.[0]?.[0]!==prior || typeof before?.formulas?.[0]?.[0]==='string' && before.formulas[0][0].startsWith('='))
        throw new MicrosoftError('MICROSOFT_RECORD_CHANGED',409);
      await call(path,'PATCH',{values:[[value]]});
      const after=await call(path);
      if(after?.values?.[0]?.[0]!==value)throw new MicrosoftError('MICROSOFT_WRITE_NOT_CONFIRMED',409,true);
      return {value};
    },
    async calendar(start:string,end:string) {
      const path='/me/calendarView'+query({startDateTime:start,endDateTime:end,'$select':eventFields,'$top':'50'});
      // calendarView's next link may contain provider-defined query state. Never follow it to another path.
      const events:any[]=[];let next:string|undefined;
      for(let i=0;i<3;i++){const data=await call(path,'GET',undefined,utc,next);events.push(...values(data?.value));next=typeof data?.['@odata.nextLink']==='string'?data['@odata.nextLink']:undefined;if(!next)break;}
      return {events:events.map(asEvent).filter(Boolean),incomplete:Boolean(next)};
    },
    async createEvent(input:EventInput,attemptId:string) {
      return asEvent(await call('/me/calendar/events','POST',{...eventBody(input),transactionId:attemptId},utc));
    },
    async changeEvent(id:string,etag:string,input:EventInput) {
      await editable(id,etag);
      return asEvent(await call('/me/calendar/events/'+msId(id),'PATCH',eventBody(input),{...utc,'if-match':etag}));
    },
    async removeEvent(id:string,etag:string) {
      await editable(id,etag);
      await call('/me/calendar/events/'+msId(id),'DELETE',undefined,{...utc,'if-match':etag},undefined,204);
    },
  };
}

type CellValue = string|number|boolean;
export function msCellValue(v:unknown): v is CellValue {return typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v)||typeof v==='string'&&v.length<=5000&&!/^[\s]*[=+\-@]/.test(v)&&!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v);}
const coordinate=(input:string)=>{const m=/^([A-Z]{1,3})([1-9][0-9]{0,6})$/.exec(input);if(!m)return null;const col=[...m[1]].reduce((a,b)=>a*26+b.charCodeAt(0)-64,0);const row=Number(m[2]);return col<=16384&&row<=1048576?{col,row}:null;};
export function msRange(value:unknown): string|null {
  if(typeof value!=='string')return null;const range=value.trim().toUpperCase();const [start,end,extra]=range.split(':');
  if(extra!==undefined||!start||end==='')return null;const a=coordinate(start),b=coordinate(end??start);
  if(!a||!b||b.col<a.col||b.row<a.row||b.col-a.col>=26||b.row-a.row>=50)return null;return range;
}
export type EventInput={title:string;start:string;end:string;location:string;notes:string};
export function msEventInput(value:unknown):EventInput|null {
  const v=object(value),title=short(v.title,250).trim(),location=short(v.location,250),notes=short(v.notes,4000);
  const dateValid=(x:string)=>{const day=x.slice(0,10);const parsed=Date.parse(day);return Number.isFinite(parsed)&&new Date(parsed).toISOString().slice(0,10)===day;};
  const instant=(x:unknown)=>typeof x==='string'&&dateValid(x)&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(x)&&Number.isFinite(Date.parse(x))?new Date(x).toISOString():'';
  const start=instant(v.start),end=instant(v.end);
  return title&&start&&end&&end>start&&Date.parse(end)-Date.parse(start)<=31*86400000?{title,start,end,location,notes}:null;
}
