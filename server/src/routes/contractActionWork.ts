import crypto from 'node:crypto';
import {Router} from 'express';
import type {SupabaseClient} from '@supabase/supabase-js';
import {createTenantContextResolver,TenantContextError} from '../platform/tenant/resolver.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function createContractActionWorkRouter(authDb:SupabaseClient,serviceDb:SupabaseClient){
 const router=Router({mergeParams:true}),resolver=createTenantContextResolver(authDb);
 router.use(async(req,res,next)=>{
  try{
   const authorization=req.headers.authorization;
   const t=await resolver.resolve({accessToken:authorization?.startsWith('Bearer ')?authorization.slice(7).trim():'',
    organizationId:req.header('x-organization-id'),correlationId:req.header('x-correlation-id')||crypto.randomUUID(),requestId:crypto.randomUUID(),source:'api'});
   if(!t.operatingContext.capabilities.includes('CONTRACT_MANAGEMENT'))return res.status(409).json({error:'Contract management is not enabled.',code:'CAPABILITY_NOT_ENABLED'});
   if(!t.permissions.includes('customer.read')||!t.permissions.includes('work.read'))return res.status(403).json({error:'Access to agreements and Work is required.',code:'MISSING_PERMISSION'});
   if(!UUID.test(req.params.contractId))return res.status(400).json({error:'Choose a valid agreement.',code:'CONTRACT_ID_INVALID'});
   const {data,error}=await serviceDb.from('contracts').select('id').eq('organization_id',t.organizationId).eq('id',req.params.contractId).maybeSingle();
   if(error)throw error;if(!data)return res.status(404).json({error:'Agreement not found.',code:'CONTRACT_NOT_FOUND'});
   res.locals.contractWorkTenant=t;next();
  }catch(error){if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});return res.status(500).json({error:'Could not load the agreement.',code:'CONTRACT_WORK_FAILED'});}
 });
 router.get<{contractId:string}>('/',async(req,res)=>{try{
  const t=res.locals.contractWorkTenant;
  const {data,error}=await serviceDb.from('contract_action_work_links').select('action_id,work:work_items!inner(id,situation_id,work_type,title,description,customer_id,status,priority,assigned_actor_id,due_at,completed_at,created_at,updated_at)').eq('organization_id',t.organizationId).eq('contract_id',req.params.contractId);
  if(error)throw error;return res.json({links:data??[],organizationId:t.organizationId});
 }catch{return res.status(500).json({error:'Related work could not be loaded. Try again.',code:'CONTRACT_WORK_LOAD_FAILED'});}});
 router.post<{contractId:string;actionId:string}>('/:actionId',async(req,res)=>{try{
  const t=res.locals.contractWorkTenant;
  if(!t.permissions.includes('work.execute'))return res.status(403).json({error:'Permission to create Work is required.',code:'MISSING_PERMISSION'});
  if(!UUID.test(req.params.actionId))return res.status(400).json({error:'Choose a valid contract action.',code:'CONTRACT_ACTION_ID_INVALID'});
  if(req.body&&Object.keys(req.body).length)return res.status(400).json({error:'Work uses the saved agreement action. Reload it before trying again.',code:'CONTRACT_WORK_INVALID'});
  const {data,error}=await serviceDb.rpc('create_contract_action_work',{p_organization_id:t.organizationId,p_actor_id:t.actorId,p_contract_id:req.params.contractId,p_action_id:req.params.actionId,p_correlation_id:t.correlationId});
  if(error){
   const failures:[string,number,string][]=[
    ['CONTRACT_WORK_AUTHORITY_REQUIRED',403,'Access to agreements and Work is required.'],
    ['WORK_ASSIGN_PERMISSION_REQUIRED',403,'A team member with assignment access must add this assigned action to Work.'],
    ['ASSIGNED_ACTOR_NOT_ACTIVE_MEMBER',409,'Choose an active action owner before adding it to Work.'],
    ['CAPABILITY_NOT_ENABLED',409,'Contract management is not enabled.'],
    ['CONTRACT_NOT_FOUND',404,'Agreement not found.'],['CONTRACT_ACTION_NOT_FOUND',404,'Contract action not found.'],
    ['CONTRACT_ACTIONS_LOCKED',409,'This agreement has ended. Existing related work can still be opened.'],
    ['CONTRACT_ACTION_TERMINAL',409,'Completed or cancelled actions cannot be added to Work.'],
    ['CONTRACT_WORK_SOURCE_CONFLICT',409,'An existing task needs review before it can be linked to this action.'],
    ['CONTRACT_ACTION_INVALID',409,'Review the saved action title, owner and due date before adding it to Work.'],
   ];
   const failure=failures.find(([code])=>error.message?.includes(code));if(failure)return res.status(failure[1]).json({error:failure[2],code:failure[0]});throw error;
  }
  const work=Array.isArray(data)?data[0]:data;if(!work)throw new Error('Work was not confirmed');
  return res.json({work,organizationId:t.organizationId});
 }catch{return res.status(500).json({error:'Could not add this action to Work. Try again.',code:'CONTRACT_WORK_CREATE_FAILED'});}});
 return router;
}
