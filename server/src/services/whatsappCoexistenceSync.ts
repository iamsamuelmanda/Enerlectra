import type { SupabaseClient } from '@supabase/supabase-js';
export type WhatsAppSyncType = 'history' | 'smb_app_state_sync';
type SyncOutcome = { syncType: WhatsAppSyncType; status: 'ACCEPTED' | 'ALREADY_REQUESTED' | 'FAILED'; requestId?: string; errorCode?: string };
const SYNC_TYPES: WhatsAppSyncType[] = ['smb_app_state_sync', 'history'];
const WINDOW_MS = 24 * 60 * 60 * 1000;
async function updateRequest(db: SupabaseClient, org: string, connection: string, type: WhatsAppSyncType, values: Record<string, unknown>): Promise<boolean> {
 const {error}=await db.from('integration_whatsapp_sync_requests').update({...values,updated_at:new Date().toISOString()}).eq('organization_id',org).eq('connection_id',connection).eq('sync_type',type);
 return !error;
}
export async function initiateWhatsAppCoexistenceSync(db: SupabaseClient,input:{organizationId:string;connectionId:string;phoneNumberId:string;accessToken:string;graphApiVersion:string;onboardedAt?:string}):Promise<SyncOutcome[]> {
 const outcomes:SyncOutcome[]=[];
 const started=Date.parse(input.onboardedAt??new Date().toISOString());
 const valid=Number.isFinite(started)&&started<=Date.now()+60_000;
 const expires=valid?new Date(started+WINDOW_MS).toISOString():new Date().toISOString();
 const open=valid&&Date.now()<=started+WINDOW_MS;
 for(const syncType of SYNC_TYPES){
  const expired=!open;
  const {error:claimError}=await db.from('integration_whatsapp_sync_requests').insert({organization_id:input.organizationId,connection_id:input.connectionId,sync_type:syncType,status:expired?'EXPIRED':'REQUESTING',requested_at:new Date().toISOString(),window_expires_at:expires,error_code:expired?'WHATSAPP_SYNC_WINDOW_EXPIRED':null});
  if(claimError?.code==='23505'){outcomes.push({syncType,status:'ALREADY_REQUESTED'});continue;}
  if(claimError){outcomes.push({syncType,status:'FAILED',errorCode:'SYNC_REQUEST_CLAIM_FAILED'});continue;}
  if(expired){outcomes.push({syncType,status:'FAILED',errorCode:'WHATSAPP_SYNC_WINDOW_EXPIRED'});continue;}
  try{
   const url=new URL('https://graph.facebook.com/'+input.graphApiVersion+'/'+encodeURIComponent(input.phoneNumberId)+'/smb_app_data');
   const response=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+input.accessToken,'content-type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',sync_type:syncType}),signal:AbortSignal.timeout(15000)});
   let payload:unknown;try{payload=await response.json();}catch{payload=null;}
   const root=payload!==null&&typeof payload==='object'&&!Array.isArray(payload)?payload as Record<string,unknown>:{};
   const data=root.data!==null&&typeof root.data==='object'&&!Array.isArray(root.data)?root.data as Record<string,unknown>:root;
   const requestId=typeof data.request_id==='string'&&data.request_id.trim()?data.request_id.trim():null;
   if(!response.ok||!requestId){
    const metaError=root.error!==null&&typeof root.error==='object'?root.error as Record<string,unknown>:{};
    const code=typeof metaError.code==='number'?'META_SYNC_REJECTED_'+String(metaError.code):'META_SYNC_REQUEST_REJECTED';
    const saved=await updateRequest(db,input.organizationId,input.connectionId,syncType,{status:'FAILED',error_code:code});
    outcomes.push({syncType,status:'FAILED',errorCode:saved?code:'SYNC_REQUEST_STATE_PERSIST_FAILED'});continue;
   }
   const saved=await updateRequest(db,input.organizationId,input.connectionId,syncType,{status:'ACCEPTED',provider_request_id:requestId,accepted_at:new Date().toISOString(),error_code:null});
   outcomes.push(saved?{syncType,status:'ACCEPTED',requestId}:{syncType,status:'FAILED',errorCode:'SYNC_REQUEST_STATE_PERSIST_FAILED'});
  }catch{
   const saved=await updateRequest(db,input.organizationId,input.connectionId,syncType,{status:'FAILED',error_code:'META_SYNC_TRANSPORT_FAILED'});
   outcomes.push({syncType,status:'FAILED',errorCode:saved?'META_SYNC_TRANSPORT_FAILED':'SYNC_REQUEST_STATE_PERSIST_FAILED'});
  }
 }
 return outcomes;
}
export async function recordWhatsAppCoexistenceSyncWebhook(db:SupabaseClient,input:{organizationId:string;connectionId:string;field:WhatsAppSyncType;value:Record<string,unknown>}):Promise<void>{
 const history=Array.isArray(input.value.history)?input.value.history:[];
 const metadata=history.map(item=>{if(item===null||typeof item!=='object'||Array.isArray(item))return{};const m=(item as Record<string,unknown>).metadata;return m!==null&&typeof m==='object'&&!Array.isArray(m)?m as Record<string,unknown>:{};});
 const number=(v:unknown):number|null=>{if(typeof v!=='number'&&typeof v!=='string')return null;const n=Number(v);return Number.isFinite(n)?n:null;};
 const phases=metadata.map(m=>number(m.phase)).filter((v):v is number=>v!==null&&Number.isInteger(v)&&v>=0&&v<=2);
 const phase=phases.length?Math.max(...phases):null;
 const current=metadata.filter(m=>number(m.phase)===phase);
 const progresses=current.map(m=>number(m.progress)).filter((v):v is number=>v!==null&&v>=0&&v<=100);
 const chunks=current.map(m=>number(m.chunk_order)).filter((v):v is number=>v!==null&&Number.isInteger(v)&&v>=0);
 const declined=input.field==='history'&&history.some(item=>{if(item===null||typeof item!=='object'||Array.isArray(item))return false;const errors=(item as Record<string,unknown>).errors;return Array.isArray(errors)&&errors.some(e=>e!==null&&typeof e==='object'&&!Array.isArray(e)&&(e as Record<string,unknown>).code===2593109);});
 const requestId=typeof input.value.request_id==='string'&&input.value.request_id.trim()?input.value.request_id.trim():null;
 const {data,error}=await db.rpc('record_whatsapp_coexistence_sync_webhook',{p_organization_id:input.organizationId,p_connection_id:input.connectionId,p_sync_type:input.field,p_request_id:requestId,p_progress:progresses.length?String(Math.max(...progresses)):null,p_chunk_order:chunks.length?Math.max(...chunks):null,p_phase:phase,p_declined:declined});
 if(error||data!==true)throw new Error('WHATSAPP_SYNC_WEBHOOK_TRACKING_FAILED');
}
