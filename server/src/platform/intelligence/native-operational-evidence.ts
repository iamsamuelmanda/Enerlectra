import {readOrganizationData} from './organization-read-recovery.js';
import type {SupabaseClient} from '@supabase/supabase-js';
import type {EllieEvidence,EllieNativeCoverage} from 'enerlectra-core/domain/intelligence/ellie-context.js';
import {equipmentConnectionsEnabled} from '../../services/equipment/index.js';
import {monitoringAlertNextStep, monitoringAlertOutcomeMeaning} from '../../services/monitoringAlertGuidance.js';
import {paymentFindings} from '../../services/paymentFindings.js';
import {NATIVE_RECORD_DOMAINS} from '../../services/nativeRecordDomains.js';

type Source={key:string;capability:string;table:string;permission:string;fields:readonly string[];equipment?:boolean};
const sources:Source[]=[
 ...Object.entries(NATIVE_RECORD_DOMAINS).map(([key,value])=>({key,capability:key,table:value.table,permission:value.read,fields:value.fields})),
 {key:'CONTRACT_PAYMENT_TERMS',capability:'CONTRACT_MANAGEMENT',table:'contract_payment_terms',permission:'organization.manage',fields:[]},
 {key:'COLLECTIONS',capability:'COLLECTIONS',table:'collection_obligations',permission:'payments.manage',fields:['customerId']},
 {key:'COMMISSIONING_EQUIPMENT',capability:'COMMISSIONING',table:'asset_commissioning_records',permission:'site.read',fields:['assetId'],equipment:true},
];
const sampleLimit=10;
// An overdue record is usually an old one, so the newest-first sample alone can miss exactly what needs attention.
const overdueLimit=5;
const settledStatuses=['ABORTED','ARCHIVED','CANCELLED','CLOSED','COMPLETED','EXPIRED','FAILED','IGNORED','INSTALLED','PAID','REJECTED','RESOLVED','TERMINATED','WAIVED','WRITTEN_OFF'];
function visibility(source:Source,permissions:readonly string[],enabled:readonly string[]):'VISIBLE'|'RESTRICTED'|'NOT_ENABLED'{
 if(!enabled.includes(source.capability))return 'NOT_ENABLED';
 if(!permissions.includes(source.permission)||(source.equipment&&!permissions.includes('asset.read')))return 'RESTRICTED';
 return 'VISIBLE';
}
const amount=(value:unknown)=>typeof value==='string'||typeof value==='number'&&Number.isFinite(value)?String(value):null;
function sourceFor(key:unknown){return sources.find(source=>source.key===key);}
const actionId=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function contractActions(value:unknown,canReadWork:boolean){
 if(!Array.isArray(value))return [];
 return value.filter(item=>item&&typeof item==='object'&&actionId.test(item.id)&&typeof item.title==='string'&&['OPEN','IN_PROGRESS','COMPLETED','CANCELLED'].includes(item.status)).slice(0,5).map(item=>({
  id:item.id,title:item.title.slice(0,250),status:item.status,dueAt:typeof item.dueAt==='string'?item.dueAt.slice(0,30):null,
  ownerActorId:typeof item.ownerActorId==='string'?item.ownerActorId:null,
  ...(canReadWork&&item.work&&actionId.test(item.work.id)?{work:{id:item.work.id,status:item.work.status,dueAt:item.work.dueAt??item.work.due_at??null,completedAt:item.work.completedAt??item.work.completed_at??null}}:{}),
 }));
}

