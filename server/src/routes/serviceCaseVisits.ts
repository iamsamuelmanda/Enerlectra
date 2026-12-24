import crypto from 'node:crypto';
import {Router} from 'express';
import type {SupabaseClient} from '@supabase/supabase-js';
import {createTenantContextResolver,TenantContextError} from '../platform/tenant/resolver.js';
import {NATIVE_RECORD_DOMAINS} from '../services/nativeRecordDomains.js';
import {fieldVisitAssigneeScope} from '../services/fieldVisitAccess.js';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Params={capability:'CUSTOMER_SUPPORT'|'WARRANTY';sourceId:string};
const failures:Record<string,[number,string]>={
 SERVICE_VISIT_INVALID:[422,'Check the visit details and try again.'],
 SERVICE_VISIT_PURPOSE_REQUIRED:[422,'Describe what the visit should achieve.'],
 SERVICE_VISIT_AUTHORITY_REQUIRED:[403,'Access to the case and permission to arrange site visits are required.'],
 SERVICE_VISIT_CAPABILITIES_REQUIRED:[409,'Enable both the case work area and Field service before arranging a visit.'],
 SERVICE_VISIT_SOURCE_NOT_FOUND:[404,'Case not found.'],
 SERVICE_VISIT_SOURCE_CLOSED:[409,'This case is resolved or closed. Review it before arranging further work.'],
 SERVICE_VISIT_ALREADY_OPEN:[409,'This case already has an open visit. Open that visit to review or change its appointment.'],
 SERVICE_VISIT_REQUEST_CONFLICT:[409,'This visit reference was already used with different details. Reload before trying again.'],
 SERVICE_VISIT_LOCATION_REQUIRED:[422,'Choose a location for this visit.'],
 SERVICE_VISIT_LOCATION_INVALID:[422,'Choose an active location in this business.'],
 SERVICE_VISIT_LOCATION_CONFLICT:[422,'The case, location and equipment must belong together. Review their saved details.'],
 SERVICE_VISIT_EQUIPMENT_INVALID:[422,'The equipment on this case is no longer available. Review the case first.'],
 SERVICE_VISIT_ASSIGNMENT_REQUIRED:[403,'Assignment access is required to choose a technician.'],
 SERVICE_VISIT_TECHNICIAN_INVALID:[422,'Choose an active team member who can carry out work.'],
 SERVICE_VISIT_SCHEDULE_INVALID:[422,'The appointment must end after it starts.'],
};
export function createServiceCaseVisitsRouter(authDb:SupabaseClient,serviceDb:SupabaseClient){
 const router=Router({mergeParams:true}),resolver=createTenantContextResolver(authDb);
 router.use(async(req,res,next)=>{try{
  const {capability,sourceId}=req.params as Params;
  if(!['CUSTOMER_SUPPORT','WARRANTY'].includes(capability)||!UUID.test(sourceId))return res.status(404).json({error:'Case not found.',code:'SERVICE_VISIT_SOURCE_NOT_FOUND'});
  const auth=req.headers.authorization??'';
  const t=await resolver.resolve({accessToken:auth.startsWith('Bearer ')?auth.slice(7).trim():'',organizationId:req.header('x-organization-id'),requestId:crypto.randomUUID(),correlationId:req.header('x-correlation-id')||crypto.randomUUID(),source:'api'});
  if(!t.operatingContext.capabilities.includes(capability))return res.status(409).json({error:'This case work area is not enabled.',code:'CAPABILITY_NOT_ENABLED'});
  if(!t.permissions.includes(NATIVE_RECORD_DOMAINS[capability].read))return res.status(403).json({error:'Access to this case is required.',code:'MISSING_PERMISSION'});
  const {data,error}=await serviceDb.from(NATIVE_RECORD_DOMAINS[capability].table).select('id,title,status,customer_id,site_id,asset_id').eq('organization_id',t.organizationId).eq('id',sourceId).maybeSingle();
  if(error)throw error;if(!data)return res.status(404).json({error:'Case not found.',code:'SERVICE_VISIT_SOURCE_NOT_FOUND'});
  res.locals.serviceVisitTenant=t;res.locals.serviceVisitSource=data;next();
 }catch(error){if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});return res.status(500).json({error:'The case could not be loaded. Try again.',code:'SERVICE_VISIT_LOAD_FAILED'});}});
 router.get<Params>('/',async(req,res)=>{try{
  const t=res.locals.serviceVisitTenant,source=res.locals.serviceVisitSource;
  if(!t.operatingContext.capabilities.includes('FIELD_SERVICE'))return res.json({available:false,reason:'NOT_ENABLED',canCreate:false,visits:[],total:null});
  if(!t.permissions.includes(NATIVE_RECORD_DOMAINS.FIELD_SERVICE.read))return res.json({available:false,reason:'ACCESS_REQUIRED',canCreate:false,visits:[],total:null});
  const page=Number(req.query.page??1);if(!Number.isSafeInteger(page)||page<1||page>100000)return res.status(422).json({error:'Choose a valid visit history page.',code:'SERVICE_VISIT_PAGE_INVALID'});
  const visitScope=fieldVisitAssigneeScope(t);
  let query:any=serviceDb.from('service_case_field_visits').select('field_service_order_id,created_at,visit:field_service_orders!inner(id,title,status,assigned_to,scheduled_start,scheduled_end,outcome,updated_at)',{count:'exact'})
   .eq('organization_id',t.organizationId).eq('source_capability',req.params.capability).eq('source_record_id',req.params.sourceId);
  // A technician sees only the visits assigned to them.
  if(visitScope)query=query.eq('visit.assigned_to',visitScope);
  const {data,error,count}=await query
   .order('created_at',{ascending:false}).order('field_service_order_id').range((page-1)*20,page*20-1);
  if(error)throw error;
  const closed=req.params.capability==='CUSTOMER_SUPPORT'?['RESOLVED','CLOSED']:['REJECTED','RESOLVED','CLOSED'];
  return res.json({available:true,canCreate:!visitScope&&t.permissions.includes(NATIVE_RECORD_DOMAINS.FIELD_SERVICE.write)&&t.permissions.includes(NATIVE_RECORD_DOMAINS[req.params.capability].write)&&!closed.includes(source.status),visits:data??[],page,total:count??0,organizationId:t.organizationId});
 }catch{return res.status(500).json({error:'Related visits could not be loaded. Try again.',code:'SERVICE_VISIT_LOAD_FAILED'});}});
 router.post<Params>('/',async(req,res)=>{try{
  const t=res.locals.serviceVisitTenant;
  if(!t.operatingContext.capabilities.includes('FIELD_SERVICE'))return res.status(409).json({error:failures.SERVICE_VISIT_CAPABILITIES_REQUIRED[1],code:'SERVICE_VISIT_CAPABILITIES_REQUIRED'});
  if(fieldVisitAssigneeScope(t)||!t.permissions.includes(NATIVE_RECORD_DOMAINS.FIELD_SERVICE.read)||!t.permissions.includes(NATIVE_RECORD_DOMAINS.FIELD_SERVICE.write)||!t.permissions.includes(NATIVE_RECORD_DOMAINS[req.params.capability].write))return res.status(403).json({error:failures.SERVICE_VISIT_AUTHORITY_REQUIRED[1],code:'SERVICE_VISIT_AUTHORITY_REQUIRED'});
  const b=req.body;
  if(!b||typeof b!=='object'||Array.isArray(b)||typeof b.id!=='string'||!UUID.test(b.id)||Object.keys(b).some(k=>!['id','purpose','siteId','assignedTo','scheduledStart','scheduledEnd'].includes(k)))return res.status(422).json({error:failures.SERVICE_VISIT_INVALID[1],code:'SERVICE_VISIT_INVALID'});
  if(typeof b.purpose!=='string'||!b.purpose.trim()||b.purpose.trim().length>2000)return res.status(422).json({error:failures.SERVICE_VISIT_PURPOSE_REQUIRED[1],code:'SERVICE_VISIT_PURPOSE_REQUIRED'});
  for(const key of ['siteId','assignedTo'])if(b[key]!==undefined&&b[key]!==null&&(typeof b[key]!=='string'||!UUID.test(b[key])))return res.status(422).json({error:failures.SERVICE_VISIT_INVALID[1],code:'SERVICE_VISIT_INVALID'});
  for(const key of ['scheduledStart','scheduledEnd'])if(b[key]!==undefined&&b[key]!==null&&(typeof b[key]!=='string'||!Number.isFinite(Date.parse(b[key]))))return res.status(422).json({error:failures.SERVICE_VISIT_INVALID[1],code:'SERVICE_VISIT_INVALID'});
  if(b.scheduledEnd&&(!b.scheduledStart||Date.parse(b.scheduledEnd)<=Date.parse(b.scheduledStart)))return res.status(422).json({error:failures.SERVICE_VISIT_SCHEDULE_INVALID[1],code:'SERVICE_VISIT_SCHEDULE_INVALID'});
  if(b.assignedTo&&!t.permissions.includes('work.assign'))return res.status(403).json({error:failures.SERVICE_VISIT_ASSIGNMENT_REQUIRED[1],code:'SERVICE_VISIT_ASSIGNMENT_REQUIRED'});
  const {id,...payload}=b;
  const {data,error}=await serviceDb.rpc('arrange_service_case_field_visit',{p_organization_id:t.organizationId,p_actor_id:t.actorId,p_source_capability:req.params.capability,p_source_id:req.params.sourceId,p_visit_id:id,p_payload:payload});
  if(error){const failure=Object.keys(failures).find(key=>error.message?.includes(key));if(failure)return res.status(failures[failure][0]).json({error:failures[failure][1],code:failure});if(error.code==='23505')return res.status(409).json({error:failures.SERVICE_VISIT_REQUEST_CONFLICT[1],code:'SERVICE_VISIT_REQUEST_CONFLICT'});throw error;}
  if(!data)throw new Error('Visit was not confirmed');return res.json({visit:Array.isArray(data)?data[0]:data,organizationId:t.organizationId});
 }catch{return res.status(500).json({error:'The visit could not be confirmed. Keep these details and try again.',code:'SERVICE_VISIT_CREATE_FAILED'});}});
 return router;
}
