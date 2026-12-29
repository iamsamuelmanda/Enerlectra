import crypto from 'node:crypto';
import {Router,type RequestHandler} from 'express';
import type {SupabaseClient} from '@supabase/supabase-js';
import {createTenantContextResolver,TenantContextError} from '../platform/tenant/resolver.js';
import {maintenanceOccurrenceDate,validMaintenanceRecurrence} from '../services/maintenanceOccurrences.js';
import {maintenanceSourceSetup} from '../services/maintenanceReadiness.js';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Params={planId:string};
const errors:Record<string,[number,string]>={
 MAINTENANCE_WORK_AUTHORITY_REQUIRED:[403,'Access to maintenance and Work is required to schedule this work.'],
 CAPABILITY_NOT_ENABLED:[409,'Maintenance is not enabled.'],
 MAINTENANCE_DATE_REQUIRED:[422,'Refresh the plan and choose its planned date before scheduling work.'],
 MAINTENANCE_PLAN_NOT_FOUND:[404,'Maintenance plan not found.'],
 MAINTENANCE_PLAN_NOT_ACTIVE:[409,'Activate this plan before scheduling new work.'],
 MAINTENANCE_PLAN_CHANGED:[409,'The planned date has changed. Reload the plan before scheduling another occurrence.'],
 MAINTENANCE_RECURRENCE_INVALID:[409,'Choose one-time work or a repeat interval from 1 to 365 days.'],
 MAINTENANCE_SITE_UNAVAILABLE:[409,'Choose an active location before scheduling work.'],
 MAINTENANCE_EQUIPMENT_CHANGED:[409,'Review the equipment location and customer before scheduling work.'],
 MAINTENANCE_CUSTOMER_UNAVAILABLE:[409,'Review the customer account before scheduling work.'],
 WORK_ASSIGN_PERMISSION_REQUIRED:[403,'A team member who can assign work must schedule this plan with its configured owner.'],
 ASSIGNED_ACTOR_NOT_ACTIVE_MEMBER:[409,'Choose an active team member as the plan owner.'],
 MAINTENANCE_WORK_SOURCE_CONFLICT:[409,'Existing work conflicts with this planned occurrence. Ask an administrator to review it.'],
 MAINTENANCE_WORK_NOT_FOUND:[409,'The linked work could not be found. Ask an administrator to review this occurrence.'],
};
export function createMaintenanceWorkRouter(authDb:SupabaseClient,serviceDb:SupabaseClient){
 const router=Router({mergeParams:true}),resolver=createTenantContextResolver(authDb);
 const authorize:RequestHandler<Params>=async(req,res,next)=>{try{
  const token=req.headers.authorization??'';
  const tenant=await resolver.resolve({accessToken:token.startsWith('Bearer ')?token.slice(7).trim():'',organizationId:req.header('x-organization-id'),correlationId:req.header('x-correlation-id')||crypto.randomUUID(),requestId:crypto.randomUUID(),source:'api'});
  if(!tenant.operatingContext.capabilities.includes('MAINTENANCE'))return res.status(409).json({error:errors.CAPABILITY_NOT_ENABLED[1],code:'CAPABILITY_NOT_ENABLED'});
  if(!tenant.permissions.includes('site.read')||!tenant.permissions.includes('work.read'))return res.status(403).json({error:errors.MAINTENANCE_WORK_AUTHORITY_REQUIRED[1],code:'MAINTENANCE_WORK_AUTHORITY_REQUIRED'});
  const id=(req.params as Params).planId;if(!UUID.test(id))return res.status(404).json({error:'Maintenance plan not found.',code:'MAINTENANCE_PLAN_NOT_FOUND'});
  const {data,error}=await serviceDb.from('maintenance_plans').select('id,title,status,site_id,asset_id,owner_id,due_at,recurrence,updated_at').eq('organization_id',tenant.organizationId).eq('id',id).maybeSingle();
  if(error)throw error;if(!data)return res.status(404).json({error:'Maintenance plan not found.',code:'MAINTENANCE_PLAN_NOT_FOUND'});
  res.locals.maintenanceTenant=tenant;res.locals.maintenancePlan=data;next();
 }catch(error){if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});return res.status(500).json({error:'Maintenance work could not be loaded. Try again.',code:'MAINTENANCE_WORK_LOAD_FAILED'});}};
 router.get<Params>('/work-occurrences',authorize,async(req,res)=>{try{
  const t=res.locals.maintenanceTenant,plan=res.locals.maintenancePlan,page=Number(req.query.page??1);
  if(!Number.isSafeInteger(page)||page<1||page>100000)return res.status(422).json({error:'Choose a valid history page.',code:'MAINTENANCE_PAGE_INVALID'});
  const columns='scheduled_for,next_due_at,interval_days,adopted_legacy,created_at,created_by_actor_id,work:work_items!inner(id,title,status,due_at,assigned_actor_id,completed_at)';
  const [history,current]=await Promise.all([
   serviceDb.from('maintenance_work_occurrences').select(columns,{count:'exact'}).eq('organization_id',t.organizationId).eq('maintenance_plan_id',plan.id).order('scheduled_for',{ascending:false}).range((page-1)*20,page*20-1),
   plan.due_at?serviceDb.from('maintenance_work_occurrences').select(columns).eq('organization_id',t.organizationId).eq('maintenance_plan_id',plan.id).eq('scheduled_for',plan.due_at).maybeSingle():Promise.resolve({data:null,error:null}),
  ]);
  const beyondHistory=history.error?.code==='PGRST103'&&page>1;
  if(history.error&&!beyondHistory)throw history.error;if(current.error)throw current.error;
  let {data,count}=history;
  if(beyondHistory){
   const total=await serviceDb.from('maintenance_work_occurrences').select('maintenance_plan_id',{count:'exact',head:true}).eq('organization_id',t.organizationId).eq('maintenance_plan_id',plan.id);
   if(total.error)throw total.error;
   data=[];count=total.count??0;
  }
  const ids=[...new Set([...(data??[]),...(current.data?[current.data]:[])].flatMap((item:any)=>[item.created_by_actor_id,item.work?.assigned_actor_id]).filter(Boolean))];
  const actors=ids.length?await serviceDb.from('actors').select('id,display_name,email').in('id',ids):{data:[],error:null};
  if(actors.error)throw actors.error;
  const names=new Map((actors.data??[]).map((item:any)=>[item.id,item.display_name?.trim()||item.email||'Team member']));
  const decorate=(item:any)=>({...item,created_by_name:names.get(item.created_by_actor_id)||'Team member',work:{...item.work,assigned_name:item.work.assigned_actor_id?(names.get(item.work.assigned_actor_id)||'Team member'):null}});
  const occurrences=(data??[]).map(decorate);
  const validRecurrence=validMaintenanceRecurrence(plan.recurrence);
  const setupRequired=plan.status!=='ACTIVE'?'PLAN_NOT_ACTIVE':!maintenanceOccurrenceDate({scheduledFor:plan.due_at})?'DATE_REQUIRED':!validRecurrence?'RECURRENCE_INVALID':!t.permissions.includes('work.execute')?'WORK_EXECUTION_REQUIRED':plan.owner_id&&!t.permissions.includes('work.assign')?'ASSIGN_PERMISSION_REQUIRED':await maintenanceSourceSetup(serviceDb,t.organizationId,plan);
  return res.json({plan,occurrences,currentOccurrence:current.data?decorate(current.data):null,page,total:count??0,canSchedule:setupRequired===null,setupRequired,organizationId:t.organizationId});
 }catch{return res.status(500).json({error:'Scheduled work could not be loaded. Try again.',code:'MAINTENANCE_WORK_LOAD_FAILED'});}});
 router.post<Params>('/generate-work',authorize,async(req,res)=>{try{
  const t=res.locals.maintenanceTenant;if(!t.permissions.includes('work.execute'))return res.status(403).json({error:errors.MAINTENANCE_WORK_AUTHORITY_REQUIRED[1],code:'MAINTENANCE_WORK_AUTHORITY_REQUIRED'});
  const scheduledFor=maintenanceOccurrenceDate(req.body);if(!scheduledFor)return res.status(422).json({error:errors.MAINTENANCE_DATE_REQUIRED[1],code:'MAINTENANCE_DATE_REQUIRED'});
  const result=await serviceDb.rpc('schedule_maintenance_occurrence',{p_organization_id:t.organizationId,p_actor_id:t.actorId,p_plan_id:req.params.planId,p_scheduled_for:scheduledFor,p_correlation_id:t.correlationId});
  if(result.error){const key=Object.keys(errors).find(key=>result.error.message?.includes(key));if(key)return res.status(errors[key][0]).json({error:errors[key][1],code:key});if(result.error.code==='23505'||result.error.message?.includes('IDEMPOTENCY_KEY_ALREADY_USED'))return res.status(409).json({error:errors.MAINTENANCE_WORK_SOURCE_CONFLICT[1],code:'MAINTENANCE_WORK_SOURCE_CONFLICT'});throw result.error;}
  const receipt=result.data;if(!receipt?.work?.id||!receipt.maintenancePlan?.id||!receipt.occurrence)throw new Error('Missing scheduling receipt');
  return res.status(receipt.created?201:200).json({...receipt,capability:'MAINTENANCE',organizationId:t.organizationId});
 }catch{return res.status(500).json({error:'The scheduling result is not confirmed. Retry the same planned date to check for existing work.',code:'MAINTENANCE_WORK_CREATE_FAILED'});}});
 return router;
}