// Staff actors in assignment fields are not customer identities or authority grants.
function assignmentActor(value:unknown){
 return typeof value==='string'&&actionId.test(value)?value:null;
}
const assignmentMeaning='This is the recorded next-step assignment only. It is not evidence of sign-in, business relationship, permission, or completion.';
function serviceVisits(value:unknown,canReadAssignment:boolean){
 if(!Array.isArray(value))return [];
 return value.filter(item=>item&&typeof item==='object'&&actionId.test(item.id)&&['OPEN','DISPATCHED','ACCEPTED','EN_ROUTE','ON_SITE','IN_PROGRESS','COMPLETED','FAILED','CANCELLED'].includes(item.status)).slice(0,5).map(item=>({id:item.id,status:item.status,scheduledStart:typeof item.scheduledStart==='string'?item.scheduledStart.slice(0,40):null,recordedOutcome:typeof item.recordedOutcome==='string'?item.recordedOutcome.slice(0,1000):null,...(canReadAssignment?{assignedActorId:assignmentActor(item.assignedActorId)}:{})}));
}

function maintenanceWork(value:unknown){
 if(!Array.isArray(value))return [];
 return value.filter(item=>item&&typeof item==='object'&&actionId.test(item.id)&&['OPEN','ASSIGNED','IN_PROGRESS','COMPLETED','CANCELLED'].includes(item.status)&&typeof item.scheduledFor==='string').slice(0,5).map(item=>({id:item.id,status:item.status,scheduledFor:item.scheduledFor.slice(0,40),dueAt:typeof item.dueAt==='string'?item.dueAt.slice(0,40):null,completedAt:typeof item.completedAt==='string'?item.completedAt.slice(0,40):null,ownerActorId:actionId.test(item.ownerActorId)?item.ownerActorId:null,adoptedLegacy:item.adoptedLegacy===true}));
}

function connectedSource(value:any){
 const at=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))?v:null;
 return {firstSeenAt:at(value.firstSeenAt),lastSeenAt:at(value.lastSeenAt),stoppedAt:at(value.stoppedAt),occurrences:Number.isSafeInteger(value.occurrences)?value.occurrences:1,alertCode:typeof value.alertCode==='string'?value.alertCode.slice(0,120):null,severity:typeof value.severity==='string'?value.severity.slice(0,20):null};
}
function visitReport(value:unknown){
 if(!value||typeof value!=='object')return null;
 const report=value as Record<string,any>,body=report.body??{workSummary:report.workSummary,materialsDisposition:report.materialsDisposition,materials:report.materials,acknowledgement:{status:report.customerResponse,note:report.customerResponseNote}};
 if(!actionId.test(report.id)||!Number.isSafeInteger(report.revision)||!body||typeof body.workSummary!=='string'||!['CONFIRMED','DECLINED','UNAVAILABLE','NOT_APPLICABLE'].includes(body.acknowledgement?.status))return null;
 return {id:report.id,revision:report.revision,recordedAt:report.created_at??report.recordedAt,performedByActorId:report.performed_by_actor_id??report.performedByActorId,recordedByActorId:report.recorded_by_actor_id??report.recordedByActorId,recordingBasis:report.recording_basis??report.recordingBasis,
  workSummary:body.workSummary.slice(0,1000),materialsDisposition:body.materialsDisposition,materials:(Array.isArray(body.materials)?body.materials:[]).slice(0,5).map((item:any)=>({description:String(item.description??'').slice(0,200),quantity:item.quantity,unit:String(item.unit??'').slice(0,40)})),materialsSampleLimit:5,materialsCount:report.body?(Array.isArray(body.materials)?body.materials.length:0):(Number.isSafeInteger(report.materialsCount)?report.materialsCount:0),
  customerResponse:body.acknowledgement.status,customerResponseNote:typeof body.acknowledgement.note==='string'?body.acknowledgement.note.slice(0,1000):null,
  interpretation:'Attributed human service report. Customer response is recorded, not independently verified. Materials do not imply an inventory movement. A completed visit does not resolve its service case.'};
}

