import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { decryptConnectorCredentials,encryptConnectorCredentials } from '../services/integrationCredentialVault.js';
import { beginSheetsPickerGrant, finishSheetsPickerGrant, getSheetsPickerConfig, getSheetsPickerPublicConfig, listAuthorizedSheetsPickerTabs,
  readAuthorizedSheetsPickerTab, readLiveSheetsPickerTab, sheetsPickerEnabled, writeSheetsPickerCells, createSheetsPickerWorkbook, normalizeNewSpreadsheet, addSheetsPickerTab } from '../services/googleSheetsPickerProvider.js';

const library='google_sheets_picker_files', edits='google_sheets_picker_edits', requests='google_sheets_picker_requests', grants='google_sheets_picker_grants', snapshots='google_sheets_picker_snapshots';
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const fileId=/^[a-zA-Z0-9_-]{12,128}$/;
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const expiry=()=>new Date(Date.now()+10*60*1000).toISOString();
const now=()=>new Date().toISOString();
const problem=(code:string)=>new Error(code);
function frontendReturn(connection:string,attempt:string,result:string) {
 try {
  const origin=new URL(process.env.FRONTEND_URL??'');
  if(origin.protocol!=='https:'||origin.username||origin.password)return null;
  const url=new URL('/workspace/tools/google.sheets',origin.origin);
  url.search=new URLSearchParams({connection,pickerAttempt:attempt,pickerResult:result}).toString();
  return url.href;
 }catch{return null;}
}

