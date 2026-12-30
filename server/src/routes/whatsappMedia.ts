import { Router, raw, type Request, type Response, type NextFunction } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { TenantContext } from '../platform/tenant/context.js';
import { decryptConnectorCredentials } from '../services/integrationCredentialVault.js';
import { isWhatsAppCustomerServiceWindowOpen, sendWhatsAppMediaMessage } from '../services/whatsappOutboundMessaging.js';
import { downloadWhatsAppMedia, parseWhatsAppMediaSubmission, safeWhatsAppFilename, uploadWhatsAppMedia, WHATSAPP_MEDIA_MAX_BYTES } from '../services/whatsappMedia.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SEND_RESULT='id,contact_id,connection_id,channel,direction,message_type,text_body,delivery_status,provider_message_id,occurred_at,provenance';
const validKind=(kind:unknown):kind is string=>typeof kind==='string'&&['image','video','audio','document','sticker'].includes(kind);
const noStore=(res:Response)=>res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin'});
// Bound process memory on the free server; do not enqueue large uploads or downloads without limit.
let activeTransfers=0;
function reserveTransfer(res:Response) {
  if (activeTransfers>=3) { res.status(503).json({error:'Media is busy. Please try again shortly.',code:'WHATSAPP_MEDIA_BUSY',confirmedNotSent:true});return false; }
  activeTransfers+=1;
  return true;
}