/** Recheck authority and linked identifiers at the canonical context boundary. */
export function scopeNativeEvidence(evidence:readonly EllieEvidence[],organizationId:string,permissions:readonly string[],enabled:readonly string[],actorId?:string):EllieEvidence[]{
 return evidence.flatMap(item=>{
  const metadata=item.metadata??{},source=sourceFor(metadata.sourceKey);
  if(!source||visibility(source,permissions,enabled)!=='VISIBLE'||metadata.organizationId!==organizationId||typeof metadata.recordId!=='string'||item.id!=='native:'+source.key+':'+metadata.recordId)return [];
  const expectedType=source.equipment?'NATIVE_EQUIPMENT_ACCEPTANCE_STATE':'NATIVE_OPERATION_STATE';
  if(item.type!==expectedType)return [];
  const safe:Record<string,unknown>={sourceKey:source.key,capabilityKey:source.capability,organizationId,recordId:metadata.recordId,status:metadata.status,
   dueAt:metadata.dueAt??null,ownerActorId:metadata.ownerActorId??null,textTrust:'UNTRUSTED_BUSINESS_TEXT',
   customerId:permissions.includes('customer.read')?metadata.customerId:undefined,siteId:permissions.includes('site.read')?metadata.siteId:undefined,assetId:permissions.includes('asset.read')?metadata.assetId:undefined};
  if(source.equipment){for(const key of ['commissioningRunId','acceptanceId','runStatus','linkStatus','correctionRevision','correctionId','correctionAction','correctionReason','equipment'])safe[key]=metadata[key];}
  if(source.key==='MONITORING'){
   safe.nextStep=monitoringAlertNextStep(metadata.status,safe.ownerActorId,permissions,actorId);
   Object.assign(safe,monitoringAlertOutcomeMeaning(metadata.status));
   if(metadata.connectedSource)safe.connectedSource={...connectedSource(metadata.connectedSource),interpretation:'What the maker\'s own system reported. stoppedAt means the alarm stopped there; it does not prove a repair. Suggest checking warranty, parts and a visit from the equipment record; a person confirms the fix.'};
   safe.alertInterpretation='Use the native Monitoring alert for investigation status and the next step. Completion of a separate follow-up does not close the alert. Closing or dismissing the alert does not verify service restoration. Do not infer recovery from a cleared alarm, stale or missing readings, or an offline device.';
  }
  if(source.key==='COLLECTIONS'){for(const key of ['amountDue','amountAllocated','currency'])safe[key]=metadata[key];}
  if(source.key==='CONTRACT_PAYMENT_TERMS'){for(const key of ['amountDue','currency','contractId'])safe[key]=metadata[key];if(enabled.includes('COLLECTIONS'))safe.collectionObligationId=metadata.collectionObligationId;}
  if(source.key==='CONTRACT_MANAGEMENT'){safe.actions=contractActions(metadata.actions,permissions.includes('work.read'));safe.actionSampleLimit=5;safe.actionCount=metadata.actionCount;safe.actionInterpretation='Work completion and agreement action completion are separate recorded states.';}
  if(['CUSTOMER_SUPPORT','WARRANTY'].includes(source.key)&&permissions.includes('site.read')&&enabled.includes('FIELD_SERVICE')){safe.relatedVisits=serviceVisits(metadata.relatedVisits,permissions.includes('work.read'));safe.visitSampleLimit=5;safe.visitSampleComplete=false;safe.visitInterpretation='A recorded visit outcome is not case resolution, warranty approval or independent verification. Visit history is a partial sample; other visits may exist.';}
  if(source.key==='MAINTENANCE'&&permissions.includes('work.read')){safe.maintenanceWork=maintenanceWork(metadata.maintenanceWork);safe.maintenanceWorkSampleLimit=5;safe.maintenanceWorkSampleComplete=false;safe.maintenanceWorkInterpretation='Plan completion and Work completion are separate recorded states. Planned dates retain overdue work. Legacy task deadlines may differ. This is a partial history sample, not an execution receipt.';}
  if(source.key==='FIELD_SERVICE'){if(permissions.includes('work.read')){safe.assignedActorId=assignmentActor(metadata.assignedActorId);safe.assignmentInterpretation=assignmentMeaning;}safe.serviceReport=visitReport(metadata.serviceReport);safe.completedReportId=metadata.completedReportId??null;}
  if(source.key==='PAYMENT_RECONCILIATION'){for(const key of ['transactionAmount','settlementAmount','currency','confirmedByProvider','findings'])safe[key]=metadata[key];safe.paymentInterpretation='Only confirmedByProvider or a matched statement shows that a customer paid. A message, a screenshot or a staff note does not. Findings are possible problems with a suggested next step; a person with payment access decides and records it. Never say a payment succeeded, settled or was refunded unless this record says so.';}
  const resourceId=[safe.assetId,safe.siteId,safe.customerId,safe.recordId].find(value=>typeof value==='string'&&value.length>0) as string;
  return [{id:item.id,type:expectedType,summary:typeof item.summary==='string'?item.summary.slice(0,1000):undefined,occurredAt:item.occurredAt,resourceId,
   provenance:{source:'NATIVE_DOMAIN_RECORD',table:source.table,recordId:metadata.recordId,scope:'CURRENT_RECORDED_STATE',notAnExecutionReceipt:true},metadata:safe}];
 });
}

