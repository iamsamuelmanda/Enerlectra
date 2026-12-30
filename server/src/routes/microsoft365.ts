import { createHmac, randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { decryptConnectorCredentials, encryptConnectorCredentials } from '../services/integrationCredentialVault.js';
import { microsoft365Enabled, microsoftAuthorization, microsoftCredential, microsoftGraph, microsoftReturnUrl,
  msVerifyState, msRecord, msScopes, msGrantsCover, hasMsScope, requestedMsScopes, exchangeMicrosoft, refreshMicrosoft,
  MS_PROVIDER, MS_CONNECTOR_KEY, MS_NOTICE, MS_SCOPES, MS_UUID, MicrosoftError, msMailbox, msId, msRange, msCellValue, msEventInput } from '../services/microsoft365.js';

const ROW='id,organization_id,connector_key,provider_key,status,configuration,credential_ciphertext,access_scopes,sync_status,last_error_code,updated_at';
type Row={id:string;organization_id:string;status:string;configuration:Record<string,unknown>;credential_ciphertext:string|null;access_scopes:{read?:boolean};updated_at:string;sync_status:string;last_error_code:string|null};
const MESSAGES:Record<string,string>={
  MICROSOFT_ACCESS_DENIED:'Your role doesn’t allow this Microsoft tool.',
  MICROSOFT_NOT_CONFIGURED:'Microsoft 365 isn’t available for this workspace yet.',
  MICROSOFT_NOT_CONNECTED:'Connect a Microsoft business account in Settings.',
  MICROSOFT_SIGN_IN_AGAIN:'Microsoft needs you to sign in again.',
  MICROSOFT_SCOPE_OR_ACCESS_ENDED:'Microsoft has not allowed this action. Check the connected account’s permissions.',
  MICROSOFT_INVALID_GRANT:'Microsoft did not return the requested access. Continue the connection again.',
  MICROSOFT_ACCOUNT_MISMATCH:'Use the same Microsoft business account, or disconnect it first.',
  MICROSOFT_ACCESS_INVALID:'Choose which Microsoft tools you want to use.',
  MICROSOFT_INCOMPLETE_CONSENT:'Microsoft did not return all requested or previously granted permissions.',
  MICROSOFT_ATTEMPT_INVALID:'That sign-in has expired or already been used. Start it again.',
  MICROSOFT_NOTICE_REQUIRED:'Review how Microsoft data is shared inside this workspace and agree before connecting.',
  MICROSOFT_INPUT_INVALID:'Check the information you entered.',
  MICROSOFT_RECORD_CHANGED:'This record changed or could not be safely updated. Open it again.',
  MICROSOFT_RECORD_NOT_FOUND:'That record is not available through this account.',
  MICROSOFT_BUSINESS_DRIVE_REQUIRED:'The account needs OneDrive for Business.',
  MICROSOFT_FILE_NOT_SELECTED:'Ask your workspace owner to add that file first.',
  MICROSOFT_WORKBOOK_REQUIRED:'Choose an Excel .xlsx workbook from the connected business OneDrive.',
  MICROSOFT_RANGE_INVALID:'Choose a range of at most 26 columns and 50 rows, such as A1:D20.',
  MICROSOFT_WRITE_NOT_CONFIRMED:'Microsoft did not confirm the saved value. Open the file to check before changing it again.',
  MICROSOFT_EVENT_LOCKED:'This event has guests, repeats, is private or is not editable from here. Change it in Outlook.',
  MICROSOFT_REQUEST_REJECTED:'Microsoft did not accept that request.',
  MICROSOFT_RATE_LIMITED:'Microsoft is busy. Wait a moment before trying again.',
  MICROSOFT_UNAVAILABLE:'Microsoft 365 could not complete that request.',
};
export function createMicrosoft365Router(db:SupabaseClient,fetcher:typeof fetch=fetch):Router {
  const router=Router(), resolver=createTenantContextResolver(db);
  async function context(req:Request) {
    const auth=req.header('authorization')??'';
    return resolver.resolve({accessToken:auth.startsWith('Bearer ')?auth.slice(7).trim():'',organizationId:req.header('x-organization-id')||undefined,
      requestId:req.header('x-request-id')||randomUUID(),correlationId:req.header('x-correlation-id')||randomUUID(),source:'api'});
  }
  type Tenant=Awaited<ReturnType<typeof context>>;
  const must=(t:Tenant,...permissions:string[])=>{if(permissions.some(p=>!t.permissions.includes(p)))throw new MicrosoftError('MICROSOFT_ACCESS_DENIED',403);};
  const enabled=(org:string)=>{if(!microsoft365Enabled(org))throw new MicrosoftError('MICROSOFT_NOT_CONFIGURED',503);};
  function errorResponse(res:Response,error:unknown){
    if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});
    const known=error instanceof MicrosoftError?error:new MicrosoftError('MICROSOFT_UNAVAILABLE',503);
    return res.status(known.status).json({error:known.uncertain?'The request outcome is not confirmed. Check the provider before trying again.':MESSAGES[known.code]??MESSAGES.MICROSOFT_UNAVAILABLE,code:known.code});
  }
  const run=(work:(req:Request,res:Response,t:Tenant)=>Promise<unknown>)=>async(req:Request,res:Response)=>{
    res.set('Cache-Control','private, no-store');
    try{await work(req,res,await context(req));}catch(error){errorResponse(res,error);}
  };
  async function lookup(org:string,connectionId?:string):Promise<Row|null>{
    const query=db.from('integration_connections').select(ROW).eq('organization_id',org).eq('provider_key',MS_PROVIDER).eq('connector_key',MS_CONNECTOR_KEY);
    if(connectionId){if(!MS_UUID.test(connectionId))throw new MicrosoftError('MICROSOFT_INPUT_INVALID',400);query.eq('id',connectionId);}
    const {data,error}=await query.maybeSingle();
    if(error)throw error;
    return data as Row|null;
  }
  async function compare(row:Row,change:Record<string,unknown>):Promise<Row>{
    const {data,error}=await db.from('integration_connections').update({...change,updated_at:new Date(Math.max(Date.now(),Date.parse(row.updated_at)+1)).toISOString()})
      .eq('id',row.id).eq('organization_id',row.organization_id).eq('provider_key',MS_PROVIDER).eq('updated_at',row.updated_at)
      .select(ROW).maybeSingle();
    if(error)throw error;
    if(!data)throw new MicrosoftError('MICROSOFT_RECORD_CHANGED',409);
    return data as Row;
  }
  const conf=(row:Row)=>msRecord(row.configuration);
  const selection=(row:Row)=>Array.isArray(conf(row).microsoft_files)?(conf(row).microsoft_files as Array<{id:string;name:string;excel:boolean;webUrl:string;size:number;modified:string}>):[];
  const clean=(row:Row)=>{const {pending_microsoft_oauth:_pending,...rest}=conf(row);return rest;};
  const safeStatus=(row:Row|null)=>row?{connectionId:row.id,status:row.status,syncStatus:row.sync_status,
    account:row.status==='ACTIVE'&&row.credential_ciphertext?msRecord(conf(row).provider_identity).email??null:null,
    scopes:row.status==='ACTIVE'&&row.credential_ciphertext?msScopes(conf(row).granted_provider_scopes):[],connected:row.status==='ACTIVE'&&Boolean(row.credential_ciphertext)}:null;
  async function open(t:Tenant,connectionId:string,scope: typeof MS_SCOPES[keyof typeof MS_SCOPES]){
    enabled(t.organizationId);
    let row=await lookup(t.organizationId,connectionId);
    if(!row||row.status!=='ACTIVE'||!row.credential_ciphertext||row.access_scopes?.read!==true||msRecord(conf(row).microsoft_data_use_consent).version!==MS_NOTICE||
      !msRecord(conf(row).provider_identity).subject||!hasMsScope(msScopes(conf(row).granted_provider_scopes),scope))
      throw new MicrosoftError('MICROSOFT_NOT_CONNECTED',409);
    let credential;
    try{credential=microsoftCredential(decryptConnectorCredentials(row.credential_ciphertext));}catch{throw new MicrosoftError('MICROSOFT_SIGN_IN_AGAIN',409);}
    if(!hasMsScope(credential.scopes,scope)||!msGrantsCover(credential.scopes,msScopes(conf(row).granted_provider_scopes)))throw new MicrosoftError('MICROSOFT_SIGN_IN_AGAIN',409);
    if(credential.expires_at<Date.now()+60_000) {
      credential=await refreshMicrosoft(credential,fetcher);
      if(!msGrantsCover(credential.scopes,msScopes(conf(row).granted_provider_scopes)))throw new MicrosoftError('MICROSOFT_SIGN_IN_AGAIN',409);
      // Store rotation before the next API call. A simultaneous disconnect or new consent cannot be overwritten.
      row=await compare(row,{credential_ciphertext:encryptConnectorCredentials(credential)});
    }
    // Never return the opaque credential or a Graph nextLink to the browser.
    return { row, graph:microsoftGraph(credential.access_token,fetcher) };
  }
  router.get('/status',run(async(req,res,t)=>{
    must(t,'organization.manage');
    const row=await lookup(t.organizationId);
    return res.json({organizationId:t.organizationId,enabled:microsoft365Enabled(t.organizationId),connection:safeStatus(row)});
  }));
  router.post('/oauth/start',run(async(req,res,t)=>{
    must(t,'organization.manage');enabled(t.organizationId);
    const body=msRecord(req.body);
    if(body.notice!==MS_NOTICE)throw new MicrosoftError('MICROSOFT_NOTICE_REQUIRED',409);
    if(typeof body.attemptId!=='string'||!MS_UUID.test(body.attemptId))throw new MicrosoftError('MICROSOFT_ATTEMPT_INVALID',400);
    let row=await lookup(t.organizationId);
    const prior=row&&row.status==='ACTIVE'&&row.credential_ciphertext?conf(row).granted_provider_scopes:[];
    const scopes=requestedMsScopes(body.capabilities,prior);
    if(!row){
      const result=await db.from('integration_connections').insert({organization_id:t.organizationId,connector_key:MS_CONNECTOR_KEY,provider_key:MS_PROVIDER,
        display_name:'Microsoft 365',auth_method:'OAUTH2',status:'ACTIVE',sync_status:'PENDING_AUTH',configuration:{connection_method:'oauth2'},data_categories:[],
        field_mappings:{},access_scopes:{read:true,proposed_write:false,execute:false}}).select(ROW).single();
      if(result.error)throw result.error;
      row=result.data as Row;
    }
    const {state,verifier,authorizationUrl}=microsoftAuthorization({organizationId:t.organizationId,connectionId:row.id,actorId:t.actorId,attemptId:body.attemptId},scopes);
    const keep=row.status==='ACTIVE'&&Boolean(row.credential_ciphertext);
    const nextConfiguration=keep?clean(row):{connection_method:'oauth2'};
    await compare(row,{status:'ACTIVE',...(keep?{}:{sync_status:'PENDING_AUTH',credential_ciphertext:null,last_error_code:null}),
      configuration:{...nextConfiguration,pending_microsoft_oauth:{nonce:state.nonce,actor_id:t.actorId,attempt_id:state.attemptId,expires_at:state.expiresAt,phase:'AWAITING_PROVIDER',
        envelope:encryptConnectorCredentials({verifier,scopes,notice:MS_NOTICE})}}});
    return res.json({organizationId:t.organizationId,connectionId:row.id,authorizationUrl,expiresInSeconds:600});
  }));
  // Return code to encrypted pending state only. No connection becomes authorized without a
  // fresh, matching signed-in Enerlectra administrator completing the attempt.
  router.get('/oauth/callback',async(req,res)=>{
    const state=msVerifyState(req.query.state);
    const redirect=(result:'pending'|'cancelled'|'retry')=>{
      res.set('Cache-Control','no-store').set('Referrer-Policy','no-referrer');
      const target=microsoftReturnUrl(result,state?.attemptId);
      return target?res.redirect(303,target):res.status(503).send('Return to Enerlectra Settings to connect Microsoft 365.');
    };
    if(!state||!microsoft365Enabled(state.organizationId))return redirect('retry');
    try{
      const row=await lookup(state.organizationId,state.connectionId);
      if(!row||row.status!=='ACTIVE')return redirect('retry');
      const p=msRecord(conf(row).pending_microsoft_oauth);
      if(p.nonce!==state.nonce||p.actor_id!==state.actorId||p.attempt_id!==state.attemptId||p.expires_at!==state.expiresAt||p.phase!=='AWAITING_PROVIDER'||typeof p.envelope!=='string')return redirect('retry');
      if(req.query.error){
        await compare(row,{configuration:clean(row)});
        return redirect('cancelled');
      }
      if(typeof req.query.code!=='string'||!req.query.code||req.query.code.length>8192)return redirect('retry');
      const secret=decryptConnectorCredentials(p.envelope);
      await compare(row,{configuration:{...clean(row),pending_microsoft_oauth:{...p,phase:'RETURNED',envelope:encryptConnectorCredentials({...secret,code:req.query.code})}}});
      return redirect('pending');
    }catch{return redirect('retry');}
  });
  router.post('/oauth/complete',run(async(req,res,t)=>{
    must(t,'organization.manage');enabled(t.organizationId);
    const attemptId=req.body?.attemptId;
    if(typeof attemptId!=='string'||!MS_UUID.test(attemptId))throw new MicrosoftError('MICROSOFT_ATTEMPT_INVALID',400);
    const row=await lookup(t.organizationId);
    if(!row||row.status!=='ACTIVE')throw new MicrosoftError('MICROSOFT_ATTEMPT_INVALID',409);
    const p=msRecord(conf(row).pending_microsoft_oauth), completed=msRecord(conf(row).microsoft_completed_attempt);
    if(completed.attempt_id===attemptId&&completed.actor_id===t.actorId&&row.credential_ciphertext)
      return res.json({organizationId:t.organizationId,connection:safeStatus(row)});
    if(p.actor_id!==t.actorId||p.attempt_id!==attemptId||p.phase!=='RETURNED'||typeof p.expires_at!=='number'||p.expires_at<Date.now()||typeof p.envelope!=='string')throw new MicrosoftError('MICROSOFT_ATTEMPT_INVALID',409);
    const secret=decryptConnectorCredentials(p.envelope),scopes=msScopes(secret.scopes);
    if(typeof secret.verifier!=='string'||typeof secret.code!=='string'||secret.notice!==MS_NOTICE||!scopes.includes(MS_SCOPES.identity))throw new MicrosoftError('MICROSOFT_ATTEMPT_INVALID',409);
    // Atomically consume the single callback before exchanging a code.
    const claimed=await compare(row,{configuration:{...clean(row),pending_microsoft_oauth:{nonce:p.nonce,actor_id:t.actorId,attempt_id:attemptId,expires_at:p.expires_at,phase:'FINISHING'}}});
    try {
      const grant=await exchangeMicrosoft(secret.code,secret.verifier,scopes,fetcher);
      if(!msGrantsCover(grant.scopes,scopes))throw new MicrosoftError('MICROSOFT_INCOMPLETE_CONSENT',409);
      // Retain only explicitly requested, granted permission; never enable an unrequested feature.
      grant.scopes=grant.scopes.filter(s=>scopes.includes(s));
      const identity=await microsoftGraph(grant.access_token,fetcher).identity();
      const prior=msRecord(conf(row).provider_identity);
      if(row.credential_ciphertext&&(prior.subject!==identity.subject||prior.principal!==identity.principal))throw new MicrosoftError('MICROSOFT_ACCOUNT_MISMATCH',409);
      const saved=await compare(claimed,{credential_ciphertext:encryptConnectorCredentials(grant),sync_status:'HEALTHY',last_error_code:null,
        access_scopes:{read:true,proposed_write:false,execute:false},configuration:{...clean(claimed),provider_identity:identity,granted_provider_scopes:grant.scopes,
          microsoft_data_use_consent:{version:MS_NOTICE,actor_id:t.actorId,accepted_at:new Date().toISOString()},microsoft_completed_attempt:{attempt_id:attemptId,actor_id:t.actorId}}});
      return res.json({organizationId:t.organizationId,connection:safeStatus(saved)});
    }catch(error){await compare(claimed,{configuration:clean(claimed)}).catch(()=>undefined);throw error;}
  }));
  router.post('/disconnect',run(async(req,res,t)=>{
    must(t,'organization.manage');
    const row=await lookup(t.organizationId);
    if(row)await compare(row,{status:'REVOKED',sync_status:'REVOKED',credential_ciphertext:null,last_error_code:null,
      access_scopes:{read:false,proposed_write:false,execute:false},configuration:{connection_method:'oauth2',disconnected_at:new Date().toISOString()}});
    // Microsoft does not expose a Google-style per-token revocation endpoint. We erase our
    // local grant; the user may additionally remove Enerlectra consent in Microsoft My Apps.
    return res.json({organizationId:t.organizationId,disconnected:true});
  }));
  router.get('/:connectionId/mail',run(async(req,res,t)=>{
    must(t,'communication.read');const {row,graph}=await open(t,req.params.connectionId,MS_SCOPES.outlook);
    return res.json({organizationId:t.organizationId,...await graph.messages(req.query.folder==='sent'),
      canSend:t.permissions.includes('communication.send')&&hasMsScope(msScopes(conf(row).granted_provider_scopes),MS_SCOPES.send)});
  }));
  router.get('/:connectionId/mail/:id',run(async(req,res,t)=>{
    must(t,'communication.read');const {graph}=await open(t,req.params.connectionId,MS_SCOPES.outlook);
    return res.json({organizationId:t.organizationId,message:await graph.message(req.params.id,req.query.folder==='sent')});
  }));
  router.post('/:connectionId/mail/send',run(async(req,res,t)=>{
    must(t,'communication.read','communication.send');
    const input=msRecord(req.body),recipient=msMailbox(input.to),subject=typeof input.subject==='string'?input.subject.trim():'',
      body=typeof input.body==='string'?input.body.trim():'',replyId=typeof input.replyToId==='string'?input.replyToId:null;
    if(!recipient||!subject||subject.length>250||/[\r\n\x00-\x1f]/.test(subject)||!body||body.length>20000||
      typeof input.attemptId!=='string'||!MS_UUID.test(input.attemptId))throw new MicrosoftError('MICROSOFT_INPUT_INVALID',400);
    if(replyId)msId(replyId);
    const {row,graph}=await open(t,req.params.connectionId,MS_SCOPES.send);
    if(!hasMsScope(msScopes(conf(row).granted_provider_scopes),MS_SCOPES.outlook))throw new MicrosoftError('MICROSOFT_ACCESS_DENIED',403);
    const key='outlook-send:'+row.id+':'+input.attemptId;
    const fingerprint=createHmac('sha256',process.env.BYOC_OAUTH_STATE_SECRET!).update(JSON.stringify([t.actorId,msRecord(conf(row).provider_identity).subject,recipient,subject,body,replyId])).digest('hex');
    const read=async()=>{const {data,error}=await db.from('communication_messages').select('id,delivery_status,provenance').eq('organization_id',t.organizationId)
      .eq('connection_id',row.id).eq('idempotency_key',key).maybeSingle();if(error)throw error;return data;};
    const respond=(receipt:any)=>{if(receipt.provenance?.send_fingerprint!==fingerprint)throw new MicrosoftError('MICROSOFT_RECORD_CHANGED',409);
      return res.json({organizationId:t.organizationId,outcome:receipt.delivery_status==='QUEUED'?'ACCEPTED':receipt.delivery_status==='FAILED'?'REJECTED':'UNKNOWN'});};
    const old=await read();if(old)return respond(old);
    if(replyId){
      const message=await graph.message(replyId,false),expected=message.subject.toLowerCase().startsWith('re:')?message.subject:'Re: '+message.subject;
      if(!message.replyTo||message.replyTo!==recipient||expected!==subject)throw new MicrosoftError('MICROSOFT_RECORD_CHANGED',409);
    }
    // A durable content-free send receipt, not a duplicate mailbox or customer record.
    // Microsoft 202 means accepted, NOT sent/delivered. UNKNOWN never replays.
    const {data:receipt,error:reservation}=await db.from('communication_messages').insert({organization_id:t.organizationId,connection_id:row.id,contact_id:null,
      channel:'EMAIL',direction:'OUTBOUND',message_type:'OUTLOOK_SEND_ATTEMPT',text_body:null,content:{},delivery_status:'UNKNOWN',idempotency_key:key,occurred_at:new Date().toISOString(),
      provenance:{source:'MICROSOFT_OUTLOOK_SEND',sent_by:t.actorId,send_fingerprint:fingerprint}}).select('id,delivery_status,provenance').single();
    if(reservation){if(reservation.code==='23505'){const concurrent=await read();if(concurrent)return respond(concurrent);}throw reservation;}
    let status='QUEUED';
    try{if(replyId)await graph.reply(replyId,body);else await graph.send(recipient,subject,body);}
    catch(error){status=error instanceof MicrosoftError&&!error.uncertain?'FAILED':'UNKNOWN';}
    const result=await db.from('communication_messages').update({delivery_status:status,updated_at:new Date().toISOString()})
      .eq('organization_id',t.organizationId).eq('connection_id',row.id).eq('id',receipt.id).select('id,delivery_status,provenance').single();
    return respond(result.error?receipt:result.data);
  }));
  // Browse is owner-only. Everyone else sees ONLY files explicitly selected for the business.
  router.get('/:connectionId/files',run(async(req,res,t)=>{
    must(t,'organization.read');const canChoose=t.permissions.includes('organization.manage');
    if(req.query.browse==='1'&&!canChoose)throw new MicrosoftError('MICROSOFT_ACCESS_DENIED',403);
    const {row,graph}=await open(t,req.params.connectionId,MS_SCOPES.drive);
    return res.json({organizationId:t.organizationId,selected:selection(row),canChoose,canOpenExcel:hasMsScope(msScopes(conf(row).granted_provider_scopes),MS_SCOPES.excel),
      ...(req.query.browse==='1'?await graph.files(typeof req.query.parent==='string'?req.query.parent:undefined):{})});
  }));
  router.post('/:connectionId/files/select',run(async(req,res,t)=>{
    must(t,'organization.manage','organization.read');const {row,graph}=await open(t,req.params.connectionId,MS_SCOPES.drive);
    const id=req.body?.id;msId(id);
    const file=await graph.selectFile(id),files=selection(row).filter(x=>x.id!==file.id);
    if(files.length>=50)throw new MicrosoftError('MICROSOFT_INPUT_INVALID',400);
    await compare(row,{configuration:{...conf(row),microsoft_files:[...files,file]}});
    return res.json({organizationId:t.organizationId,file});
  }));
  router.post('/:connectionId/files/unselect',run(async(req,res,t)=>{
    must(t,'organization.manage','organization.read');const {row}=await open(t,req.params.connectionId,MS_SCOPES.drive);
    const id=req.body?.id;msId(id);
    await compare(row,{configuration:{...conf(row),microsoft_files:selection(row).filter(x=>x.id!==id)}});
    return res.json({organizationId:t.organizationId,removed:true});
  }));
  async function workbook(t:Tenant,connectionId:string,file:string){
    must(t,'organization.read');msId(file);
    const access=await open(t,connectionId,MS_SCOPES.excel);
    if(!selection(access.row).some(x=>x.id===file&&x.excel))throw new MicrosoftError('MICROSOFT_FILE_NOT_SELECTED',404);
    return access.graph;
  }
  router.get('/:connectionId/excel/:file/worksheets',run(async(req,res,t)=>{
    const graph=await workbook(t,req.params.connectionId,req.params.file);
    return res.json({organizationId:t.organizationId,...await graph.worksheets(req.params.file)});
  }));
  router.get('/:connectionId/excel/:file/:sheet/range',run(async(req,res,t)=>{
    const graph=await workbook(t,req.params.connectionId,req.params.file),range=msRange(req.query.range);
    if(!range)throw new MicrosoftError('MICROSOFT_RANGE_INVALID',400);
    return res.json({organizationId:t.organizationId,...await graph.cells(req.params.file,req.params.sheet,range)});
  }));
  router.patch('/:connectionId/excel/:file/:sheet/cell',run(async(req,res,t)=>{
    must(t,'organization.manage');const graph=await workbook(t,req.params.connectionId,req.params.file),body=msRecord(req.body);
    const address=msRange(body.address);
    // Existing literal values can start with +, - etc; only NEW values are constrained against formula injection.
    const prior=body.previous;
    if(!address||address.includes(':')||!msCellValue(body.value)||!(typeof prior==='boolean'||typeof prior==='number'&&Number.isFinite(prior)||typeof prior==='string'&&prior.length<=5000))
      throw new MicrosoftError('MICROSOFT_INPUT_INVALID',400);
    return res.json({organizationId:t.organizationId,...await graph.changeCell(req.params.file,req.params.sheet,address,prior,body.value)});
  }));
  router.get('/:connectionId/calendar',run(async(req,res,t)=>{
    must(t,'work.assign');const start=Date.parse(String(req.query.start??'')),end=Date.parse(String(req.query.end??''));
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end-start>62*86400000)throw new MicrosoftError('MICROSOFT_INPUT_INVALID',400);
    const {graph}=await open(t,req.params.connectionId,MS_SCOPES.calendar);
    return res.json({organizationId:t.organizationId,...await graph.calendar(new Date(start).toISOString(),new Date(end).toISOString())});
  }));
  router.post('/:connectionId/calendar/events',run(async(req,res,t)=>{
    must(t,'work.assign');const input=msEventInput(req.body),attempt=req.body?.attemptId;
    if(!input||typeof attempt!=='string'||!MS_UUID.test(attempt))throw new MicrosoftError('MICROSOFT_INPUT_INVALID',400);
    const {graph}=await open(t,req.params.connectionId,MS_SCOPES.calendar);
    return res.status(201).json({organizationId:t.organizationId,event:await graph.createEvent(input,attempt)});
  }));
  router.patch('/:connectionId/calendar/events/:id',run(async(req,res,t)=>{
    must(t,'work.assign');const input=msEventInput(req.body),etag=req.body?.etag;
    if(!input||typeof etag!=='string'||!etag||etag.length>256||/[\r\n]/.test(etag))throw new MicrosoftError('MICROSOFT_INPUT_INVALID',400);
    const {graph}=await open(t,req.params.connectionId,MS_SCOPES.calendar);
    return res.json({organizationId:t.organizationId,event:await graph.changeEvent(req.params.id,etag,input)});
  }));
  router.post('/:connectionId/calendar/events/:id/delete',run(async(req,res,t)=>{
    must(t,'work.assign');const etag=req.body?.etag;
    if(typeof etag!=='string'||!etag||etag.length>256||/[\r\n]/.test(etag))throw new MicrosoftError('MICROSOFT_INPUT_INVALID',400);
    const {graph}=await open(t,req.params.connectionId,MS_SCOPES.calendar);
    await graph.removeEvent(req.params.id,etag);return res.json({organizationId:t.organizationId,deleted:true});
  }));
  return router;
}