export function createGoogleSheetsPickerRouter(authDb:SupabaseClient,db:SupabaseClient):Router{
 const router=Router(), resolver=createTenantContextResolver(authDb);
 function noStore(res:Response){res.set('Cache-Control','private, no-store').set('Referrer-Policy','no-referrer');}
 async function context(req:Request, manage=true) {
  const org=req.header('x-organization-id');
  const connection=req.params.connectionId;
  if(!org||!uuid.test(org)||typeof connection!=='string'||!uuid.test(connection))throw problem('SHEETS_PICKER_NOT_ENABLED');
  const auth=req.header('authorization')??'';
  const tenant=await resolver.resolve({accessToken:auth.startsWith('Bearer ')?auth.slice(7):'',organizationId:org,
   correlationId:randomUUID(),requestId:randomUUID(),source:'api'});
  if(!sheetsPickerEnabled(tenant.organizationId)||!getSheetsPickerPublicConfig())throw problem('SHEETS_PICKER_NOT_ENABLED');
  if(!tenant.permissions.includes(manage?'organization.manage':'organization.read'))throw problem('SHEETS_PICKER_ACCESS_DENIED');
  const {data,error}=await db.from('integration_connections').select('id,configuration')
   .eq('organization_id',tenant.organizationId).eq('id',connection).eq('status','ACTIVE').eq('provider_key','GOOGLE_WORKSPACE')
   .contains('access_scopes',{read:true}).maybeSingle();
  if(error)throw problem('SHEETS_PICKER_STORAGE_UNAVAILABLE');
  const subject=data?.configuration?.provider_identity?.subject;
  if(!data||typeof subject!=='string'||!subject||subject.length>255)throw problem('SHEETS_PICKER_LINKED_ACCOUNT_REQUIRED');
  return {org:tenant.organizationId,connection,actor:tenant.actorId,subject,canEdit:tenant.permissions.includes('organization.manage')};
 }
 type Scope=Awaited<ReturnType<typeof context>>;
 async function currentGrant(scope:Scope){
  const {data,error}=await db.from(grants).select('revision,sealed_grant').eq('organization_id',scope.org).eq('connection_id',scope.connection).eq('google_subject',scope.subject).maybeSingle();
  if(error)throw problem('SHEETS_PICKER_STORAGE_UNAVAILABLE');
  return data;
 }
 async function currentSnapshot(scope:Scope){
  const {data,error}=await db.from(snapshots).select('revision,snapshot,read_at').eq('organization_id',scope.org).eq('connection_id',scope.connection).eq('google_subject',scope.subject).maybeSingle();
  if(error)throw problem('SHEETS_PICKER_STORAGE_UNAVAILABLE');
  return data;
 }
 async function savedFiles(scope:Scope){
  const {data,error}=await db.from(library).select('file_id,title,added_at,opened_at').eq('organization_id',scope.org)
   .eq('connection_id',scope.connection).eq('google_subject',scope.subject).order('opened_at',{ascending:false,nullsFirst:false}).order('added_at',{ascending:false}).limit(200);
  if(error)throw problem('SHEETS_PICKER_STORAGE_UNAVAILABLE');
  return (data??[]).map(f=>({id:f.file_id as string,title:f.title as string,addedAt:f.added_at as string,openedAt:(f.opened_at as string|null)??null}));
 }
 async function savedFile(scope:Scope,file:unknown){
  if(typeof file!=='string'||!fileId.test(file))throw problem('SHEETS_PICKER_INVALID_FILE');
  const {data,error}=await db.from(library).select('file_id').eq('organization_id',scope.org).eq('connection_id',scope.connection)
   .eq('google_subject',scope.subject).eq('file_id',file).maybeSingle();
  if(error)throw problem('SHEETS_PICKER_STORAGE_UNAVAILABLE');
  if(!data)throw problem('SHEETS_PICKER_FILE_NOT_AUTHORIZED');
  return file;
 }
 async function grantFor(scope:Scope){
  const grant=await currentGrant(scope);
  if(!grant)throw problem('SHEETS_PICKER_GRANT_REQUIRED');
  return {sealed:grant.sealed_grant as string,binding:{org:scope.org,connection:scope.connection,subject:scope.subject,version:grant.revision as string}};
 }
 function fail(res:Response,err:unknown){
  if(err instanceof TenantContextError)return res.status(err.code==='UNAUTHENTICATED'?401:403).json({code:'SHEETS_PICKER_ACCESS_DENIED'});
  const candidate=err instanceof Error?err.message:'';
  const known=/^SHEETS_PICKER_[A-Z_]+$/.test(candidate)?candidate:'SHEETS_PICKER_UNAVAILABLE';
  const status=known.endsWith('_NOT_ENABLED')?404:known.endsWith('_ACCESS_DENIED')?403:
   known.endsWith('_UNAVAILABLE')||known.endsWith('_INVALID_RESPONSE')?503:
   known.endsWith('_INVALID_FILE')||known.endsWith('_INVALID_SELECTION')?400:
   known.endsWith('_FILE_NOT_AUTHORIZED')?404:409;
  return res.status(status).json({code:known});
 }
 const root='/:connectionId/google/sheets-picker';
 router.get(root,async(req,res)=>{
  noStore(res);
  try{
   const scope=await context(req,false), snapshot=await currentSnapshot(scope), files=await savedFiles(scope);
   return res.json({organizationId:scope.org,connectionId:scope.connection,files,snapshot:snapshot?.snapshot??null,readAt:snapshot?.read_at??null});
  }catch(error){return fail(res,error);}
 });
 router.get(root+'/status',async(req,res)=>{
  noStore(res);
  try{
   const scope=await context(req);
   return res.json({organizationId:scope.org,connectionId:scope.connection,authorized:!!await currentGrant(scope),
    configuration:getSheetsPickerPublicConfig(), accountHint:scope.subject});
  }catch(error){return fail(res,error);}
 });
 router.post(root+'/authorize',async(req,res)=>{
  noStore(res);
  try {
   const scope=await context(req), attempt=randomUUID();
   if(req.body?.dataUseNotice!=='google-workspace-data-use-v1')throw problem('SHEETS_PICKER_DATA_USE_NOTICE_REQUIRED');
   const dataUseConsent={version:'google-workspace-data-use-v1',accepted_at:now(),actor_id:scope.actor};
   if(!frontendReturn(scope.connection,attempt,'returned'))throw problem('SHEETS_PICKER_NOT_ENABLED');
   const secret=randomBytes(32).toString('base64url');
   const consent=beginSheetsPickerGrant(getSheetsPickerConfig()!,secret,scope.subject);
   // Clean up expired state only in this organization/connection. Claimed credentials
   // are nulled atomically; callbacks never persist unencrypted OAuth material.
   await db.from(requests).delete().eq('organization_id',scope.org).eq('connection_id',scope.connection).lt('expires_at',now());
   const {error}=await db.from(requests).insert({id:attempt,purpose:'AUTH',status:'STARTED',organization_id:scope.org,
    connection_id:scope.connection,actor_id:scope.actor,google_subject:scope.subject,state_digest:digest(secret),
    private_payload:encryptConnectorCredentials({verifier:consent.verifier,nonce:consent.nonce,dataUseConsent}),expires_at:expiry()});
   if(error)throw problem('SHEETS_PICKER_STORAGE_UNAVAILABLE');
   return res.json({authorizationUrl:consent.authorizationUrl,attempt});
  }catch(error){return fail(res,error);}
 });
 router.get('/oauth/google-sheets-picker/callback',async(req,res)=>{
  noStore(res);
  const {state,code}=req.query;
  if(typeof state!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(state))return res.status(400).json({code:'SHEETS_PICKER_INVALID_RETURN'});
  try{
   const key=digest(state);
   const {data,error}=await db.from(requests).select('id,organization_id,connection_id,private_payload').eq('state_digest',key)
    .eq('purpose','AUTH').eq('status','STARTED').gt('expires_at',now()).maybeSingle();
   if(error)throw problem('SHEETS_PICKER_STORAGE_UNAVAILABLE');
   if(!data||!sheetsPickerEnabled(data.organization_id)||!getSheetsPickerConfig())throw problem('SHEETS_PICKER_INVALID_RETURN');
   const valid=typeof code==='string'&&code.length>0&&code.length<=4096&&!req.query.error;
   const url=frontendReturn(data.connection_id,data.id,valid?'returned':'cancelled');
   if(!url)throw problem('SHEETS_PICKER_NOT_ENABLED');
   const {data:updated,error:err}=await db.from(requests).update({status:valid?'RETURNED':'CLAIMED',state_digest:null,
    private_payload:valid?encryptConnectorCredentials({...decryptConnectorCredentials(data.private_payload),code}):null
   }).eq('id',data.id).eq('state_digest',key).eq('status','STARTED').gt('expires_at',now()).select('id').maybeSingle();
   if(err||!updated)throw problem('SHEETS_PICKER_INVALID_RETURN');
   return res.redirect(303,url);
  }catch(err){return fail(res,err);}
 });
 router.post(root+'/complete',async(req,res)=>{
  noStore(res);
  try {
   const scope=await context(req),id=req.body?.attempt;
   if(typeof id!=='string'||!uuid.test(id))throw problem('SHEETS_PICKER_INVALID_RETURN');
   const lookup=()=>db.from(requests).select('private_payload').eq('organization_id',scope.org).eq('connection_id',scope.connection).eq('google_subject',scope.subject).eq('actor_id',scope.actor)
     .eq('id',id).eq('purpose','AUTH').eq('status','RETURNED').gt('expires_at',now()).maybeSingle();
   const {data,error}=await lookup();
   if(error)throw problem('SHEETS_PICKER_STORAGE_UNAVAILABLE');
   if(typeof data?.private_payload!=='string')throw problem('SHEETS_PICKER_INVALID_RETURN');
   const {data:claim,error:claimError}=await db.from(requests).update({status:'CLAIMED',private_payload:null}).eq('organization_id',scope.org).eq('connection_id',scope.connection).eq('google_subject',scope.subject)
    .eq('actor_id',scope.actor).eq('id',id).eq('purpose','AUTH').eq('status','RETURNED').gt('expires_at',now()).select('id').maybeSingle();
   if(claimError||!claim)throw problem('SHEETS_PICKER_INVALID_RETURN');
   const info=decryptConnectorCredentials(data.private_payload),version=randomUUID();
   if(typeof info.code!=='string'||typeof info.verifier!=='string'||typeof info.nonce!=='string')throw problem('SHEETS_PICKER_INVALID_RETURN');
   const grantConsent=info.dataUseConsent as {version?:string;actor_id?:string;accepted_at?:string}|undefined;
   if(!grantConsent||grantConsent.version!=='google-workspace-data-use-v1'||grantConsent.actor_id!==scope.actor||typeof grantConsent.accepted_at!=='string')throw problem('SHEETS_PICKER_DATA_USE_NOTICE_REQUIRED');
   const sealed=await finishSheetsPickerGrant(getSheetsPickerConfig()!,{code:info.code,nonce:info.nonce,verifier:info.verifier,dataUseConsent:grantConsent,
    binding:{org:scope.org,connection:scope.connection,subject:scope.subject,version}});
   const checked=await context(req);
   if(checked.subject!==scope.subject||checked.actor!==scope.actor)throw problem('SHEETS_PICKER_ACCESS_DENIED');
   const {data:saved,error:saveError}=await db.rpc('commit_google_sheets_picker_grant',{p_org:scope.org,p_connection:scope.connection,
    p_actor:scope.actor,p_subject:scope.subject,p_attempt:id,p_revision:version,p_sealed:sealed});
   if(saveError||!saved)throw problem('SHEETS_PICKER_SAVE_CONFLICT');
   return res.json({organizationId:scope.org,connectionId:scope.connection,authorized:true});
  }catch(error){return fail(res,error);}
 });
 router.post(root+'/files',async(req,res)=>{
  noStore(res);
  try{
   const scope=await context(req), file=req.body?.fileId;
   if(typeof file!=='string'||!fileId.test(file))throw problem('SHEETS_PICKER_INVALID_FILE');
   const grant=await currentGrant(scope);
   if(!grant)throw problem('SHEETS_PICKER_GRANT_REQUIRED');
   const metadata=await listAuthorizedSheetsPickerTabs(getSheetsPickerConfig()!,{fileId:file,sealed:grant.sealed_grant,
    binding:{org:scope.org,connection:scope.connection,subject:scope.subject,version:grant.revision}});
   const checked=await context(req);
   if(checked.subject!==scope.subject||checked.actor!==scope.actor)throw problem('SHEETS_PICKER_ACCESS_DENIED');
   if(!metadata.tabs.length)throw problem('SHEETS_PICKER_NO_TABS');
   const {error:keepError}=await db.from(library).upsert({organization_id:scope.org,connection_id:scope.connection,google_subject:scope.subject,
    file_id:file,title:metadata.title.slice(0,500)||'Spreadsheet',added_by:scope.actor},{onConflict:'organization_id,connection_id,file_id'});
   if(keepError)throw problem('SHEETS_PICKER_STORAGE_UNAVAILABLE');
   const prior=await currentSnapshot(scope), receipt=randomUUID();
   const {error}=await db.from(requests).insert({id:receipt,purpose:'SELECTION',status:'STARTED',organization_id:scope.org,
    connection_id:scope.connection,actor_id:scope.actor,google_subject:scope.subject,file_id:file,eligible_tab_ids:metadata.tabs.map(t=>t.id),
    grant_revision:grant.revision,snapshot_revision:prior?.revision??null,expires_at:expiry()});
   if(error)throw problem('SHEETS_PICKER_STORAGE_UNAVAILABLE');
   return res.json({organizationId:scope.org,connectionId:scope.connection,receipt,fileId:file,title:metadata.title,tabs:metadata.tabs.map(t=>({id:t.id,title:t.title}))});
  }catch(error){return fail(res,error);}
 });
 // A new file is also a selected file. Claim a durable selection receipt
 // before the provider call, with a distinct digest and no auth material.
 // A lost response never triggers a second create; the user can use the Picker
 // to recover a file whose provider outcome was not confirmed.
 router.post(root+'/new',async(req,res)=>{
  noStore(res);
  try{
   const scope=await context(req), {requestId}=req.body??{};
   if(typeof requestId!=='string'||!uuid.test(requestId))throw problem('SHEETS_PICKER_INVALID_SELECTION');
   const workbook=normalizeNewSpreadsheet(req.body),grant=await grantFor(scope);
   const marker=digest('workbook-create:'+scope.org+':'+scope.connection+':'+scope.actor+':'+scope.subject+':'+requestId+':'+JSON.stringify(workbook));
   const find=()=>db.from(requests).select('status,file_id,state_digest,grant_revision').eq('organization_id',scope.org).eq('connection_id',scope.connection)
    .eq('google_subject',scope.subject).eq('actor_id',scope.actor).eq('id',requestId).eq('purpose','SELECTION').maybeSingle();
   const replyExisting=async(previous:{status:string;file_id:string|null;state_digest:string|null;grant_revision:string|null})=>{
    if(previous.state_digest!==marker||previous.grant_revision!==grant.binding.version)throw problem('SHEETS_PICKER_CREATE_REQUEST_CONFLICT');
    if(previous.status!=='DONE'||!previous.file_id)throw problem('SHEETS_PICKER_CREATE_UNCONFIRMED');
    const fileId=await savedFile(scope,previous.file_id);
    return res.json({organizationId:scope.org,connectionId:scope.connection,fileId,replayed:true});
   };
   const {data:previous,error:lookupError}=await find();
   if(lookupError)throw problem('SHEETS_PICKER_STORAGE_UNAVAILABLE');
   if(previous)return await replyExisting(previous);
   const {error:reserveError}=await db.from(requests).insert({id:requestId,purpose:'SELECTION',status:'CLAIMED',
     organization_id:scope.org,connection_id:scope.connection,actor_id:scope.actor,google_subject:scope.subject,
     state_digest:marker,grant_revision:grant.binding.version,expires_at:new Date(Date.now()+7*86400000).toISOString()});
   if(reserveError){
    const {data:race,error:raceError}=await find();
    if(raceError||!race)throw problem('SHEETS_PICKER_CREATE_UNCONFIRMED');
    return await replyExisting(race);
   }
   // Check the current account/permission again immediately before the one provider write.
   const checked=await context(req), latest=await currentGrant(checked);
   if(checked.subject!==scope.subject||checked.actor!==scope.actor||latest?.revision!==grant.binding.version)throw problem('SHEETS_PICKER_CREATE_UNCONFIRMED');
   let created;
   try{created=await createSheetsPickerWorkbook(getSheetsPickerConfig()!,{...grant,...workbook});}
   catch{throw problem('SHEETS_PICKER_CREATE_UNCONFIRMED');}
   const current=await context(req), activeGrant=await currentGrant(current);
   if(current.subject!==scope.subject||current.actor!==scope.actor||activeGrant?.revision!==grant.binding.version)throw problem('SHEETS_PICKER_CREATE_UNCONFIRMED');
   const {error:saveError}=await db.from(library).upsert({organization_id:scope.org,connection_id:scope.connection,google_subject:scope.subject,
    file_id:created.id,title:created.title,added_by:scope.actor,opened_at:now()},{onConflict:'organization_id,connection_id,file_id'});
   if(saveError)throw problem('SHEETS_PICKER_CREATE_UNCONFIRMED');
   const {data:saved,error:receiptError}=await db.from(requests).update({status:'DONE',file_id:created.id})
    .eq('id',requestId).eq('organization_id',scope.org).eq('connection_id',scope.connection).eq('google_subject',scope.subject)
    .eq('actor_id',scope.actor).eq('state_digest',marker).eq('status','CLAIMED').select('id').maybeSingle();
   if(receiptError||!saved)throw problem('SHEETS_PICKER_CREATE_UNCONFIRMED');
   return res.status(201).json({organizationId:scope.org,connectionId:scope.connection,fileId:created.id});
  }catch(error){return fail(res,error);}
 });
 router.post(root+'/tabs',async(req,res)=>{
  noStore(res);
  try{
   const scope=await context(req), file=await savedFile(scope,req.body?.fileId), {requestId,title}=req.body??{};
   if(typeof requestId!=='string'||!uuid.test(requestId)||typeof title!=='string')throw problem('SHEETS_PICKER_INVALID_SELECTION');
   const grant=await grantFor(scope);
   // Same org, file and request ID always produce the same positive Sheets tab ID.
   const sheetId=(createHash('sha256').update(scope.org+':'+scope.connection+':'+file+':'+requestId).digest().readUInt32BE(0)&0x7fffffff)||1;
   const recheck=await context(req), latest=await currentGrant(recheck);
   if(recheck.actor!==scope.actor||recheck.subject!==scope.subject||latest?.revision!==grant.binding.version)throw problem('SHEETS_PICKER_ACCESS_DENIED');
   const result=await addSheetsPickerTab(getSheetsPickerConfig()!,{...grant,fileId:file,sheetId,title});
   const current=await context(req);
   if(current.actor!==scope.actor||current.subject!==scope.subject)throw problem('SHEETS_PICKER_ACCESS_DENIED');
   return res.json({organizationId:scope.org,connectionId:scope.connection,tab:result.tab});
  }catch(error){return fail(res,error);}
 });
 // Live: every open reads Google Sheets again, any visible tab, for anyone who may read the workspace.
 router.post(root+'/live',async(req,res)=>{
  noStore(res);
  try{
   const scope=await context(req,false), file=await savedFile(scope,req.body?.fileId), sheetId=req.body?.sheetId, rows=req.body?.rows;
   if(sheetId!=null&&(!Number.isSafeInteger(sheetId)||sheetId<0||sheetId>2147483647))throw problem('SHEETS_PICKER_INVALID_SELECTION');
   const grant=await grantFor(scope);
   const sheet=await readLiveSheetsPickerTab(getSheetsPickerConfig()!,{...grant,fileId:file,sheetId:sheetId??null,rows:Number.isSafeInteger(rows)?rows:undefined});
   const checked=await context(req,false);
   if(checked.subject!==scope.subject)throw problem('SHEETS_PICKER_ACCESS_DENIED');
   await db.from(library).update({title:sheet.title.slice(0,500)||'Spreadsheet',opened_at:now()}).eq('organization_id',scope.org)
    .eq('connection_id',scope.connection).eq('google_subject',scope.subject).eq('file_id',file);
   return res.json({organizationId:scope.org,connectionId:scope.connection,canEdit:checked.canEdit,sheet,readAt:now()});
  }catch(error){return fail(res,error);}
 });
 router.post(root+'/cells',async(req,res)=>{
  noStore(res);
  try{
   const scope=await context(req), file=await savedFile(scope,req.body?.fileId),{sheetId,row,column,values,expected}=req.body??{};
   const grant=await grantFor(scope);
   const saved=await writeSheetsPickerCells(getSheetsPickerConfig()!,{...grant,fileId:file,sheetId,row,column,values,expected});
   const {error}=await db.from(edits).insert({organization_id:scope.org,connection_id:scope.connection,actor_id:scope.actor,file_id:file,
    sheet_id:saved.tab.id,row_index:saved.row,column_index:saved.column,cell_count:saved.values.length});
   if(error)console.warn('[google-sheets] edit record not saved');
   // saved.values were read back from Google after the write, so the reply says when Google confirmed them.
   return res.json({organizationId:scope.org,connectionId:scope.connection,saved,checkedAt:now()});
  }catch(error){return fail(res,error);}
 });
 router.post(root+'/files/remove',async(req,res)=>{
  noStore(res);
  try{
   const scope=await context(req), file=await savedFile(scope,req.body?.fileId);
   const {error}=await db.from(library).delete().eq('organization_id',scope.org).eq('connection_id',scope.connection)
    .eq('google_subject',scope.subject).eq('file_id',file);
   if(error)throw problem('SHEETS_PICKER_STORAGE_UNAVAILABLE');
   return res.json({organizationId:scope.org,connectionId:scope.connection,files:await savedFiles(scope)});
  }catch(error){return fail(res,error);}
 });
 router.post(root+'/import',async(req,res)=>{
  noStore(res);
  try{
   const scope=await context(req),{receipt,sheetId}=req.body??{};
   if(typeof receipt!=='string'||!uuid.test(receipt)||!Number.isSafeInteger(sheetId)||sheetId<0||sheetId>2147483647)throw problem('SHEETS_PICKER_INVALID_SELECTION');
   const grant=await currentGrant(scope);
   if(!grant)throw problem('SHEETS_PICKER_GRANT_REQUIRED');
   const {data:claim,error}=await db.from(requests).update({status:'CLAIMED'}).eq('organization_id',scope.org).eq('connection_id',scope.connection).eq('google_subject',scope.subject)
    .eq('actor_id',scope.actor).eq('id',receipt).eq('purpose','SELECTION').eq('status','STARTED').eq('grant_revision',grant.revision)
    .contains('eligible_tab_ids',[sheetId]).gt('expires_at',now()).select('file_id,snapshot_revision').maybeSingle();
   if(error||!claim)throw problem('SHEETS_PICKER_INVALID_SELECTION');
   const result=await readAuthorizedSheetsPickerTab(getSheetsPickerConfig()!,{fileId:claim.file_id,sheetId,sealed:grant.sealed_grant,
    binding:{org:scope.org,connection:scope.connection,subject:scope.subject,version:grant.revision}});
   const checked=await context(req);
   if(checked.subject!==scope.subject||checked.actor!==scope.actor)throw problem('SHEETS_PICKER_ACCESS_DENIED');
   const {data:saved,error:saveError}=await db.rpc('commit_google_sheets_picker_snapshot',{p_org:scope.org,p_connection:scope.connection,
    p_actor:scope.actor,p_subject:scope.subject,p_receipt:receipt,p_sheet_id:sheetId,p_revision:randomUUID(),p_snapshot:result});
   if(saveError||!saved)throw problem('SHEETS_PICKER_SAVE_CONFLICT');
   return res.json({organizationId:scope.org,connectionId:scope.connection,snapshot:result});
  }catch(error){return fail(res,error);}
 });
 return router;
}