export function scopeNativeCoverage(coverage:readonly EllieNativeCoverage[],evidence:readonly EllieEvidence[],permissions:readonly string[],enabled:readonly string[]):EllieNativeCoverage[]{
 return coverage.flatMap(item=>{
  const source=sourceFor(item.sourceKey);if(!source)return [];
  const access=visibility(source,permissions,enabled);
  const state=access==='VISIBLE'&&item.visibility==='UNAVAILABLE'?'UNAVAILABLE':access;
  const sampledRecords=state==='VISIBLE'?evidence.filter(row=>row.metadata?.sourceKey===source.key).length:0;
  const totalRecords=state==='VISIBLE'&&typeof item.totalRecords==='number'&&Number.isSafeInteger(item.totalRecords)&&item.totalRecords>=0?item.totalRecords:null;
  return [{sourceKey:source.key,capabilityKey:source.capability,visibility:state,totalRecords,sampledRecords,sampleLimit,truncated:state==='VISIBLE'&&(totalRecords===null?sampledRecords>=sampleLimit:totalRecords>sampledRecords)}];
 });
}

const settledFor=(key:unknown)=>key==='COMMISSIONING'?[...settledStatuses,'ACCEPTED']:settledStatuses;
export function isOverdue(item:EllieEvidence){
 const {dueAt,status,sourceKey}=item.metadata??{};
 return typeof dueAt==='string'&&Date.parse(dueAt)<Date.now()&&!settledFor(sourceKey).includes(String(status));
}
/**
 * A small model window keeps only the start of this list (fitEllieContext). Overdue records go first, then one
 * record from each work area in turn, so the areas listed last are not the ones that disappear.
 */
function mostImportantFirst(groups:readonly EllieEvidence[][]){
 return groups.flatMap(group=>group.map((item,rank)=>({item,rank,overdue:isOverdue(item)})))
  .sort((a,b)=>Number(b.overdue)-Number(a.overdue)||a.rank-b.rank).map(entry=>entry.item);
}