export function createWhatsAppMediaRouter(db:SupabaseClient, tenant:(req:Request)=>Promise<TenantContext>, tenantError:(error:unknown,res:Response)=>boolean) {
  const router=Router();
  async function loadConnection(context:TenantContext, id:string) {
    const {data,error}=await db.from('integration_connections').select('id,provider_key,status,credential_ciphertext,configuration,access_scopes')
      .eq('organization_id',context.organizationId).eq('id',id).eq('provider_key','WHATSAPP_BUSINESS').eq('status','ACTIVE').maybeSingle();
    if(error)throw error;
    if(!data?.credential_ciphertext||data.access_scopes?.read!==true)return null;
    const phoneNumberId=typeof data.configuration?.phone_number_id==='string'?data.configuration.phone_number_id:'';
    const scopes=data.configuration?.granted_provider_scopes;
    if(!/^\d{5,30}$/.test(phoneNumberId)||!Array.isArray(scopes)||!scopes.includes('whatsapp_business_messaging'))return null;
    return {id:data.id,ciphertext:data.credential_ciphertext,phoneNumberId};
  }
  function credentials(connection:NonNullable<Awaited<ReturnType<typeof loadConnection>>>) {
    const decrypted=decryptConnectorCredentials(connection.ciphertext);
    const accessToken=typeof decrypted.access_token==='string'?decrypted.access_token:'';
    if(!accessToken)throw new Error('WHATSAPP_MEDIA_CONNECTION_INVALID');
    return {phoneNumberId:connection.phoneNumberId,accessToken,graphApiVersion:process.env.META_GRAPH_API_VERSION??'v24.0'};
  }
  router.get('/:messageId',async(req,res)=>{
    noStore(res);
    let reserved=false;
    try{
      const context=await tenant(req);
      if(!context.permissions.includes('communication.read'))return res.status(403).json({error:'Communication access is required.'});
      if(!UUID.test(req.params.messageId))return res.status(400).json({error:'Invalid message.'});
      // Resolve the provider media ID only from our tenant-bound communication record,
      // never from a client-supplied remote ID or URL.
      const {data:message,error}=await db.from('communication_messages').select('id,connection_id,contact_id,message_type,content')
        .eq('organization_id',context.organizationId).eq('id',req.params.messageId).eq('channel','WHATSAPP').maybeSingle();
      if(error)throw error;
      if(!message?.connection_id||!message.contact_id||!validKind(message.message_type)||typeof message.content?.mediaId!=='string')return res.status(404).json({error:'This attachment is unavailable.'});
      const {data:contact,error:contactError}=await db.from('communication_contacts').select('id,verification_status')
        .eq('organization_id',context.organizationId).eq('id',message.contact_id).eq('connection_id',message.connection_id).eq('channel','WHATSAPP').maybeSingle();
      if(contactError)throw contactError;
      if(!contact||contact.verification_status==='REJECTED')return res.status(404).json({error:'This attachment is unavailable.'});
      const connection=await loadConnection(context,message.connection_id);
      if(!connection)return res.status(409).json({error:'Reconnect WhatsApp to access its attachments.'});
      if(!reserveTransfer(res))return; reserved=true;
      const media=await downloadWhatsAppMedia(credentials(connection),message.content.mediaId,message.message_type,message.content.sha256);
      // Even documents are attachment-only, never executable/inline HTML. The UI receives a
      // scoped authenticated blob and will inline only our image/audio/video allowlist.
      const filename=safeWhatsAppFilename(message.content.filename,media.mimeType).replace(/[^\x20-\x7e]|["\\]/g,'_');
      res.set({'Content-Type':media.mimeType,'Content-Disposition':'attachment; filename="'+filename+'"','Content-Length':String(media.bytes.length)});
      return res.end(media.bytes);
    }catch(error){if(tenantError(error,res))return;return res.status(502).json({error:'This attachment could not be retrieved from WhatsApp. It may no longer be available from the provider.',code:'WHATSAPP_MEDIA_UNAVAILABLE'});}
    finally{if(reserved)activeTransfers-=1;}
  });

  // Read role and tenant before buffering any file; clients must use a fixed raw body MIME.
  async function authorizeUpload(req:Request,res:Response,next:NextFunction){
    noStore(res);
    try{
      const context=await tenant(req);
      if(!context.permissions.includes('communication.read')||!context.permissions.includes('communication.send')){res.status(403).json({error:'WhatsApp sending requires communication.read and communication.send.'});return;}
      if(!req.is('application/octet-stream')||!req.header('x-whatsapp-media')){res.status(400).json({error:'Choose a supported attachment.',confirmedNotSent:true});return;}
      if(!reserveTransfer(res))return;
      let released=false;const release=()=>{if(!released){released=true;activeTransfers-=1;}};
      res.once('finish',release);res.once('close',release);
      res.locals.whatsAppMediaContext=context;next();
    }catch(error){if(tenantError(error,res))return;res.status(500).json({error:'Could not verify WhatsApp sending access.',confirmedNotSent:true});}
  }
  function receiveUpload(req:Request,res:Response,next:NextFunction){
    raw({type:'application/octet-stream',limit:WHATSAPP_MEDIA_MAX_BYTES,inflate:false})(req,res,(error:unknown)=>{
      if(!error){next();return;}
      const status=(error as {status?:number})?.status===413?413:400;
      res.status(status).json({error:status===413?'This attachment exceeds 16 MB.':'Could not read the attachment.',confirmedNotSent:true});
    });
  }
  router.post('/send',authorizeUpload,receiveUpload,async(req,res)=>{
    const context=res.locals.whatsAppMediaContext as TenantContext;
    let queuedId:string|null=null;
    let provenance:Record<string,unknown>={};
    try{
      const media=parseWhatsAppMediaSubmission(req.header('x-whatsapp-media'),req.body);
      if(!media||!UUID.test(media.contactId))return res.status(400).json({error:'Choose a valid supported image, video, audio or document within the file size limit.',code:'WHATSAPP_MEDIA_INVALID',confirmedNotSent:true});
      const key='wa-media:'+media.idempotencyKey;
      const readAttempt=async()=>{
        const {data,error}=await db.from('communication_messages').select(SEND_RESULT)
          .eq('organization_id',context.organizationId).eq('idempotency_key',key).maybeSingle();
        if(error)throw error;return data;
      };
      const replay=(attempt:any)=>{
        if(attempt?.provenance?.media_fingerprint!==media.fingerprint||attempt?.contact_id!==media.contactId||attempt?.channel!=='WHATSAPP'||attempt?.direction!=='OUTBOUND'||attempt?.message_type!==media.kind)
          return res.status(409).json({error:'This send attempt was already used for a different attachment.',code:'WHATSAPP_OUTBOUND_IDEMPOTENCY_CONFLICT'});
        return res.json({message:{id:attempt.id,delivery_status:attempt.delivery_status},alreadySubmitted:true});
      };
      const previous=await readAttempt();if(previous)return replay(previous);
      const {data:contact,error:contactError}=await db.from('communication_contacts').select('id,connection_id,channel,external_contact_id,verification_status')
        .eq('organization_id',context.organizationId).eq('id',media.contactId).maybeSingle();
      if(contactError)throw contactError;
      if(!contact||contact.channel!=='WHATSAPP'||!contact.connection_id||contact.verification_status==='REJECTED'||!/^wa:[1-9][0-9]{7,14}$/.test(contact.external_contact_id??''))
        return res.status(404).json({error:'WhatsApp contact not found.',confirmedNotSent:true});
      const connection=await loadConnection(context,contact.connection_id);
      if(!connection)return res.status(409).json({error:'The business WhatsApp connection is not active or does not have messaging permission.',confirmedNotSent:true});
      const {data:lastInbound,error:windowError}=await db.from('communication_messages').select('occurred_at')
        .eq('organization_id',context.organizationId).eq('connection_id',connection.id).eq('contact_id',contact.id).eq('channel','WHATSAPP').eq('direction','INBOUND')
        .order('occurred_at',{ascending:false}).limit(1).maybeSingle();
      if(windowError)throw windowError;
      if(!isWhatsAppCustomerServiceWindowOpen(lastInbound?.occurred_at))return res.status(409).json({error:'The 24-hour WhatsApp customer service window is closed. Wait until the customer messages again or use an approved template.',code:'WHATSAPP_CUSTOMER_SERVICE_WINDOW_CLOSED',confirmedNotSent:true});
      const auth=credentials(connection);
      const content={type:media.kind,filename:media.filename,mimeType:media.mimeType,caption:media.caption,voice:media.voice,sha256:media.digest};
      provenance={provider:'WHATSAPP_BUSINESS',source:'ENERLECTRA_WORKSPACE',actor_id:context.actorId,
        send_state:'QUEUED',idempotency_key:key,media_fingerprint:media.fingerprint,
        customer_service_window_ends_at:new Date(Date.parse(lastInbound!.occurred_at)+24*60*60*1000).toISOString()};
      // Reserve before any provider request, exactly as with text messages. A concurrent retry
      // must not create any second upload/send. Raw bytes are never stored in our database.
      const {data:queued,error:queueError}=await db.from('communication_messages').insert({
        organization_id:context.organizationId,connection_id:connection.id,contact_id:contact.id,channel:'WHATSAPP',direction:'OUTBOUND',provider_message_id:null,idempotency_key:key,
        message_type:media.kind,text_body:media.caption,content,delivery_status:'QUEUED',occurred_at:new Date().toISOString(),provenance,
      }).select('id').single();
      if(queueError?.code==='23505'){const raced=await readAttempt();if(raced)return replay(raced);throw queueError;}
      if(queueError||!queued?.id)throw queueError??new Error('WHATSAPP_MEDIA_QUEUE_FAILED');
      queuedId=queued.id;
      let mediaId:string;
      try{
        mediaId=await uploadWhatsAppMedia(auth,media);
        // If we fail before sending the message it is safe to report confirmed-not-sent.
        // Persist the upload reference before the actual send. A crash must never retry the send blindly.
        const {error:updateError}=await db.from('communication_messages').update({content:{...content,mediaId},updated_at:new Date().toISOString()})
          .eq('organization_id',context.organizationId).eq('id',queuedId);
        if(updateError)throw updateError;
        if(!isWhatsAppCustomerServiceWindowOpen(lastInbound?.occurred_at))throw new Error('WHATSAPP_CUSTOMER_SERVICE_WINDOW_CLOSED');
      }catch{
        await db.from('communication_messages').update({delivery_status:'FAILED',provenance:{...provenance,send_state:'REJECTED',error_code:'WHATSAPP_MEDIA_UPLOAD_FAILED'}})
          .eq('organization_id',context.organizationId).eq('id',queuedId);
        return res.status(502).json({error:'The attachment was not sent. Check the file and WhatsApp connection before trying again.',code:'WHATSAPP_MEDIA_UPLOAD_FAILED',confirmedNotSent:true});
      }
      try{
        const sent=await sendWhatsAppMediaMessage({...auth,recipient:contact.external_contact_id.slice(3),kind:media.kind,mediaId,caption:media.caption,filename:media.filename,voice:media.voice});
        const {data:updated,error:updateError}=await db.from('communication_messages').update({
          provider_message_id:sent.messageId,delivery_status:'SENT',provenance:{...provenance,send_state:'ACCEPTED_BY_META',meta_message_id:sent.messageId},updated_at:new Date().toISOString(),
        }).eq('organization_id',context.organizationId).eq('id',queuedId).select('id,delivery_status').single();
        if(updateError||!updated)throw new Error('WHATSAPP_OUTBOUND_ACCEPTANCE_PERSIST_FAILED');
        return res.status(201).json({message:updated,providerAccepted:true});
      }catch(error){
        const code=error instanceof Error?error.message:'WHATSAPP_META_SEND_OUTCOME_UNKNOWN';
        const rejected=/^WHATSAPP_META_SEND_REJECTED_\d+$/.test(code);
        const status=rejected?'FAILED':'UNKNOWN';
        await db.from('communication_messages').update({delivery_status:status,provenance:{...provenance,send_state:rejected?'REJECTED':'OUTCOME_UNKNOWN',error_code:rejected?code:'WHATSAPP_META_SEND_OUTCOME_UNKNOWN'}})
          .eq('organization_id',context.organizationId).eq('id',queuedId);
        return res.status(502).json({error:rejected?'WhatsApp rejected the attachment. Check the file before trying again.':'WhatsApp may have accepted this attachment. Check its delivery status before retrying.',code:rejected?code:'WHATSAPP_META_SEND_OUTCOME_UNKNOWN',confirmedNotSent:rejected});
      }
    }catch(error){
      // Once reserved, a failure may have happened after the send. Never claim certainty.
      if(queuedId){await db.from('communication_messages').update({delivery_status:'UNKNOWN',provenance:{...provenance,send_state:'OUTCOME_UNKNOWN'}}).eq('organization_id',context.organizationId).eq('id',queuedId).then(()=>undefined,()=>undefined);}
      return res.status(500).json({error:queuedId?'Could not confirm attachment status. Check the conversation before retrying.':'Could not prepare the attachment.',confirmedNotSent:!queuedId});
    }
  });
  return router;
}
