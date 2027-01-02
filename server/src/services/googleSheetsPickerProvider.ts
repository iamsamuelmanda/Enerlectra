import { previewOrganizationAllowed } from './googlePreviewOrganizations.js';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { decryptConnectorCredentials, encryptConnectorCredentials } from './integrationCredentialVault.js';

export const SHEETS_PICKER_SCOPE='https://www.googleapis.com/auth/drive.file';
const mime='application/vnd.google-apps.spreadsheet';
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const fileId=/^[a-zA-Z0-9_-]{12,128}$/;
const auth='https://accounts.google.com/o/oauth2/v2/auth';
const token='https://oauth2.googleapis.com/token';
const keys='https://www.googleapis.com/oauth2/v3/certs';
const drive='https://www.googleapis.com/drive/v3/files/';
const sheets='https://sheets.googleapis.com/v4/spreadsheets/';
const oauthClientPattern=/^[A-Za-z0-9-]{8,160}\.apps\.googleusercontent\.com$/;
const cryptoBits=()=>randomBytes(32).toString('base64url');
type Json=Record<string,unknown>;
type Method='GET'|'POST';
type Fetch=typeof fetch;
type Config={clientId:string;clientSecret:string;redirectUri:string};
type Bound={org:string;connection:string;subject:string;version:string};
type Tab={id:number;title:string;rowCount:number;columnCount:number};
const asJson=(input:unknown):Json=>input&&typeof input==='object'&&!Array.isArray(input)?input as Json:{};
function fail(code:string):never{throw new Error(code);}
export function sheetsPickerEnabled(organizationId:string, env=process.env) {
  return (env.PLATFORM_GOOGLE_SHEETS_PICKER_ENABLED === 'true' && uuid.test(organizationId)) ||
    previewOrganizationAllowed(organizationId, env.PLATFORM_GOOGLE_SHEETS_PICKER_PREVIEW_ORGANIZATION_ID,
      env.PLATFORM_GOOGLE_SHEETS_PICKER_PREVIEW_ORGANIZATION_IDS);
}
export function getSheetsPickerConfig(env=process.env):Config|null {
 const clientId=env.GOOGLE_SHEETS_PICKER_CLIENT_ID,clientSecret=env.GOOGLE_SHEETS_PICKER_CLIENT_SECRET,
       redirectUri=env.GOOGLE_SHEETS_PICKER_REDIRECT_URI;
 if(!clientId||!oauthClientPattern.test(clientId)||clientId===env.GOOGLE_CLIENT_ID||clientId===env.GOOGLE_WORKSPACE_CLIENT_ID||clientId===env.GOOGLE_OAUTH_CLIENT_ID||!clientSecret||!redirectUri)return null;
 try{
  const u=new URL(redirectUri);
  if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.pathname!=='/api/integrations/connections/oauth/google-sheets-picker/callback')return null;
  return {clientId,clientSecret,redirectUri:u.href};
 }catch{return null;}
}
export function getSheetsPickerPublicConfig(env=process.env){
 const config=getSheetsPickerConfig(env), key=env.GOOGLE_SHEETS_PICKER_PUBLIC_KEY, projectNumber=env.GOOGLE_SHEETS_PICKER_PROJECT_NUMBER;
 if(!config||!key||!/^AIza[0-9A-Za-z_-]{30,45}$/.test(key)||!projectNumber||!/^\d{5,25}$/.test(projectNumber)||
    !config.clientId.startsWith(projectNumber+'-')||env.GOOGLE_CLIENT_ID?.startsWith(projectNumber+'-'))return null;
 return {clientId:config.clientId,key,projectNumber};
}
export function beginSheetsPickerGrant(config:Config, state:string, subject:string) {
 const verifier=cryptoBits(), nonce=cryptoBits();
 const url=new URL(auth);
 url.search=new URLSearchParams({client_id:config.clientId,redirect_uri:config.redirectUri,response_type:'code',access_type:'offline',
  prompt:'consent',include_granted_scopes:'false',scope:'openid '+SHEETS_PICKER_SCOPE,state,nonce,login_hint:subject,
  code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')}).toString();
 return {authorizationUrl:url.href,verifier,nonce};
}
function acceptsScopes(scope:unknown,initial:boolean) {
 if(typeof scope!=='string')return false;
 const members=new Set(scope.trim().split(/\s+/));
 return members.has(SHEETS_PICKER_SCOPE)&&(!initial||members.has('openid'))&&
  Array.from(members).every(s=>s==='openid'||s===SHEETS_PICKER_SCOPE);
}
function approvedEndpoint(method:Method,url:URL) {
 if(url.protocol!=='https:'||url.username||url.password||url.hash)return false;
 if(url.href===token)return method==='POST';
 if(url.href===keys)return method==='GET';
 if(url.origin==='https://www.googleapis.com')return method==='GET'&&/^\/drive\/v3\/files\/[\w-]{12,128}$/.test(url.pathname)&&
   url.searchParams.size===2&&url.searchParams.get('fields')==='id,mimeType,trashed,isAppAuthorized'&&url.searchParams.get('supportsAllDrives')==='true';
 if(url.origin==='https://sheets.googleapis.com'){
  if(url.pathname==='/v4/spreadsheets')return method==='POST'&&url.searchParams.size===1&&url.searchParams.get('fields')==='spreadsheetId';
  if(/^\/v4\/spreadsheets\/[\w-]{12,128}:batchUpdate$/.test(url.pathname))return method==='POST'&&!url.search;
  if(/^\/v4\/spreadsheets\/[\w-]{12,128}\/values:batch(Get|Update)ByDataFilter$/.test(url.pathname))return method==='POST'&&!url.search;
  return method==='GET'&&/^\/v4\/spreadsheets\/[\w-]{12,128}$/.test(url.pathname)&&url.searchParams.size===1&&
    url.searchParams.get('fields')==='spreadsheetId,properties(title),sheets(properties(sheetId,title,hidden,sheetType,gridProperties(rowCount,columnCount)))';
 }
 return false;
}
async function google(fetcher:Fetch,method:Method,url:URL,body?:URLSearchParams|Json,bearer?:string) {
 if(!approvedEndpoint(method,url))return fail('SHEETS_PICKER_ENDPOINT_DENIED');
 const headers:Record<string,string>={Accept:'application/json'};
 if(bearer)headers.Authorization='Bearer '+bearer;
 if(body)headers['Content-Type']=body instanceof URLSearchParams?'application/x-www-form-urlencoded':'application/json';
 let response:Response;
 try{response=await fetcher(url.href,{method,headers,body:body instanceof URLSearchParams?body.toString():body?JSON.stringify(body):undefined,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(9000)});}
 catch{return fail('SHEETS_PICKER_PROVIDER_UNAVAILABLE');}
 if(!response.ok)return fail([401,403,404].includes(response.status)?'SHEETS_PICKER_PROVIDER_ACCESS_DENIED':'SHEETS_PICKER_PROVIDER_UNAVAILABLE');
 try{return asJson(await response.json());}catch{return fail('SHEETS_PICKER_INVALID_RESPONSE');}
}
async function verifiedSubject(fetcher:Fetch, idToken:unknown, expected:{clientId:string;nonce:string;subject:string}) {
 if(typeof idToken!=='string'||idToken.length>12000)return fail('SHEETS_PICKER_IDENTITY_REJECTED');
 const [head,payload,signature,extra]=idToken.split('.');
 if(!head||!payload||!signature||extra!==undefined)return fail('SHEETS_PICKER_IDENTITY_REJECTED');
 let header:Json, claims:Json;
 try{
  header=asJson(JSON.parse(Buffer.from(head,'base64url').toString()));
  claims=asJson(JSON.parse(Buffer.from(payload,'base64url').toString()));
 }catch{return fail('SHEETS_PICKER_IDENTITY_REJECTED');}
 const now=Date.now()/1000;
 if(header.alg!=='RS256'||typeof header.kid!=='string'||claims.aud!==expected.clientId||
   (claims.azp!==undefined&&claims.azp!==expected.clientId)||
   !['accounts.google.com','https://accounts.google.com'].includes(String(claims.iss))||
   claims.nonce!==expected.nonce||claims.sub!==expected.subject||typeof claims.exp!=='number'||claims.exp<=now||
   typeof claims.iat!=='number'||claims.iat>now+60||claims.iat<now-900)
  return fail('SHEETS_PICKER_IDENTITY_REJECTED');
 const jwks=await google(fetcher,'GET',new URL(keys));
 try{
  const jwk=Array.isArray(jwks.keys)?jwks.keys.map(asJson).find(k=>k.kid===header.kid&&k.kty==='RSA'&&k.alg==='RS256'&&k.use==='sig'):null;
  if(!jwk||!verify('RSA-SHA256',Buffer.from(head+'.'+payload),createPublicKey({key:jwk as import('node:crypto').JsonWebKey,format:'jwk'}),Buffer.from(signature,'base64url')))throw new Error();
 }catch{return fail('SHEETS_PICKER_IDENTITY_REJECTED');}
 return expected.subject;
}
export async function finishSheetsPickerGrant(config:Config,input:{code:string;verifier:string;nonce:string;binding:Bound;dataUseConsent?:{version?:string;actor_id?:string;accepted_at?:string}},fetcher:Fetch=fetch) {
 if(!input.code||input.code.length>4096 || !/^[A-Za-z0-9_-]{43}$/.test(input.verifier))return fail('SHEETS_PICKER_CODE_REJECTED');
 const body=await google(fetcher,'POST',new URL(token),new URLSearchParams({client_id:config.clientId,client_secret:config.clientSecret,
  grant_type:'authorization_code',code:input.code,code_verifier:input.verifier,redirect_uri:config.redirectUri}));
 if(!acceptsScopes(body.scope,true)||typeof body.refresh_token!=='string'||!body.refresh_token||typeof body.access_token!=='string'||
   typeof body.token_type!=='string'||body.token_type.toLowerCase()!=='bearer')return fail('SHEETS_PICKER_SCOPE_REJECTED');
 await verifiedSubject(fetcher,body.id_token,{clientId:config.clientId,nonce:input.nonce,subject:input.binding.subject});
 return encryptConnectorCredentials({type:'google-sheets-picker-v1',clientId:config.clientId,binding:input.binding,refreshToken:body.refresh_token,...(input.dataUseConsent?{dataUseConsent:input.dataUseConsent}:{})});
}
async function access(config:Config,sealed:string,expected:Bound,fetcher:Fetch) {
 const secret=decryptConnectorCredentials(sealed), bind=asJson(secret.binding);
 if(secret.type!=='google-sheets-picker-v1'||secret.clientId!==config.clientId||
     bind.org!==expected.org||bind.connection!==expected.connection||bind.subject!==expected.subject||bind.version!==expected.version||
     typeof secret.refreshToken!=='string'||!secret.refreshToken)return fail('SHEETS_PICKER_GRANT_REJECTED');
 const body=await google(fetcher,'POST',new URL(token),new URLSearchParams({client_id:config.clientId,client_secret:config.clientSecret,
  grant_type:'refresh_token',refresh_token:secret.refreshToken}));
 if(!acceptsScopes(body.scope,false) || typeof body.access_token!=='string'||!body.access_token||
   typeof body.token_type!=='string'||body.token_type.toLowerCase()!=='bearer')return fail('SHEETS_PICKER_SCOPE_REJECTED');
 return body.access_token;
}
async function readMetadata(id:string,bearer:string,fetcher:Fetch) {
 const file=new URL(drive+id);
 file.search=new URLSearchParams({fields:'id,mimeType,trashed,isAppAuthorized',supportsAllDrives:'true'}).toString();
 const metadata=await google(fetcher,'GET',file,undefined,bearer);
 if(metadata.id!==id||metadata.isAppAuthorized!==true||metadata.trashed!==false||metadata.mimeType!==mime)return fail('SHEETS_PICKER_FILE_NOT_AUTHORIZED');
 const url=new URL(sheets+id);
 url.searchParams.set('fields','spreadsheetId,properties(title),sheets(properties(sheetId,title,hidden,sheetType,gridProperties(rowCount,columnCount)))');
 const book=await google(fetcher,'GET',url,undefined,bearer), title=asJson(book.properties).title;
 if(book.spreadsheetId!==id||typeof title!=='string'||title.length>500||!Array.isArray(book.sheets)||book.sheets.length>500)return fail('SHEETS_PICKER_INVALID_RESPONSE');
 const tabs:Tab[]=[];
 for(const s of book.sheets){
  const p=asJson(asJson(s).properties), g=asJson(p.gridProperties);
  if(p.sheetType!=='GRID'||(p.hidden!==undefined&&p.hidden!==false)||typeof p.sheetId!=='number'||!Number.isSafeInteger(p.sheetId)||
     p.sheetId<0||typeof p.title!=='string'||!p.title.trim()||p.title.length>100||/[\x00-\x1f\x7f]/.test(p.title)||
     typeof g.rowCount!=='number'||!Number.isSafeInteger(g.rowCount)||g.rowCount<2||
     typeof g.columnCount!=='number'||!Number.isSafeInteger(g.columnCount)||g.columnCount<1)continue;
  if(tabs.some(tab=>tab.id===p.sheetId))return fail('SHEETS_PICKER_INVALID_RESPONSE');
  tabs.push({id:p.sheetId,title:p.title,rowCount:g.rowCount,columnCount:g.columnCount});
 }
 return {id,title,tabs};
}
export async function listAuthorizedSheetsPickerTabs(config:Config,input:{sealed:string;binding:Bound;fileId:string},fetcher:Fetch=fetch) {
 if(!fileId.test(input.fileId))return fail('SHEETS_PICKER_INVALID_FILE');
 return readMetadata(input.fileId,await access(config,input.sealed,input.binding,fetcher),fetcher);
}
/** Caller must have atomically claimed the tenant/actor/file/tab-bound receipt before invoking. */
export async function readAuthorizedSheetsPickerTab(config:Config,input:{sealed:string;binding:Bound;fileId:string;sheetId:number},fetcher:Fetch=fetch) {
 if(!fileId.test(input.fileId)||!Number.isSafeInteger(input.sheetId)||input.sheetId<0)return fail('SHEETS_PICKER_INVALID_SELECTION');
 const bearer=await access(config,input.sealed,input.binding,fetcher);
 const metadata=await readMetadata(input.fileId,bearer,fetcher);
 const tab=metadata.tabs.find(t=>t.id===input.sheetId);
 if(!tab)return fail('SHEETS_PICKER_INVALID_SELECTION');
 const rowEnd=Math.min(101,tab.rowCount),columnEnd=Math.min(26,tab.columnCount);
 const gridRange={sheetId:tab.id,startRowIndex:0,endRowIndex:rowEnd,startColumnIndex:0,endColumnIndex:columnEnd};
 const result=await google(fetcher,'POST',new URL(sheets+metadata.id+'/values:batchGetByDataFilter'),
  {dataFilters:[{gridRange}],majorDimension:'ROWS',valueRenderOption:'FORMATTED_VALUE'},bearer);
 if(result.spreadsheetId!==metadata.id||!Array.isArray(result.valueRanges)||result.valueRanges.length!==1)return fail('SHEETS_PICKER_INVALID_RESPONSE');
 const match=asJson(result.valueRanges[0]), responseFilters=match.dataFilters;
 const returned=Array.isArray(responseFilters)&&responseFilters.length===1?asJson(asJson(responseFilters[0]).gridRange):{};
 if(returned.sheetId!==gridRange.sheetId||(returned.startRowIndex??0)!==0||(returned.startColumnIndex??0)!==0||
   returned.endRowIndex!==rowEnd||returned.endColumnIndex!==columnEnd)return fail('SHEETS_PICKER_INVALID_RESPONSE');
 const values=asJson(match.valueRange).values ?? [];
 if(!Array.isArray(values)||values.length>rowEnd||values.some(row=>!Array.isArray(row)||row.length>columnEnd||
   row.some(cell=>typeof cell!=='string'||cell.length>500)))return fail('SHEETS_PICKER_INVALID_RESPONSE');
 return {id:metadata.id,title:metadata.title,tab:{id:tab.id,title:tab.title},values,rowEnd,columnEnd};
}

const LIVE_COLUMNS=52, LIVE_ROW_STEP=200, LIVE_ROW_MAX=2000, CELL_MAX=5000;
type Grid={sheetId:number;startRowIndex:number;endRowIndex:number;startColumnIndex:number;endColumnIndex:number};
async function readGrid(fetcher:Fetch,bearer:string,id:string,gridRange:Grid) {
 const result=await google(fetcher,'POST',new URL(sheets+id+'/values:batchGetByDataFilter'),
  {dataFilters:[{gridRange}],majorDimension:'ROWS',valueRenderOption:'FORMATTED_VALUE'},bearer);
 if(result.spreadsheetId!==id||!Array.isArray(result.valueRanges)||result.valueRanges.length!==1)return fail('SHEETS_PICKER_INVALID_RESPONSE');
 const values=asJson(asJson(result.valueRanges[0]).valueRange).values ?? [];
 const rows=gridRange.endRowIndex-gridRange.startRowIndex, columns=gridRange.endColumnIndex-gridRange.startColumnIndex;
 if(!Array.isArray(values)||values.length>rows||values.some(row=>!Array.isArray(row)||row.length>columns))return fail('SHEETS_PICKER_INVALID_RESPONSE');
 return values.map(row=>(row as unknown[]).map(cell=>typeof cell==='string'?cell.slice(0,CELL_MAX):cell==null?'':String(cell).slice(0,CELL_MAX)));
}
/** Live read of any visible tab in a spreadsheet the Google account chose for this app. */
export async function readLiveSheetsPickerTab(config:Config,input:{sealed:string;binding:Bound;fileId:string;sheetId?:number|null;rows?:number},fetcher:Fetch=fetch) {
 if(!fileId.test(input.fileId)||(input.sheetId!=null&&(!Number.isSafeInteger(input.sheetId)||input.sheetId<0)))return fail('SHEETS_PICKER_INVALID_SELECTION');
 const bearer=await access(config,input.sealed,input.binding,fetcher);
 const metadata=await readMetadata(input.fileId,bearer,fetcher);
 if(!metadata.tabs.length)return fail('SHEETS_PICKER_NO_TABS');
 const tab=input.sheetId==null?metadata.tabs[0]:metadata.tabs.find(t=>t.id===input.sheetId);
 if(!tab)return fail('SHEETS_PICKER_INVALID_SELECTION');
 const wanted=Math.min(LIVE_ROW_MAX,Math.max(LIVE_ROW_STEP,Math.ceil((Number.isSafeInteger(input.rows)?input.rows!:LIVE_ROW_STEP)/LIVE_ROW_STEP)*LIVE_ROW_STEP));
 const rowEnd=Math.min(wanted,tab.rowCount),columnEnd=Math.min(LIVE_COLUMNS,tab.columnCount);
 const values=await readGrid(fetcher,bearer,metadata.id,{sheetId:tab.id,startRowIndex:0,endRowIndex:rowEnd,startColumnIndex:0,endColumnIndex:columnEnd});
 // Google leaves out empty rows at the end. A new sheet has 1,000 of them, so look for rows with something in
 // them before offering more. A full page already shows that the sheet carries on.
 const last=Math.min(LIVE_ROW_MAX,tab.rowCount);
 const more=rowEnd<last&&(values.length>=rowEnd||(await readGrid(fetcher,bearer,metadata.id,
  {sheetId:tab.id,startRowIndex:rowEnd,endRowIndex:last,startColumnIndex:0,endColumnIndex:columnEnd})).some(row=>row.some(cell=>cell!=='')));
 return {id:metadata.id,title:metadata.title,tabs:metadata.tabs.map(t=>({id:t.id,title:t.title})),
  tab:{id:tab.id,title:tab.title,rowCount:tab.rowCount,columnCount:tab.columnCount},values,rowEnd,columnEnd,
  more};
}
/**
 * Write one row segment (a single cell edit, or a new row) to a chosen spreadsheet.
 * The cells must still hold `expected` in Google Sheets, so a change made there
 * meanwhile is never overwritten; the saved, formatted values are read back.
 */
export async function writeSheetsPickerCells(config:Config,input:{sealed:string;binding:Bound;fileId:string;sheetId:number;row:number;column:number;
 values:string[];expected:string[]},fetcher:Fetch=fetch) {
 const {row,column,values,expected}=input;
 if(!fileId.test(input.fileId)||!Number.isSafeInteger(input.sheetId)||input.sheetId<0||!Number.isSafeInteger(row)||row<0||
   !Number.isSafeInteger(column)||column<0||!Array.isArray(values)||!values.length||values.length>LIVE_COLUMNS||
   !Array.isArray(expected)||expected.length!==values.length||
   [...values,...expected].some(v=>typeof v!=='string'||v.length>CELL_MAX))return fail('SHEETS_PICKER_INVALID_SELECTION');
 const bearer=await access(config,input.sealed,input.binding,fetcher);
 const metadata=await readMetadata(input.fileId,bearer,fetcher);
 const tab=metadata.tabs.find(t=>t.id===input.sheetId);
 if(!tab||row>=tab.rowCount||column+values.length>tab.columnCount)return fail('SHEETS_PICKER_INVALID_SELECTION');
 const gridRange={sheetId:tab.id,startRowIndex:row,endRowIndex:row+1,startColumnIndex:column,endColumnIndex:column+values.length};
 const before=(await readGrid(fetcher,bearer,metadata.id,gridRange))[0]??[];
 if(expected.some((value,i)=>(before[i]??'')!==value))return fail('SHEETS_PICKER_CELL_CHANGED');
 const result=await google(fetcher,'POST',new URL(sheets+metadata.id+'/values:batchUpdateByDataFilter'),
  {valueInputOption:'USER_ENTERED',data:[{dataFilter:{gridRange},majorDimension:'ROWS',values:[values]}]},bearer);
 if(result.spreadsheetId!==metadata.id)return fail('SHEETS_PICKER_INVALID_RESPONSE');
 const saved=(await readGrid(fetcher,bearer,metadata.id,gridRange))[0]??[];
 return {id:metadata.id,tab:{id:tab.id,title:tab.title},row,column,values:values.map((_,i)=>saved[i]??'')};
}

/** Create only one new file under the current per-file grant; user enters a
 * name and human-readable column labels, never spreadsheet coordinates. */
export function normalizeNewSpreadsheet(input:unknown) {
 const value=asJson(input);
 const title=typeof value.title==='string'?value.title.trim():'';
 const labels=Array.isArray(value.columns)?value.columns.map(c=>typeof c==='string'?c.trim():''):null;
 if(!title||title.length>150||/[\u0000-\u001f\u007f]/.test(title)||!labels||!labels.length||labels.length>26||
   labels.some(c=>!c||c.length>100||/[\u0000-\u001f\u007f]/.test(c))||
   new Set(labels.map(c=>c.toLowerCase())).size!==labels.length)return fail('SHEETS_PICKER_INVALID_SELECTION');
 return {title,columns:labels};
}
export async function createSheetsPickerWorkbook(config:Config,input:{sealed:string;binding:Bound;title:string;columns:string[]},fetcher:Fetch=fetch) {
 const {title,columns}=normalizeNewSpreadsheet(input);
 const bearer=await access(config,input.sealed,input.binding,fetcher);
 const url=new URL(sheets.slice(0,-1));url.searchParams.set('fields','spreadsheetId');
 // stringValue is deliberate: a column title starting with = is text, never a formula.
 const created=await google(fetcher,'POST',url,{properties:{title},sheets:[{properties:{title:'Sheet 1',gridProperties:{rowCount:1000,columnCount:Math.max(26,columns.length)}},
  data:[{startRow:0,startColumn:0,rowData:[{values:columns.map(label=>({userEnteredValue:{stringValue:label}}))}]}]}]},bearer);
 const id=created.spreadsheetId;
 if(typeof id!=='string'||!fileId.test(id))return fail('SHEETS_PICKER_INVALID_RESPONSE');
 const metadata=await readMetadata(id,bearer,fetcher);
 const tab=metadata.tabs.find(t=>t.title==='Sheet 1');
 if(metadata.title!==title||!tab)return fail('SHEETS_PICKER_INVALID_RESPONSE');
 const cells=(await readGrid(fetcher,bearer,id,{sheetId:tab.id,startRowIndex:0,endRowIndex:1,startColumnIndex:0,endColumnIndex:columns.length}))[0]??[];
 if(columns.some((label,i)=>cells[i]!==label))return fail('SHEETS_PICKER_INVALID_RESPONSE');
 return {id,title:metadata.title,sheetId:tab.id};
}


/** A stable client-request tab ID prevents duplicate tabs after ambiguous
 * transport results. Only one AddSheet request is permitted; then read back. */
export async function addSheetsPickerTab(config:Config,input:{sealed:string;binding:Bound;fileId:string;sheetId:number;title:string},fetcher:Fetch=fetch) {
 const title=typeof input.title==='string'?input.title.trim():'';
 if(!fileId.test(input.fileId)||!Number.isSafeInteger(input.sheetId)||input.sheetId<=0||input.sheetId>2147483647||
   !title||title.length>100||/[\u0000-\u001f\u007f]/.test(title))return fail('SHEETS_PICKER_INVALID_SELECTION');
 const bearer=await access(config,input.sealed,input.binding,fetcher);
 const prior=await readMetadata(input.fileId,bearer,fetcher);
 const existing=prior.tabs.find(t=>t.id===input.sheetId);
 if(existing){if(existing.title!==title)return fail('SHEETS_PICKER_CREATE_REQUEST_CONFLICT');return {id:prior.id,tab:{id:existing.id,title:existing.title}};}
 if(prior.tabs.some(t=>t.title.toLowerCase()===title.toLowerCase()))return fail('SHEETS_PICKER_TAB_NAME_EXISTS');
 try{
  const result=await google(fetcher,'POST',new URL(sheets+prior.id+':batchUpdate'),{requests:[{addSheet:{properties:{sheetId:input.sheetId,title,gridProperties:{rowCount:1000,columnCount:26}}}}]},bearer);
  if(result.spreadsheetId!==prior.id)return fail('SHEETS_PICKER_INVALID_RESPONSE');
 }catch{/* Provider may have created the tab; read back once, no automatic write retry. */}
 const latest=await readMetadata(input.fileId,bearer,fetcher);
 const tab=latest.tabs.find(t=>t.id===input.sheetId&&t.title===title);
 if(!tab)return fail('SHEETS_PICKER_CREATE_UNCONFIRMED');
 return {id:latest.id,tab:{id:tab.id,title:tab.title}};
}
