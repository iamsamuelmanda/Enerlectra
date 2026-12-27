import crypto from 'node:crypto';
import {Router} from 'express';
import type {SupabaseClient} from '@supabase/supabase-js';
import {createTenantContextResolver,TenantContextError} from '../platform/tenant/resolver.js';
import {readProjectFundingEvidence,canReadProjectFunding} from '../services/projectFundingEvidence.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const errors:Record<string,[number,string]>={PROJECT_FINANCE_AUTHORITY_REQUIRED:[403,'Funding evidence requires business management and sales access.'],PROJECT_FINANCE_NOT_FOUND:[404,'Project quote not found.'],PROJECT_FINANCE_INVALID:[422,'Check the project and confirm the evidence link.'],PROJECT_FINANCE_SCOPE_MISMATCH:[409,'The record does not match this project or is no longer eligible.'],PROJECT_FINANCE_LINK_CONFLICT:[409,'This contract or whole purchase order is already linked or the link changed.'],PROJECT_FINANCE_TOO_MANY_RECORDS:[409,'Too many records to review safely in one pack.']};
export function createProjectFundingRouter(db:SupabaseClient){
 const router=Router({mergeParams:true}),resolver=createTenantContextResolver(db);
 async function tenant(req:any){return resolver.resolve({accessToken:String(req.header('authorization')??'').replace(/^Bearer\s+/i,''),organizationId:req.header('x-organization-id')||undefined,requestId:crypto.randomUUID(),correlationId:crypto.randomUUID(),source:'api'});}
 function fail(res:any,e:any){
  if(e instanceof TenantContextError)return res.status(e.code==='UNAUTHENTICATED'?401:403).json({code:e.code,error:e.message});
  const code=Object.keys(errors).find(k=>String(e?.message??'').includes(k));
  return code?res.status(errors[code][0]).json({code,error:errors[code][1]}):res.status(500).json({code:'PROJECT_FINANCE_UNAVAILABLE',error:'Could not read current project evidence. Try again.'});
 }
 router.get('/',async(req,res)=>{res.set('Cache-Control','private, no-store');try{
  const t=await tenant(req);const id=String((req.params as any).quoteId??'');return res.json(await readProjectFundingEvidence(db,t,id,true));
 }catch(e){return fail(res,e);}});
 router.post('/links',async(req,res)=>{res.set('Cache-Control','private, no-store');try{
  const t=await tenant(req);if(!canReadProjectFunding(t)||!t.permissions.includes('sales.write'))throw new Error('PROJECT_FINANCE_AUTHORITY_REQUIRED');
  const id=String((req.params as any).quoteId??'');const b=req.body;
  if(!uuid.test(id)||!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!['id','kind','targetId','confirmed','removeReason'].includes(k))||!uuid.test(String(b.id))||!uuid.test(String(b.targetId))||!['CONTRACT','PURCHASE_ORDER'].includes(b.kind)||b.confirmed!==true||(b.removeReason!==undefined&&(typeof b.removeReason!=='string'||b.removeReason.trim().length<3||b.removeReason.length>400)))throw new Error('PROJECT_FINANCE_INVALID');
  const r=await db.rpc('change_quote_project_finance_link',{p_org:t.organizationId,p_actor:t.actorId,p_quote:id,p_id:b.id,p_kind:b.kind,p_target:b.targetId,p_confirmed:true,p_remove_reason:b.removeReason??null});
  if(r.error)throw r.error;
  return res.json({organizationId:t.organizationId,linkId:b.id});
 }catch(e){return fail(res,e);}});
 return router;
}