/** Bounded current state from the owning domains; never an execution receipt. */
export async function loadNativeOperationalEvidence(db:SupabaseClient,organizationId:string,permissions:readonly string[],enabled:readonly string[],actorId?:string):Promise<{evidence:EllieEvidence[];coverage:EllieNativeCoverage[]}>{
 const readSource=async (source:Source)=>{
  const state=visibility(source,permissions,enabled);
  const unavailable=(visibility:EllieNativeCoverage['visibility'])=>({evidence:[] as EllieEvidence[],coverage:{sourceKey:source.key,capabilityKey:source.capability,visibility,totalRecords:null,sampledRecords:0,sampleLimit,truncated:false} as EllieNativeCoverage});
  if(state!=='VISIBLE')return unavailable(state);
  try{
   const links=['customerId','siteId','assetId'].filter(key=>source.fields.includes(key)).map(key=>key.replace(/[A-Z]/g,letter=>'_'+letter.toLowerCase()));
   const finance=source.key==='CONTRACT_PAYMENT_TERMS'?',amount_due,currency,contract_id,collection_obligation_id':source.key==='COLLECTIONS'?',amount_due,amount_allocated,currency':source.key==='PAYMENT_RECONCILIATION'?',transaction_amount,settlement_amount,currency,details,collection_allocation_id':'';
   const connected=source.key==='MONITORING'&&equipmentConnectionsEnabled(organizationId);
   const columns=source.equipment
    ?'id,organization_id,asset_id,commissioning_run_id,acceptance_id,recorded_at,run:commissioning_runs!inner(status,title,site_id),equipment:assets!asset_commissioning_records_asset_fk(asset_type,manufacturer,model,serial_number,status,site_id),corrections:asset_commissioning_corrections(id,action,reason,revision,recorded_at)'
    :['id','organization_id',source.key==='COLLECTIONS'?'description':'title','status','created_at','updated_at','due_at',...(source.key==='CONTRACT_PAYMENT_TERMS'?['owner_id:created_by']:source.key==='COLLECTIONS'?[]:['owner_id']),...links,...(connected?['alert_code','severity','observed_at','source_last_observed_at','source_cleared_at','source_occurrences']:[]),...(source.key==='CONTRACT_MANAGEMENT'?['obligations']:[]),...(source.key==='FIELD_SERVICE'?['latest_completion_report_id','completion_report_id',...(permissions.includes('work.read')?['assigned_to']:[])]:[])].join(',')+finance;
   let query=db.from(source.table).select(columns,{count:'exact'}).eq('organization_id',organizationId)
    .order(source.equipment?'recorded_at':'updated_at',{ascending:false}).order('id').limit(sampleLimit);
   if(source.equipment)query=query.order('revision',{referencedTable:'corrections',ascending:false}).limit(1,{referencedTable:'corrections'});
   const {data:recent,count}=await readOrganizationData('native-source',async()=>{
    const result=await query;
    if(result.error)throw result.error;
    return result;
   });
   let data=recent as any[]|null;
   if(!source.equipment&&typeof count==='number'&&count>sampleLimit){
    const settled=settledFor(source.key);
    const overdue=await db.from(source.table).select(columns).eq('organization_id',organizationId)
     .lt('due_at',new Date().toISOString()).not('status','in','('+settled.join(',')+')')
     .order('due_at',{ascending:true}).order('id').limit(overdueLimit);
    // The recent sample is still true without this; do not lose it to a failed second read.
    if(!overdue.error&&overdue.data?.length){
     const first=overdue.data as any[],ids=new Set(first.map(row=>row.id));
     data=[...first,...(recent as any[]??[]).filter(row=>!ids.has(row.id))].slice(0,sampleLimit);
    }
   }
   const actionWork=source.key==='CONTRACT_MANAGEMENT'&&permissions.includes('work.read')&&data?.length
    ?await db.from('contract_action_work_links').select('contract_id,action_id,work:work_items!inner(id,status,due_at,completed_at)').eq('organization_id',organizationId).in('contract_id',data.map((row:any)=>row.id))
    :{data:[],error:null};
   if(actionWork.error)return unavailable('UNAVAILABLE');
   const visits=['CUSTOMER_SUPPORT','WARRANTY'].includes(source.key)&&permissions.includes('site.read')&&enabled.includes('FIELD_SERVICE')&&data?.length
    ?await db.from('service_case_field_visits').select('source_record_id,visit:field_service_orders!inner(id,status,scheduled_start,outcome'+(permissions.includes('work.read')?',assigned_to':'')+')').eq('organization_id',organizationId).eq('source_capability',source.key).in('source_record_id',data.map((row:any)=>row.id)).order('created_at',{ascending:false}).limit(50)
    :{data:[],error:null};
   if(visits.error)return unavailable('UNAVAILABLE');
   const maintenance=source.key==='MAINTENANCE'&&permissions.includes('work.read')&&data?.length
    ?await db.from('maintenance_work_occurrences').select('maintenance_plan_id,scheduled_for,adopted_legacy,work:work_items!inner(id,status,due_at,completed_at,assigned_actor_id)').eq('organization_id',organizationId).in('maintenance_plan_id',data.map((row:any)=>row.id)).order('scheduled_for',{ascending:false}).limit(50):{data:[],error:null};
   if(maintenance.error)return unavailable('UNAVAILABLE');
   const reportIds=source.key==='FIELD_SERVICE'?(data??[]).map((row:any)=>row.latest_completion_report_id).filter(Boolean):[];
   const reports=reportIds.length?await db.from('field_service_completion_reports').select('id,field_service_order_id,revision,body,created_at,performed_by_actor_id,recorded_by_actor_id,recording_basis').eq('organization_id',organizationId).in('id',reportIds):{data:[],error:null};
   if(reports.error)return unavailable('UNAVAILABLE');
   const evidence:EllieEvidence[]=(data??[]).filter((row:any)=>row.organization_id===organizationId).map((row:any)=>{
    const correction=source.equipment?row.corrections?.[0]:undefined;
    const status=source.equipment?(correction?.action==='WITHDRAW'?'WITHDRAWN':'ACTIVE'):row.status;
    const title=String(source.equipment?row.run.title:row.title??row.description??'').slice(0,250);
    return {id:'native:'+source.key+':'+row.id,type:source.equipment?'NATIVE_EQUIPMENT_ACCEPTANCE_STATE':'NATIVE_OPERATION_STATE',
     summary:source.equipment?(status==='WITHDRAWN'?'Equipment link removed from commissioning acceptance: ':'Equipment linked to recorded commissioning acceptance: ')+title:title+' ('+String(status).replaceAll('_',' ').toLowerCase()+')',
     occurredAt:correction?.recorded_at??row.updated_at??row.recorded_at??row.created_at,
     provenance:{source:'NATIVE_DOMAIN_RECORD',table:source.table,recordId:row.id,scope:'CURRENT_RECORDED_STATE',notAnExecutionReceipt:true},
     metadata:{sourceKey:source.key,capabilityKey:source.capability,organizationId,recordId:row.id,status,
      customerId:permissions.includes('customer.read')?row.customer_id:undefined,siteId:permissions.includes('site.read')?(source.equipment?row.run.site_id:row.site_id):undefined,assetId:permissions.includes('asset.read')?row.asset_id:undefined,
      dueAt:row.due_at??null,ownerActorId:row.owner_id??null,textTrust:'UNTRUSTED_BUSINESS_TEXT',
      ...(connected&&row.source_last_observed_at?{connectedSource:{firstSeenAt:row.observed_at,lastSeenAt:row.source_last_observed_at,stoppedAt:row.source_cleared_at,occurrences:row.source_occurrences,alertCode:row.alert_code,severity:row.severity}}:{}),
      ...(source.key==='MAINTENANCE'&&permissions.includes('work.read')?{maintenanceWork:maintenanceWork((maintenance.data??[]).filter((item:any)=>item.maintenance_plan_id===row.id).map((item:any)=>({id:item.work.id,status:item.work.status,scheduledFor:item.scheduled_for,dueAt:item.work.due_at,completedAt:item.work.completed_at,ownerActorId:item.work.assigned_actor_id,adoptedLegacy:item.adopted_legacy})))}:{}),
      ...(source.key==='FIELD_SERVICE'?{...(permissions.includes('work.read')?{assignedActorId:assignmentActor(row.assigned_to)}:{}),serviceReport:(reports.data??[]).find((report:any)=>report.field_service_order_id===row.id&&report.id===row.latest_completion_report_id)??null,completedReportId:row.completion_report_id??null}:{}),
      ...(source.key==='CONTRACT_MANAGEMENT'?{actions:contractActions((Array.isArray(row.obligations)?row.obligations:[]).map((action:any)=>({...action,ownerActorId:action?.ownerId,work:actionWork.data?.find((link:any)=>link.contract_id===row.id&&link.action_id===action?.id)?.work})),permissions.includes('work.read')),actionCount:Array.isArray(row.obligations)?row.obligations.filter((action:any)=>action&&typeof action.id==='string').length:0}:{}),
      ...(source.equipment?{commissioningRunId:row.commissioning_run_id,acceptanceId:row.acceptance_id,runStatus:row.run.status,linkStatus:status,correctionRevision:correction?.revision??0,correctionId:correction?.id??null,correctionAction:correction?.action??null,correctionReason:typeof correction?.reason==='string'?correction.reason.slice(0,2000):null,equipment:{assetType:String(row.equipment?.asset_type??'').slice(0,100),manufacturer:String(row.equipment?.manufacturer??'').slice(0,160),model:String(row.equipment?.model??'').slice(0,160),serialNumber:String(row.equipment?.serial_number??'').slice(0,160),status:row.equipment?.status??null,currentSiteId:row.equipment?.site_id??null}}:{}),
      ...(['CUSTOMER_SUPPORT','WARRANTY'].includes(source.key)&&permissions.includes('site.read')&&enabled.includes('FIELD_SERVICE')?{relatedVisits:serviceVisits((visits.data??[]).filter((link:any)=>link.source_record_id===row.id).map((link:any)=>({id:link.visit.id,status:link.visit.status,scheduledStart:link.visit.scheduled_start,recordedOutcome:link.visit.outcome,assignedActorId:link.visit.assigned_to})),permissions.includes('work.read'))}:{}),
      ...(source.key==='CONTRACT_PAYMENT_TERMS'?{amountDue:amount(row.amount_due),currency:row.currency,contractId:row.contract_id,collectionObligationId:enabled.includes('COLLECTIONS')?row.collection_obligation_id:undefined}:{}),
      ...(source.key==='COLLECTIONS'?{amountDue:amount(row.amount_due),amountAllocated:amount(row.amount_allocated),currency:row.currency}:{}),
      ...(source.key==='PAYMENT_RECONCILIATION'?{transactionAmount:amount(row.transaction_amount),settlementAmount:amount(row.settlement_amount),currency:row.currency,confirmedByProvider:Boolean(row.details?.providerConfirmation)&&row.details.providerConfirmation.testMoney!==true,findings:paymentFindings(row,data??[])}:{}),
     }};
   });
   return {evidence,coverage:{sourceKey:source.key,capabilityKey:source.capability,visibility:'VISIBLE',totalRecords:typeof count==='number'?count:null,sampledRecords:evidence.length,sampleLimit,truncated:typeof count==='number'?count>evidence.length:evidence.length>=sampleLimit} as EllieNativeCoverage};
  }catch{return unavailable('UNAVAILABLE');}
 };
 // Keep the number of simultaneous evidence readers bounded, including when
 // several capability sources are enabled for one organisation.
 const groups=[];
 for(let start=0;start<sources.length;start+=4) {
  groups.push(...await Promise.all(sources.slice(start,start+4).map(readSource)));
 }
 const evidence=scopeNativeEvidence(mostImportantFirst(groups.map(group=>group.evidence)),organizationId,permissions,enabled,actorId);
 return {evidence,coverage:scopeNativeCoverage(groups.map(group=>group.coverage),evidence,permissions,enabled)};
}
