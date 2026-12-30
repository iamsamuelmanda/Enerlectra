import type { SupabaseClient } from '@supabase/supabase-js';

type JsonObject = Record<string, unknown>;
function object(value:unknown):JsonObject {
  return value!==null&&typeof value==='object'&&!Array.isArray(value)?value as JsonObject:{};
}
function text(value:unknown):string|null {
  return typeof value==='string'&&value.trim()?value.trim():null;
}

/** Project a signed Meta Cloud API inbound message into the shared conversation model. */
export async function persistWhatsAppCloudApiMessageProjection(db:SupabaseClient,input:{
  organizationId:string;connectionId:string;sourceRecordId:string;occurredAt:string;
  message:JsonObject;contacts:unknown[];
}):Promise<{contactId:string;messageId:string}> {
  const sender=text(input.message.from);
  const providerMessageId=text(input.message.id);
  const type=text(input.message.type)??'unknown';
  if(!sender||!/^[1-9][0-9]{7,14}$/.test(sender)||!providerMessageId||providerMessageId.length>200||
     !Number.isFinite(Date.parse(input.occurredAt))) throw new Error('WHATSAPP_CLOUD_MESSAGE_INVALID');
  const providerContact=input.contacts.map(object).find(item=>item.wa_id===sender);
  const profile=object(providerContact?.profile);
  const displayName=text(profile.name);
  const externalContactId='wa:'+sender;
  // Keep what staff already recorded on this chat (such as who saved them as a prospect): a new
  // message only refreshes the provider's own details.
  const {data:known,error:knownError}=await db.from('communication_contacts').select('metadata,display_name')
    .eq('connection_id',input.connectionId).eq('channel','WHATSAPP').eq('external_contact_id',externalContactId).maybeSingle();
  if(knownError)throw new Error('WHATSAPP_CLOUD_CONTACT_PROJECTION_FAILED');
  const {data:contact,error:contactError}=await db.from('communication_contacts').upsert({
    organization_id:input.organizationId,connection_id:input.connectionId,channel:'WHATSAPP',
    external_contact_id:externalContactId,display_name:displayName??text(known?.display_name),
    metadata:{...object(known?.metadata),phoneE164:'+'+sender,provider:'WHATSAPP_BUSINESS',identitySource:'SIGNED_META_INBOUND_MESSAGE'},
    updated_at:new Date().toISOString(),
  },{onConflict:'connection_id,channel,external_contact_id'}).select('id').single();
  if(contactError||!contact?.id)throw new Error('WHATSAPP_CLOUD_CONTACT_PROJECTION_FAILED');
  const typedContent=object(input.message[type]);
  const content:JsonObject={type};
  let textBody:string|null=null;
  if(type==='text') { textBody=text(typedContent.body);content.text=textBody; }
  else if(['image','video','audio','document','sticker'].includes(type)) {
    content.mediaId=text(typedContent.id);content.mimeType=text(typedContent.mime_type);
    content.caption=text(typedContent.caption);content.filename=text(typedContent.filename);
    content.sha256=text(typedContent.sha256);content.voice=type==='audio'&&typedContent.voice===true;
    textBody=text(typedContent.caption);
  } else if(type==='location') {
    content.latitude=typeof typedContent.latitude==='number'?typedContent.latitude:null;
    content.longitude=typeof typedContent.longitude==='number'?typedContent.longitude:null;
    content.name=text(typedContent.name);content.address=text(typedContent.address);
  } else if(type==='button'||type==='interactive') content.interactive=typedContent;
  const {data:message,error:messageError}=await db.from('communication_messages').upsert({
    organization_id:input.organizationId,connection_id:input.connectionId,contact_id:contact.id,
    channel:'WHATSAPP',direction:'INBOUND',provider_message_id:providerMessageId,
    message_type:type,text_body:textBody,content,delivery_status:'RECEIVED',
    occurred_at:new Date(input.occurredAt).toISOString(),
    provenance:{provider:'WHATSAPP_BUSINESS',source:'SIGNED_META_WEBHOOK',
      source_record_id:input.sourceRecordId,trust_status:'PROVIDER_REPORTED'},
    updated_at:new Date().toISOString(),
  },{onConflict:'connection_id,provider_message_id'}).select('id').single();
  if(messageError||!message?.id)throw new Error('WHATSAPP_CLOUD_MESSAGE_PROJECTION_FAILED');
  return {contactId:String(contact.id),messageId:String(message.id)};
}
