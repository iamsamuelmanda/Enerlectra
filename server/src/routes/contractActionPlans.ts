import crypto from 'node:crypto';
import {Router} from 'express';
import type {SupabaseClient} from '@supabase/supabase-js';
import {createTenantContextResolver,TenantContextError} from '../platform/tenant/resolver.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const TERMINAL_ACTION_STATUSES=['COMPLETED','CANCELLED'];

export function createContractActionPlansRouter(authDb:SupabaseClient,serviceDb:SupabaseClient,
 released=()=>process.env.CONTRACT_DELIVERABLE_LINKS_ENABLED==='true'){
 const router=Router({mergeParams:true}),resolver=createTenantContextResolver(authDb);
 router.use(async(req,res,next)=>{
  if(!released())return res.status(409).json({error:'Linking agreement deliverables to service plans is not available in this deployment yet.',code:'CONTRACT_PLAN_LINKS_NOT_RELEASED'});
  try{
   const authorization=req.headers.authorization;
   const t=await resolver.resolve({accessToken:authorization?.startsWith('Bearer ')?authorization.slice(7).trim():'',
    organizationId:req.header('x-organization-id'),correlationId:req.header('x-correlation-id')||crypto.randomUUID(),requestId:crypto.randomUUID(),source:'api'});
   if(!t.operatingContext.capabilities.includes('CONTRACT_MANAGEMENT'))return res.status(409).json({error:'Contract management is not enabled.',code:'CAPABILITY_NOT_ENABLED'});
   if(!t.operatingContext.capabilities.includes('MAINTENANCE'))return res.status(409).json({error:'Maintenance is not enabled, so there are no service plans to link.',code:'CAPABILITY_NOT_ENABLED'});
   if(!t.permissions.includes('customer.read')||!t.permissions.includes('site.read'))return res.status(403).json({error:'Access to agreements and service plans is required.',code:'MISSING_PERMISSION'});
   if(!UUID.test(req.params.contractId))return res.status(400).json({error:'Choose a valid agreement.',code:'CONTRACT_ID_INVALID'});
   const {data,error}=await serviceDb.from('contracts').select('id,status,obligations').eq('organization_id',t.organizationId).eq('id',req.params.contractId).maybeSingle();
   if(error)throw error;if(!data)return res.status(404).json({error:'Agreement not found.',code:'CONTRACT_NOT_FOUND'});
   res.locals.contractPlanTenant=t;res.locals.contract=data;next();
  }catch(error){if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});return res.status(500).json({error:'Could not load the agreement.',code:'CONTRACT_PLAN_FAILED'});}
 });
 router.get<{contractId:string}>('/',async(req,res)=>{try{
  const t=res.locals.contractPlanTenant;
  const {data,error}=await serviceDb.from('contract_action_plan_links').select('id,action_id,plan_id,created_at,plan:maintenance_plans!inner(id,title,status,maintenance_type,site_id,asset_id,due_at)').eq('organization_id',t.organizationId).eq('contract_id',req.params.contractId).order('created_at',{ascending:false});
  if(error)throw error;return res.json({links:data??[],organizationId:t.organizationId});
 }catch{return res.status(500).json({error:'Linked service plans could not be loaded. Try again.',code:'CONTRACT_PLAN_LIST_FAILED'});}});
 router.post<{contractId:string;actionId:string}>('/:actionId',async(req,res)=>{try{
  const t=res.locals.contractPlanTenant,contract=res.locals.contract;
  if(!t.permissions.includes('organization.manage'))return res.status(403).json({error:'Organisation management access is required to link deliverables.',code:'MISSING_PERMISSION'});
  if(!req.params.actionId||req.params.actionId.length>64)return res.status(400).json({error:'Choose a valid contract action.',code:'CONTRACT_ACTION_ID_INVALID'});
  const b=req.body;if(!object(b)||Object.keys(b).some(key=>key!=='planId'))return res.status(400).json({error:'Provide a service plan ID only',code:'CONTRACT_PLAN_INVALID'});
  if(typeof b.planId!=='string'||!UUID.test(b.planId))return res.status(400).json({error:'Choose a valid service plan.',code:'CONTRACT_PLAN_ID_INVALID'});
  if(['EXPIRED','TERMINATED'].includes(String(contract.status).toUpperCase()))return res.status(409).json({error:'This agreement has ended. Existing links can still be reviewed.',code:'CONTRACT_ACTIONS_LOCKED'});
  const obligations=Array.isArray(contract.obligations)?contract.obligations:[];
  const action=obligations.find(item=>object(item)&&item.id===req.params.actionId);
  if(!action)return res.status(404).json({error:'Contract action not found.',code:'CONTRACT_ACTION_NOT_FOUND'});
  if(typeof action.status==='string'&&TERMINAL_ACTION_STATUSES.includes(action.status.toUpperCase()))return res.status(409).json({error:'Completed or cancelled actions cannot be linked to a service plan.',code:'CONTRACT_ACTION_TERMINAL'});
  const {data:plan,error:planError}=await serviceDb.from('maintenance_plans').select('id,status,organization_id').eq('organization_id',t.organizationId).eq('id',b.planId).maybeSingle();
  if(planError)throw planError;if(!plan)return res.status(404).json({error:'Service plan not found.',code:'MAINTENANCE_PLAN_NOT_FOUND'});
  if(!['OPEN','ACTIVE'].includes(String(plan.status).toUpperCase()))return res.status(409).json({error:'Only an open or active service plan can be linked.',code:'MAINTENANCE_PLAN_NOT_ACTIVE'});
  const {data,error}=await serviceDb.from('contract_action_plan_links').insert({organization_id:t.organizationId,contract_id:req.params.contractId,action_id:req.params.actionId,plan_id:b.planId,created_by_actor_id:t.actorId}).select('id,action_id,plan_id,created_at').single();
  if(error){
   if(error.message?.includes('contract_action_plan_links_organization_id_contract_id_action_id_plan_id_key')||error.code==='23505')return res.status(409).json({error:'This service plan is already linked to this action.',code:'CONTRACT_PLAN_LINK_EXISTS'});
   throw error;
  }
  return res.status(201).json({link:data,organizationId:t.organizationId});
 }catch{return res.status(500).json({error:'Could not link the service plan. Try again.',code:'CONTRACT_PLAN_CREATE_FAILED'});}});
 router.delete<{contractId:string;linkId:string}>('/:linkId',async(req,res)=>{try{
  const t=res.locals.contractPlanTenant;
  if(!t.permissions.includes('organization.manage'))return res.status(403).json({error:'Organisation management access is required to unlink deliverables.',code:'MISSING_PERMISSION'});
  if(!UUID.test(req.params.linkId))return res.status(400).json({error:'Choose a valid link.',code:'CONTRACT_PLAN_LINK_ID_INVALID'});
  const {data,error}=await serviceDb.from('contract_action_plan_links').delete().eq('id',req.params.linkId).eq('organization_id',t.organizationId).eq('contract_id',req.params.contractId).select('id').maybeSingle();
  if(error)throw error;if(!data)return res.status(404).json({error:'Link not found.',code:'CONTRACT_PLAN_LINK_NOT_FOUND'});
  return res.json({success:true,linkId:data.id,organizationId:t.organizationId});
 }catch{return res.status(500).json({error:'Could not unlink the service plan. Try again.',code:'CONTRACT_PLAN_DELETE_FAILED'});}});
 return router;
}
