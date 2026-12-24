import { Router, type Request } from 'express';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { createRequestScopedSupabaseClient } from '../platform/supabase/request-client.js';

const uuid = (v: unknown): v is string => typeof v === 'string' &&
 /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const isBinding = (v: any): v is {bindingId:string; caseId:string} => !!v && uuid(v.bindingId) && uuid(v.caseId);
const isCue = (v: any): v is {bindingId:string; caseId:string; messageId:string; connectionId:string; title:string; occurredAt:string} =>
 !!v && uuid(v.bindingId) && uuid(v.caseId) && uuid(v.messageId) && uuid(v.connectionId) && typeof v.title==='string' &&
 typeof v.occurredAt==='string' && Number.isFinite(Date.parse(v.occurredAt));
const ownsExactly = (value: unknown, keys: string[]) => !!value && typeof value==='object' && !Array.isArray(value) &&
 Object.keys(value).sort().join(',')===keys.sort().join(',');

export function createMessageSupportRoutingRouter(db: SupabaseClient, caller=createRequestScopedSupabaseClient) {
 const resolve=createTenantContextResolver(db);
 const router=Router();
 async function context(req:Request) {
  const authorization=req.header('authorization');
  const accessToken=authorization?.startsWith('Bearer ')?authorization.slice(7).trim():'';
  const t=await resolve.resolve({accessToken,organizationId:req.header('x-organization-id')||undefined,
   correlationId:req.header('x-correlation-id')||randomUUID(),requestId:req.header('x-request-id')||randomUUID(),source:'api'});
  if (!['communication.read','customer.read'].every(permission=>t.permissions.includes(permission)))
   throw new Error('SUPPORT_THREAD_READ_FORBIDDEN');
  return {t,api:caller(accessToken)};
 }
 function run(operation:'read'|'confirm'|'revoke') {
  return async (req:Request,res:any) => {
   res.set('Cache-Control','private, no-store');
   const rawMessageId=req.params.messageId;
   if(!uuid(rawMessageId)) return res.status(400).json({code:'SUPPORT_THREAD_MESSAGE_INVALID'});
   const messageId=rawMessageId.toLowerCase();
   try {
    const {t,api}=await context(req), args={p_org:t.organizationId};
    if(operation==='read'){
     const [binding,cues]=await Promise.all([
      api.rpc('read_support_gmail_thread_binding',{...args,p_seed_message:messageId}),
      api.rpc('read_support_gmail_thread_cues',{...args,p_message:messageId})
     ]);
     if(binding.error||cues.error)throw (binding.error||cues.error);
     if((binding.data!==null&&!isBinding(binding.data))||!Array.isArray(cues.data)||
       cues.data.some(cue=>!isCue(cue)||cue.messageId!==messageId))throw new Error('SUPPORT_THREAD_READ_UNCONFIRMED');
     const canConfirm=t.operatingContext.capabilities.includes('CUSTOMER_SUPPORT') &&
       ['customer.write','work.execute'].every(v=>t.permissions.includes(v)) && process.env.PLATFORM_SUPPORT_EVIDENCE_ATTACH_ENABLED==='true';
     return res.json({organizationId:t.organizationId,messageId,binding:binding.data,cues:cues.data,canConfirm});
    }
    if(operation==='confirm'){
     if(!ownsExactly(req.body,['caseId','confirm'])||req.body.confirm!==true||!uuid(req.body.caseId))
      return res.status(400).json({code:'SUPPORT_THREAD_EXPLICIT_CONFIRMATION_REQUIRED'});
     if(process.env.PLATFORM_SUPPORT_EVIDENCE_ATTACH_ENABLED!=='true') return res.status(403).json({code:'SUPPORT_THREAD_BINDING_UNAVAILABLE'});
     const caseId=req.body.caseId.toLowerCase();
     const response=await api.rpc('confirm_support_gmail_thread',{...args,p_case:caseId,p_seed_message:messageId,p_confirm:true});
     if(response.error)throw response.error;
     if(!uuid(response.data))throw new Error('SUPPORT_THREAD_READ_UNCONFIRMED');
     return res.json({organizationId:t.organizationId,messageId,binding:{bindingId:response.data,caseId}});
    }
    if(!ownsExactly(req.body,['bindingId'])||!uuid(req.body.bindingId))return res.status(400).json({code:'SUPPORT_THREAD_BINDING_INVALID'});
    const existing=await api.rpc('read_support_gmail_thread_binding',{...args,p_seed_message:messageId});
    if(existing.error)throw existing.error;
    if(!isBinding(existing.data)||existing.data.bindingId!==req.body.bindingId.toLowerCase())
      return res.status(404).json({code:'SUPPORT_THREAD_BINDING_UNAVAILABLE'});
    const response=await api.rpc('revoke_support_gmail_thread',{...args,p_binding:existing.data.bindingId});
    if(response.error)throw response.error;
    return res.json({organizationId:t.organizationId,messageId,revoked:response.data===true});
   }catch(error){
    if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({code:error.code});
    const err=error as {code?:string;message?:string};
    if(err?.code==='42501'||err?.message==='SUPPORT_THREAD_READ_FORBIDDEN')
      return res.status(403).json({code:'SUPPORT_THREAD_ACCESS_REQUIRED'});
    if(['SUPPORT_THREAD_NOT_OWNED_OR_MATCHED','SUPPORT_THREAD_SOURCE_UNVERIFIED','SUPPORT_THREAD_ALREADY_BOUND'].includes(err?.message||''))
      return res.status(409).json({code:err.message});
    return res.status(503).json({code:'SUPPORT_THREAD_UNCONFIRMED'});
   }
  };
 }
 router.get('/support-routing/cues',async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  const connectionId=req.query.connectionId;
  if(connectionId!==undefined&&!uuid(connectionId))return res.status(400).json({code:'SUPPORT_THREAD_CONNECTION_INVALID'});
  try {
   const {t,api}=await context(req);
   const {data,error}=await api.rpc('read_support_gmail_thread_cues',{
    p_org:t.organizationId,p_message:null,p_connection:typeof connectionId==='string'?connectionId.toLowerCase():null
   });
   if(error)throw error;
   if(!Array.isArray(data)||data.some(row=>!isCue(row)||(typeof connectionId==='string'&&row.connectionId!==connectionId.toLowerCase())))
    throw new Error('SUPPORT_THREAD_READ_UNCONFIRMED');
   return res.json({organizationId:t.organizationId,cues:data});
  }catch(error){
   if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({code:error.code});
   const e=error as {code?:string;message?:string};
   if(e?.code==='42501'||e?.message==='SUPPORT_THREAD_READ_FORBIDDEN')return res.status(403).json({code:'SUPPORT_THREAD_ACCESS_REQUIRED'});
   return res.status(503).json({code:'SUPPORT_THREAD_UNCONFIRMED'});
  }
 });
 router.get('/messages/:messageId/support-routing',run('read'));
 router.post('/messages/:messageId/support-routing',run('confirm'));
 router.post('/messages/:messageId/support-routing/revoke',run('revoke'));
 return router;
}
