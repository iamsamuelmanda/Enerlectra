import {visitPartsStillInStock} from '../services/repairHandoffs.js';
import crypto from 'node:crypto';
import {Router} from 'express';
import type {SupabaseClient} from '@supabase/supabase-js';
import {createTenantContextResolver,TenantContextError} from '../platform/tenant/resolver.js';
import {validateVisitCompletionReport} from '../services/fieldServiceReports.js';
import {canSeeFieldVisit} from '../services/fieldVisitAccess.js';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Params={visitId:string;reportId?:string};
const errors:Record<string,[number,string]>={
 VISIT_REPORT_AUTHORITY_REQUIRED:[403,'Access to this visit and permission to carry out work are required.'],
 CAPABILITY_NOT_ENABLED:[409,'Field service is not enabled.'],
 FIELD_SERVICE_VISIT_NOT_FOUND:[404,'Visit not found.'],
 VISIT_REPORT_ASSIGNEE_REQUIRED:[409,'Assign a technician before recording the visit report.'],
 VISIT_REPORT_PERFORMER_REQUIRED:[403,'The assigned technician or an organisation manager must record or complete this report.'],
 VISIT_REPORT_INVALID:[422,'Check the visit outcome, materials, customer response and evidence.'],
 VISIT_REPORT_REQUEST_CONFLICT:[409,'This report reference already contains different details. Reload the report before trying again.'],
 VISIT_REPORT_STATUS_REQUIRED:[409,'A visit must be in progress to record a new report or complete its work.'],
 VISIT_REPORT_CORRECTION_REQUIRED:[422,'Explain what changed before saving a corrected report.'],
 VISIT_REPORT_NOT_FOUND:[404,'Report not found for this visit.'],
 VISIT_REPORT_STALE:[409,'A newer report was saved. Review it before completing the visit.'],
};
function failure(error:{message?:string;code?:string},res:any){const key=Object.keys(errors).find(key=>error.message?.includes(key));if(key)return res.status(errors[key][0]).json({error:errors[key][1],code:key});if(error.code==='23505')return res.status(409).json({error:errors.VISIT_REPORT_REQUEST_CONFLICT[1],code:'VISIT_REPORT_REQUEST_CONFLICT'});return res.status(500).json({error:'The report could not be confirmed. Keep these details and try again.',code:'VISIT_REPORT_SAVE_FAILED'});}
export function createFieldServiceReportsRouter(authDb:SupabaseClient,serviceDb:SupabaseClient){
 const router=Router({mergeParams:true}),resolver=createTenantContextResolver(authDb);
 router.use(async(req,res,next)=>{try{
  const auth=req.headers.authorization??'';
  const t=await resolver.resolve({accessToken:auth.startsWith('Bearer ')?auth.slice(7).trim():'',organizationId:req.header('x-organization-id'),correlationId:req.header('x-correlation-id')||crypto.randomUUID(),requestId:crypto.randomUUID(),source:'api'});
  if(!t.operatingContext.capabilities.includes('FIELD_SERVICE'))return res.status(409).json({error:errors.CAPABILITY_NOT_ENABLED[1],code:'CAPABILITY_NOT_ENABLED'});
  if(!t.permissions.includes('site.read'))return res.status(403).json({error:errors.VISIT_REPORT_AUTHORITY_REQUIRED[1],code:'VISIT_REPORT_AUTHORITY_REQUIRED'});
  const visitId=(req.params as Params).visitId;if(!UUID.test(visitId))return res.status(404).json({error:'Visit not found.',code:'FIELD_SERVICE_VISIT_NOT_FOUND'});
  const {data,error}=await serviceDb.from('field_service_orders').select('id,status,assigned_to,latest_completion_report_id,completion_report_id,updated_at').eq('organization_id',t.organizationId).eq('id',visitId).maybeSingle();
  if(error)throw error;if(!data||!canSeeFieldVisit(t,data))return res.status(404).json({error:'Visit not found.',code:'FIELD_SERVICE_VISIT_NOT_FOUND'});
  res.locals.visitReportTenant=t;res.locals.visitReportVisit=data;next();
 }catch(error){if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});return res.status(500).json({error:'Visit reports could not be loaded. Try again.',code:'VISIT_REPORT_LOAD_FAILED'});}});
 async function withActors(reports:any[]){
  const actorIds=[...new Set(reports.flatMap(report=>[report.recorded_by_actor_id,report.performed_by_actor_id]).filter(Boolean))];
  if(!actorIds.length)return reports;
  const {data,error}=await serviceDb.from('actors').select('id,display_name,email').in('id',actorIds);if(error)throw error;
  const names=new Map((data??[]).map(actor=>[actor.id,actor.display_name?.trim()||actor.email]));
  return reports.map(report=>({...report,recorded_by_name:names.get(report.recorded_by_actor_id)||'Team member',performed_by_name:names.get(report.performed_by_actor_id)||'Assigned technician'}));
 }
 router.get<Params>('/',async(req,res)=>{try{
  const t=res.locals.visitReportTenant,v=res.locals.visitReportVisit,page=Number(req.query.page??1);
  if(!Number.isSafeInteger(page)||page<1||page>100000)return res.status(422).json({error:'Choose a valid report history page.',code:'VISIT_REPORT_PAGE_INVALID'});
  const [history,latest]=await Promise.all([
   serviceDb.from('field_service_completion_reports').select('id,revision,recorded_by_actor_id,performed_by_actor_id,recording_basis,supersedes_report_id,created_at,correction_reason:body->>correctionReason',{count:'exact'}).eq('organization_id',t.organizationId).eq('field_service_order_id',req.params.visitId).order('revision',{ascending:false}).range((page-1)*20,page*20-1),
   v.latest_completion_report_id?serviceDb.from('field_service_completion_reports').select('*').eq('organization_id',t.organizationId).eq('field_service_order_id',req.params.visitId).eq('id',v.latest_completion_report_id).maybeSingle():Promise.resolve({data:null,error:null}),
  ]);
  if(history.error)throw history.error;if(latest.error)throw latest.error;
  const decorated=await withActors([...(history.data??[]),...(latest.data?[latest.data]:[])]);
  const canRecord=v.status==='IN_PROGRESS'&&!!v.assigned_to&&t.permissions.includes('work.execute')&&(v.assigned_to===t.actorId||t.permissions.includes('organization.manage'));
  // Naming a part the way Stock does is what lets it be taken out of stock afterwards.
  const parts=canRecord&&t.operatingContext.capabilities.includes('STOCK')&&t.permissions.includes('stock.read')?await serviceDb.from('stock_products').select('name,unit').eq('organization_id',t.organizationId).eq('status','ACTIVE').order('name').limit(200):null;
  // After the visit, whoever looks after stock can finish the job from here.
  const partsInStock=v.status==='COMPLETED'&&t.operatingContext.capabilities.includes('STOCK')&&t.permissions.includes('stock.write')?(await visitPartsStillInStock(serviceDb,t.organizationId,{visitId:v.id}).catch(()=>[])).length>0:false;
  return res.json({partsInStock,stockParts:parts&&!parts.error?parts.data??[]:[],visit:v,reports:decorated.slice(0,history.data?.length??0),latest:latest.data?decorated[decorated.length-1]:null,page,total:history.count??0,canRecord,canComplete:canRecord&&!!latest.data&&latest.data.performed_by_actor_id===v.assigned_to,organizationId:t.organizationId});
 }catch{return res.status(500).json({error:'Visit reports could not be loaded. Try again.',code:'VISIT_REPORT_LOAD_FAILED'});}});
 router.get<Params>('/:reportId',async(req,res)=>{try{
  const t=res.locals.visitReportTenant;if(!UUID.test(req.params.reportId??''))return res.status(404).json({error:'Report not found.',code:'VISIT_REPORT_NOT_FOUND'});
  const {data,error}=await serviceDb.from('field_service_completion_reports').select('*').eq('organization_id',t.organizationId).eq('field_service_order_id',req.params.visitId).eq('id',req.params.reportId).maybeSingle();
  if(error)throw error;if(!data)return res.status(404).json({error:'Report not found.',code:'VISIT_REPORT_NOT_FOUND'});
  return res.json({report:(await withActors([data]))[0],organizationId:t.organizationId});
 }catch{return res.status(500).json({error:'This report could not be loaded. Try again.',code:'VISIT_REPORT_LOAD_FAILED'});}});
 router.post<Params>('/',async(req,res)=>{try{
  const t=res.locals.visitReportTenant;if(!t.permissions.includes('work.execute'))return res.status(403).json({error:errors.VISIT_REPORT_AUTHORITY_REQUIRED[1],code:'VISIT_REPORT_AUTHORITY_REQUIRED'});
  const b=req.body;if(!b||typeof b!=='object'||Array.isArray(b)||typeof b.id!=='string'||!UUID.test(b.id))return res.status(422).json({error:'Use a valid report reference.',code:'VISIT_REPORT_INVALID'});
  const {id,...payload}=b,result=validateVisitCompletionReport(payload);
  if(result.valid===false)return res.status(422).json({error:result.message,code:result.code});
  const saved=await serviceDb.rpc('record_field_service_report',{p_organization_id:t.organizationId,p_actor_id:t.actorId,p_visit_id:req.params.visitId,p_report_id:id,p_payload:result.report});
  if(saved.error)return failure(saved.error,res);const report=Array.isArray(saved.data)?saved.data[0]:saved.data;if(!report)throw new Error('Report was not confirmed');
  return res.json({report,organizationId:t.organizationId});
 }catch{return res.status(500).json({error:'The report could not be confirmed. Keep these details and try again.',code:'VISIT_REPORT_SAVE_FAILED'});}});
 router.post<Params>('/complete',async(req,res)=>{try{
  const t=res.locals.visitReportTenant;if(!t.permissions.includes('work.execute'))return res.status(403).json({error:errors.VISIT_REPORT_AUTHORITY_REQUIRED[1],code:'VISIT_REPORT_AUTHORITY_REQUIRED'});
  const b=req.body;if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(key=>key!=='reportId')||typeof b.reportId!=='string'||!UUID.test(b.reportId))return res.status(422).json({error:'Choose the saved report to complete this visit.',code:'VISIT_REPORT_INVALID'});
  const result=await serviceDb.rpc('complete_field_service_visit',{p_organization_id:t.organizationId,p_actor_id:t.actorId,p_visit_id:req.params.visitId,p_report_id:b.reportId});
  if(result.error)return failure(result.error,res);const visit=Array.isArray(result.data)?result.data[0]:result.data;if(!visit)throw new Error('Completion was not confirmed');
  return res.json({visit,organizationId:t.organizationId});
 }catch{return res.status(500).json({error:'Visit completion could not be confirmed. Check its current status before trying again.',code:'VISIT_COMPLETION_FAILED'});}});
 return router;
}
