import { paymentFindings } from '../services/paymentFindings.js';
import { followJobOnCalendar, isPlanned } from '../services/calendarJobs.js';
import { googleCalendarEnabled } from '../services/googleCalendar.js';
import {createPaygOpsPilotCaseReader} from '../services/paygOpsPilotCaseReader.js';
import {hasCurrentPaymentReviewCue} from '../services/paymentReconciliationCandidate.js';
import {PORTFOLIO_METRICS,validPortfolioDimensions,runPortfolioMetrics,type PortfolioFilters} from '../services/portfolioReporting.js';
import {createRequestScopedSupabaseClient} from '../platform/supabase/request-client.js';
import {createStaffSupportEvidenceOperation,readStaffSupportEvidenceReadiness} from '../services/staffSupportEvidence.js';
import {createSupportEvidenceRequestHandler} from './supportEvidenceHandler.js';
import {annotateSupportEvidenceVerification,listSupportEvidenceCandidates,listSupportEvidenceHistory,requestSupportEvidenceReview} from '../services/supportEvidenceReviewQueue.js';
import {maintenanceDueAtInput,maintenanceOccurrenceDate,validMaintenanceRecurrence} from '../services/maintenanceOccurrences.js';
import {createMaintenanceWorkRouter} from './maintenanceWork.js';
import {createFieldServiceReportsRouter} from './fieldServiceReports.js';
import {createServiceCaseVisitsRouter} from './serviceCaseVisits.js';
import {createContractPaymentsRouter} from './contractPayments.js';
import {createContractActionWorkRouter} from './contractActionWork.js';
import {createContractActionPlansRouter} from './contractActionPlans.js';
import crypto from 'node:crypto';
import {Router,type Request,type Response} from 'express';
import type {SupabaseClient} from '@supabase/supabase-js';
import {createTenantContextResolver,TenantContextError} from '../platform/tenant/resolver.js';
import {listNativeResponsibilities,nativeResponsibilityAssignmentColumn} from '../services/nativeResponsibilities.js';
import {loadMonitoringAttention} from '../services/monitoringAttention.js';
import {monitoringAlertNextStep, MONITORING_NEXT_STEPS as monitoringNextStep, monitoringAlertOutcomeMeaning} from '../services/monitoringAlertGuidance.js';
import {NATIVE_RECORD_DOMAINS as D} from '../services/nativeRecordDomains.js';
import {finishedRepairs} from '../services/repairHandoffs.js';
import {ACCEPTED_QUOTE_DETAILS_KEY,normalizeAcceptedQuote,prepareAcceptedQuoteLink,readAcceptedQuoteHistory,type AcceptedQuote} from '../services/acceptedQuoteHandoff.js';
import {canSeeFieldVisit,fieldVisitAssigneeScope} from '../services/fieldVisitAccess.js';
type PaymentReceipt={id:string;channel:'WHATSAPP_BUSINESS'|'STAFF_SHARE';messageId?:string;requestId?:string;confirmed?:false;recordedBy:string;recordedAt:string};
/** Receipts linked to a payment check: WhatsApp messages from the business number, or unconfirmed staff shares. */
function paymentReceipts(details:unknown):PaymentReceipt[]{
 const value=details&&typeof details==='object'&&!Array.isArray(details)?(details as Record<string,unknown>).receipts:null;
 return Array.isArray(value)?value.filter((item):item is PaymentReceipt=>Boolean(item)&&typeof item==='object'&&(item.channel==='WHATSAPP_BUSINESS'||item.channel==='STAFF_SHARE')&&typeof item.recordedAt==='string'):[];
}

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Key=keyof typeof D;
const keys=Object.keys(D) as Key[];
const REMOTE_SERVICE_REQUIRED_SAFETY_CHECKS = [
 'operator_and_customer_authority','target_identity','customer_consent_and_scope',
 'risk_assessment_and_controls','safe_state_and_control_measures','stop_and_recovery_plan',
 'communications_and_supervision'
] as const;
// Attempt-preserving safety recording and atomic activation arrive with
// migrations 215 and 216. The flag stays off until that schema is deployed, so
// the application can be released independently of the database change and the
// one-result-per-check behaviour remains in force until then.
const remoteServiceSafetyRetriesEnabled=()=>process.env.REMOTE_SERVICE_SAFETY_RETRIES_ENABLED==='true';
const STATUSES:Record<Key,readonly string[]>={
 CUSTOMER_MANAGEMENT:['OPEN','CONTACTED','QUALIFIED','ACTIVE','INACTIVE','CLOSED'],
 SITE_MANAGEMENT:['OPEN','SCHEDULED','IN_PROGRESS','INSPECTED','ISSUES_FOUND','CLOSED'],
 INSTALLATION:['OPEN','PLANNED','SCHEDULED','IN_PROGRESS','ON_HOLD','INSTALLED','CANCELLED'],
 COMMISSIONING:['OPEN','IN_PROGRESS','PASSED','FAILED','REQUIRES_RETEST','ACCEPTED'],
 WARRANTY:['OPEN','UNDER_REVIEW','APPROVED','REJECTED','IN_REPAIR','RESOLVED','CLOSED'],
 MAINTENANCE:['OPEN','ACTIVE','PAUSED','COMPLETED','CANCELLED'],
 FIELD_SERVICE:['OPEN','DISPATCHED','ACCEPTED','EN_ROUTE','ON_SITE','IN_PROGRESS','COMPLETED','FAILED','CANCELLED'],
 PAYMENT_RECONCILIATION:['OPEN','MATCHED','PARTIALLY_MATCHED','UNMATCHED','DISPUTED','RESOLVED'],
 CUSTOMER_SUPPORT:['OPEN','ASSIGNED','IN_PROGRESS','WAITING_CUSTOMER','RESOLVED','CLOSED'],
 REMOTE_SERVICE:['REQUESTED','APPROVAL_PENDING','APPROVED','ACTIVE','COMPLETED','REJECTED','ABORTED'],
 MONITORING:['OPEN','ACKNOWLEDGED','INVESTIGATING','ESCALATED','RESOLVED','IGNORED'],
 CONTRACT_MANAGEMENT:['DRAFT','IN_REVIEW','ACTIVE','EXPIRED','TERMINATED'],
 PORTFOLIO_REPORTING:['ACTIVE','PAUSED','ARCHIVED']
};
const TRANSITIONS:Record<Key,Record<string,readonly string[]>>={
 CUSTOMER_MANAGEMENT:{OPEN:['CONTACTED','QUALIFIED','ACTIVE','INACTIVE','CLOSED'],CONTACTED:['QUALIFIED','ACTIVE','INACTIVE','CLOSED'],QUALIFIED:['CONTACTED','ACTIVE','INACTIVE','CLOSED'],ACTIVE:['INACTIVE','CLOSED'],INACTIVE:['ACTIVE','CLOSED']},
 SITE_MANAGEMENT:{OPEN:['SCHEDULED','IN_PROGRESS','CLOSED'],SCHEDULED:['IN_PROGRESS','CLOSED'],IN_PROGRESS:['INSPECTED','ISSUES_FOUND','CLOSED'],INSPECTED:['ISSUES_FOUND','CLOSED'],ISSUES_FOUND:['SCHEDULED','IN_PROGRESS','CLOSED']},
 INSTALLATION:{OPEN:['PLANNED','SCHEDULED','CANCELLED'],PLANNED:['SCHEDULED','IN_PROGRESS','CANCELLED'],SCHEDULED:['IN_PROGRESS','ON_HOLD','CANCELLED'],IN_PROGRESS:['ON_HOLD','INSTALLED','CANCELLED'],ON_HOLD:['IN_PROGRESS','CANCELLED']},
 COMMISSIONING:{OPEN:['IN_PROGRESS'],IN_PROGRESS:['PASSED','FAILED'],FAILED:['REQUIRES_RETEST'],REQUIRES_RETEST:['IN_PROGRESS','FAILED'],PASSED:['ACCEPTED']},
 WARRANTY:{OPEN:['UNDER_REVIEW'],UNDER_REVIEW:['APPROVED','REJECTED'],APPROVED:['IN_REPAIR','RESOLVED'],IN_REPAIR:['RESOLVED'],RESOLVED:['CLOSED']},
 MAINTENANCE:{OPEN:['ACTIVE','CANCELLED'],ACTIVE:['PAUSED','COMPLETED','CANCELLED'],PAUSED:['ACTIVE','CANCELLED']},
 FIELD_SERVICE:{OPEN:['DISPATCHED','CANCELLED'],DISPATCHED:['ACCEPTED','CANCELLED'],ACCEPTED:['EN_ROUTE','CANCELLED'],EN_ROUTE:['ON_SITE','FAILED'],ON_SITE:['IN_PROGRESS','FAILED'],IN_PROGRESS:['COMPLETED','FAILED']},
 PAYMENT_RECONCILIATION:{OPEN:['MATCHED','PARTIALLY_MATCHED','UNMATCHED','DISPUTED'],UNMATCHED:['MATCHED','PARTIALLY_MATCHED','DISPUTED'],PARTIALLY_MATCHED:['MATCHED','DISPUTED'],MATCHED:['DISPUTED','RESOLVED'],DISPUTED:['MATCHED','PARTIALLY_MATCHED','RESOLVED']},
 CUSTOMER_SUPPORT:{OPEN:['ASSIGNED','IN_PROGRESS','RESOLVED','CLOSED'],ASSIGNED:['IN_PROGRESS','WAITING_CUSTOMER','RESOLVED','CLOSED'],IN_PROGRESS:['WAITING_CUSTOMER','RESOLVED'],WAITING_CUSTOMER:['IN_PROGRESS','RESOLVED'],RESOLVED:['CLOSED']},
 REMOTE_SERVICE:{REQUESTED:['APPROVAL_PENDING','REJECTED','ABORTED'],APPROVAL_PENDING:['APPROVED','REJECTED','ABORTED'],APPROVED:['ACTIVE','ABORTED'],ACTIVE:['COMPLETED','ABORTED']},
 MONITORING:{OPEN:['ACKNOWLEDGED','INVESTIGATING','IGNORED'],ACKNOWLEDGED:['INVESTIGATING','ESCALATED','RESOLVED'],INVESTIGATING:['ESCALATED','RESOLVED'],ESCALATED:['INVESTIGATING','RESOLVED']},
 CONTRACT_MANAGEMENT:{DRAFT:['IN_REVIEW','TERMINATED'],IN_REVIEW:['DRAFT','ACTIVE','TERMINATED'],ACTIVE:['EXPIRED','TERMINATED']},
 PORTFOLIO_REPORTING:{ACTIVE:['PAUSED','ARCHIVED'],PAUSED:['ACTIVE','ARCHIVED']}
};
const TERMINAL:Record<Key,readonly string[]>={
 CUSTOMER_MANAGEMENT:['CLOSED'], SITE_MANAGEMENT:['CLOSED'], INSTALLATION:['INSTALLED','CANCELLED'],
 COMMISSIONING:['ACCEPTED'], WARRANTY:['REJECTED','CLOSED'], MAINTENANCE:['COMPLETED','CANCELLED'],
 FIELD_SERVICE:['COMPLETED','FAILED','CANCELLED'], PAYMENT_RECONCILIATION:['RESOLVED'],
 CUSTOMER_SUPPORT:['CLOSED'], REMOTE_SERVICE:['COMPLETED','REJECTED','ABORTED'],
 MONITORING:['RESOLVED','IGNORED'], CONTRACT_MANAGEMENT:['EXPIRED','TERMINATED'],
 PORTFOLIO_REPORTING:['ARCHIVED']
};
// Proof is asked for where an outcome is settled (a final status or a resolution), not for every step on the way.
const proofRequiredFor=(k:Key,status:unknown)=>k==='REMOTE_SERVICE'||k==='PAYMENT_RECONCILIATION'||TERMINAL[k].includes(String(status))||status==='RESOLVED';
const bearer=(r:Request)=>typeof r.headers.authorization==='string'&&r.headers.authorization.startsWith('Bearer ')?r.headers.authorization.slice(7).trim():'';
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const err=(r:Response,s:number,e:string,c:string)=>r.status(s).json({error:e,code:c});
// The database refuses to close a case or claim while one of its site visits is still open.
const openVisitBlock=(e:unknown,r:Response)=>String((e as {message?:unknown})?.message??'').includes('SERVICE_VISIT_STILL_OPEN')?err(r,409,'Finish or cancel the open site visit before closing this record.','SERVICE_VISIT_STILL_OPEN'):null;
const contractDueDate=(value:unknown):string|null|undefined=>{
 if(value===undefined||value===null||value==='')return null;
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return undefined;
 const parsed=Date.parse(value+'T00:00:00.000Z');
 return Number.isFinite(parsed)&&new Date(parsed).toISOString().slice(0,10)===value?new Date(parsed).toISOString():undefined;
};
const snake=(s:string)=>s.replace(/[A-Z]/g,c=>'_'+c.toLowerCase());
function validPaymentAmount(value:unknown, allowZero=false):value is number {
 return typeof value==='number' && Number.isFinite(value)
  && (allowZero ? value>=0 : value>0) && value<1e12
  && Number(value.toFixed(2))===value;
}
// The same role words the Team page uses.
const TEAM_ROLE_WORDS:Record<string,string>={Operator:'Operations coordinator',Technician:'Field technician',Finance:'Finance & collections'};
export function createCapabilityOperationsRouter(authDb:SupabaseClient,serviceDb:SupabaseClient){
 const router=Router(),resolver=createTenantContextResolver(authDb);
 router.use('/contracts/:contractId/payment-terms',createContractPaymentsRouter(authDb,serviceDb));
 router.use('/contracts/:contractId/action-work',createContractActionWorkRouter(authDb,serviceDb));
 router.use('/contracts/:contractId/action-plans',createContractActionPlansRouter(authDb,serviceDb));
 router.use('/service-cases/:capability/:sourceId/visits',createServiceCaseVisitsRouter(authDb,serviceDb));
 router.use('/field-service/:visitId/reports',createFieldServiceReportsRouter(authDb,serviceDb));
 async function ctx(req:Request){return resolver.resolve({accessToken:bearer(req),organizationId:req.header('x-organization-id')||undefined,correlationId:req.header('x-correlation-id')||crypto.randomUUID(),requestId:req.header('x-request-id')||crypto.randomUUID(),source:'api'});}
 // The customer's linked WhatsApp chat for a receipt, and until when WhatsApp lets the business write freely.
 async function whatsappReceiptContact(t:Awaited<ReturnType<typeof ctx>>,customerId:string){
  const {data:contacts,error}=await serviceDb.from('communication_contacts').select('id,display_name')
   .eq('organization_id',t.organizationId).eq('customer_id',customerId).eq('verification_status','VERIFIED').eq('channel','WHATSAPP').limit(2);
  if(error)throw error;
  // Two linked chats: staff choose in Messages rather than the receipt guessing.
  if(!contacts||contacts.length!==1)return null;
  const {data:last,error:lastError}=await serviceDb.from('communication_messages').select('occurred_at')
   .eq('organization_id',t.organizationId).eq('contact_id',contacts[0].id).eq('channel','WHATSAPP').eq('direction','INBOUND')
   .order('occurred_at',{ascending:false}).limit(1).maybeSingle();
  if(lastError)throw lastError;
  const windowEndsAt=last?.occurred_at&&Number.isFinite(Date.parse(last.occurred_at))?new Date(Date.parse(last.occurred_at)+24*60*60*1000).toISOString():null;
  return {id:contacts[0].id,name:contacts[0].display_name??null,windowEndsAt};
 }
 const equipmentEventErrors:Array<[string,number,string]>=[
 ['EQUIPMENT_EVENT_FROM_FUTURE',422,'The reading time is in the future. Check the device clock.'],
 ['EQUIPMENT_EVENT_IDENTITY_CONFLICT',409,'The serial number does not match this equipment record.'],
 ['EQUIPMENT_EVENT_SITE_CONFLICT',409,'This equipment is recorded at a different site.'],
 ['EQUIPMENT_EVENT_ASSET_NOT_FOUND',404,'Equipment not found in this workspace.'],
 ['EQUIPMENT_EVENT_SITE_NOT_FOUND',404,'Site not found in this workspace.'],
 ['EQUIPMENT_EVENT_INVALID',422,'Monitoring event requires source identity, alert code, title, valid severity and observedAt'],
];
 const keyOf=(s:string)=>keys.includes(s as Key)?s as Key:null;
 function gate(t:Awaited<ReturnType<typeof ctx>>,k:Key,mode:'read'|'write',res:Response){if(!t.operatingContext.capabilities.includes(k)){err(res,409,'Capability is not enabled','CAPABILITY_NOT_ENABLED');return false;}const p=D[k][mode];if(!t.permissions.includes(p)){err(res,403,'Required permission is missing','MISSING_PERMISSION');return false;}return true;}
 // One reviewed intake contract for any quote source. This links evidence
 // to existing native work, never creates a new quote, terms, assets or Work.
 router.post('/:capability/records/:id/accepted-quotes',async(req,res)=>{try{
  const k=keyOf(req.params.capability);
  if(k!=='INSTALLATION'&&k!=='CONTRACT_MANAGEMENT')return err(res,404,'This record cannot accept a quote handoff','ACCEPTED_QUOTE_TARGET_UNSUPPORTED');
  const t=await ctx(req);if(!gate(t,k,'write',res)||!gate(t,k,'read',res))return;
  if(!t.permissions.includes('customer.read')||!t.permissions.includes('site.read'))return err(res,403,'Customer and site access are required to link an accepted quote','MISSING_PERMISSION');
  const b=req.body;
  if(!UUID.test(req.params.id)||!object(b)||Object.keys(b).some(key=>!['quote','fromAgreement','expectedUpdatedAt','customerId','siteId','confirmed'].includes(key))||
    Object.hasOwn(b,'quote')===Object.hasOwn(b,'fromAgreement')||typeof b.expectedUpdatedAt!=='string'||
    typeof b.customerId!=='string'||!UUID.test(b.customerId)||typeof b.siteId!=='string'||!UUID.test(b.siteId)||b.confirmed!==true){
    return err(res,422,'Review the accepted revision and confirm the existing customer and site','ACCEPTED_QUOTE_CONFIRMATION_REQUIRED');
  }
  const prior=await serviceDb.from(D[k].table).select('id,customer_id,site_id,status,details,updated_at')
   .eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
  if(prior.error)throw prior.error;
  if(!prior.data)return err(res,404,'Record not found','CAPABILITY_RECORD_NOT_FOUND');
  const target=prior.data;
  if(target.customer_id!==b.customerId||target.site_id!==b.siteId)return err(res,409,'The quote must match the existing record customer and site','ACCEPTED_QUOTE_TARGET_MISMATCH');
  let quote:AcceptedQuote,agreementId:string|null=null;
  if(Object.hasOwn(b,'fromAgreement')){
    const src=b.fromAgreement;
    if(k!=='INSTALLATION'||!object(src)||Object.keys(src).some(key=>!['id','digest'].includes(key))||
      typeof src.id!=='string'||!UUID.test(src.id)||typeof src.digest!=='string'||!/^[a-f0-9]{64}$/.test(src.digest)){
      return err(res,422,'Choose the exact accepted revision from an agreement','ACCEPTED_QUOTE_SOURCE_INVALID');
    }
    if(!gate(t,'CONTRACT_MANAGEMENT','read',res))return;
    const agreement=await serviceDb.from('contracts').select('id,status,details')
      .eq('organization_id',t.organizationId).eq('id',src.id)
      .eq('customer_id',target.customer_id).eq('site_id',target.site_id).maybeSingle();
    if(agreement.error)throw agreement.error;
    const entry=agreement.data&&!TERMINAL.CONTRACT_MANAGEMENT.includes(agreement.data.status)
      ?readAcceptedQuoteHistory(agreement.data.details).find(item=>item.digest===src.digest):undefined;
    if(!entry)return err(res,404,'That accepted revision is not available for this customer and site','ACCEPTED_QUOTE_SOURCE_NOT_FOUND');
    quote=entry.quote;agreementId=src.id;
  }else{
    quote=normalizeAcceptedQuote(b.quote);
    if(Date.parse(quote.acceptedAt)>Date.now())return err(res,422,'An accepted quote cannot have a future acceptance time','ACCEPTED_QUOTE_INVALID');
  }
  const details=object(target.details)?target.details:{};
  const now=new Date().toISOString();
  const result=prepareAcceptedQuoteLink(details,quote,t.actorId,now,agreementId);
  if(result.duplicate)return res.json({snapshot:result.snapshot,duplicate:true});
  if(TERMINAL[k].includes(target.status))return err(res,409,'Completed records cannot take a new quote handoff','CAPABILITY_RECORD_TERMINAL');
  if(target.updated_at!==b.expectedUpdatedAt)return err(res,409,'Reload this record and review its quote before saving','CAPABILITY_CONCURRENT_UPDATE');
  const saved=await serviceDb.from(D[k].table).update({details:result.details,last_actor_id:t.actorId,updated_at:now})
   .eq('organization_id',t.organizationId).eq('id',target.id).eq('customer_id',target.customer_id)
   .eq('site_id',target.site_id).eq('status',target.status).eq('updated_at',target.updated_at).select('id').maybeSingle();
  if(saved.error)throw saved.error;
  if(!saved.data)return err(res,409,'This record changed while you were linking the quote. Reload and try again.','CAPABILITY_CONCURRENT_UPDATE');
  return res.status(201).json({snapshot:result.snapshot,duplicate:false});
 }catch(e){
  if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);
  const code=e instanceof Error?e.message:'';
  if(code==='ACCEPTED_QUOTE_INVALID')return err(res,422,'Choose a valid accepted quote export with a version, acceptance reference and equipment','ACCEPTED_QUOTE_INVALID');
  if(['ACCEPTED_QUOTE_REVISION_CONFLICT','ACCEPTED_QUOTE_HISTORY_FULL'].includes(code))return err(res,409,'The accepted quote could not be linked without changing retained evidence',code);
  return err(res,503,'Could not confirm the quote handoff. Reload before retrying.','ACCEPTED_QUOTE_UNCONFIRMED');
 }});
 router.get('/installation/records/:id/accepted-quote-agreements',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'INSTALLATION','read',res)||!gate(t,'CONTRACT_MANAGEMENT','read',res))return;
  if(!UUID.test(req.params.id))return err(res,400,'Choose a valid installation','ACCEPTED_QUOTE_TARGET_INVALID');
  const rawOffset=req.query.offset;
  const offset=rawOffset===undefined?0:typeof rawOffset==='string'&&/^\d+$/.test(rawOffset)?Number(rawOffset):NaN;
  if(!Number.isSafeInteger(offset)||offset<0||offset>2147483597)return err(res,400,'Choose a valid page of matching agreements','ACCEPTED_QUOTE_PAGE_INVALID');
  const install=await serviceDb.from('installation_orders').select('customer_id,site_id')
   .eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
  if(install.error)throw install.error;
  if(!install.data?.customer_id||!install.data.site_id)return err(res,404,'Installation not found','CAPABILITY_RECORD_NOT_FOUND');
  const {data,error}=await serviceDb.from('contracts').select('id,title,details')
   .eq('organization_id',t.organizationId).eq('customer_id',install.data.customer_id).eq('site_id',install.data.site_id)
   .in('status',['DRAFT','IN_REVIEW','ACTIVE']).not('details->'+ACCEPTED_QUOTE_DETAILS_KEY,'is',null).order('updated_at',{ascending:false}).order('id',{ascending:true}).range(offset,offset+50);
  if(error)throw error;
  const rows=data??[];
  return res.json({nextOffset:rows.length>50?offset+50:null,agreements:rows.slice(0,50).flatMap(row=>{
    const history=readAcceptedQuoteHistory(row.details);
    return history.length?[{id:row.id,title:row.title,history}]:[];
  })});
 }catch(e){
  if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);
  return err(res,503,'Could not load accepted agreement revisions','ACCEPTED_QUOTE_SOURCE_READ_FAILED');
 }});
 router.post('/installation/:id/crew',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'INSTALLATION','write',res))return;
  if(!t.permissions.includes('work.assign')&&!t.permissions.includes('work.routing.manage')&&!t.permissions.includes('organization.manage'))return err(res,403,'Work assignment access is required to assign an installation crew','MISSING_PERMISSION');
  if(!UUID.test(req.params.id))return err(res,400,'Invalid installation order ID','INSTALLATION_ORDER_ID_INVALID');
  const b=req.body;if(!object(b)||Object.keys(b).some(key=>!['teamId','reason'].includes(key))||typeof b.teamId!=='string'||!UUID.test(b.teamId)||typeof b.reason!=='string'||!b.reason.trim()||b.reason.trim().length>500)return err(res,422,'Choose a crew and add a short assignment reason','INSTALLATION_CREW_ASSIGNMENT_INVALID');
  const {data:current,error:readError}=await serviceDb.from('installation_orders').select('id,status,details,updated_at').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
  if(readError)throw readError;if(!current)return err(res,404,'Installation order not found','INSTALLATION_ORDER_NOT_FOUND');
  if(['INSTALLED','CANCELLED'].includes(String(current.status).toUpperCase()))return err(res,409,'A completed or cancelled installation cannot be assigned to a crew','INSTALLATION_CREW_ASSIGNMENT_LOCKED');
  const {data:team,error:teamError}=await serviceDb.from('organization_teams').select('id,name,status').eq('organization_id',t.organizationId).eq('id',b.teamId).eq('status','ACTIVE').maybeSingle();
  if(teamError)throw teamError;if(!team)return err(res,404,'Active crew not found','INSTALLATION_CREW_NOT_FOUND');
  const {data:members,error:membersError}=await serviceDb.from('organization_team_memberships').select('actor_id').eq('organization_id',t.organizationId).eq('team_id',team.id).eq('status','ACTIVE');
  if(membersError)throw membersError;const memberIds=[...new Set((members??[]).map((member:any)=>member.actor_id))];
  if(!memberIds.length)return err(res,409,'Add an active member to this crew before assigning it','INSTALLATION_CREW_EMPTY');
  const now=new Date().toISOString(),details=object(current.details)?current.details:{},history=Array.isArray(details.crewAssignments)?details.crewAssignments:[];
  if(history.length>=100)return err(res,409,'This installation already has the maximum number of crew assignments','INSTALLATION_CREW_HISTORY_LIMIT');
  const assignment={id:crypto.randomUUID(),teamId:team.id,teamName:team.name,memberIds,reason:b.reason.trim(),assignedAt:now,assignedBy:t.actorId};
  const {data,error}=await serviceDb.from('installation_orders').update({details:{...details,crewAssignment:assignment,crewAssignments:[...history,assignment]},last_actor_id:t.actorId,updated_at:now}).eq('organization_id',t.organizationId).eq('id',req.params.id).eq('status',current.status).eq('updated_at',current.updated_at).select('id,status,details').maybeSingle();
  if(error)throw error;if(!data)return err(res,409,'The installation changed. Reload it before assigning a crew.','INSTALLATION_CREW_CONCURRENT_UPDATE');
  return res.status(201).json({success:true,record:data,assignment});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not assign the installation crew','INSTALLATION_CREW_ASSIGNMENT_FAILED');}});
 router.get('/installation/:id/steps',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'INSTALLATION','read',res))return;
  const {data,error}=await serviceDb.from('installation_orders').select('id,status,details').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
  if(error)throw error;if(!data)return err(res,404,'Installation order not found','INSTALLATION_ORDER_NOT_FOUND');
  const details=object(data.details)?data.details:{};return res.json({installationOrderId:data.id,steps:Array.isArray(details.steps)?details.steps:[]});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not load installation steps','INSTALLATION_STEPS_READ_FAILED');}});
 router.post('/installation/:id/steps',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'INSTALLATION','write',res))return;const b=req.body;
  if(!object(b)||Object.keys(b).some(key=>key!=='title')||typeof b.title!=='string'||!b.title.trim()||b.title.trim().length>250)return err(res,422,'Add an installation step with a title of 1 to 250 characters','INSTALLATION_STEP_INVALID');
  const {data:current,error:readError}=await serviceDb.from('installation_orders').select('id,status,details,updated_at').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
  if(readError)throw readError;if(!current)return err(res,404,'Installation order not found','INSTALLATION_ORDER_NOT_FOUND');
  if(['INSTALLED','CANCELLED'].includes(String(current.status).toUpperCase()))return err(res,409,'Steps cannot be added to a closed installation order','INSTALLATION_ORDER_CLOSED');
  const details=object(current.details)?current.details:{},steps=Array.isArray(details.steps)?details.steps:[];if(steps.length>=100)return err(res,409,'An installation checklist can contain at most 100 steps','INSTALLATION_STEP_LIMIT');
  const step={id:crypto.randomUUID(),title:b.title.trim(),status:'OPEN',createdBy:t.actorId,createdAt:new Date().toISOString(),outcome:null,evidence:[]};
  const {data,error}=await serviceDb.from('installation_orders').update({details:{...details,steps:[...steps,step]},last_actor_id:t.actorId,updated_at:new Date().toISOString()}).eq('organization_id',t.organizationId).eq('id',req.params.id).eq('status',current.status).eq('updated_at',current.updated_at).select('id,details').maybeSingle();
  if(error)throw error;if(!data)return err(res,409,'The installation order changed. Reload the checklist and try again.','INSTALLATION_ORDER_CHANGED');
  return res.status(201).json({installationOrderId:data.id,step});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not add installation step','INSTALLATION_STEP_CREATE_FAILED');}});
 router.patch('/installation/:id/steps/:stepId',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'INSTALLATION','write',res))return;const b=req.body;
  if(!object(b)||Object.keys(b).some(key=>!['status','outcome','evidence'].includes(key))||!['IN_PROGRESS','BLOCKED','COMPLETED'].includes(String(b.status)))return err(res,422,'Choose a valid installation step update','INSTALLATION_STEP_UPDATE_INVALID');
  const {data:current,error:readError}=await serviceDb.from('installation_orders').select('id,status,details,updated_at').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
  if(readError)throw readError;if(!current)return err(res,404,'Installation order not found','INSTALLATION_ORDER_NOT_FOUND');
  if(['INSTALLED','CANCELLED'].includes(String(current.status).toUpperCase()))return err(res,409,'Steps cannot be changed on a closed installation order','INSTALLATION_ORDER_CLOSED');
  const details=object(current.details)?current.details:{},steps=Array.isArray(details.steps)?details.steps:[],index=steps.findIndex((item:any)=>item?.id===req.params.stepId);if(index<0)return err(res,404,'Installation step not found','INSTALLATION_STEP_NOT_FOUND');
  const step=steps[index];const allowedStepUpdates:Record<string,string[]>={OPEN:['IN_PROGRESS','BLOCKED'],IN_PROGRESS:['BLOCKED','COMPLETED'],BLOCKED:['IN_PROGRESS']};if(!allowedStepUpdates[String(step.status)]?.includes(String(b.status)))return err(res,409,'This installation step cannot move to the selected status','INSTALLATION_STEP_TRANSITION_INVALID');
  if(b.status==='COMPLETED'){
   if(current.status!=='IN_PROGRESS')return err(res,409,'Start the installation order before completing its steps','INSTALLATION_ORDER_NOT_STARTED');
   if(typeof b.outcome!=='string'||!b.outcome.trim()||b.outcome.length>2000||!Array.isArray(b.evidence)||!b.evidence.length||b.evidence.some((item:unknown)=>!object(item)||typeof item.type!=='string'||!item.type.trim()||typeof item.reference!=='string'||!item.reference.trim()))return err(res,422,'Completing a step requires an outcome and at least one evidence reference','INSTALLATION_STEP_EVIDENCE_REQUIRED');
  }else if(Object.hasOwn(b,'evidence')&&(!Array.isArray(b.evidence)||b.evidence.some((item:unknown)=>!object(item)||typeof item.type!=='string'||typeof item.reference!=='string')))return err(res,422,'Step evidence must identify its type and reference','INSTALLATION_STEP_EVIDENCE_INVALID');
  const now=new Date().toISOString(),updatedStep={...step,status:b.status,outcome:typeof b.outcome==='string'?b.outcome.trim():step.outcome,evidence:Array.isArray(b.evidence)?b.evidence:step.evidence,updatedBy:t.actorId,updatedAt:now,...(b.status==='COMPLETED'?{completedBy:t.actorId,completedAt:now}:{})},nextSteps=[...steps];nextSteps[index]=updatedStep;
  const {data,error}=await serviceDb.from('installation_orders').update({details:{...details,steps:nextSteps},last_actor_id:t.actorId,updated_at:now}).eq('organization_id',t.organizationId).eq('id',req.params.id).eq('status',current.status).eq('updated_at',current.updated_at).select('id,details').maybeSingle();
  if(error)throw error;if(!data)return err(res,409,'The installation order changed. Reload the checklist and try again.','INSTALLATION_ORDER_CHANGED');return res.json({installationOrderId:data.id,step:updatedStep});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not update installation step','INSTALLATION_STEP_UPDATE_FAILED');}});
 router.post('/installation/:id/handover',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'INSTALLATION','write',res))return;const b=req.body;
  if(!object(b)||Object.keys(b).some(key=>!['acceptedBy','evidence'].includes(key))||typeof b.acceptedBy!=='string'||!b.acceptedBy.trim()||b.acceptedBy.trim().length>200||!Array.isArray(b.evidence)||!b.evidence.length||b.evidence.some((item:unknown)=>!object(item)||typeof item.type!=='string'||!item.type.trim()||typeof item.reference!=='string'||!item.reference.trim()))return err(res,422,'Record who accepted the handover and add at least one evidence reference','INSTALLATION_HANDOVER_INVALID');
  const {data:current,error:readError}=await serviceDb.from('installation_orders').select('id,status,details,updated_at').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
  if(readError)throw readError;if(!current)return err(res,404,'Installation order not found','INSTALLATION_ORDER_NOT_FOUND');if(current.status!=='IN_PROGRESS')return err(res,409,'Only an installation in progress can be handed over','INSTALLATION_HANDOVER_ORDER_NOT_ACTIVE');
  const details=object(current.details)?current.details:{},steps=Array.isArray(details.steps)?details.steps:[];if(!steps.length||steps.some((step:any)=>step?.status!=='COMPLETED'||!Array.isArray(step.evidence)||!step.evidence.length))return err(res,409,'Complete every installation step with evidence before recording handover','INSTALLATION_HANDOVER_STEPS_INCOMPLETE');
  const now=new Date().toISOString(),handover={acceptedBy:b.acceptedBy.trim(),acceptedByActorId:t.actorId,acceptedAt:now,evidence:b.evidence};
  const {data,error}=await serviceDb.from('installation_orders').update({status:'INSTALLED',outcome:'Handover accepted by '+handover.acceptedBy,evidence:b.evidence,details:{...details,handover},last_actor_id:t.actorId,resolved_at:now,updated_at:now}).eq('organization_id',t.organizationId).eq('id',req.params.id).eq('status','IN_PROGRESS').eq('updated_at',current.updated_at).select('*').maybeSingle();
  if(error)throw error;if(!data)return err(res,409,'The installation order changed. Reload and try again.','INSTALLATION_ORDER_CHANGED');return res.json({capability:'INSTALLATION',record:data,handover});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not record installation handover','INSTALLATION_HANDOVER_FAILED');}});
 router.get('/customer-support/:id/evidence-link-readiness',async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  if(process.env.PLATFORM_SUPPORT_EVIDENCE_ATTACH_ENABLED!=='true')return err(res,404,'Attachment is not available','SUPPORT_EVIDENCE_UNAVAILABLE');
  try {
    const t=await ctx(req);
    const readiness=await readStaffSupportEvidenceReadiness(serviceDb,createRequestScopedSupabaseClient(bearer(req)),t,req.params.id,req.query.messageId);
    return res.json(readiness);
  } catch (error) {
    if(error instanceof TenantContextError)return err(res,error.code==='UNAUTHENTICATED'?401:403,error.message,error.code);
    const code=error instanceof Error?error.message:'';
    if(code==='EVIDENCE_REFERENCE_INVALID')return err(res,400,'Choose a message',code);
    if(['SUPPORT_EVIDENCE_FORBIDDEN','EVIDENCE_SOURCE_FORBIDDEN','NATIVE_QUEUE_NOT_ENABLED'].includes(code))
      return err(res,403,'Attachment is not available for your current access',code);
    if(['SUPPORT_CASE_UNAVAILABLE','EVIDENCE_SOURCE_UNAVAILABLE'].includes(code))
      return err(res,404,'The case or message is not available',code);
    if(['EVIDENCE_IDENTITY_UNVERIFIED','SUPPORT_CASE_CUSTOMER_MISMATCH','SUPPORT_CASE_NOT_OPEN'].includes(code))
      return err(res,409,'This message is not eligible for the selected case',code);
    return err(res,503,'Attachment readiness could not be confirmed','SUPPORT_EVIDENCE_READINESS_UNCONFIRMED');
  }
 });
 router.post('/customer-support/:id/evidence-links',createSupportEvidenceRequestHandler({
  enabled:()=>process.env.PLATFORM_SUPPORT_EVIDENCE_ATTACH_ENABLED==='true',
  resolve:ctx,
  attach:(req,t,caseId,evidence)=>createStaffSupportEvidenceOperation(
    serviceDb,createRequestScopedSupabaseClient(bearer(req))
  )(t,caseId,evidence),
 }));
 router.get('/customer-support/:id/evidence-candidates',async(req,res)=>{
  if(process.env.PLATFORM_SUPPORT_EVIDENCE_ATTACH_ENABLED!=='true'||
     process.env.PLATFORM_ELLIE_NATIVE_OPERATION_PLANNING_ENABLED!=='true'){
    return err(res,404,'Connected evidence is not available','NATIVE_QUEUE_NOT_ENABLED');
  }
  try{
    const t=await ctx(req);
    const candidates=await listSupportEvidenceCandidates(createRequestScopedSupabaseClient(bearer(req)),t,req.params.id);
    return res.json({candidates});
  }catch(e){
    if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);
    const code=e instanceof Error?e.message:'';
    if(code==='NATIVE_QUEUE_REFERENCE_INVALID')return err(res,400,'Choose a valid Support case',code);
    if(['NATIVE_QUEUE_NOT_ENABLED','NATIVE_QUEUE_CALLER_REQUIRED','NATIVE_CUSTOMER_PERMISSION_REQUIRED','NATIVE_CUSTOMER_ACTOR_NOT_ACTIVE_MEMBER'].includes(code))
      return err(res,403,'Evidence review is unavailable with your current access',code);
    return err(res,503,'Could not load connected evidence','NATIVE_QUEUE_UNCONFIRMED');
  }
 });
 router.get('/customer-support/:id/evidence-history',async(req,res)=>{
  if(process.env.PLATFORM_SUPPORT_EVIDENCE_ATTACH_ENABLED!=='true')
    return err(res,409,'Connected evidence history is not available in this deployment yet','SUPPORT_EVIDENCE_UNAVAILABLE');
  res.set('Cache-Control','private,no-store');
  try{
    const t=await ctx(req);if(!gate(t,'CUSTOMER_SUPPORT','read',res))return;
    const offset=req.query.offset===undefined?0:typeof req.query.offset==='string'&&/^\d+$/.test(req.query.offset)?Number(req.query.offset):NaN;
    const page=await listSupportEvidenceHistory(createRequestScopedSupabaseClient(bearer(req)),t,req.params.id,offset);
    const attachments=await annotateSupportEvidenceVerification(serviceDb,t,req.params.id,page.attachments);
    return res.json({...page,attachments});
  }catch(e){
    if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);
    const code=e instanceof Error?e.message:'';
    if(code==='NATIVE_QUEUE_REFERENCE_INVALID')return err(res,400,'Choose a valid case and history page',code);
    if(code==='NATIVE_QUEUE_NOT_ENABLED')return err(res,403,'Saved attachments are unavailable with your current access',code);
    return err(res,503,'Could not load saved attachments','NATIVE_QUEUE_UNCONFIRMED');
  }
 });
 router.post('/customer-support/:id/evidence-review',async(req,res)=>{
  if(process.env.PLATFORM_SUPPORT_EVIDENCE_ATTACH_ENABLED!=='true'||
     process.env.PLATFORM_ELLIE_NATIVE_OPERATION_PLANNING_ENABLED!=='true'){
    return err(res,404,'Evidence review is not available','NATIVE_QUEUE_NOT_ENABLED');
  }
  try{
    const t=await ctx(req);
    const result=await requestSupportEvidenceReview(createRequestScopedSupabaseClient(bearer(req)),t,req.params.id,req.body);
    return res.status(result.duplicate?200:202).json(result);
  }catch(e){
    if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);
    const code=e instanceof Error?e.message:'';
    if(code==='NATIVE_QUEUE_REFERENCE_INVALID')return err(res,400,'Choose a valid Support case and event',code);
    if(['NATIVE_QUEUE_NOT_ENABLED','NATIVE_QUEUE_CALLER_REQUIRED','NATIVE_CUSTOMER_PERMISSION_REQUIRED','NATIVE_CUSTOMER_ACTOR_NOT_ACTIVE_MEMBER'].includes(code))return err(res,403,'Evidence review is unavailable with your current access',code);
    if(code==='NATIVE_QUEUE_EVENT_UNAVAILABLE')return err(res,404,'The source event could not be found',code);
    if(['NATIVE_QUEUE_IDENTITY_MISMATCH','NATIVE_QUEUE_ALREADY_REQUESTED'].includes(code))return err(res,409,'This evidence cannot be queued for the selected case',code);
    return err(res,503,'The review request could not be confirmed. Retry with the same case and event.','NATIVE_QUEUE_UNCONFIRMED');
  }
 });
 router.post('/customer-support/:id/responses',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'CUSTOMER_SUPPORT','write',res))return;const b=req.body;const channels=['EMAIL','PHONE','WHATSAPP','IN_PERSON','OTHER'];
  if(!object(b)||Object.keys(b).some(key=>!['channel','summary','sentAt'].includes(key))||typeof b.channel!=='string'||!channels.includes(b.channel)||typeof b.summary!=='string'||!b.summary.trim()||b.summary.trim().length>2000||(b.sentAt!==undefined&&(typeof b.sentAt!=='string'||!Number.isFinite(Date.parse(b.sentAt))||Date.parse(b.sentAt)>Date.now()+300000)))return err(res,422,'Choose a channel and add a reply summary of 1 to 2,000 characters','CUSTOMER_SUPPORT_RESPONSE_INVALID');
  const {data:current,error:readError}=await serviceDb.from('customer_support_cases').select('id,status,details,created_at,updated_at').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
  if(readError)throw readError;if(!current)return err(res,404,'Support case not found','CUSTOMER_SUPPORT_CASE_NOT_FOUND');if(current.status==='CLOSED')return err(res,409,'A reply cannot be added to a closed case','CUSTOMER_SUPPORT_CASE_CLOSED');
  const sentAt=b.sentAt===undefined?new Date().toISOString():new Date(b.sentAt as string).toISOString();if(current.created_at&&Date.parse(sentAt)<Date.parse(current.created_at))return err(res,422,'Reply time cannot be earlier than when the case was opened','CUSTOMER_SUPPORT_RESPONSE_TIME_INVALID');
  const details=object(current.details)?current.details:{},responses=Array.isArray(details.responses)?details.responses:[];if(responses.length>=500)return err(res,409,'This case has reached its response history limit','CUSTOMER_SUPPORT_RESPONSE_LIMIT');
  const response={id:crypto.randomUUID(),channel:b.channel,summary:b.summary.trim(),sentAt,recordedBy:t.actorId,recordedAt:new Date().toISOString()};const now=new Date().toISOString();
  const {data,error}=await serviceDb.from('customer_support_cases').update({details:{...details,responses:[...responses,response]},last_actor_id:t.actorId,updated_at:now}).eq('organization_id',t.organizationId).eq('id',req.params.id).eq('status',current.status).eq('updated_at',current.updated_at).select('id,details').maybeSingle();
  if(error)throw error;if(!data)return err(res,409,'The support case changed. Reload it and try again.','CUSTOMER_SUPPORT_CASE_CHANGED');return res.status(201).json({caseId:data.id,response});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not record support reply','CUSTOMER_SUPPORT_RESPONSE_FAILED');}});
 async function validateTenantResource(t:Awaited<ReturnType<typeof ctx>>,table:string,id:unknown,field:string,res:Response){
  if(id===undefined||id===null)return true;
  if(typeof id!=='string'||!UUID.test(id)){err(res,422,field+' must be a valid identifier','CAPABILITY_REFERENCE_INVALID');return false;}
  const {data,error}=await serviceDb.from(table).select('id').eq('organization_id',t.organizationId).eq('id',id).maybeSingle();
  if(error)throw error;
  if(!data){err(res,422,field+' does not belong to this organisation','CAPABILITY_REFERENCE_NOT_FOUND');return false;}
  return true;
 }
 async function validateResourceLinks(t:Awaited<ReturnType<typeof ctx>>,body:Record<string,unknown>,res:Response){
  const customerId=typeof body.customerId==='string'?body.customerId:null;
  const siteId=typeof body.siteId==='string'?body.siteId:null;
  const assetId=typeof body.assetId==='string'?body.assetId:null;
  if (body.installationOrderId != null) {
   if (typeof body.installationOrderId !== 'string' || !UUID.test(body.installationOrderId)) {err(res,422,'Choose a valid installation','CAPABILITY_REFERENCE_INVALID');return false;}
   if (!gate(t,'INSTALLATION','read',res)) return false;
   const order = await serviceDb.from('installation_orders').select('site_id,status')
    .eq('organization_id',t.organizationId).eq('id',body.installationOrderId).maybeSingle();
   if (order.error) throw order.error;
   if (!order.data || order.data.site_id !== siteId || order.data.status === 'CANCELLED') {
    err(res,422,'Choose an installation at this site that has not been cancelled','COMMISSIONING_INSTALLATION_INVALID');
    return false;
   }
  }
  if(customerId&&siteId){
   const {data,error}=await serviceDb.from('sites').select('customer_id').eq('organization_id',t.organizationId).eq('id',siteId).maybeSingle();
   if(error)throw error;
   if(data?.customer_id&&data.customer_id!==customerId){err(res,422,'The selected location belongs to a different customer','CAPABILITY_REFERENCE_MISMATCH');return false;}
  }
  if(assetId&&(siteId||customerId)){
   const {data,error}=await serviceDb.from('assets').select('site_id,customer_id').eq('organization_id',t.organizationId).eq('id',assetId).maybeSingle();
   if(error)throw error;
   if(siteId&&data?.site_id&&data.site_id!==siteId){err(res,422,'The selected equipment belongs to a different location','CAPABILITY_REFERENCE_MISMATCH');return false;}
   if(customerId&&data?.customer_id&&data.customer_id!==customerId){err(res,422,'The selected equipment belongs to a different customer','CAPABILITY_REFERENCE_MISMATCH');return false;}
  }
  return true;
 }
 async function eligibleMonitoringMembers(membershipIds:string[]){
  const result=new Set<string>();
  if(!membershipIds.length)return result;
  const {data:bindings,error:bindingError}=await serviceDb.from('membership_roles')
   .select('membership_id,role_id').in('membership_id',membershipIds);
  if(bindingError)throw bindingError;
  const roleIds=[...new Set((bindings??[]).map(row=>String(row.role_id)))];
  if(!roleIds.length)return result;
  const {data:grants,error:grantError}=await serviceDb.from('role_permissions')
   .select('role_id,permissions!inner(key)').in('role_id',roleIds)
   .in('permissions.key',['situation.read','work.execute']);
  if(grantError)throw grantError;
  const byRole=new Map<string,Set<string>>();
  for(const grant of grants??[]){
   const set=byRole.get(grant.role_id)??new Set<string>();
   for(const p of Array.isArray(grant.permissions)?grant.permissions:[grant.permissions])if(p?.key)set.add(p.key);
   byRole.set(grant.role_id,set);
  }
  const byMembership=new Map<string,Set<string>>();
  for(const binding of bindings??[]){
   const set=byMembership.get(binding.membership_id)??new Set<string>();
   for(const key of byRole.get(binding.role_id)??[])set.add(key);
   byMembership.set(binding.membership_id,set);
  }
  for(const [membershipId,keys] of byMembership)if(keys.has('situation.read')&&keys.has('work.execute'))result.add(membershipId);
  return result;
 }
 async function validateActiveMember(t:Awaited<ReturnType<typeof ctx>>,id:unknown,field:string,res:Response,monitoringOwner=false){
  if(id===undefined||id===null)return true;
  if(typeof id!=='string'||!UUID.test(id)){err(res,422,field+' must be a valid actor identifier','CAPABILITY_ASSIGNEE_INVALID');return false;}
  const {data:membership,error:membershipError}=await serviceDb.from('memberships').select('id').eq('organization_id',t.organizationId).eq('actor_id',id).eq('status','ACTIVE').maybeSingle();
  if(membershipError)throw membershipError;
  if(!membership){err(res,422,field+' must be an active organisation member','CAPABILITY_ASSIGNEE_NOT_MEMBER');return false;}
  const {data:actor,error:actorError}=await serviceDb.from('actors').select('id,status').eq('id',id).maybeSingle();
  if(actorError)throw actorError;
  if(!actor||actor.status!=='ACTIVE'){err(res,422,field+' actor is inactive','CAPABILITY_ASSIGNEE_INACTIVE');return false;}
  if(monitoringOwner&&!(await eligibleMonitoringMembers([membership.id])).has(membership.id)){
   err(res,422,'Choose someone whose role can review and update Monitoring alerts','MONITORING_OWNER_ACCESS_REQUIRED');return false;
  }
  return true;
 }
 router.get('/assignable-members',async(req,res)=>{let stage='tenant-context';try{
  const t=await ctx(req);if(!t.permissions.includes('work.assign'))return err(res,403,'Required permission is missing','MISSING_PERMISSION');
  const monitoring=req.query.capability==='MONITORING';
  if(monitoring&&!gate(t,'MONITORING','write',res))return;
  if(monitoring&&!gate(t,'MONITORING','read',res))return;
  stage='active-members';
  const {data,error}=await serviceDb.from('memberships').select('id,actor_id,actors!inner(display_name,email,status),membership_roles(is_primary,roles!inner(name))').eq('organization_id',t.organizationId).eq('status','ACTIVE').eq('actors.status','ACTIVE').order('created_at',{ascending:true});
  if(error)throw error;
  const rows=data??[];
  stage='role-eligibility';
  const eligible=monitoring?await eligibleMonitoringMembers(rows.map(row=>row.id)):null;
  // Everyone in a picker must be told apart: their name (or email when no name is saved) and
  // role, plus the email when two people would otherwise read the same.
  const members=rows.filter(row=>!eligible||eligible.has(row.id)).map((row:any)=>{
    const email=typeof row.actors?.email==='string'?row.actors.email:'';
    const name=(typeof row.actors?.display_name==='string'&&row.actors.display_name.trim())||email||'Team member';
    const roles=(row.membership_roles??[]) as {is_primary:boolean;roles:{name?:string}|null}[];
    const role=roles.find(binding=>binding.is_primary)?.roles?.name??
      roles.map(binding=>binding.roles?.name).filter((name):name is string=>!!name).sort()[0]??'';
    const shownRole=TEAM_ROLE_WORDS[role]??role;
    return {actorId:row.actor_id,name,role,email,label:shownRole?name+' · '+shownRole:name};
  });
  const seen=new Map<string,number>();for(const m of members)seen.set(m.label,(seen.get(m.label)??0)+1);
  for(const m of members)if((seen.get(m.label)??0)>1&&m.email&&m.name!==m.email)m.label=m.label+' · '+m.email;
  return res.json({organizationId:t.organizationId,members});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);const code=(e as {code?:unknown}|null)?.code;
  console.warn('[assignable-members] query failed',{stage,code:typeof code==='string'&&/^(?:PGRST[0-9]{3}|[0-9A-Z]{5})$/.test(code)?code:'UNKNOWN'});
  return err(res,500,'Could not load assignable team members','ASSIGNABLE_MEMBERS_FAILED');}});
 router.use('/maintenance/:planId',createMaintenanceWorkRouter(authDb,serviceDb));
  const SCHEDULE_COLUMNS='id,organization_id,report_id,interval_seconds,starts_at,next_run_at,last_run_at,ends_at,max_occurrences,occurrence_count,enabled,created_at,updated_at';
  const ISO_TIMESTAMP=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;
  router.get('/portfolio/schedules',async(req,res)=>{try{
   if(process.env.PORTFOLIO_SCHEDULED_DELIVERY_ENABLED!=='true')return err(res,409,'Scheduled report reminders are not available in this deployment yet','PORTFOLIO_SCHEDULES_NOT_RELEASED');
   const t=await ctx(req);if(!gate(t,'PORTFOLIO_REPORTING','read',res))return;
   const {data,error}=await serviceDb.from('portfolio_report_schedules').select(SCHEDULE_COLUMNS+',report:portfolio_report_definitions(title,status)').eq('organization_id',t.organizationId).order('created_at',{ascending:false}).limit(100);
   if(error)return err(res,500,'Could not load report schedules','PORTFOLIO_SCHEDULE_LIST_FAILED');
   return res.json({schedules:data??[],organizationId:t.organizationId});
  }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not load report schedules','PORTFOLIO_SCHEDULE_LIST_FAILED');}});
  router.post('/portfolio/schedules',async(req,res)=>{try{
   if(process.env.PORTFOLIO_SCHEDULED_DELIVERY_ENABLED!=='true')return err(res,409,'Scheduled report reminders are not available in this deployment yet','PORTFOLIO_SCHEDULES_NOT_RELEASED');
   const t=await ctx(req);if(!gate(t,'PORTFOLIO_REPORTING','write',res))return;const b=req.body;
   if(!object(b)||Object.keys(b).some(key=>!['reportId','intervalSeconds','startsAt','endsAt','maxOccurrences','enabled'].includes(key)))return err(res,422,'Unsupported schedule fields','PORTFOLIO_SCHEDULE_INVALID');
   if(typeof b.reportId!=='string'||!UUID.test(b.reportId))return err(res,422,'Choose a saved report to schedule','PORTFOLIO_SCHEDULE_REPORT_INVALID');
   if(!Number.isInteger(b.intervalSeconds)||(b.intervalSeconds as number)<60||(b.intervalSeconds as number)>2592000)return err(res,422,'intervalSeconds must be between 60 and 2592000','PORTFOLIO_SCHEDULE_INVALID');
   if(typeof b.startsAt!=='string'||!ISO_TIMESTAMP.test(b.startsAt)||!Number.isFinite(Date.parse(b.startsAt)))return err(res,422,'startsAt must be an ISO-8601 timestamp with an explicit timezone','PORTFOLIO_SCHEDULE_INVALID');
   const starts=new Date(b.startsAt);if(starts.getTime()<=Date.now())return err(res,422,'Choose a start time that is still to come','PORTFOLIO_SCHEDULE_INVALID');
   if(b.endsAt!==undefined&&b.endsAt!==null&&(typeof b.endsAt!=='string'||!ISO_TIMESTAMP.test(b.endsAt)||!Number.isFinite(Date.parse(b.endsAt))))return err(res,422,'endsAt must be an ISO-8601 timestamp with an explicit timezone','PORTFOLIO_SCHEDULE_INVALID');
   const ends=b.endsAt===undefined||b.endsAt===null?null:new Date(b.endsAt as string);
   if(ends&&ends<=starts)return err(res,422,'The end must be after the start','PORTFOLIO_SCHEDULE_INVALID');
   const max=b.maxOccurrences===undefined?100:b.maxOccurrences;
   if(!Number.isInteger(max)||(max as number)<1||(max as number)>10000)return err(res,422,'maxOccurrences must be between 1 and 10000','PORTFOLIO_SCHEDULE_INVALID');
   if(b.enabled!==undefined&&typeof b.enabled!=='boolean')return err(res,422,'enabled must be boolean','PORTFOLIO_SCHEDULE_INVALID');
   const {data:report,error:reportError}=await serviceDb.from('portfolio_report_definitions').select('id,status').eq('organization_id',t.organizationId).eq('id',b.reportId).maybeSingle();
   if(reportError)return err(res,500,'Could not load the saved report','PORTFOLIO_SCHEDULE_REPORT_FAILED');
   if(!report)return err(res,404,'Saved report not found','PORTFOLIO_REPORT_NOT_FOUND');
   if(report.status!=='ACTIVE')return err(res,409,'Only an active saved report can be scheduled','PORTFOLIO_REPORT_NOT_ACTIVE');
   const {data,error}=await serviceDb.from('portfolio_report_schedules').insert({organization_id:t.organizationId,report_id:b.reportId,created_by_actor_id:t.actorId,interval_seconds:b.intervalSeconds,starts_at:starts.toISOString(),next_run_at:starts.toISOString(),ends_at:ends?.toISOString()??null,max_occurrences:max,enabled:b.enabled??true}).select(SCHEDULE_COLUMNS).single();
   if(error)return err(res,500,'Could not create the report schedule','PORTFOLIO_SCHEDULE_CREATE_FAILED');
   return res.status(201).json({schedule:data,organizationId:t.organizationId});
  }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not create the report schedule','PORTFOLIO_SCHEDULE_CREATE_FAILED');}});
  router.patch('/portfolio/schedules/:scheduleId/enabled',async(req,res)=>{try{
   if(process.env.PORTFOLIO_SCHEDULED_DELIVERY_ENABLED!=='true')return err(res,409,'Scheduled report reminders are not available in this deployment yet','PORTFOLIO_SCHEDULES_NOT_RELEASED');
   const t=await ctx(req);if(!gate(t,'PORTFOLIO_REPORTING','write',res))return;
   if(!UUID.test(req.params.scheduleId))return err(res,400,'Invalid schedule ID','PORTFOLIO_SCHEDULE_ID_INVALID');
   if(!object(req.body)||Object.keys(req.body).some(key=>key!=='enabled')||typeof req.body.enabled!=='boolean')return err(res,422,'enabled boolean is required','PORTFOLIO_SCHEDULE_INVALID');
   const {data,error}=await serviceDb.from('portfolio_report_schedules').update({enabled:req.body.enabled,updated_at:new Date().toISOString()}).eq('id',req.params.scheduleId).eq('organization_id',t.organizationId).select('id,organization_id,enabled,next_run_at,occurrence_count,max_occurrences').maybeSingle();
   if(error)return err(res,500,'Could not update the report schedule','PORTFOLIO_SCHEDULE_UPDATE_FAILED');
   if(!data)return err(res,404,'Schedule not found','PORTFOLIO_SCHEDULE_NOT_FOUND');
   return res.json({schedule:data,organizationId:t.organizationId});
  }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not update the report schedule','PORTFOLIO_SCHEDULE_UPDATE_FAILED');}});
 router.get('/remote-service/:id/safety-checks',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'REMOTE_SERVICE','read',res))return;
  const session=await serviceDb.from('remote_service_sessions').select('id').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
  if(session.error)throw session.error;if(!session.data)return err(res,404,'Remote service session not found','REMOTE_SERVICE_SESSION_NOT_FOUND');
  const attemptsEnabled=remoteServiceSafetyRetriesEnabled();
  const columns=attemptsEnabled?'id,check_key,passed,evidence,notes,performed_by,performed_at,attempt_number':'id,check_key,passed,evidence,notes,performed_by,performed_at';
  let query=serviceDb.from('remote_service_safety_checks').select(columns).eq('organization_id',t.organizationId).eq('session_id',req.params.id).order('performed_at',{ascending:true}).order('check_key',{ascending:true});
  if(attemptsEnabled)query=query.order('attempt_number',{ascending:true});
  const {data,error}=await query;
  if(error)throw error;return res.json({capability:'REMOTE_SERVICE',sessionId:req.params.id,retriesEnabled:attemptsEnabled,safetyChecks:data??[]});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not load remote-service checks','REMOTE_SERVICE_SAFETY_CHECKS_FAILED');}});
 router.post('/remote-service/:id/safety-checks',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'REMOTE_SERVICE','write',res))return;const b=req.body;
  if(!object(b)||Object.keys(b).some(f=>!['key','passed','evidence','notes'].includes(f))||typeof b.key!=='string'||!REMOTE_SERVICE_REQUIRED_SAFETY_CHECKS.includes(b.key as typeof REMOTE_SERVICE_REQUIRED_SAFETY_CHECKS[number])||typeof b.passed!=='boolean'||!Array.isArray(b.evidence)||!b.evidence.length||b.evidence.some((x:unknown)=>!object(x)||typeof x.type!=='string'||!x.type.trim()||typeof x.reference!=='string'||!x.reference.trim())||(b.notes!==undefined&&(typeof b.notes!=='string'||b.notes.length>2000)))return err(res,422,'Check requires a supported item, clear result and evidence','REMOTE_SERVICE_SAFETY_CHECK_INVALID');
  const session=await serviceDb.from('remote_service_sessions').select('id,status').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();if(session.error)throw session.error;if(!session.data)return err(res,404,'Remote service session not found','REMOTE_SERVICE_SESSION_NOT_FOUND');if(!['REQUESTED','APPROVAL_PENDING','APPROVED'].includes(session.data.status))return err(res,409,'Checks can only be recorded before a session starts','REMOTE_SERVICE_SAFETY_CHECKS_LOCKED');
  if(remoteServiceSafetyRetriesEnabled()){
   const recorded=await serviceDb.rpc('record_remote_service_safety_check_attempt',{p_organization_id:t.organizationId,p_session_id:req.params.id,p_check_key:b.key,p_passed:b.passed,p_evidence:b.evidence,p_notes:b.notes??null,p_performed_by:t.actorId});
   if(recorded.error)throw recorded.error;
   return res.status(201).json({capability:'REMOTE_SERVICE',safetyCheck:recorded.data});
  }
  const inserted=await serviceDb.from('remote_service_safety_checks').insert({organization_id:t.organizationId,session_id:req.params.id,check_key:b.key,passed:b.passed,evidence:b.evidence,notes:b.notes??null,performed_by:t.actorId}).select('*').single();if(inserted.error){if(inserted.error.code==='23505')return err(res,409,'This check is already recorded. Start a new session to record it again.','REMOTE_SERVICE_SAFETY_CHECK_DUPLICATE');throw inserted.error;}return res.status(201).json({capability:'REMOTE_SERVICE',safetyCheck:inserted.data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not record remote-service check','REMOTE_SERVICE_SAFETY_CHECK_FAILED');}});
 router.get('/portfolio/summary',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'PORTFOLIO_REPORTING','read',res))return;
  const generatedAt=new Date().toISOString();
  const metrics=await Promise.all(PORTFOLIO_METRICS.map(async spec=>{
   const available=t.permissions.includes(spec.permission)&&(!('capability' in spec)||t.operatingContext.capabilities.includes(spec.capability));
   if(!available)return {key:spec.key,label:spec.label,value:null,available:false};
   let query:any=serviceDb.from(spec.table).select('id',{count:'exact',head:true}).eq('organization_id',t.organizationId);
   if('statuses' in spec&&spec.statuses)query=query.in('status',spec.statuses);
   if('dueBeforeNow' in spec&&spec.dueBeforeNow)query=query.lt('due_at',generatedAt);
   const result=await query;
   if(result.error)throw result.error;
   return {key:spec.key,label:spec.label,value:result.count??0,available:true};
  }));
  return res.json({organizationId:t.organizationId,generatedAt,metrics});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not build the portfolio report','PORTFOLIO_SUMMARY_FAILED');}});
 router.post('/portfolio/records/:reportId/run',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'PORTFOLIO_REPORTING','read',res))return;
  if(!UUID.test(req.params.reportId))return err(res,400,'Invalid saved report ID','PORTFOLIO_REPORT_ID_INVALID');
  const {data:report,error:readError}=await serviceDb.from('portfolio_report_definitions').select('id,title,status,metrics,dimensions,filters,details,updated_at').eq('organization_id',t.organizationId).eq('id',req.params.reportId).maybeSingle();
  if(readError)throw readError;if(!report)return err(res,404,'Saved report not found','PORTFOLIO_REPORT_NOT_FOUND');
  if(report.status!=='ACTIVE')return err(res,409,'Only an active saved report can be run','PORTFOLIO_REPORT_NOT_ACTIVE');
  const selected=Array.isArray(report.metrics)?report.metrics:[],dimensions=Array.isArray(report.dimensions)?report.dimensions:[],filters=object(report.filters)?report.filters:{};
  if(!selected.length||selected.some(key=>typeof key!=='string'||!PORTFOLIO_METRICS.some(metric=>metric.key===key)))return err(res,409,'This saved report has invalid measures. Edit and save it again.','PORTFOLIO_REPORT_DEFINITION_INVALID');
  if(!validPortfolioDimensions(dimensions,selected as string[]))return err(res,409,'This saved report has an unsupported breakdown. Edit and save it again.','PORTFOLIO_REPORT_DEFINITION_INVALID');
  const validDate=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
  const createdFrom=filters.createdFrom,createdTo=filters.createdTo;
  if(Object.keys(filters).some(key=>!['createdFrom','createdTo'].includes(key))||createdFrom!==undefined&&!validDate(createdFrom)||createdTo!==undefined&&!validDate(createdTo))return err(res,409,'This saved report has invalid date filters. Edit and save it again.','PORTFOLIO_REPORT_DEFINITION_INVALID');
  if(typeof createdFrom==='string'&&typeof createdTo==='string'&&createdFrom>createdTo)return err(res,409,'This saved report has an invalid date range. Edit and save it again.','PORTFOLIO_REPORT_DEFINITION_INVALID');
  for(const key of selected as string[]){const metric=PORTFOLIO_METRICS.find(item=>item.key===key);if(!metric||!t.permissions.includes(metric.permission)||('capability'in metric&&!t.operatingContext.capabilities.includes(metric.capability)))return err(res,403,'A saved measure is not available with your current access','PORTFOLIO_REPORT_METRIC_ACCESS_REQUIRED');}
  const generatedAt=new Date().toISOString();
  const metrics=await runPortfolioMetrics(serviceDb,t.organizationId,selected as string[],generatedAt,filters as PortfolioFilters,dimensions as string[]);
  const details=object(report.details)?report.details:{},prior=Array.isArray(details.reportRuns)?details.reportRuns:[];
  const snapshot={id:crypto.randomUUID(),generatedAt,generatedBy:t.actorId,filters,dimensions,metrics};
  const history=[...prior,snapshot].slice(-50),now=new Date().toISOString();
  const {data:updated,error:updateError}=await serviceDb.from('portfolio_report_definitions').update({details:{...details,reportRuns:history},last_actor_id:t.actorId,updated_at:now}).eq('organization_id',t.organizationId).eq('id',report.id).eq('updated_at',report.updated_at).select('id').maybeSingle();
  if(updateError)throw updateError;if(!updated)return err(res,409,'The saved report changed. Reload it and run it again.','PORTFOLIO_REPORT_CONCURRENT_UPDATE');
  const sameDefinition=(run:any)=>JSON.stringify(run.metrics?.map((metric:any)=>metric.key))===JSON.stringify(selected)&&JSON.stringify(run.dimensions??[])===JSON.stringify(dimensions)&&JSON.stringify(run.filters??{})===JSON.stringify(filters);
  return res.json({reportId:report.id,title:report.title,generatedAt,filters,dimensions,metrics,history,previous:[...prior].reverse().find(sameDefinition)??null});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not run the saved report','PORTFOLIO_REPORT_RUN_FAILED');}});
 router.post('/portfolio/run',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'PORTFOLIO_REPORTING','read',res))return;const b=req.body;
  if(!object(b)||Object.keys(b).some(key=>!['metrics','dimensions','filters'].includes(key))||!Array.isArray(b.metrics)||!b.metrics.length||b.metrics.length>PORTFOLIO_METRICS.length||b.metrics.some(key=>typeof key!=='string'||!PORTFOLIO_METRICS.some(metric=>metric.key===key))||!object(b.filters)||Object.keys(b.filters).some(key=>!['createdFrom','createdTo'].includes(key)))return err(res,422,'Choose report measures and supported date filters','PORTFOLIO_REPORT_INPUT_INVALID');
  const dimensions=b.dimensions===undefined?[]:b.dimensions;if(!validPortfolioDimensions(dimensions,b.metrics as string[]))return err(res,422,'Choose a supported report breakdown for every selected measure','PORTFOLIO_REPORT_DIMENSION_INVALID');
  const validDate=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
  const createdFrom=b.filters.createdFrom,createdTo=b.filters.createdTo;if(createdFrom!==undefined&&!validDate(createdFrom)||createdTo!==undefined&&!validDate(createdTo))return err(res,422,'Report dates must be valid YYYY-MM-DD dates','PORTFOLIO_REPORT_DATE_INVALID');if(createdFrom&&createdTo&&createdFrom>createdTo)return err(res,422,'The start date must be on or before the end date','PORTFOLIO_REPORT_DATE_RANGE_INVALID');
  for(const key of b.metrics as string[]){const metric=PORTFOLIO_METRICS.find(item=>item.key===key);if(!metric||!t.permissions.includes(metric.permission)||('capability'in metric&&!t.operatingContext.capabilities.includes(metric.capability)))return err(res,403,'A selected report measure is not available with your current access','PORTFOLIO_REPORT_METRIC_ACCESS_REQUIRED');}
  const generatedAt=new Date().toISOString();const metrics=await runPortfolioMetrics(serviceDb,t.organizationId,b.metrics as string[],generatedAt,b.filters as PortfolioFilters,dimensions as string[]);
  return res.json({organizationId:t.organizationId,generatedAt,dimensions,metrics});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not run the portfolio report','PORTFOLIO_REPORT_RUN_FAILED');}});
 router.get('/native-responsibilities',async(req,res)=>{
  try{
   const t=await ctx(req);
   res.set('Cache-Control','private, no-store');
   return res.json(await listNativeResponsibilities(serviceDb,t));
  }catch(e){
   if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);
   return err(res,503,'Assigned responsibilities are temporarily unavailable','NATIVE_RESPONSIBILITIES_UNAVAILABLE');
  }
 });
 router.get('/monitoring/attention',async(req,res)=>{
  try{
   const t=await ctx(req);if(!gate(t,'MONITORING','read',res))return;
   return res.json(await loadMonitoringAttention(serviceDb,t));
  }catch(e){
   if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);
   return err(res,503,'Monitoring alerts are temporarily unavailable','MONITORING_ATTENTION_UNAVAILABLE');
  }
 });
 router.post('/monitoring/events',async(req,res)=>{try{const t=await ctx(req);if(!gate(t,'MONITORING','write',res))return;const b=req.body;if(!object(b)||typeof b.sourceKey!=='string'||!b.sourceKey.trim()||b.sourceKey.length>120||typeof b.sourceEventId!=='string'||!b.sourceEventId.trim()||b.sourceEventId.length>200||typeof b.alertCode!=='string'||!b.alertCode.trim()||b.alertCode.length>120||typeof b.title!=='string'||!b.title.trim()||b.title.length>250||typeof b.severity!=='string'||!['INFO','LOW','MEDIUM','HIGH','CRITICAL'].includes(b.severity.toUpperCase())||typeof b.observedAt!=='string'||!Number.isFinite(Date.parse(b.observedAt)))return err(res,422,'Monitoring event requires source identity, alert code, title, valid severity and observedAt','MONITORING_EVENT_INVALID');if(b.details!==undefined&&!object(b.details))return err(res,400,'details must be an object','MONITORING_EVENT_INVALID');for(const f of Object.keys(b))if(!['sourceKey','sourceEventId','alertCode','title','severity','observedAt','siteId','assetId','details','manufacturer','serialNumber','evidenceClass','channel'].includes(f))return err(res,400,'Unsupported monitoring event field: '+f,'MONITORING_EVENT_FIELD_NOT_ALLOWED');for(const f of ['manufacturer','serialNumber'] as const)if(b[f]!==undefined&&b[f]!==null&&(typeof b[f]!=='string'||!b[f].trim()||b[f].length>120))return err(res,422,'Manufacturer and serial number must be 1-120 characters','MONITORING_EVENT_INVALID');
 // A signed-in person can record what they saw or what a customer told them. Only an authorized
 // connection can deliver verified readings, so that claim is never accepted here.
 const evidenceClass=b.evidenceClass===undefined?'STAFF_OBSERVATION':b.evidenceClass;if(evidenceClass==='VERIFIED_TELEMETRY')return err(res,422,'Verified readings can only come from a connected monitoring system','EQUIPMENT_TELEMETRY_REQUIRES_CONNECTION');if(typeof evidenceClass!=='string'||!['STAFF_OBSERVATION','CUSTOMER_REPORT'].includes(evidenceClass))return err(res,422,'Choose who observed this: staff or the customer','MONITORING_EVENT_INVALID');const channel=b.channel===undefined?'MANUAL':b.channel;if(typeof channel!=='string'||!['MANUAL','WHATSAPP'].includes(channel))return err(res,422,'Choose how this report arrived','MONITORING_EVENT_INVALID');
 for(const [field,table] of [['siteId','sites'],['assetId','assets']] as const)if(!await validateTenantResource(t,table,b[field],field,res))return;if(!await validateResourceLinks(t,b,res))return;
 const {data,error}=await serviceDb.rpc('record_equipment_event',{p_organization_id:t.organizationId,p_actor_id:t.actorId,p_channel:channel,p_evidence_class:evidenceClass,p_connection_id:null,p_source_key:b.sourceKey.trim(),p_source_event_id:b.sourceEventId.trim(),p_alert_code:b.alertCode.trim(),p_title:b.title.trim(),p_severity:b.severity.toUpperCase(),p_observed_at:new Date(b.observedAt).toISOString(),p_asset_id:b.assetId??null,p_manufacturer:b.manufacturer??null,p_serial:b.serialNumber??null,p_site_id:b.siteId??null,p_details:b.details??{}});
 if(error){const known=equipmentEventErrors.find(([code])=>String(error.message??'').includes(code));if(known)return err(res,known[1],known[2],known[0]);throw error;}
 const result=data as {duplicate?:boolean;alert?:unknown}|null;if(!result?.alert)return err(res,503,'Monitoring event was not persisted; retry with the same source event ID','MONITORING_EVENT_PERSISTENCE_UNCONFIRMED');
 return res.status(result.duplicate?200:201).json({capability:'MONITORING',duplicate:!!result.duplicate,alert:result.alert});}catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not ingest monitoring event','MONITORING_EVENT_INGEST_FAILED');}});
 // From an equipment fault to the next record, without typing anything again. Each step links back
 // to the fault, reuses a record that is already open for this equipment, and never touches the unit.
 async function loadFault(t:Awaited<ReturnType<typeof ctx>>,id:string,res:Response){
  if(!UUID.test(id)){err(res,404,'Fault not found','MONITORING_FAULT_NOT_FOUND');return null;}
  const {data,error}=await serviceDb.from('monitoring_alerts').select('*').eq('organization_id',t.organizationId).eq('id',id).maybeSingle();if(error)throw error;
  if(!data){err(res,404,'Fault not found','MONITORING_FAULT_NOT_FOUND');return null;}
  if(!data.asset_id){err(res,409,'Link this report to its equipment first','EQUIPMENT_FAULT_UNLINKED');return null;}
  const asset=await serviceDb.from('assets').select('id,site_id,customer_id,manufacturer,model,serial_number').eq('organization_id',t.organizationId).eq('id',data.asset_id).maybeSingle();if(asset.error)throw asset.error;
  if(!asset.data){err(res,409,'Link this report to its equipment first','EQUIPMENT_FAULT_UNLINKED');return null;}
  return {alert:data,asset:asset.data};
 }
 async function linkToFault(t:Awaited<ReturnType<typeof ctx>>,alert:any,patch:Record<string,string>){
  // The maker's system may add to this fault at the same moment. Neither side's change is lost.
  for(let current=alert,tries=0;tries<4;tries+=1){
   const {data,error}=await serviceDb.from('monitoring_alerts').update({details:{...(object(current.details)?current.details:{}),...patch},last_actor_id:t.actorId,updated_at:new Date().toISOString()}).eq('organization_id',t.organizationId).eq('id',alert.id).eq('updated_at',current.updated_at).select('id').maybeSingle();
   if(error)throw error;
   if(data)return;
   const again=await serviceDb.from('monitoring_alerts').select('details,updated_at').eq('organization_id',t.organizationId).eq('id',alert.id).maybeSingle();
   if(again.error||!again.data)throw again.error??new Error('MONITORING_FAULT_NOT_FOUND');
   current=again.data;
  }
  throw new Error('MONITORING_FAULT_BUSY');
 }
 router.post('/monitoring/records/:id/case',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'MONITORING','read',res)||!gate(t,'CUSTOMER_SUPPORT','write',res))return;
  const fault=await loadFault(t,req.params.id,res);if(!fault)return;const {alert,asset}=fault;
  const linked=typeof alert.details?.caseId==='string'?await serviceDb.from('customer_support_cases').select('*').eq('organization_id',t.organizationId).eq('id',alert.details.caseId).maybeSingle():{data:null,error:null};if(linked.error)throw linked.error;
  if(linked.data)return res.json({duplicate:true,case:linked.data});
  const open=await serviceDb.from('customer_support_cases').select('*').eq('organization_id',t.organizationId).eq('asset_id',asset.id).in('status',['OPEN','ASSIGNED','IN_PROGRESS','WAITING_CUSTOMER']).order('created_at',{ascending:false}).limit(1);if(open.error)throw open.error;
  if(open.data?.[0]){await linkToFault(t,alert,{caseId:open.data[0].id});return res.json({duplicate:true,case:open.data[0]});}
  if(!asset.customer_id)return err(res,409,'This equipment has no customer. Add the customer to the equipment first.','EQUIPMENT_CUSTOMER_REQUIRED');
  const priority=alert.severity==='CRITICAL'?'URGENT':alert.severity==='HIGH'?'HIGH':alert.severity==='INFO'?'LOW':'NORMAL';
  const {data,error}=await serviceDb.from('customer_support_cases').insert({organization_id:t.organizationId,customer_id:asset.customer_id,site_id:asset.site_id??alert.site_id??null,asset_id:asset.id,category:'Equipment fault',priority,title:('Equipment fault: '+alert.title).slice(0,250),details:{monitoringAlertId:alert.id,evidenceClass:alert.evidence_class??'STAFF_OBSERVATION',observedAt:alert.observed_at},created_by:t.actorId,last_actor_id:t.actorId}).select('*').single();if(error)throw error;
  await linkToFault(t,alert,{caseId:data.id});
  return res.status(201).json({duplicate:false,case:data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not open a case for this fault','EQUIPMENT_FAULT_CASE_FAILED');}});
 router.post('/monitoring/records/:id/warranty-claim',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'MONITORING','read',res)||!gate(t,'WARRANTY','write',res))return;
  if(!t.permissions.includes('asset.read'))return err(res,403,'Equipment access is required to check warranty coverage','MISSING_PERMISSION');
  const fault=await loadFault(t,req.params.id,res);if(!fault)return;const {alert,asset}=fault;
  const open=await serviceDb.from('warranty_claims').select('*').eq('organization_id',t.organizationId).eq('asset_id',asset.id).in('status',['OPEN','UNDER_REVIEW','APPROVED','IN_REPAIR']).order('created_at',{ascending:false}).limit(1);if(open.error)throw open.error;
  if(open.data?.[0]){await linkToFault(t,alert,{warrantyClaimId:open.data[0].id});return res.json({duplicate:true,claim:open.data[0]});}
  // Eligibility is judged on the day the fault happened.
  const day=String(alert.observed_at).slice(0,10);
  const cover=await serviceDb.from('asset_warranty_coverages').select('policy_reference,starts_on,ends_on').eq('organization_id',t.organizationId).eq('asset_id',asset.id).eq('status','ACTIVE').lte('starts_on',day).gte('ends_on',day).limit(1);if(cover.error)throw cover.error;
  const coverage=cover.data?.[0];if(!coverage)return err(res,409,'No saved warranty covers this equipment on the day of the fault','WARRANTY_NOT_COVERED');
  const {data,error}=await serviceDb.from('warranty_claims').insert({organization_id:t.organizationId,customer_id:asset.customer_id,site_id:asset.site_id??alert.site_id??null,asset_id:asset.id,defect_description:(alert.title+' (reported '+day+')').slice(0,2000),title:('Warranty: '+alert.title).slice(0,250),details:{monitoringAlertId:alert.id,manufacturer:asset.manufacturer,model:asset.model,serialNumber:asset.serial_number,policyReference:coverage.policy_reference,coverageEndsOn:coverage.ends_on,caseId:typeof alert.details?.caseId==='string'?alert.details.caseId:null},created_by:t.actorId,last_actor_id:t.actorId}).select('*').single();if(error)throw error;
  await linkToFault(t,alert,{warrantyClaimId:data.id});
  return res.status(201).json({duplicate:false,claim:data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not raise the warranty claim','EQUIPMENT_FAULT_CLAIM_FAILED');}});
 router.post('/monitoring/records/:id/resolution',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'MONITORING','write',res))return;
  const b=req.body;if(!object(b)||Object.keys(b).some(f=>!['outcome','evidence','cost'].includes(f))||typeof b.outcome!=='string'||!b.outcome.trim()||b.outcome.trim().length>2000||!Array.isArray(b.evidence)||!b.evidence.length||b.evidence.length>10||b.evidence.some((x:unknown)=>!object(x)||typeof x.type!=='string'||!x.type.trim()||typeof x.reference!=='string'||!x.reference.trim()||x.reference.length>300))return err(res,422,'Say what fixed it and add evidence','EQUIPMENT_RESOLUTION_INVALID');
  let cost: {amount:number;currency:string;borneBy:string}|null=null;
  const suppliedCost=b.cost;
  if(suppliedCost!==null&&suppliedCost!==undefined){
   if(!object(suppliedCost)||Object.keys(suppliedCost).some(f=>!['amount','currency','borneBy'].includes(f))||typeof suppliedCost.amount!=='number'||!Number.isFinite(suppliedCost.amount)||suppliedCost.amount<0||suppliedCost.amount>=1e12||Number(suppliedCost.amount.toFixed(2))!==suppliedCost.amount||typeof suppliedCost.currency!=='string'||!/^[A-Z]{3}$/.test(suppliedCost.currency)||typeof suppliedCost.borneBy!=='string'||!['WARRANTY','CUSTOMER','COMPANY'].includes(suppliedCost.borneBy))return err(res,422,'Enter the cost, its currency and who paid','EQUIPMENT_RESOLUTION_COST_INVALID');
   cost={amount:suppliedCost.amount,currency:suppliedCost.currency,borneBy:suppliedCost.borneBy};
  }
  const {data:alert,error}=await serviceDb.from('monitoring_alerts').select('*').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();if(error)throw error;
  if(!UUID.test(req.params.id)||!alert)return err(res,404,'Fault not found','MONITORING_FAULT_NOT_FOUND');
  if(alert.owner_id&&alert.owner_id!==t.actorId&&!t.permissions.includes('work.assign'))return err(res,403,'Only the alert owner or an authorised manager can update this alert','MONITORING_OWNER_REQUIRED');
  if(!['OPEN','ACKNOWLEDGED','INVESTIGATING','ESCALATED'].includes(alert.status))return err(res,409,'This fault is already closed','EQUIPMENT_FAULT_CLOSED');
  if(cost?.borneBy==='WARRANTY'){
   if(!alert.asset_id)return err(res,409,'Link this report to its equipment first','EQUIPMENT_FAULT_UNLINKED');
   const claim=await serviceDb.from('warranty_claims').select('id').eq('organization_id',t.organizationId).eq('asset_id',alert.asset_id).in('status',['APPROVED','IN_REPAIR','RESOLVED','CLOSED']).limit(1);if(claim.error)throw claim.error;
   if(!claim.data?.length)return err(res,409,'Record the warranty decision before saying the warranty paid','WARRANTY_DECISION_REQUIRED');
  }
  const now=new Date().toISOString();
  const updated=await serviceDb.from('monitoring_alerts').update({status:'RESOLVED',outcome:b.outcome.trim(),evidence:b.evidence.map((x:any)=>({type:x.type.trim(),reference:x.reference.trim()})),resolved_at:now,resolution_cost:cost?.amount??null,resolution_currency:cost?.currency??null,cost_borne_by:cost?.borneBy??null,last_actor_id:t.actorId}).eq('organization_id',t.organizationId).eq('id',alert.id).eq('status',alert.status).select('*').maybeSingle();if(updated.error)throw updated.error;
  if(!updated.data)return err(res,409,'This fault changed while you were recording it. Reload and try again.','CAPABILITY_CONCURRENT_UPDATE');
  return res.json({record:updated.data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not record the fix','EQUIPMENT_RESOLUTION_FAILED');}});
 router.post('/monitoring/records/:id/work',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'MONITORING','write',res))return;
  if(!UUID.test(req.params.id))return err(res,400,'Invalid monitoring alert ID','MONITORING_ALERT_ID_INVALID');
  const {data,error}=await serviceDb.rpc('create_monitoring_alert_followup_work',{
   p_organization_id:t.organizationId,p_actor_id:t.actorId,p_alert_id:req.params.id,p_correlation_id:t.correlationId,
  });
  if(error){
   if(error.message?.includes('MONITORING_ALERT_NOT_FOUND'))return err(res,404,'Monitoring alert not found','MONITORING_ALERT_NOT_FOUND');
   if(error.message?.includes('WORK_TYPE_NOT_CONFIGURED'))return err(res,409,'Follow-up work is not enabled in this organisation','WORK_TYPE_NOT_CONFIGURED');
   throw error;
  }
  const work=Array.isArray(data)?data[0]:data;if(!work)return err(res,503,'Follow-up work was not confirmed','MONITORING_FOLLOWUP_UNCONFIRMED');
  return res.status(201).json({success:true,work,monitoringAlertId:req.params.id,organizationId:t.organizationId});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not create monitoring follow-up work','MONITORING_FOLLOWUP_FAILED');}});
 router.post('/contracts/records/:contractId/obligations',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'CONTRACT_MANAGEMENT','write',res))return;
  if(!UUID.test(req.params.contractId))return err(res,400,'Invalid contract ID','CONTRACT_ID_INVALID');
  const b=req.body;if(!object(b)||Object.keys(b).some(key=>!['title','ownerId','dueAt'].includes(key)))return err(res,400,'Provide an action title, owner and due date only','CONTRACT_ACTION_INVALID');
  if(typeof b.title!=='string'||!b.title.trim()||b.title.trim().length>250)return err(res,422,'Action title must contain 1 to 250 characters','CONTRACT_ACTION_TITLE_INVALID');
  const dueAt=contractDueDate(b.dueAt);if(dueAt===undefined)return err(res,422,'Due date must be a valid calendar date','CONTRACT_ACTION_DUE_DATE_INVALID');
  const ownerId=b.ownerId===undefined||b.ownerId===null||b.ownerId===''?null:typeof b.ownerId==='string'&&UUID.test(b.ownerId)?b.ownerId:undefined;
  if(ownerId===undefined)return err(res,422,'Choose a valid team member as owner','CONTRACT_ACTION_OWNER_INVALID');
  if(ownerId&&ownerId!==t.actorId&&!t.permissions.includes('work.assign'))return err(res,403,'Assigning an action to another team member requires assignment access','MISSING_PERMISSION');
  if(!await validateActiveMember(t,ownerId,'ownerId',res))return;
  const {data:current,error:readError}=await serviceDb.from('contracts').select('id,status,obligations,updated_at').eq('organization_id',t.organizationId).eq('id',req.params.contractId).maybeSingle();
  if(readError)throw readError;if(!current)return err(res,404,'Contract not found','CONTRACT_NOT_FOUND');
  if(['EXPIRED','TERMINATED'].includes(String(current.status).toUpperCase()))return err(res,409,'Actions cannot be added to an expired or terminated contract','CONTRACT_ACTIONS_LOCKED');
  const now=new Date().toISOString();
  const action={id:crypto.randomUUID(),title:b.title.trim(),status:'OPEN',ownerId,dueAt,outcome:null,evidence:[],createdAt:now,createdBy:t.actorId,updatedAt:now,updatedBy:t.actorId,completedAt:null};
  const obligations=Array.isArray(current.obligations)?current.obligations:[];
  if(obligations.filter(item=>object(item)&&typeof item.id==='string').length>=100)return err(res,409,'This contract already has the maximum of 100 tracked actions','CONTRACT_ACTION_LIMIT_REACHED');
  const {data,error}=await serviceDb.from('contracts').update({obligations:[...obligations,action],last_actor_id:t.actorId,updated_at:now}).eq('organization_id',t.organizationId).eq('id',req.params.contractId).eq('updated_at',current.updated_at).select('id').maybeSingle();
  if(error)throw error;if(!data)return err(res,409,'Contract changed while you were adding an action. Reload and try again.','CONTRACT_ACTION_CONCURRENT_UPDATE');
  return res.status(201).json({success:true,action});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not add contract action','CONTRACT_ACTION_CREATE_FAILED');}});
 router.patch('/contracts/records/:contractId/obligations/:actionId',async(req,res)=>{try{
  const t=await ctx(req);if(!t.operatingContext.capabilities.includes('CONTRACT_MANAGEMENT'))return err(res,409,'Capability is not enabled','CAPABILITY_NOT_ENABLED');
  const manages=t.permissions.includes('organization.manage');
  if(!manages&&!(t.permissions.includes('customer.read')&&t.permissions.includes('work.execute')))return err(res,403,'Contract action execution access is required','MISSING_PERMISSION');
  if(!UUID.test(req.params.contractId)||!UUID.test(req.params.actionId))return err(res,400,'Invalid contract or action ID','CONTRACT_ACTION_ID_INVALID');
  const b=req.body;if(!object(b)||!Object.keys(b).length||Object.keys(b).some(key=>!['title','ownerId','dueAt','status','outcome','evidence'].includes(key)))return err(res,400,'Provide supported contract action changes only','CONTRACT_ACTION_INVALID');
  if(Object.hasOwn(b,'title')&&(typeof b.title!=='string'||!b.title.trim()||b.title.trim().length>250))return err(res,422,'Action title must contain 1 to 250 characters','CONTRACT_ACTION_TITLE_INVALID');
  const dueAt=Object.hasOwn(b,'dueAt')?contractDueDate(b.dueAt):undefined;if(Object.hasOwn(b,'dueAt')&&dueAt===undefined)return err(res,422,'Due date must be a valid calendar date','CONTRACT_ACTION_DUE_DATE_INVALID');
  const ownerId=Object.hasOwn(b,'ownerId')?(b.ownerId===null||b.ownerId===''?null:typeof b.ownerId==='string'&&UUID.test(b.ownerId)?b.ownerId:undefined):undefined;
  if(Object.hasOwn(b,'ownerId')&&ownerId===undefined)return err(res,422,'Choose a valid team member as owner','CONTRACT_ACTION_OWNER_INVALID');
  if(ownerId&&ownerId!==t.actorId&&!t.permissions.includes('work.assign'))return err(res,403,'Assigning an action to another team member requires assignment access','MISSING_PERMISSION');
  if(Object.hasOwn(b,'ownerId')&&!await validateActiveMember(t,ownerId,'ownerId',res))return;
  if(Object.hasOwn(b,'status')&&!['IN_PROGRESS','COMPLETED','CANCELLED'].includes(String(b.status)))return err(res,422,'Choose a valid next action status','CONTRACT_ACTION_STATUS_INVALID');
  if(Object.hasOwn(b,'outcome')&&(typeof b.outcome!=='string'||!b.outcome.trim()||b.outcome.trim().length>2000))return err(res,422,'Completion note must contain 1 to 2000 characters','CONTRACT_ACTION_OUTCOME_INVALID');
  if(Object.hasOwn(b,'evidence')&&(!Array.isArray(b.evidence)||b.evidence.length<1||b.evidence.length>10||b.evidence.some(item=>!object(item)||typeof item.type!=='string'||!item.type.trim()||item.type.length>80||typeof item.reference!=='string'||!item.reference.trim()||item.reference.length>300)))return err(res,422,'Add one to ten valid completion evidence references','CONTRACT_ACTION_EVIDENCE_INVALID');
  const {data:current,error:readError}=await serviceDb.from('contracts').select('id,status,obligations,updated_at').eq('organization_id',t.organizationId).eq('id',req.params.contractId).maybeSingle();
  if(readError)throw readError;if(!current)return err(res,404,'Contract not found','CONTRACT_NOT_FOUND');
  if(['EXPIRED','TERMINATED'].includes(String(current.status).toUpperCase()))return err(res,409,'Actions cannot be changed on an expired or terminated contract','CONTRACT_ACTIONS_LOCKED');
  const obligations=Array.isArray(current.obligations)?current.obligations:[];
  const index=obligations.findIndex(item=>object(item)&&item.id===req.params.actionId);
  if(index<0)return err(res,404,'Contract action not found','CONTRACT_ACTION_NOT_FOUND');
  const previous=obligations[index] as Record<string,unknown>;
  if(!manages&&(previous.ownerId!==t.actorId||Object.keys(b).some(key=>!['status','outcome','evidence'].includes(key))||!['IN_PROGRESS','COMPLETED'].includes(String(b.status))))return err(res,403,'Only the assigned owner may start or complete this action; a manager must change its terms','CONTRACT_ACTION_OWNER_AUTHORITY_REQUIRED');
  if(['COMPLETED','CANCELLED'].includes(String(previous.status)))return err(res,409,'Completed or cancelled actions cannot be changed','CONTRACT_ACTION_TERMINAL');
  const nextStatus=Object.hasOwn(b,'status')?String(b.status):String(previous.status);
  if(nextStatus!==previous.status){const allowed=(previous.status==='OPEN'&&['IN_PROGRESS','CANCELLED'].includes(nextStatus))||(previous.status==='IN_PROGRESS'&&['COMPLETED','CANCELLED'].includes(nextStatus));if(!allowed)return err(res,409,'Move an action from open to in progress before completing it','CONTRACT_ACTION_TRANSITION_INVALID');}
  if(nextStatus==='COMPLETED'&&(!Object.hasOwn(b,'outcome')||!Object.hasOwn(b,'evidence')))return err(res,422,'A completion note and evidence reference are required','CONTRACT_ACTION_COMPLETION_EVIDENCE_REQUIRED');
  if((Object.hasOwn(b,'outcome')||Object.hasOwn(b,'evidence'))&&nextStatus!=='COMPLETED')return err(res,400,'Completion notes and evidence are only accepted when completing an action','CONTRACT_ACTION_COMPLETION_FIELDS_INVALID');
  const now=new Date().toISOString();
  const action={...previous,...(Object.hasOwn(b,'title')?{title:(b.title as string).trim()}:{}),...(Object.hasOwn(b,'ownerId')?{ownerId}:{}),...(Object.hasOwn(b,'dueAt')?{dueAt}:{}),status:nextStatus,updatedAt:now,updatedBy:t.actorId,...(nextStatus==='COMPLETED'?{outcome:(b.outcome as string).trim(),evidence:b.evidence,completedAt:now}:{})};
  const next=obligations.slice();next[index]=action;
  const {data,error}=await serviceDb.from('contracts').update({obligations:next,last_actor_id:t.actorId,updated_at:now}).eq('organization_id',t.organizationId).eq('id',req.params.contractId).eq('updated_at',current.updated_at).select('id').maybeSingle();
  if(error)throw error;if(!data)return err(res,409,'Contract changed while you were updating this action. Reload and try again.','CONTRACT_ACTION_CONCURRENT_UPDATE');
  return res.json({success:true,action});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not update contract action','CONTRACT_ACTION_UPDATE_FAILED');}});
 router.patch('/contracts/records/:contractId/amendment',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'CONTRACT_MANAGEMENT','write',res))return;
  if(!UUID.test(req.params.contractId))return err(res,400,'Invalid contract ID','CONTRACT_ID_INVALID');
  const b=req.body,allowed=['contractReference','contractType','effectiveFrom','effectiveTo','note'];
  if(!object(b)||!Object.keys(b).length||Object.keys(b).some(key=>!allowed.includes(key)))return err(res,400,'Provide agreement changes and a short amendment note','CONTRACT_AMENDMENT_INVALID');
  const validDate=(value:unknown)=>value===null||value===''||(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value);
  for(const key of ['contractReference','contractType'] as const)if(Object.hasOwn(b,key)&&(typeof b[key]!=='string'||!(b[key] as string).trim()||(b[key] as string).trim().length>160))return err(res,422,key+' must contain 1 to 160 characters','CONTRACT_AMENDMENT_FIELD_INVALID');
  for(const key of ['effectiveFrom','effectiveTo'] as const)if(Object.hasOwn(b,key)&&!validDate(b[key]))return err(res,422,key+' must be a valid calendar date','CONTRACT_EFFECTIVE_DATE_INVALID');
  if(typeof b.note!=='string'||!b.note.trim()||b.note.trim().length>2000)return err(res,422,'Add an amendment note of 1 to 2000 characters','CONTRACT_AMENDMENT_NOTE_REQUIRED');
  const {data:current,error:readError}=await serviceDb.from('contracts').select('id,status,contract_reference,contract_type,effective_from,effective_to,details,updated_at').eq('organization_id',t.organizationId).eq('id',req.params.contractId).maybeSingle();
  if(readError)throw readError;if(!current)return err(res,404,'Contract not found','CONTRACT_NOT_FOUND');
  if(['EXPIRED','TERMINATED'].includes(String(current.status).toUpperCase()))return err(res,409,'Expired or terminated contracts cannot be amended','CONTRACT_AMENDMENT_LOCKED');
  const nextFrom=Object.hasOwn(b,'effectiveFrom')?(b.effectiveFrom||null):current.effective_from,nextTo=Object.hasOwn(b,'effectiveTo')?(b.effectiveTo||null):current.effective_to;
  if(nextFrom&&nextTo&&nextTo<nextFrom)return err(res,422,'The end date cannot be before the start date','CONTRACT_DATE_RANGE_INVALID');
  const now=new Date().toISOString(),details=object(current.details)?current.details:{},history=Array.isArray(details.amendments)?details.amendments:[];
  if(history.length>=100)return err(res,409,'This contract already has the maximum number of recorded amendments','CONTRACT_AMENDMENT_LIMIT');
  const amendment={id:crypto.randomUUID(),note:b.note.trim(),recordedAt:now,recordedBy:t.actorId,changes:{...(Object.hasOwn(b,'contractReference')?{contractReference:{from:current.contract_reference??null,to:(b.contractReference as string).trim()}}:{}),...(Object.hasOwn(b,'contractType')?{contractType:{from:current.contract_type,to:(b.contractType as string).trim()}}:{}),...(Object.hasOwn(b,'effectiveFrom')?{effectiveFrom:{from:current.effective_from??null,to:nextFrom}}:{}),...(Object.hasOwn(b,'effectiveTo')?{effectiveTo:{from:current.effective_to??null,to:nextTo}}:{})}};
  if(!Object.keys(amendment.changes).length)return err(res,422,'Change at least one agreement term','CONTRACT_AMENDMENT_NO_CHANGES');
  const patch={...(Object.hasOwn(b,'contractReference')?{contract_reference:(b.contractReference as string).trim()}:{}),...(Object.hasOwn(b,'contractType')?{contract_type:(b.contractType as string).trim()}:{}),...(Object.hasOwn(b,'effectiveFrom')?{effective_from:nextFrom}:{}),...(Object.hasOwn(b,'effectiveTo')?{effective_to:nextTo}:{}),details:{...details,amendments:[...history,amendment]},last_actor_id:t.actorId,updated_at:now};
  const {data,error}=await serviceDb.from('contracts').update(patch).eq('organization_id',t.organizationId).eq('id',req.params.contractId).eq('updated_at',current.updated_at).select('id,contract_reference,contract_type,effective_from,effective_to,details').maybeSingle();
  if(error)throw error;if(!data)return err(res,409,'The contract changed. Reload it before recording the amendment.','CONTRACT_AMENDMENT_CONCURRENT_UPDATE');
  return res.status(201).json({success:true,amendment,contract:data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not record contract amendment','CONTRACT_AMENDMENT_FAILED');}});
 router.post('/contracts/records/:contractId/renew',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'CONTRACT_MANAGEMENT','write',res))return;
  if(!UUID.test(req.params.contractId))return err(res,400,'Invalid contract ID','CONTRACT_ID_INVALID');
  const b=req.body;if(!object(b)||Object.keys(b).some(key=>!['effectiveTo','reference','note'].includes(key)))return err(res,400,'Provide a new end date and optional renewal details','CONTRACT_RENEWAL_INVALID');
  const end=contractDueDate(b.effectiveTo);if(!end)return err(res,422,'Choose a valid new contract end date','CONTRACT_RENEWAL_DATE_INVALID');
  for(const key of ['reference','note'] as const)if(b[key]!==undefined&&(typeof b[key]!=='string'||(b[key] as string).length>1000))return err(res,422,key+' must be no longer than 1000 characters','CONTRACT_RENEWAL_FIELD_INVALID');
  const {data:current,error:readError}=await serviceDb.from('contracts').select('id,status,effective_from,effective_to,details,updated_at').eq('organization_id',t.organizationId).eq('id',req.params.contractId).maybeSingle();
  if(readError)throw readError;if(!current)return err(res,404,'Contract not found','CONTRACT_NOT_FOUND');
  if(current.status!=='ACTIVE')return err(res,409,'Only an active contract can be renewed','CONTRACT_RENEWAL_STATUS_INVALID');
  if(current.effective_to&&end.slice(0,10)<=String(current.effective_to).slice(0,10))return err(res,422,'The renewal end date must extend the current contract period','CONTRACT_RENEWAL_DATE_NOT_EXTENDED');
  if(current.effective_from&&end.slice(0,10)<String(current.effective_from).slice(0,10))return err(res,422,'The renewal end date cannot be before the contract start','CONTRACT_DATE_RANGE_INVALID');
  const now=new Date().toISOString(),details=object(current.details)?current.details:{},history=Array.isArray(details.renewals)?details.renewals:[];
  if(history.length>=100)return err(res,409,'This contract already has the maximum number of recorded renewals','CONTRACT_RENEWAL_LIMIT');
  const renewal={id:crypto.randomUUID(),previousEndDate:current.effective_to??null,newEndDate:end.slice(0,10),reference:typeof b.reference==='string'?b.reference.trim():null,note:typeof b.note==='string'?b.note.trim():null,recordedAt:now,recordedBy:t.actorId};
  const {data,error}=await serviceDb.from('contracts').update({effective_to:end.slice(0,10),details:{...details,renewals:[...history,renewal]},last_actor_id:t.actorId,updated_at:now}).eq('organization_id',t.organizationId).eq('id',req.params.contractId).eq('updated_at',current.updated_at).select('id,effective_to,details').maybeSingle();
  if(error)throw error;if(!data)return err(res,409,'The contract changed. Reload it before recording the renewal.','CONTRACT_RENEWAL_CONCURRENT_UPDATE');
  return res.status(201).json({success:true,renewal,contract:data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not record contract renewal','CONTRACT_RENEWAL_FAILED');}});
 // Default-off read proof for one prebound test case; this never reconciles it.
 const readPaygOpsPilotCase=createPaygOpsPilotCaseReader(serviceDb);
 router.get('/payment-reconciliation/records/:caseId/paygops-evidence/readiness',async(req,res)=>{try{
  res.set('Cache-Control','no-store');
  const t=await ctx(req);
  if(!UUID.test(req.params.caseId)||Object.keys(req.query).length)return err(res,400,'Select the prebound payment check','PAYGOPS_PILOT_CASE_INVALID');
  const result=await readPaygOpsPilotCase(t,req.params.caseId,true);
  if(result.status==='UNAVAILABLE')return err(res,503,'PaygOps availability could not be checked','PAYGOPS_PILOT_READ_UNAVAILABLE');
  return res.json({ready:result.status==='READY'});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,503,'PaygOps availability could not be checked','PAYGOPS_PILOT_READ_UNAVAILABLE');}});

 router.get('/payment-reconciliation/records/:caseId/paygops-evidence',async(req,res)=>{try{
  res.set('Cache-Control','no-store');
  const t=await ctx(req);
  if(!UUID.test(req.params.caseId)||Object.keys(req.query).length)return err(res,400,'Select the prebound payment check','PAYGOPS_PILOT_CASE_INVALID');
  const r=await readPaygOpsPilotCase(t,req.params.caseId);
  if(r.status==='READ')return res.json({caseId:r.caseId,evidence:r.evidence,nextStep:r.nextStep});
  if(r.status==='DENIED')return err(res,403,'You do not have permission to check this payment and contract','PAYGOPS_PILOT_READ_DENIED');
  if(r.status==='MISMATCH')return err(res,409,'The provider amount or currency does not match this payment check','PAYGOPS_PILOT_EVIDENCE_MISMATCH');
  if(r.status==='UNAVAILABLE')return err(res,503,'PaygOps evidence could not be read','PAYGOPS_PILOT_READ_UNAVAILABLE');
  return err(res,404,'PaygOps evidence is not available for this payment check','PAYGOPS_PILOT_NOT_AVAILABLE');
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,503,'PaygOps evidence could not be read','PAYGOPS_PILOT_READ_UNAVAILABLE');}});
 router.post('/payment-reconciliation/records/:caseId/reconcile',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'PAYMENT_RECONCILIATION','write',res))return;
  if(!UUID.test(req.params.caseId))return err(res,400,'Invalid payment check ID','PAYMENT_RECONCILIATION_ID_INVALID');
  const b=req.body,decisions=['MATCHED','PARTIALLY_MATCHED','UNMATCHED','DISPUTED'];
  if(!object(b)||Object.keys(b).some(key=>!['decision','settlementReference','settlementAmount','feeAmount','currency','note','evidenceReference'].includes(key))||!decisions.includes(String(b.decision)))return err(res,422,'Choose a reconciliation result and provide an outcome and evidence','PAYMENT_RECONCILIATION_INPUT_INVALID');
  if(typeof b.note!=='string'||!b.note.trim()||b.note.trim().length>2000||typeof b.evidenceReference!=='string'||!b.evidenceReference.trim()||b.evidenceReference.trim().length>300)return err(res,422,'Add a review note and evidence reference','PAYMENT_RECONCILIATION_EVIDENCE_REQUIRED');
  const decision=String(b.decision),hasSettlement=decision!=='UNMATCHED';
  if(!hasSettlement&&['settlementReference','settlementAmount','currency'].some(key=>Object.hasOwn(b,key)&&b[key]!==null&&b[key]!==''))return err(res,422,'Do not enter settlement details when no settlement was found','PAYMENT_RECONCILIATION_UNMATCHED_HAS_SETTLEMENT');
  let settlementAmount:number|null=null,settlementReference:string|null=null,currency:string|null=null;
  // What the provider kept. A payment is fully matched when settlement and fee add up to it.
  const feeAmount=b.feeAmount===undefined||b.feeAmount===null||b.feeAmount===''?0:Number(b.feeAmount);
  if(!validPaymentAmount(feeAmount,true)||!hasSettlement&&feeAmount>0)return err(res,422,'Enter the fee as an amount, or leave it empty','PAYMENT_RECONCILIATION_FEE_INVALID');
  if(hasSettlement){settlementAmount=typeof b.settlementAmount==='number'?b.settlementAmount:typeof b.settlementAmount==='string'&&/^\d+(?:\.\d{1,2})?$/.test(b.settlementAmount)?Number(b.settlementAmount):Number.NaN;if(!validPaymentAmount(settlementAmount))return err(res,422,'Enter a settlement amount greater than zero','PAYMENT_RECONCILIATION_AMOUNT_INVALID');if(typeof b.settlementReference!=='string'||!b.settlementReference.trim()||b.settlementReference.trim().length>160)return err(res,422,'Add the settlement reference','PAYMENT_RECONCILIATION_REFERENCE_REQUIRED');if(typeof b.currency!=='string'||! /^[A-Za-z]{3}$/.test(b.currency))return err(res,422,'Enter a valid three-letter settlement currency','PAYMENT_RECONCILIATION_CURRENCY_INVALID');currency=b.currency.toUpperCase();settlementReference=b.settlementReference.trim();}
  const {data:current,error:readError}=await serviceDb.from('payment_reconciliation_cases').select('id,status,transaction_amount,currency,provider_transaction_reference,settlement_amount,settlement_reference,details,updated_at').eq('organization_id',t.organizationId).eq('id',req.params.caseId).maybeSingle();
  if(readError)throw readError;if(!current)return err(res,404,'Payment check not found','PAYMENT_RECONCILIATION_NOT_FOUND');
  const priorStatus=String(current.status).toUpperCase(),allowed=TRANSITIONS.PAYMENT_RECONCILIATION[priorStatus]??[];
  if(!allowed.includes(decision))return err(res,409,'This payment check cannot move to the selected result','PAYMENT_RECONCILIATION_TRANSITION_INVALID');
  const transactionAmount=Number(current.transaction_amount),transactionCurrency=String(current.currency||'').toUpperCase();
  if(!Number.isFinite(transactionAmount)||transactionAmount<=0)return err(res,409,'The payment check has no valid transaction amount','PAYMENT_RECONCILIATION_TRANSACTION_INVALID');
  const accountedFor=settlementAmount===null?null:Math.round((settlementAmount+feeAmount)*100)/100;
  if(decision==='MATCHED'&&(currency!==transactionCurrency||accountedFor!==transactionAmount))return err(res,422,'A full match needs the same currency, and the settlement plus any fee must equal the payment','PAYMENT_RECONCILIATION_FULL_MATCH_MISMATCH');
  if(decision==='PARTIALLY_MATCHED'&&(currency!==transactionCurrency||accountedFor===null||accountedFor>=transactionAmount))return err(res,422,'A partial match must be a positive amount below the transaction total in the same currency','PAYMENT_RECONCILIATION_PARTIAL_MATCH_INVALID');
  if(decision==='DISPUTED'&&currency===transactionCurrency&&accountedFor===transactionAmount)return err(res,422,'Use a full match when the amount and currency agree','PAYMENT_RECONCILIATION_DISPUTE_NOT_FOUND');
  const now=new Date().toISOString(),details=object(current.details)?current.details:{},history=Array.isArray(details.reconciliationReviews)?details.reconciliationReviews:[];
  if(history.length>=100)return err(res,409,'This payment check already has the maximum number of review records','PAYMENT_RECONCILIATION_HISTORY_LIMIT');
  if(object(details.statementEvidence)&&details.statementEvidence.status==='REVERSED')
   return err(res,409,'This statement shows a reversal. Review the balance correction instead.','PAYMENT_REVERSED');
  const review={id:crypto.randomUUID(),decision,transactionReference:current.provider_transaction_reference,transactionAmount,transactionCurrency,settlementReference,settlementAmount,...(feeAmount>0?{feeAmount}:{}),settlementCurrency:currency,note:b.note.trim(),evidenceReference:b.evidenceReference.trim(),recordedAt:now,recordedBy:t.actorId};
  const patch={status:decision,outcome:b.note.trim(),evidence:[{type:'SETTLEMENT_REVIEW',reference:b.evidenceReference.trim()}],settlement_reference:settlementReference,settlement_amount:settlementAmount,...(feeAmount>0||b.feeAmount===0?{provider_fee_amount:feeAmount}:{}),details:{...details,reconciliationReviews:[...history,review]},last_actor_id:t.actorId,resolved_at:null,updated_at:now};
  const {data,error}=await serviceDb.from('payment_reconciliation_cases').update(patch).eq('organization_id',t.organizationId).eq('id',req.params.caseId).eq('status',current.status).eq('updated_at',current.updated_at).select('*').maybeSingle();
  if(error)throw error;if(!data)return err(res,409,'The payment check changed. Reload it before saving your review.','PAYMENT_RECONCILIATION_CONCURRENT_UPDATE');
  return res.status(201).json({success:true,record:data,review});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not save the payment review','PAYMENT_RECONCILIATION_REVIEW_FAILED');}});
 // A payment check names the customer and the amount owed it pays towards.
 router.patch('/payment-reconciliation/records/:caseId/links',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'PAYMENT_RECONCILIATION','write',res))return;const b=req.body;
  if(!UUID.test(req.params.caseId)||!object(b)||Object.keys(b).some(key=>!['customerId','obligationId'].includes(key)))return err(res,422,'Choose a customer and, optionally, the amount they owe','PAYMENT_LINK_INVALID');
  const customerId=b.customerId??null,obligationId=b.obligationId??null;
  if(customerId!==null&&(typeof customerId!=='string'||!UUID.test(customerId))||obligationId!==null&&(typeof obligationId!=='string'||!UUID.test(obligationId)))return err(res,422,'Choose a valid customer and amount owed','PAYMENT_LINK_INVALID');
  if(obligationId!==null&&!t.operatingContext.capabilities.includes('COLLECTIONS'))return err(res,409,'Turn on Collections to link what a customer owes','COLLECTIONS_NOT_ENABLED');
  const {data,error}=await serviceDb.rpc('link_payment_check',{p_organization_id:t.organizationId,p_case_id:req.params.caseId,p_actor_id:t.actorId,p_customer_id:customerId,p_obligation_id:obligationId});
  if(error){const m=String(error.message??'');if(m.includes('NOT_FOUND'))return err(res,404,'Payment check, customer or amount owed not found','PAYMENT_LINK_NOT_FOUND');if(m.includes('ALREADY_APPLIED'))return err(res,409,'This payment is already applied to what the customer owes, so its links are fixed','PAYMENT_ALREADY_APPLIED');if(m.includes('CUSTOMER_MISMATCH'))return err(res,422,'That amount owed belongs to a different customer','PAYMENT_LINK_OBLIGATION_CUSTOMER_MISMATCH');if(m.includes('CURRENCY_MISMATCH'))return err(res,422,'The payment and the amount owed are in different currencies','PAYMENT_LINK_CURRENCY_MISMATCH');throw error;}
  return res.json({record:data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not link the payment','PAYMENT_LINK_FAILED');}});
 // Apply a settled payment to the linked amount owed (once per transaction reference).
 router.post('/payment-reconciliation/records/:caseId/apply',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'PAYMENT_RECONCILIATION','write',res))return;
  if(!t.operatingContext.capabilities.includes('COLLECTIONS'))return err(res,409,'Turn on Collections to apply payments to what customers owe','COLLECTIONS_NOT_ENABLED');
  if(!UUID.test(req.params.caseId)||object(req.body)&&Object.keys(req.body).length)return err(res,422,'Choose a payment check','PAYMENT_APPLY_INVALID');
  const {data,error}=await serviceDb.rpc('apply_payment_check_to_obligation',{p_organization_id:t.organizationId,p_case_id:req.params.caseId,p_actor_id:t.actorId});
  if(error){const m=String(error.message??'');if(m.includes('PAYMENT_CHECK_NOT_FOUND'))return err(res,404,'Payment check not found','PAYMENT_CHECK_NOT_FOUND');if(m.includes('OBLIGATION_REQUIRED'))return err(res,409,'Link the amount the customer owes first','PAYMENT_APPLY_OBLIGATION_REQUIRED');if(m.includes('TEST_MONEY'))return err(res,409,'This is a test payment. It can’t be taken off what a customer owes','PAYMENT_APPLY_TEST_MONEY');if(m.includes('NOT_SETTLED'))return err(res,409,'Review the settlement first: only a matched or partly matched payment can be applied','PAYMENT_APPLY_NOT_SETTLED');if(m.includes('OVER_ALLOCATION'))return err(res,409,'This payment is more than the customer still owes','COLLECTION_OVER_ALLOCATION');if(m.includes('NOT_ALLOCATABLE'))return err(res,409,'That amount owed is paid, disputed, written off or cancelled','COLLECTION_OBLIGATION_NOT_ALLOCATABLE');if(m.includes('REFERENCE_CONFLICT'))return err(res,409,'This transaction reference was already applied elsewhere','COLLECTION_PAYMENT_REFERENCE_CONFLICT');throw error;}
  return res.status(data?.idempotent?200:201).json({allocation:data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not apply the payment','PAYMENT_APPLY_FAILED');}});
 // Finance applies a posted reversal explicitly; importing it alone cannot change a balance.
 router.post('/payment-reconciliation/records/:caseId/reverse-allocation',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'PAYMENT_RECONCILIATION','write',res))return;
  if(!t.operatingContext.capabilities.includes('COLLECTIONS'))return err(res,409,'Turn on Collections first','COLLECTIONS_NOT_ENABLED');
  if(!UUID.test(req.params.caseId)||!object(req.body)||Object.keys(req.body).some(key=>key!=='note')||typeof req.body.note!=='string'||req.body.note.trim().length<1||req.body.note.trim().length>1000)
   return err(res,422,'Explain the balance correction','PAYMENT_REVERSAL_INVALID');
  const {data,error}=await serviceDb.rpc('correct_reversed_payment_allocation',{p_org:t.organizationId,p_case:req.params.caseId,p_actor:t.actorId,p_note:req.body.note.trim()});
  if(error){const m=String(error.message??'');
   if(m.includes('PAYMENT_REVERSAL_NOT_FOUND'))return err(res,404,'Payment check not found','PAYMENT_REVERSAL_NOT_FOUND');
   if(m.includes('PAYMENT_REVERSAL_NOT_POSTED')||m.includes('PAYMENT_REVERSAL_OBLIGATION_REVIEW'))return err(res,409,'There is no eligible posted allocation to correct. Review the obligation and statement.','PAYMENT_REVERSAL_REVIEW');
   throw error;
  }
  return res.json({correction:data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not correct the reversed balance','PAYMENT_REVERSAL_FAILED');}});
 // A support-case payment can start waiting for a token without implying payment verification or sending anything.
 router.post('/customer-support/records/:caseId/payments/:paymentId/token-pending',async(req,res)=>{try{
  const t=await ctx(req);
  if(!gate(t,'CUSTOMER_SUPPORT','read',res)||!gate(t,'CUSTOMER_SUPPORT','write',res)||!gate(t,'PAYMENT_RECONCILIATION','write',res))return;
  const b=req.body;
  if(!UUID.test(req.params.caseId)||!UUID.test(req.params.paymentId)||!object(b)||Object.keys(b).some(key=>!['requestId','expectedStatus'].includes(key))
    ||typeof b.requestId!=='string'||!UUID.test(b.requestId)||b.expectedStatus!=='NOT_TRACKED')
   return err(res,422,'Choose the current untracked token status','PAYMENT_DELIVERY_INVALID');
  const {data,error}=await serviceDb.rpc('mark_support_payment_token_pending',{p_org:t.organizationId,p_support:req.params.caseId,
   p_payment:req.params.paymentId,p_actor:t.actorId,p_expected:b.expectedStatus,p_request:b.requestId});
  if(error){const message=String(error.message??'');
   if(message.includes('NOT_FOUND'))return err(res,404,'Payment not found on this support case','PAYMENT_CHECK_NOT_FOUND');
   if(message.includes('PAYMENT_DELIVERY_STALE'))return err(res,409,'Token status changed. Reload the case before updating it.','PAYMENT_DELIVERY_STALE');
   throw error;
  }
  return res.json(data);
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not save token status','PAYMENT_DELIVERY_FAILED');}});
 // Track whether the customer's token or credit arrived; a failure opens one support case.
 router.post('/payment-reconciliation/records/:caseId/delivery',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'PAYMENT_RECONCILIATION','write',res))return;const b=req.body;
  if(!UUID.test(req.params.caseId)||!object(b)||Object.keys(b).some(key=>!['status','reference','note'].includes(key))||!['PENDING','DELIVERED','FAILED'].includes(String(b.status)))return err(res,422,'Say whether the token or credit is pending, delivered or failed','PAYMENT_DELIVERY_INVALID');
  const reference=typeof b.reference==='string'?b.reference.trim():'',note=typeof b.note==='string'?b.note.trim():'';
  if(b.status==='DELIVERED'&&(!reference||reference.length>200))return err(res,422,'Enter the token or credit reference the customer received','PAYMENT_DELIVERY_REFERENCE_REQUIRED');
  if(b.status==='FAILED'&&(!note||note.length>2000))return err(res,422,'Say what went wrong so the support case starts with the facts','PAYMENT_DELIVERY_NOTE_REQUIRED');
  if(b.status==='FAILED'&&!gate(t,'CUSTOMER_SUPPORT','write',res))return;
  const {data,error}=await serviceDb.rpc('record_payment_service_delivery',{p_organization_id:t.organizationId,p_case_id:req.params.caseId,p_actor_id:t.actorId,p_status:b.status,p_reference:reference||null,p_note:note||null});
  if(error){const m=String(error.message??'');if(m.includes('NOT_FOUND'))return err(res,404,'Payment check not found','PAYMENT_CHECK_NOT_FOUND');if(m.includes('PAYMENT_DELIVERY_ALREADY_RECORDED'))return err(res,409,'A delivered token or credit cannot be overwritten here','PAYMENT_DELIVERY_ALREADY_RECORDED');if(m.includes('CUSTOMER_REQUIRED'))return err(res,409,'Link the customer first, so the support case knows who paid','PAYMENT_DELIVERY_CUSTOMER_REQUIRED');if(m.includes('SUPPORT_NOT_ENABLED'))return err(res,409,'Turn on Customer support to open a case for a failed token','CUSTOMER_SUPPORT_NOT_ENABLED');throw error;}
  return res.json(data);
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not record the token or credit delivery','PAYMENT_DELIVERY_FAILED');}});
 router.get('/warranty/coverages',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'WARRANTY','read',res))return;
  if(!t.permissions.includes('asset.read'))return err(res,403,'Equipment access is required to view warranty coverage','MISSING_PERMISSION');
  const coverageId=req.query.coverageId;
  if(coverageId!==undefined&&(typeof coverageId!=='string'||!UUID.test(coverageId)))return err(res,400,'Choose a valid coverage record','WARRANTY_COVERAGE_ID_INVALID');
  let query=serviceDb.from('asset_warranty_coverages').select('*,asset:assets(id,site_id,customer_id,asset_type,manufacturer,model,serial_number,status)').eq('organization_id',t.organizationId);
  if(typeof coverageId==='string')query=query.eq('id',coverageId);
  const {data,error}=await query.order('ends_on',{ascending:true});
  if(error)throw error;return res.json({coverages:data??[]});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not load equipment coverages','WARRANTY_COVERAGE_LIST_FAILED');}});
 router.post('/warranty/coverages',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'WARRANTY','write',res))return;const b=req.body;
  if(!t.permissions.includes('asset.read'))return err(res,403,'Equipment access is required to manage warranty coverage','MISSING_PERMISSION');
  if(!object(b)||Object.keys(b).some(key=>!['assetId','policyReference','coverageType','startsOn','endsOn','evidenceReference'].includes(key)))return err(res,400,'Provide supported equipment coverage details','WARRANTY_COVERAGE_INPUT_INVALID');
  const validDate=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
  if(typeof b.assetId!=='string'||!UUID.test(b.assetId))return err(res,422,'Choose registered equipment for this coverage','WARRANTY_COVERAGE_ASSET_REQUIRED');
  if(typeof b.policyReference!=='string'||!b.policyReference.trim()||b.policyReference.trim().length>160)return err(res,422,'Enter a policy or warranty reference of up to 160 characters','WARRANTY_COVERAGE_POLICY_INVALID');
  if(typeof b.coverageType!=='string'||!b.coverageType.trim()||b.coverageType.trim().length>100)return err(res,422,'Enter a coverage type of up to 100 characters','WARRANTY_COVERAGE_TYPE_INVALID');
  if(!validDate(b.startsOn)||!validDate(b.endsOn))return err(res,422,'Enter valid coverage start and end dates','WARRANTY_COVERAGE_DATES_INVALID');
  if(b.endsOn<b.startsOn)return err(res,422,'Coverage end date must be on or after its start date','WARRANTY_COVERAGE_DATE_RANGE_INVALID');
  if(typeof b.evidenceReference!=='string'||!b.evidenceReference.trim()||b.evidenceReference.trim().length>300)return err(res,422,'Add a document or evidence reference','WARRANTY_COVERAGE_EVIDENCE_REQUIRED');
  if(!await validateTenantResource(t,'assets',b.assetId,'assetId',res))return;
  const now=new Date().toISOString();const {data,error}=await serviceDb.from('asset_warranty_coverages').insert({organization_id:t.organizationId,asset_id:b.assetId,policy_reference:b.policyReference.trim(),coverage_type:b.coverageType.trim(),starts_on:b.startsOn,ends_on:b.endsOn,evidence_reference:b.evidenceReference.trim(),status:'ACTIVE',created_by_actor_id:t.actorId,last_actor_id:t.actorId,created_at:now,updated_at:now}).select('*').single();
  if(error){if(error.code==='23505')return err(res,409,'That policy reference is already recorded for this equipment','WARRANTY_COVERAGE_DUPLICATE');throw error;}return res.status(201).json({coverage:data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not save equipment coverage','WARRANTY_COVERAGE_CREATE_FAILED');}});
 router.post('/warranty/records/:claimId/decision',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'WARRANTY','write',res))return;
  if(!UUID.test(req.params.claimId))return err(res,400,'Invalid warranty claim ID','WARRANTY_CLAIM_ID_INVALID');
  const b=req.body,allowed=['decision','policyReference','coverageStartsOn','coverageEndsOn','coverageId','note','evidenceReference'];
  if(!object(b)||Object.keys(b).some(key=>!allowed.includes(key))||!['APPROVED','REJECTED'].includes(String(b.decision)))return err(res,422,'Choose an approval decision and provide coverage details','WARRANTY_DECISION_INVALID');
  if(b.coverageId!==undefined&&(typeof b.coverageId!=='string'||!UUID.test(b.coverageId)))return err(res,422,'Choose a saved equipment coverage','WARRANTY_COVERAGE_INVALID');
  if(b.coverageId&&!t.permissions.includes('asset.read'))return err(res,403,'Equipment access is required to review saved coverage','MISSING_PERMISSION');
  if(typeof b.note!=='string'||!b.note.trim()||b.note.trim().length>2000)return err(res,422,'Add the decision reason','WARRANTY_DECISION_EVIDENCE_REQUIRED');
  const {data:current,error:readError}=await serviceDb.from('warranty_claims').select('id,status,created_at,asset_id,details,updated_at').eq('organization_id',t.organizationId).eq('id',req.params.claimId).maybeSingle();
  if(readError)throw readError;if(!current)return err(res,404,'Warranty claim not found','WARRANTY_CLAIM_NOT_FOUND');
  if(current.status!=='UNDER_REVIEW')return err(res,409,'Move the claim into review before recording a coverage decision','WARRANTY_CLAIM_NOT_IN_REVIEW');
  let policyReference=b.policyReference,coverageStartsOn=b.coverageStartsOn,coverageEndsOn=b.coverageEndsOn,evidenceReference=b.evidenceReference,coverageId:string|null=null;
  if(b.coverageId){const {data:coverage,error}=await serviceDb.from('asset_warranty_coverages').select('id,asset_id,policy_reference,starts_on,ends_on,status,evidence_reference').eq('organization_id',t.organizationId).eq('id',b.coverageId).maybeSingle();if(error)throw error;if(!coverage||coverage.status!=='ACTIVE')return err(res,422,'Choose an active saved coverage record','WARRANTY_COVERAGE_NOT_FOUND');if(!current.asset_id||coverage.asset_id!==current.asset_id)return err(res,422,'The selected coverage must match the equipment on the claim','WARRANTY_COVERAGE_ASSET_MISMATCH');policyReference=coverage.policy_reference;coverageStartsOn=coverage.starts_on;coverageEndsOn=coverage.ends_on;evidenceReference=evidenceReference||coverage.evidence_reference;coverageId=coverage.id;}
  else if(current.asset_id)return err(res,422,'Choose the saved coverage registered for this equipment','WARRANTY_COVERAGE_REQUIRED');
  if(typeof policyReference!=='string'||!policyReference.trim()||policyReference.trim().length>160)return err(res,422,'Add the warranty policy or coverage reference','WARRANTY_POLICY_REFERENCE_REQUIRED');
  const validDate=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
  if(!validDate(coverageStartsOn)||!validDate(coverageEndsOn))return err(res,422,'Choose saved coverage or enter valid coverage dates','WARRANTY_COVERAGE_DATES_INVALID');
  const startDate=coverageStartsOn as string,endDate=coverageEndsOn as string;
  if(endDate<startDate)return err(res,422,'Warranty end date cannot be before its start date','WARRANTY_COVERAGE_RANGE_INVALID');
  if(typeof evidenceReference!=='string'||!evidenceReference.trim()||evidenceReference.trim().length>300)return err(res,422,'Add the decision evidence reference','WARRANTY_DECISION_EVIDENCE_REQUIRED');
  const claimedOn=String(current.created_at).slice(0,10),activeAtClaim=claimedOn>=startDate&&claimedOn<=endDate;
  if(b.decision==='APPROVED'&&!activeAtClaim)return err(res,422,'The claim date falls outside the recorded coverage period. Review the claim before approving it.','WARRANTY_COVERAGE_INACTIVE');
  const now=new Date().toISOString(),details=object(current.details)?current.details:{};
  const review={decision:b.decision,coverageId,policyReference:policyReference.trim(),coverageStartsOn:startDate,coverageEndsOn:endDate,activeAtClaim,note:b.note.trim(),evidenceReference:evidenceReference.trim(),recordedAt:now,recordedBy:t.actorId};
  const {data,error}=await serviceDb.from('warranty_claims').update({status:b.decision,outcome:b.note.trim(),evidence:[{type:'WARRANTY_COVERAGE',reference:evidenceReference.trim()}],details:{...details,coverageReview:review},last_actor_id:t.actorId,resolved_at:b.decision==='REJECTED'?now:null,updated_at:now}).eq('organization_id',t.organizationId).eq('id',req.params.claimId).eq('status','UNDER_REVIEW').eq('updated_at',current.updated_at).select('*').maybeSingle();
  if(error)throw error;if(!data)return err(res,409,'The claim changed. Reload it before saving your coverage decision.','WARRANTY_CLAIM_CONCURRENT_UPDATE');
  return res.status(201).json({success:true,record:data,review});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return openVisitBlock(e,res)??err(res,500,'Could not save the warranty decision','WARRANTY_DECISION_FAILED');}});
 // Recording staff evidence does not verify, allocate, or deliver a payment.
 for(const [paymentSource,paymentPath] of [
  ['SUPPORT','/customer-support/records/:caseId/payments'],
  ['CUSTOMER','/customers/:caseId/payments'],
  ['INVOICE','/invoices/:caseId/payments'],
 ] as const){
  // Which payments belong to this customer, case or invoice (the same rule as the payment list).
  const paymentSourceScope=async(t:Awaited<ReturnType<typeof ctx>>,sourceId:string)=>{
   const table=paymentSource==='SUPPORT'?'customer_support_cases':paymentSource==='CUSTOMER'?'customers':'invoices';
   const {data,error}=await serviceDb.from(table).select(paymentSource==='CUSTOMER'?'id':paymentSource==='SUPPORT'?'customer_id':'customer_id,collection_obligation_id').eq('organization_id',t.organizationId).eq('id',sourceId).maybeSingle();
   if(error)throw error;if(!data)return null;
   const row=data as unknown as {id?:string;customer_id?:string;collection_obligation_id?:string};
   const customerId=paymentSource==='CUSTOMER'?String(row.id):String(row.customer_id);
   const matchField=paymentSource==='SUPPORT'?'support_case_id':paymentSource==='CUSTOMER'?'customer_id':'collection_obligation_id';
   const matchId=paymentSource==='INVOICE'?String(row.collection_obligation_id):sourceId;
   return {customerId,matchField,matchId};
  };
  const paymentPermission=(t:Awaited<ReturnType<typeof ctx>>,mode:'read'|'write',res:Response)=>{
   if(paymentSource==='SUPPORT')return gate(t,'CUSTOMER_SUPPORT','read',res)&&(mode==='read'||gate(t,'CUSTOMER_SUPPORT','write',res));
   if(paymentSource==='CUSTOMER')return gate(t,'CUSTOMER_MANAGEMENT',mode,res);
   if(!t.operatingContext.capabilities.includes('SALES')){err(res,409,'Turn on Quotes and invoices','CAPABILITY_NOT_ENABLED');return false;}
   if(!t.permissions.includes('sales.read')||mode==='write'&&!t.permissions.includes('sales.write')){err(res,403,'Sales access is required','MISSING_PERMISSION');return false;}
   return true;
  };
 router.post(paymentPath,async(req,res)=>{try{
  const t=await ctx(req);if(!paymentPermission(t,'write',res))return;
  if(!t.operatingContext.capabilities.includes('PAYMENT_RECONCILIATION'))return err(res,409,'Turn on Payment Reconciliation first','CAPABILITY_NOT_ENABLED');
  const b=req.body;
  if(!UUID.test(req.params.caseId)||!object(b)||Object.keys(b).some(key=>!['requestId','obligationId','amount','currency','paidAt','method','providerKey','merchantReference','paymentReference'].includes(key))
   ||typeof b.requestId!=='string'||!UUID.test(b.requestId)||!validPaymentAmount(b.amount)
   ||typeof b.currency!=='string'||!/^[A-Z]{3}$/.test(b.currency)
   ||typeof b.paidAt!=='string'||!Number.isFinite(Date.parse(b.paidAt))
   ||typeof b.method!=='string'||!['CASH','MOBILE_MONEY','BANK_TRANSFER','CARD','OTHER'].includes(b.method)
   ||b.obligationId!=null&&(typeof b.obligationId!=='string'||!UUID.test(b.obligationId))
   ||[b.providerKey,b.merchantReference,b.paymentReference].some(value=>value!=null&&(typeof value!=='string'||value.length>160)))
   return err(res,422,'Check the amount, date, payment method and reference','STAFF_PAYMENT_INVALID');
  if(paymentSource==='INVOICE'&&b.obligationId!=null)return err(res,422,'The invoice already determines the amount owed','STAFF_PAYMENT_INVALID');
  if(b.obligationId!=null&&!t.permissions.includes('payments.manage'))return err(res,403,'Ask Finance to link the amount owed','MISSING_PERMISSION');
  if(b.obligationId!=null&&!t.operatingContext.capabilities.includes('COLLECTIONS'))
   return err(res,409,'Turn on Collections to link what a customer owes','COLLECTIONS_NOT_ENABLED');
  const {data,error}=await serviceDb.rpc(paymentSource==='SUPPORT'?'record_staff_payment_for_support':'record_staff_payment_evidence',{
   p_org:t.organizationId,...(paymentSource==='SUPPORT'?{p_case:req.params.caseId}:{p_source:paymentSource,p_source_id:req.params.caseId}),p_actor:t.actorId,p_request:b.requestId,
   p_obligation:b.obligationId??null,p_amount:b.amount,p_currency:b.currency,p_paid_at:b.paidAt,p_method:b.method,
   p_provider:b.providerKey??null,p_merchant:b.merchantReference??null,p_reference:b.paymentReference??null,
  });
  if(error){const m=String(error.message??'');
   if(m.includes('STAFF_PAYMENT_SUPPORT_NOT_FOUND')||m.includes('STAFF_PAYMENT_SOURCE_NOT_FOUND'))return err(res,404,'The customer, case or issued invoice was not found','STAFF_PAYMENT_SOURCE_NOT_FOUND');
   if(m.includes('STAFF_PAYMENT_OBLIGATION_MISMATCH'))return err(res,422,'Choose an amount owed by this customer in the same currency','STAFF_PAYMENT_OBLIGATION_MISMATCH');
   if(m.includes('STAFF_PAYMENT_REFERENCE_CONFLICT'))return err(res,409,'This payment reference is already in use. Check the existing payment before recording another.','STAFF_PAYMENT_REFERENCE_CONFLICT');
   if(m.includes('STAFF_PAYMENT_INVALID'))return err(res,422,'Check the payment details','STAFF_PAYMENT_INVALID');
   throw error;
  }
  return res.json({record:data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not record payment evidence','STAFF_PAYMENT_FAILED');}});
 router.get(paymentPath,async(req,res)=>{try{
  const t=await ctx(req);if(!paymentPermission(t,'read',res))return;
  if(!t.operatingContext.capabilities.includes('PAYMENT_RECONCILIATION'))return res.json({enabled:false});
  if(!UUID.test(req.params.caseId))return err(res,422,'Choose a support case','STAFF_PAYMENT_INVALID');
  const sourceTable=paymentSource==='SUPPORT'?'customer_support_cases':paymentSource==='CUSTOMER'?'customers':'invoices';
  const {data:sourceRow,error:sourceError}=await serviceDb.from(sourceTable).select(paymentSource==='SUPPORT'?'customer_id':paymentSource==='CUSTOMER'?'id':'customer_id,collection_obligation_id,status,currency').eq('organization_id',t.organizationId).eq('id',req.params.caseId).maybeSingle();
  if(sourceError)throw sourceError;if(!sourceRow)return err(res,404,'The customer, case or invoice was not found','STAFF_PAYMENT_SOURCE_NOT_FOUND');
  const source=sourceRow as unknown as {id:string;customer_id:string;collection_obligation_id:string;status:string;currency:string};
  const customerId=paymentSource==='CUSTOMER'?source.id:source.customer_id;
  const matchField=paymentSource==='SUPPORT'?'support_case_id':paymentSource==='CUSTOMER'?'customer_id':'collection_obligation_id';
  const matchId=paymentSource==='INVOICE'?source.collection_obligation_id:req.params.caseId;
  const {data,error}=await serviceDb.from('payment_reconciliation_cases').select('id,transaction_amount,currency,status,details,service_delivery_status,collection_allocation_id,collection_obligation_id').eq('organization_id',t.organizationId).eq('customer_id',customerId).eq(matchField,matchId).order('created_at',{ascending:false}).limit(50);
  if(error)throw error;
  // Receipts: a WhatsApp receipt's status comes from the sent message itself; a share from a staff phone stays unconfirmed.
  const receiptRows=(data??[]).flatMap((row:any)=>paymentReceipts(row.details));
  const messageIds=[...new Set(receiptRows.map(entry=>entry.messageId).filter((id):id is string=>typeof id==='string'))];
  const canMessage=t.permissions.includes('communication.read')&&t.permissions.includes('communication.send');
  const sentMessages=new Map<string,{status:string;at:string}>();
  if(messageIds.length&&t.permissions.includes('communication.read')){
   const sent=await serviceDb.from('communication_messages').select('id,delivery_status,occurred_at').eq('organization_id',t.organizationId).in('id',messageIds);
   if(sent.error)throw sent.error;
   for(const message of sent.data??[])sentMessages.set(message.id,{status:message.delivery_status,at:message.occurred_at});
  }
  const receiptContact=canMessage?await whatsappReceiptContact(t,customerId):null;
  const {data:org,error:orgError}=await serviceDb.from('organizations').select('name').eq('id',t.organizationId).maybeSingle();
  if(orgError)throw orgError;
  const obligations=new Map<string,{id:string;title:string;status:string;currency:string;paid:number;remaining:number}>();
  if(t.permissions.includes('payments.manage')&&t.operatingContext.capabilities.includes('COLLECTIONS')){
   const owed=await serviceDb.from('collection_obligations').select('id,description,status,amount_due,amount_allocated,currency').eq('organization_id',t.organizationId).eq('customer_id',customerId).order('created_at',{ascending:false}).limit(100);
   if(owed.error)throw owed.error;
   for(const row of owed.data??[]){const paid=Number(row.amount_allocated);obligations.set(row.id,{id:row.id,title:row.description,status:row.status,currency:row.currency,paid,remaining:(Math.round(Number(row.amount_due)*100)-Math.round(paid*100))/100});}
  }
  return res.json({enabled:true,receiptContact,currency:paymentSource==='INVOICE'?source.currency:null,obligations:paymentSource==='INVOICE'?[]:[...obligations.values()].filter(row=>['OPEN','PARTIALLY_PAID'].includes(row.status)),businessName:org?.name??null,
    canMarkTokenPending:paymentSource==='SUPPORT'&&t.permissions.includes('work.execute')&&
      t.permissions.includes(D.PAYMENT_RECONCILIATION.write),
    canRecord:paymentSource==='SUPPORT'?t.permissions.includes('work.execute'):paymentSource==='INVOICE'?source.status==='ISSUED'&&t.permissions.includes('sales.write'):t.permissions.includes('customer.write'),records:(data??[]).map(row=>{
   const details=object(row.details)?row.details:{};
   const staff=object(details.staffRecording)?details.staffRecording:{};
   const statement=object(details.statementEvidence)?details.statementEvidence:{};
   const confirmed=object(details.providerConfirmation)?details.providerConfirmation:null;
   return {id:row.id,amount:row.transaction_amount,currency:row.currency,reference:staff.paymentReference??confirmed?.providerReference??null,confirmedByProvider:Boolean(confirmed),testMoney:confirmed?.testMoney===true,
    recordedByStaff:object(details.staffRecording),paidAt:confirmed?.confirmedAt??staff.paidAt??null,paymentStatus:statement.status??null,
    balance:obligations.get(row.collection_obligation_id)??null,corrected:Boolean(details.balanceCorrection),reconciliationStatus:row.status,tokenStatus:row.service_delivery_status,applied:Boolean(row.collection_allocation_id),
    receipts:paymentReceipts(details).map(entry=>({channel:entry.channel,at:entry.recordedAt,status:entry.channel==='WHATSAPP_BUSINESS'?(sentMessages.get(String(entry.messageId))?.status??'UNKNOWN'):null}))};
  })});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not load payment evidence','STAFF_PAYMENT_READ_FAILED');}});
 // Link a receipt to a staff-recorded payment. A WhatsApp receipt is sent first through the same
 // send path as a case reply (POST /communications/whatsapp/send: business number, 24-hour window,
 // idempotency) and is linked here only if it went to this customer and names this payment. A share
 // from a staff phone is kept as unconfirmed: it never counts as delivered.
 router.post(paymentPath+'/:paymentId/receipts',async(req,res)=>{try{
  const t=await ctx(req);if(!paymentPermission(t,'read',res))return;
  if(!t.operatingContext.capabilities.includes('PAYMENT_RECONCILIATION'))return err(res,409,'Turn on Payment Reconciliation first','CAPABILITY_NOT_ENABLED');
  const b=req.body;
  const viaWhatsApp=object(b)&&Object.keys(b).length===1&&typeof b.messageId==='string'&&UUID.test(b.messageId);
  const viaShare=object(b)&&Object.keys(b).length===2&&b.channel==='STAFF_SHARE'&&typeof b.requestId==='string'&&UUID.test(b.requestId);
  if(!UUID.test(req.params.caseId)||!UUID.test(req.params.paymentId)||!viaWhatsApp&&!viaShare)
   return err(res,422,'Choose the WhatsApp message you sent, or say the receipt was shared another way','PAYMENT_RECEIPT_INVALID');
  if(viaWhatsApp&&(!t.permissions.includes('communication.read')||!t.permissions.includes('communication.send')))
   return err(res,403,'Sending a receipt on WhatsApp needs message access','MISSING_PERMISSION');
  if(!viaWhatsApp&&!t.permissions.includes('work.execute')&&!t.permissions.includes('payments.manage'))return err(res,403,'Your role can’t record receipts','MISSING_PERMISSION');
  const scope=await paymentSourceScope(t,req.params.caseId);
  if(!scope)return err(res,404,'The customer, case or invoice was not found','STAFF_PAYMENT_SOURCE_NOT_FOUND');
  const {data:payment,error:paymentError}=await serviceDb.from('payment_reconciliation_cases').select('id,customer_id,transaction_amount,currency,details,updated_at')
   .eq('organization_id',t.organizationId).eq('id',req.params.paymentId).eq('customer_id',scope.customerId).eq(scope.matchField,scope.matchId).maybeSingle();
  if(paymentError)throw paymentError;
  const details=object(payment?.details)?payment.details:{};
  const staff=object(details.staffRecording)?details.staffRecording:null;
  const confirmation=object(details.providerConfirmation)?details.providerConfirmation:null;
  if(!payment||!staff&&!confirmation)return err(res,404,'Payment not found here','PAYMENT_RECEIPT_PAYMENT_NOT_FOUND');
  if(confirmation?.testMoney===true)return err(res,409,'This is a test payment, so there is no receipt to give','PAYMENT_RECEIPT_TEST_MONEY');
  if(object(details.statementEvidence)&&details.statementEvidence.status==='REVERSED')return err(res,409,'This payment was reported reversed, so no receipt is sent','PAYMENT_RECEIPT_REVERSED');
  const receipts=paymentReceipts(details);
  let entry:PaymentReceipt;
  if(viaWhatsApp){
   const existing=receipts.find(item=>item.messageId===b.messageId);if(existing)return res.json({receipt:existing,duplicate:true});
   const {data:message,error:messageError}=await serviceDb.from('communication_messages').select('id,contact_id,channel,direction,text_body,delivery_status')
    .eq('organization_id',t.organizationId).eq('id',b.messageId).maybeSingle();
   if(messageError)throw messageError;
   if(!message||message.channel!=='WHATSAPP'||message.direction!=='OUTBOUND')return err(res,409,'That message wasn’t sent on WhatsApp from this business','PAYMENT_RECEIPT_MESSAGE_MISMATCH');
   if(message.delivery_status==='FAILED')return err(res,409,'That message wasn’t sent, so it isn’t a receipt','PAYMENT_RECEIPT_NOT_SENT');
   const {data:contact,error:contactError}=await serviceDb.from('communication_contacts').select('id,customer_id,verification_status')
    .eq('organization_id',t.organizationId).eq('id',message.contact_id).maybeSingle();
   if(contactError)throw contactError;
   if(!contact||contact.verification_status!=='VERIFIED'||contact.customer_id!==payment.customer_id)return err(res,409,'That message went to someone other than this payment’s customer','PAYMENT_RECEIPT_MESSAGE_MISMATCH');
   const text=String(message.text_body??'');
   const reference=typeof staff?.paymentReference==='string'?staff.paymentReference:typeof confirmation?.providerReference==='string'?confirmation.providerReference:'';
   if(!text.includes(payment.currency+' '+Number(payment.transaction_amount).toFixed(2))||reference&&!text.includes(reference))
    return err(res,409,'That message doesn’t name this payment’s amount and reference','PAYMENT_RECEIPT_MESSAGE_MISMATCH');
   entry={id:crypto.randomUUID(),channel:'WHATSAPP_BUSINESS',messageId:message.id,recordedBy:t.actorId,recordedAt:new Date().toISOString()};
  }else{
   const existing=receipts.find(item=>item.requestId===b.requestId);if(existing)return res.json({receipt:existing,duplicate:true});
   entry={id:crypto.randomUUID(),channel:'STAFF_SHARE',requestId:String(b.requestId),confirmed:false,recordedBy:t.actorId,recordedAt:new Date().toISOString()};
  }
  if(receipts.length>=50)return err(res,409,'This payment has reached its receipt history limit','PAYMENT_RECEIPT_LIMIT');
  const {data:saved,error:saveError}=await serviceDb.from('payment_reconciliation_cases').update({details:{...details,receipts:[...receipts,entry]},last_actor_id:t.actorId,updated_at:entry.recordedAt})
   .eq('organization_id',t.organizationId).eq('id',payment.id).eq('updated_at',payment.updated_at).select('id').maybeSingle();
  if(saveError)throw saveError;
  if(!saved)return err(res,409,'The payment changed. Reload it; any WhatsApp message was still sent.','PAYMENT_RECEIPT_CHANGED');
  return res.status(201).json({receipt:entry,duplicate:false});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'The receipt couldn’t be linked to the payment','PAYMENT_RECEIPT_FAILED');}});
 }
 router.get('/payment-attention',async(req,res)=>{try{
  const t=await ctx(req);
  const enabled=t.operatingContext.capabilities.includes('PAYMENT_RECONCILIATION');
  const finance=enabled&&t.permissions.includes('payments.manage');
  const support=enabled&&t.permissions.includes('customer.read')&&t.permissions.includes('work.execute')&&t.operatingContext.capabilities.includes('CUSTOMER_SUPPORT');
  const rows:Array<{id:string;area:'PAYMENT_RECONCILIATION'|'CUSTOMER_SUPPORT';label:string}>=[];
  if(finance){
   const checks=await serviceDb.from('payment_reconciliation_cases').select('id,status,details,transaction_amount,currency')
    .eq('organization_id',t.organizationId).in('status',['OPEN','UNMATCHED','DISPUTED','PARTIALLY_MATCHED']).order('updated_at',{ascending:false}).limit(10);
   if(checks.error)throw checks.error;
   for(const row of checks.data??[]){
    const details=object(row.details)?row.details:{};
    if(object(details.balanceCorrection))continue;
    rows.push({id:row.id,area:'PAYMENT_RECONCILIATION',label:(row.status==='DISPUTED'?'Review disputed payment':'Check payment')+(Number(row.transaction_amount)>0&&row.currency?' of '+row.currency+' '+Number(row.transaction_amount).toLocaleString('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2}):'')});
   }
  }
  if(support){
   const tokens=await serviceDb.from('payment_reconciliation_cases').select('support_case_id,customer_id')
    .eq('organization_id',t.organizationId).in('service_delivery_status',['PENDING','FAILED']).order('updated_at',{ascending:false}).limit(20);
   if(tokens.error)throw tokens.error;
   const eligible=(tokens.data??[]).filter(item=>typeof item.support_case_id==='string');
   const ids=[...new Set(eligible.map(item=>item.support_case_id))];
   if(ids.length){
    const open=await serviceDb.from('customer_support_cases').select('id,customer_id')
     .eq('organization_id',t.organizationId).in('id',ids).in('status',['OPEN','ASSIGNED','IN_PROGRESS','WAITING_CUSTOMER']).limit(5);
    if(open.error)throw open.error;
    for(const row of open.data??[])if(eligible.some(token=>token.support_case_id===row.id&&token.customer_id===row.customer_id))
      rows.push({id:row.id,area:'CUSTOMER_SUPPORT',label:'Follow up on an undelivered token or credit'});
   }
  }
  return res.json({organizationId:t.organizationId,rows});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not load payment work','PAYMENT_ATTENTION_FAILED');}});
 // The same rule as the reference_key column: capitals and spaces do not make a different payment.
 const referenceKey=(reference:string)=>reference.replace(/\s/g,'').toUpperCase();
 const STATEMENT_MATCH_COLUMNS='id,status,details,transaction_amount,currency,updated_at,merchant_account_reference';
 type StatementRow={providerTransactionReference:string;transactionAmount:number;currency:string;settlementReference?:string;settlementAmount?:number;feeAmount?:number;transactionStatus?:string};
 const providerConfirmedPayment=async(organizationId:string,reference:string)=>{
  const read=(column:string,value:string)=>serviceDb.from('payment_reconciliation_cases').select(STATEMENT_MATCH_COLUMNS).eq('organization_id',organizationId).eq(column,value).not('details->providerConfirmation','is',null).limit(2);
  // A statement may show the network's reference or the provider's own number for the request.
  const [byNetwork,byRequest]=await Promise.all([read('reference_key',referenceKey(reference)),read('details->providerConfirmation->>requestReference',reference)]);
  if(byNetwork.error||byRequest.error)throw byNetwork.error??byRequest.error;
  const found=[...new Map([...(byNetwork.data??[]),...(byRequest.data??[])].map((row:any)=>[row.id,row])).values()] as any[];
  return found.length===1?found[0]:null;
 };
 const settleConfirmedPayment=async(t:Awaited<ReturnType<typeof ctx>>,match:any,input:StatementRow,file:{batchId:string;fileName:string;rowNumber:number}):Promise<{status:'verified'|'reversed'|'duplicate'|'review';message:string}>=>{
  const details=object(match.details)?match.details:{},prior=object(details.statementEvidence)?details.statementEvidence:{};
  if(Number(match.transaction_amount)!==input.transactionAmount||match.currency!==input.currency)return {status:'review',message:'The amount recorded for this reference is different. Nothing was changed.'};
  const reported=String(input.transactionStatus??'CONFIRMED');
  // The same line again changes nothing. A line that gives a different settlement or fee is not the same line.
  if(prior.status===reported&&reported==='CONFIRMED'&&typeof prior.settlementAmount==='number'&&(input.settlementAmount!==undefined||input.feeAmount!==undefined)){
   const said=input.settlementAmount??Math.round((input.transactionAmount-(input.feeAmount??0))*100)/100;
   if(said!==prior.settlementAmount||(input.feeAmount!==undefined&&input.feeAmount!==prior.feeAmount))return {status:'review',message:'This file says '+input.currency+' '+said.toFixed(2)+' reached your account, but '+prior.settlementAmount.toFixed(2)+' is already recorded from another statement. Nothing was changed. Check both.'};
  }
  if(prior.status===reported)return {status:'duplicate',message:'This statement status is already recorded for the payment.'};
  if(!['CONFIRMED','REVERSED'].includes(reported)||prior.status==='REVERSED')return {status:'review',message:'This doesn’t agree with what is already recorded. Nothing was changed.'};
  const recordedAt=new Date().toISOString(),reversal=reported==='REVERSED';
  if(!reversal&&!['OPEN','UNMATCHED','PARTIALLY_MATCHED'].includes(match.status))return {status:'review',message:'This payment was already reviewed. Nothing was changed.'};
  // Without its own settlement column, a statement line is the money that reached the account.
  const fee=input.feeAmount??0,net=input.settlementAmount??Math.round((input.transactionAmount-fee)*100)/100;
  const accounted=Math.round((net+fee)*100),paid=Math.round(input.transactionAmount*100);
  const status=reversal?'DISPUTED':accounted===paid?'MATCHED':accounted<paid?'PARTIALLY_MATCHED':'DISPUTED';
  const evidence={status:reported,recordedAt,recordedBy:t.actorId,...file,...(reversal?{}:{settlementAmount:net,feeAmount:fee})};
  const {data:saved,error}=await serviceDb.from('payment_reconciliation_cases').update({status,
   ...(reversal?{}:{settlement_reference:input.settlementReference?.trim()||input.providerTransactionReference.trim(),settlement_amount:net,...(fee>0?{provider_fee_amount:fee}:{})}),
   outcome:reversal?'Statement reports a reversal. Review any balance allocation.':status==='MATCHED'?'Settlement matched on an imported statement':'The settlement on the statement doesn’t add up to this payment',
   details:{...details,statementEvidence:evidence,statementEvidenceHistory:[...(Array.isArray(details.statementEvidenceHistory)?details.statementEvidenceHistory:[]),evidence],csvImport:{...file,importedAt:recordedAt}},
   updated_at:recordedAt,last_actor_id:t.actorId,resolved_at:null}).eq('organization_id',t.organizationId).eq('id',match.id).eq('updated_at',match.updated_at).select('id').maybeSingle();
  if(error)throw error;
  if(!saved)return {status:'review',message:'This payment changed while the statement was being read. Import it again.'};
  return reversal?{status:'reversed',message:'Reversal recorded. Review the customer’s balance.'}
   :status==='MATCHED'?{status:'verified',message:'Matched to a payment you already have.'}:{status:'review',message:'The settlement was saved, but it doesn’t add up to the payment. Check the fee.'};
 };
 router.get('/payment-reconciliation/imports',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'PAYMENT_RECONCILIATION','read',res))return;
  const {data,error}=await serviceDb.from('payment_reconciliation_cases').select('id,details,created_at').eq('organization_id',t.organizationId).order('created_at',{ascending:false}).limit(500);
  if(error)throw error;
  const batches=new Map<string,{batchId:string;fileName:string;importedAt:string;recordCount:number}>();
  for(const row of data??[]){
   const details=object(row.details)?row.details:{};
   const previous=Array.isArray(details.statementEvidenceHistory)?details.statementEvidenceHistory:[];
   const entries=[details.csvImport,...previous],seenBatches=new Set<string>();
   for(const metadata of entries){
    if(!object(metadata)||typeof metadata.batchId!=='string'||seenBatches.has(metadata.batchId))continue;
    seenBatches.add(metadata.batchId);
    const existing=batches.get(metadata.batchId);
    if(existing)existing.recordCount++;
    else batches.set(metadata.batchId,{batchId:metadata.batchId,fileName:typeof metadata.fileName==='string'?metadata.fileName:'Statement file',
     importedAt:typeof metadata.importedAt==='string'?metadata.importedAt:typeof metadata.recordedAt==='string'?metadata.recordedAt:row.created_at,recordCount:1});
   }
  }
  return res.json({imports:[...batches.values()].sort((a,b)=>b.importedAt.localeCompare(a.importedAt)).slice(0,50)});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not load statement imports','PAYMENT_RECONCILIATION_IMPORT_HISTORY_FAILED');}});
 router.post('/payment-reconciliation/import',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'PAYMENT_RECONCILIATION','write',res))return;
  const body=req.body;
  if(!object(body)||typeof body.batchId!=='string'||!UUID.test(body.batchId)||typeof body.fileName!=='string'||!body.fileName.trim()||body.fileName.length>120||!Array.isArray(body.rows)||body.rows.length<1||body.rows.length>500)return err(res,422,'Choose a statement with 1 to 500 rows and a valid file name','PAYMENT_RECONCILIATION_IMPORT_INVALID');
  const seen=new Set<string>(),results:Array<{row:number;status:'imported'|'duplicate'|'failed'|'verified'|'reversed'|'review';message?:string}>=[];let imported=0,skipped=0,failed=0,verified=0,reversed=0,review=0;
  for(let index=0;index<body.rows.length;index++){
   const input=body.rows[index],rowNumber=index+2;
   if(!object(input)||Object.keys(input).some(field=>!['providerKey','providerTransactionReference','transactionAmount','currency','settlementReference','settlementAmount','feeAmount','title','merchantReference','transactionStatus'].includes(field))||typeof input.providerTransactionReference!=='string'||!input.providerTransactionReference.trim()||input.providerTransactionReference.length>160||!validPaymentAmount(input.transactionAmount)||typeof input.currency!=='string'||!/^[A-Z]{3}$/.test(input.currency)){
    results.push({row:rowNumber,status:'failed',message:'Check the transaction reference, amount and currency.'});failed++;continue;
   }
   if(input.providerKey!==undefined&&(typeof input.providerKey!=='string'||input.providerKey.length>100)||input.settlementReference!==undefined&&(typeof input.settlementReference!=='string'||input.settlementReference.length>160)||input.title!==undefined&&(typeof input.title!=='string'||input.title.length>250)||input.settlementAmount!==undefined&&(!validPaymentAmount(input.settlementAmount,true))||input.feeAmount!==undefined&&(!validPaymentAmount(input.feeAmount,true)||Number(input.feeAmount)>input.transactionAmount)||typeof input.settlementAmount==='number'&&input.settlementAmount>0&&(typeof input.settlementReference!=='string'||!input.settlementReference.trim())){
    results.push({row:rowNumber,status:'failed',message:'Check the provider and settlement details.'});failed++;continue;
   }
   // A payment the provider already confirmed gets its settlement from this row. It never becomes a second payment.
   const confirmed=await providerConfirmedPayment(t.organizationId,input.providerTransactionReference.trim());
   if(confirmed){
    const outcome=await settleConfirmedPayment(t,confirmed,input as StatementRow,{batchId:body.batchId,fileName:body.fileName.trim(),rowNumber});
    results.push({row:rowNumber,...outcome});
    if(outcome.status==='verified')verified++;else if(outcome.status==='reversed')reversed++;else if(outcome.status==='duplicate')skipped++;else review++;
    continue;
   }
   // A plain statement line that says a payment was reversed, with no merchant account beside it.
   if(input.merchantReference===undefined&&input.transactionStatus==='REVERSED'){
    const {data:known,error:knownError}=await serviceDb.from('payment_reconciliation_cases').select(STATEMENT_MATCH_COLUMNS)
     .eq('organization_id',t.organizationId).eq('reference_key',referenceKey(input.providerTransactionReference)).limit(2);
    if(knownError)throw knownError;
    const outcome=known?.length===1&&!known[0].merchant_account_reference?await settleConfirmedPayment(t,known[0],input as StatementRow,{batchId:body.batchId,fileName:body.fileName.trim(),rowNumber})
     :{status:'review' as const,message:'The statement reverses a payment that isn’t recorded here once. Check it with your provider.'};
    results.push({row:rowNumber,...outcome});
    if(outcome.status==='reversed')reversed++;else if(outcome.status==='duplicate')skipped++;else review++;
    continue;
   }
   if(input.merchantReference!==undefined||input.transactionStatus!==undefined){
    const account=typeof input.merchantReference==='string'?input.merchantReference.trim():'';
    const provider=typeof input.providerKey==='string'?input.providerKey.trim().toLowerCase():'';
    if(!account||account.length>160||!provider||!['CONFIRMED','REVERSED','PENDING','FAILED'].includes(String(input.transactionStatus))){
     results.push({row:rowNumber,status:'failed',message:'Choose the provider, merchant account and a supported transaction status.'});failed++;continue;
    }
    const reference=input.providerTransactionReference.trim(),status=String(input.transactionStatus);
    const {data:matches,error:readError}=await serviceDb.from('payment_reconciliation_cases')
     .select('id,status,details,transaction_amount,currency,updated_at,collection_allocation_id')
     .eq('organization_id',t.organizationId).eq('provider_key',provider).eq('merchant_account_reference',account)
     .eq('reference_key',referenceKey(reference)).limit(2);
    if(readError)throw readError;
    const match=matches?.length===1?matches[0]:null;
    const details=object(match?.details)?match.details:{};
    const prior=object(details.statementEvidence)?details.statementEvidence:{};
    if(!match||!object(details.staffRecording)||Number(match.transaction_amount)!==input.transactionAmount||match.currency!==input.currency){
     results.push({row:rowNumber,status:'review',message:'No exact staff payment found for this provider, merchant, reference, amount and currency.'});review++;continue;
    }
    if(prior.status===status){
     results.push({row:rowNumber,status:'duplicate',message:'This statement status is already recorded for the payment.'});skipped++;continue;
    }
    if(status==='PENDING'||status==='FAILED'||prior.status==='REVERSED'||status==='CONFIRMED'&&!['OPEN','UNMATCHED'].includes(match.status)||status==='REVERSED'&&prior.status!=='CONFIRMED'){
     results.push({row:rowNumber,status:'review',message:'Payment status needs a finance review. No balance or token status was changed.'});review++;continue;
    }
    const recordedAt=new Date().toISOString(),fileName=body.fileName.trim();
    const evidence={status,recordedAt,recordedBy:t.actorId,batchId:body.batchId,fileName,rowNumber};
    const patch={status:status==='CONFIRMED'?'MATCHED':'DISPUTED',settlement_reference:reference,
     settlement_amount:status==='CONFIRMED'?input.transactionAmount:null,
     outcome:status==='CONFIRMED'?'Verified against an imported merchant statement':'Statement reports a reversal. Review any balance allocation.',
     details:{...details,statementEvidence:evidence,statementEvidenceHistory:prior.status?[prior,evidence]:[evidence],
      csvImport:{batchId:body.batchId,fileName,rowNumber,importedAt:recordedAt}},
     updated_at:recordedAt,last_actor_id:t.actorId,resolved_at:null};
    const {data:saved,error:updateError}=await serviceDb.from('payment_reconciliation_cases').update(patch)
     .eq('organization_id',t.organizationId).eq('id',match.id).eq('status',match.status).eq('updated_at',match.updated_at).select('id').maybeSingle();
    if(updateError)throw updateError;
    if(!saved){results.push({row:rowNumber,status:'review',message:'Payment evidence changed. Reload and retry this row.'});review++;continue;}
    if(status==='CONFIRMED'){results.push({row:rowNumber,status:'verified',message:'Existing payment verified. Apply it once in Payment Reconciliation.'});verified++;}
    else{results.push({row:rowNumber,status:'reversed',message:'Reversal recorded. A prior balance allocation, if any, needs finance review.'});reversed++;}
    continue;
   }
   const providerKey=typeof input.providerKey==='string'&&input.providerKey.trim()?input.providerKey.trim():null;
   const reference=input.providerTransactionReference.trim(),identity=(providerKey??'')+'\u0000'+referenceKey(reference);
   if(seen.has(identity)){results.push({row:rowNumber,status:'duplicate',message:'This transaction appears more than once in the file.'});skipped++;continue;}seen.add(identity);
   let existingQuery=serviceDb.from('payment_reconciliation_cases').select(STATEMENT_MATCH_COLUMNS)
    .eq('organization_id',t.organizationId).eq('reference_key',referenceKey(reference));
   if(providerKey!==null)existingQuery=existingQuery.in('provider_key',[...new Set([providerKey,providerKey.toLowerCase(),providerKey.toUpperCase()])]);
   const {data:existing,error:lookupError}=await existingQuery.limit(2);if(lookupError)throw lookupError;
   if((existing?.length??0)>1||existing?.[0]?.merchant_account_reference){
    results.push({row:rowNumber,status:'review',message:'This reference is already used. Include the provider and merchant account before matching it.'});review++;continue;
   }
   // Staff noted this payment first. The statement confirms that note; it is not another payment.
   if(existing?.length===1&&object(existing[0].details)&&object(existing[0].details.staffRecording)&&!existing[0].details.statementEvidence&&['OPEN','UNMATCHED'].includes(existing[0].status)){
    const outcome=await settleConfirmedPayment(t,existing[0],input as StatementRow,{batchId:body.batchId,fileName:body.fileName.trim(),rowNumber});
    results.push({row:rowNumber,...outcome});if(outcome.status==='verified')verified++;else review++;
    continue;
   }
   if(existing?.length){results.push({row:rowNumber,status:'duplicate',message:'A payment check already uses this provider reference.'});skipped++;continue;}
   const now=new Date().toISOString(),title=typeof input.title==='string'&&input.title.trim()?input.title.trim():('Payment check · '+reference).slice(0,250);
   // The primary key also protects simultaneous imports of the same transaction.
   const digest=crypto.createHash('sha256').update(JSON.stringify([t.organizationId,providerKey,reference])).digest('hex');
   const id=[digest.slice(0,8),digest.slice(8,12),'8'+digest.slice(13,16),'a'+digest.slice(17,20),digest.slice(20,32)].join('-');
   const record={id,organization_id:t.organizationId,provider_key:providerKey,provider_transaction_reference:reference,transaction_amount:input.transactionAmount,currency:input.currency,settlement_reference:typeof input.settlementReference==='string'&&input.settlementReference.trim()?input.settlementReference.trim():null,settlement_amount:typeof input.settlementAmount==='number'?input.settlementAmount:null,...(typeof input.feeAmount==='number'&&input.feeAmount>0?{provider_fee_amount:input.feeAmount}:{}),title,details:{csvImport:{batchId:body.batchId,fileName:body.fileName.trim(),rowNumber,importedAt:now}},status:'OPEN',created_by:t.actorId,last_actor_id:t.actorId};
   const {error:insertError}=await serviceDb.from('payment_reconciliation_cases').insert(record).select('id').single();
   if(insertError?.code==='23505'){results.push({row:rowNumber,status:'duplicate',message:'This transaction has already been imported.'});skipped++;continue;}
   if(insertError){results.push({row:rowNumber,status:'failed',message:'Enerlectra could not save this row. Try it again after checking the register.'});failed++;continue;}
   results.push({row:rowNumber,status:'imported'});imported++;
  }
  return res.status(200).json({batchId:body.batchId,imported,skipped,failed,verified,reversed,review,rows:results});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not import the settlement statement','PAYMENT_RECONCILIATION_IMPORT_FAILED');}});
 // The calendar follows the job. It runs after the job is saved: Google being slow or away never holds up or undoes a save.
 router.use('/:capability/records/:id',(req,res,next)=>{
  const k=keyOf(req.params.capability),organizationId=req.header('x-organization-id');
  if(req.method==='PATCH'&&k&&isPlanned(k)&&organizationId&&googleCalendarEnabled(organizationId))res.on('finish',()=>{
   if(res.statusCode<300)followJobOnCalendar(serviceDb,organizationId,k,String(req.params.id)).catch(()=>{/* The calendar shows this job as having a different time, with a button to update it. */});
  });
  next();
 });
 router.get('/:capability/records',async(req,res)=>{try{const t=await ctx(req),k=keyOf(req.params.capability);if(!k)return err(res,404,'Unknown capability','CAPABILITY_UNKNOWN');if(!gate(t,k,'read',res))return;const page=Number(req.query.page??1),pageSize=Number(req.query.pageSize??50),status=typeof req.query.status==='string'?req.query.status.trim():'';const search=typeof req.query.q==='string'?req.query.q.trim().slice(0,120):'';const recordId=typeof req.query.recordId==='string'?req.query.recordId:'';if(recordId&&!UUID.test(recordId))return err(res,400,'Invalid record link','CAPABILITY_RECORD_ID_INVALID');if(!Number.isInteger(page)||page<1||!Number.isInteger(pageSize)||pageSize<1||pageSize>100)return err(res,422,'Page must be positive and page size must be between 1 and 100','CAPABILITY_PAGE_INVALID');if(status&&!STATUSES[k].includes(status))return err(res,422,'Choose a valid status for this workspace','CAPABILITY_STATUS_FILTER_INVALID');let query:any=serviceDb.from(D[k].table).select('*',{count:'exact'}).eq('organization_id',t.organizationId).order('created_at',{ascending:false});if(recordId)query=query.eq('id',recordId);const visitScope=k==='FIELD_SERVICE'?fieldVisitAssigneeScope(t):null;if(visitScope)query=query.eq('assigned_to',visitScope);if(status)query=query.eq('status',status);if(search)query=query.ilike('title','%'+search.replace(/[\\%_]/g,'\\$&')+'%');const {data,error,count}=await query.range((page-1)*pageSize,page*pageSize-1);if(error)throw error;let records=data??[];if(k==='MONITORING'&&records.length){const links=await serviceDb.from('monitoring_alert_work_links').select('monitoring_alert_id,work_item_id').eq('organization_id',t.organizationId).in('monitoring_alert_id',records.map((record:any)=>record.id));if(links.error)throw links.error;const linked=new Map((links.data??[]).map((link:any)=>[link.monitoring_alert_id,link.work_item_id]));const repaired=await finishedRepairs(serviceDb,t.organizationId,records.filter((record:any)=>!['RESOLVED','IGNORED'].includes(record.status)).map((record:any)=>({id:record.id,caseId:record.details?.caseId,warrantyClaimId:record.details?.warrantyClaimId})));records=records.map((record:any)=>({...record,linked_work_item_id:linked.get(record.id)??null,finished_repair:t.permissions.includes('customer.read')?repaired.get(record.id)??null:null,next_step:monitoringAlertNextStep(record.status,record.owner_id,t.permissions,t.actorId,repaired.has(record.id),Boolean(record.details?.caseId)),monitoring_outcome_meaning:monitoringAlertOutcomeMeaning(record.status)}));}if(k==='FIELD_SERVICE'&&records.length&&t.permissions.includes('customer.read')){const visibleSources=['CUSTOMER_SUPPORT','WARRANTY'].filter(key=>t.operatingContext.capabilities.includes(key));if(visibleSources.length){const result=await serviceDb.from('service_case_field_visits').select('field_service_order_id,source_capability,source_record_id').eq('organization_id',t.organizationId).in('source_capability',visibleSources).in('field_service_order_id',records.map((record:any)=>record.id));if(result.error)throw result.error;const sources=new Map((result.data??[]).map((link:any)=>[link.field_service_order_id,{capabilityKey:link.source_capability,recordId:link.source_record_id}]));records=records.map((record:any)=>({...record,service_case_source:sources.get(record.id)??null}));}}if(k==='PAYMENT_RECONCILIATION'&&recordId&&records.length===1&&await hasCurrentPaymentReviewCue(serviceDb,t,records[0]).catch(()=>false)){
  records=[{...records[0],ellie_payment_review_cue:true}];
 }if(k==='PAYMENT_RECONCILIATION'&&records.length){
  // What the saved evidence shows about each payment, compared with this customer's other recent payments.
  const customers=[...new Set(records.map((record:any)=>record.customer_id).filter(Boolean))];
  const nearby=customers.length?await serviceDb.from('payment_reconciliation_cases').select('id,customer_id,currency,transaction_amount,created_at,details').eq('organization_id',t.organizationId).in('customer_id',customers).order('created_at',{ascending:false}).limit(300):{data:[],error:null};
  if(nearby.error)throw nearby.error;
  records=records.map((record:any)=>({...record,findings:paymentFindings(record,nearby.data??[])}));
 }return res.json({capability:k,actorId:t.actorId,records,page,pageSize,total:count??0});}catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not list capability records','CAPABILITY_LIST_FAILED');}});
 router.post('/:capability/records',async(req,res)=>{try{const t=await ctx(req),k=keyOf(req.params.capability);if(!k)return err(res,404,'Unknown capability','CAPABILITY_UNKNOWN');if(!gate(t,k,'write',res))return;if(k==='FIELD_SERVICE'&&fieldVisitAssigneeScope(t))return err(res,403,'An owner or dispatcher books and assigns site visits','FIELD_SERVICE_DISPATCH_ACCESS_REQUIRED');const body=req.body;if(!object(body)||typeof body.title!=='string'||!body.title.trim()||body.title.length>250)return err(res,400,'A valid title is required','CAPABILITY_RECORD_INVALID');if(object(body.details)&&Object.hasOwn(body.details,ACCEPTED_QUOTE_DETAILS_KEY))return err(res,422,'Link an accepted quote from the saved record','ACCEPTED_QUOTE_DETAILS_RESERVED');const spec=D[k];const unknown=Object.keys(body).filter(f=>!(spec.fields as readonly string[]).includes(f));if(unknown.length)return err(res,400,'Unsupported or server-managed fields supplied','CAPABILITY_FIELD_NOT_ALLOWED');const missing=(spec.required as readonly string[]).filter(f=>body[f]===undefined||body[f]===null||body[f]==='');if(missing.length)return err(res,422,'Required domain fields are missing','CAPABILITY_REQUIRED_FIELDS_MISSING');if(k==='PAYMENT_RECONCILIATION'){const amount=body.transactionAmount,settlement=body.settlementAmount;if(!validPaymentAmount(amount))return err(res,422,'Enter an amount above zero, with no more than two decimals','PAYMENT_RECONCILIATION_AMOUNT_INVALID');if(settlement!==undefined&&settlement!==null&&(!validPaymentAmount(settlement,true)))return err(res,422,'Enter a settled amount of zero or more, with no more than two decimals','PAYMENT_RECONCILIATION_SETTLEMENT_INVALID');if(typeof body.currency!=='string'||!/^[A-Z]{3}$/.test(body.currency))return err(res,422,'currency must be an uppercase ISO 4217 code','PAYMENT_RECONCILIATION_CURRENCY_INVALID');if(typeof settlement==='number'&&settlement>0&&(typeof body.settlementReference!=='string'||!body.settlementReference.trim()))return err(res,422,'A settlement reference is required when a settlement amount is supplied','PAYMENT_RECONCILIATION_REFERENCE_REQUIRED');}
 const references:[string,string][]=[['customerId','customers'],['siteId','sites'],['assetId','assets']];
 for(const [field,table] of references){if(!await validateTenantResource(t,table,body[field],field,res))return;}
 if(!await validateResourceLinks(t,body,res))return;
 if([body.ownerId,body.assignedTo].some(id=>typeof id==='string'&&id!==t.actorId)&&!t.permissions.includes('work.assign'))return err(res,403,'Assigning work to another team member requires assignment access','MISSING_PERMISSION');
 if(!await validateActiveMember(t,body.ownerId,'ownerId',res,k==='MONITORING'))return;
 if(k==='MAINTENANCE'&&!validMaintenanceRecurrence(body.recurrence))return err(res,422,'Choose one-time work or a whole repeat interval from 1 to 365 days','MAINTENANCE_RECURRENCE_INVALID');
 if(!await validateActiveMember(t,body.assignedTo,'assignedTo',res))return;if(k==='FIELD_SERVICE'){const start=body.scheduledStart,end=body.scheduledEnd;if(start!==undefined&&start!==null&&(typeof start!=='string'||!Number.isFinite(Date.parse(start))))return err(res,422,'Choose a valid start date and time','FIELD_SERVICE_SCHEDULE_INVALID');if(end!==undefined&&end!==null&&(typeof end!=='string'||!Number.isFinite(Date.parse(end))))return err(res,422,'Choose a valid end date and time','FIELD_SERVICE_SCHEDULE_INVALID');if(typeof start==='string'&&typeof end==='string'&&start&&end&&Date.parse(end)<=Date.parse(start))return err(res,422,'The job must end after it starts','FIELD_SERVICE_SCHEDULE_INVALID');}if(k==='CUSTOMER_SUPPORT'){if(typeof body.category!=='string'||!body.category.trim()||body.category.trim().length>100)return err(res,422,'A support category of 1–100 characters is required','CUSTOMER_SUPPORT_CATEGORY_INVALID');if(body.priority!==undefined&&!['LOW','NORMAL','HIGH','URGENT'].includes(String(body.priority).toUpperCase()))return err(res,422,'priority must be LOW, NORMAL, HIGH or URGENT','CUSTOMER_SUPPORT_PRIORITY_INVALID');if(body.priority!==undefined)body.priority=String(body.priority).toUpperCase();}if(k==='WARRANTY'&&(typeof body.defectDescription!=='string'||!body.defectDescription.trim()||body.defectDescription.trim().length>4000))return err(res,422,'A warranty defect description of 1–4000 characters is required','WARRANTY_DEFECT_DESCRIPTION_INVALID');if(k==='CONTRACT_MANAGEMENT'){const from=body.effectiveFrom,to=body.effectiveTo;const validDate=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;if(from!==undefined&&from!==null&&!validDate(from))return err(res,422,'Choose a valid start date','CONTRACT_EFFECTIVE_DATE_INVALID');if(to!==undefined&&to!==null&&!validDate(to))return err(res,422,'Choose a valid end date','CONTRACT_EFFECTIVE_DATE_INVALID');if(from&&to&&to<from)return err(res,422,'The end date can’t be before the start date','CONTRACT_DATE_RANGE_INVALID');}if(body.details!==undefined&&!object(body.details))return err(res,400,'details must be an object','CAPABILITY_RECORD_INVALID');if(k==='MAINTENANCE'&&typeof body.dueAt==='string')body.dueAt=maintenanceDueAtInput(body.dueAt);if(k==='MAINTENANCE'&&body.dueAt!==undefined&&body.dueAt!==null&&!maintenanceOccurrenceDate({scheduledFor:body.dueAt}))return err(res,422,'Choose a valid planned maintenance date and time','MAINTENANCE_DATE_REQUIRED');if(k==='MAINTENANCE'&&object(body.recurrence)&&Object.hasOwn(body.recurrence,'intervalDays')&&!maintenanceOccurrenceDate({scheduledFor:body.dueAt}))return err(res,422,'Set the planned maintenance date before saving a repeating plan','MAINTENANCE_RECURRENCE_DATE_REQUIRED');if(body.filters!==undefined&&!object(body.filters))return err(res,400,'filters must be an object','CAPABILITY_RECORD_INVALID');if(body.obligations!==undefined&&!Array.isArray(body.obligations))return err(res,400,'obligations must be an array','CAPABILITY_RECORD_INVALID');if(body.metrics!==undefined&&!Array.isArray(body.metrics))return err(res,400,'metrics must be an array','CAPABILITY_RECORD_INVALID');if(body.dimensions!==undefined&&!Array.isArray(body.dimensions))return err(res,400,'dimensions must be an array','CAPABILITY_RECORD_INVALID');if(body.safetyChecks!==undefined&&!Array.isArray(body.safetyChecks))return err(res,400,'safetyChecks must be an array','CAPABILITY_RECORD_INVALID');if(k==='REMOTE_SERVICE'&&body.safetyChecks!==undefined)return err(res,409,'Safety checks must be recorded through the verified check workflow','REMOTE_SERVICE_CHECKS_REQUIRE_VERIFICATION');if(k==='INSTALLATION'&&object(body.details)&&Object.hasOwn(body.details,'nativeQuoteHandoff'))return err(res,422,'Link the accepted native quote from Sales','QUOTE_INSTALL_DETAILS_RESERVED');if(k==='PAYMENT_RECONCILIATION'&&object(body.details)&&['staffRecording','statementEvidence','statementEvidenceHistory','balanceCorrection','csvImport'].some(key=>Object.hasOwn(body.details as Record<string,unknown>,key)))return err(res,422,'Record payment evidence through the payment or statement action','PAYMENT_EVIDENCE_RESERVED');if(k==='PORTFOLIO_REPORTING'){if(!Array.isArray(body.metrics)||body.metrics.length===0||body.metrics.some(metric=>typeof metric!=='string'||!PORTFOLIO_METRICS.some(spec=>spec.key===metric)))return err(res,422,'Choose at least one supported report measure','PORTFOLIO_REPORT_METRICS_INVALID');for(const key of body.metrics as string[]){const metric=PORTFOLIO_METRICS.find(spec=>spec.key===key);if(!metric||!t.permissions.includes(metric.permission)||('capability' in metric&&!t.operatingContext.capabilities.includes(metric.capability)))return err(res,403,'A selected report measure is not available with your current access','PORTFOLIO_REPORT_METRIC_ACCESS_REQUIRED');}if(!validPortfolioDimensions(body.dimensions??[],body.metrics as string[]))return err(res,422,'Choose a supported report breakdown for every selected measure','PORTFOLIO_REPORT_DIMENSION_INVALID');if(object(body.filters)){const filterKeys=Object.keys(body.filters),from=body.filters.createdFrom,to=body.filters.createdTo,validDate=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;if(filterKeys.some(key=>!['createdFrom','createdTo'].includes(key))||from!==undefined&&!validDate(from)||to!==undefined&&!validDate(to))return err(res,422,'Report date filters must be valid YYYY-MM-DD dates','PORTFOLIO_REPORT_FILTER_INVALID');if(typeof from==='string'&&typeof to==='string'&&from>to)return err(res,422,'Report start date must be on or before its end date','PORTFOLIO_REPORT_DATE_RANGE_INVALID');}}const row:Record<string,unknown>={};for(const [field,value] of Object.entries(body))row[snake(field)]=value;if(k==='MAINTENANCE'&&Object.hasOwn(body,'recurrence'))row.recurrence=body.recurrence??{};row.organization_id=t.organizationId;row.created_by=t.actorId;row.last_actor_id=t.actorId;const {data,error}=await serviceDb.from(spec.table).insert(row).select('*').single();if(error)throw error;return res.status(201).json({capability:k,record:data});}catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not create capability record','CAPABILITY_CREATE_FAILED');}});
 router.patch('/:capability/records/:id',async(req,res)=>{try{
  const t=await ctx(req),k=keyOf(req.params.capability);if(!k)return err(res,404,'Unknown capability','CAPABILITY_UNKNOWN');if(!gate(t,k,'write',res))return;
  const b=req.body;if(!object(b)||!Object.keys(b).length)return err(res,400,'Provide at least one record change','CAPABILITY_EDIT_INVALID');
  const allowed=new Set(['expectedUpdatedAt','title','ownerId','dueAt',...(k==='FIELD_SERVICE'?['assignedTo','scheduledStart','scheduledEnd']:[]),...(k==='MAINTENANCE'?['recurrence']:[]),...(k==='PORTFOLIO_REPORTING'?['metrics','dimensions','filters']:[])]);
  if(Object.keys(b).some(field=>!allowed.has(field)))return err(res,400,'One or more fields cannot be changed here','CAPABILITY_EDIT_FIELD_NOT_ALLOWED');
  if(k==='MAINTENANCE'&&Object.hasOwn(b,'recurrence')&&!validMaintenanceRecurrence(b.recurrence))return err(res,422,'Choose one-time work or a whole repeat interval from 1 to 365 days','MAINTENANCE_RECURRENCE_INVALID');
  if(Object.hasOwn(b,'title')&&(typeof b.title!=='string'||!b.title.trim()||b.title.trim().length>250))return err(res,422,'Title must contain 1 to 250 characters','CAPABILITY_EDIT_TITLE_INVALID');
  for(const field of ['dueAt','scheduledStart','scheduledEnd'] as const)if(Object.hasOwn(b,field)&&b[field]!==null&&(typeof b[field]!=='string'||!Number.isFinite(Date.parse(b[field] as string))))return err(res,422,field+' must be a valid date and time or empty','CAPABILITY_EDIT_DATE_INVALID');
  const {data:current,error:readError}=await serviceDb.from(D[k].table).select('*').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
  if(readError)throw readError;if(!current||k==='FIELD_SERVICE'&&!canSeeFieldVisit(t,current))return err(res,404,'Record not found','CAPABILITY_RECORD_NOT_FOUND');
  if (Object.hasOwn(b,'expectedUpdatedAt') && (typeof b.expectedUpdatedAt!=='string' || b.expectedUpdatedAt!==current.updated_at))
   return err(res,409,'This record changed since you opened it. Reload before saving.','CAPABILITY_CONCURRENT_UPDATE');
  if(TERMINAL[k].includes(String(current.status).toUpperCase()))return err(res,409,'Completed records cannot be changed','CAPABILITY_RECORD_TERMINAL');
  if(k==='PORTFOLIO_REPORTING'){
   const metrics=Object.hasOwn(b,'metrics')?b.metrics:current.metrics,dimensions=Object.hasOwn(b,'dimensions')?b.dimensions:current.dimensions,filters=Object.hasOwn(b,'filters')?b.filters:current.filters;
   if(!Array.isArray(metrics)||metrics.length===0||metrics.some(metric=>typeof metric!=='string'||!PORTFOLIO_METRICS.some(spec=>spec.key===metric)))return err(res,422,'Choose at least one supported report measure','PORTFOLIO_REPORT_METRICS_INVALID');
   for(const key of metrics as string[]){const metric=PORTFOLIO_METRICS.find(spec=>spec.key===key);if(!metric||!t.permissions.includes(metric.permission)||('capability'in metric&&!t.operatingContext.capabilities.includes(metric.capability)))return err(res,403,'A selected report measure is not available with your current access','PORTFOLIO_REPORT_METRIC_ACCESS_REQUIRED');}
   if(!validPortfolioDimensions(dimensions??[],metrics as string[]))return err(res,422,'Choose a supported report breakdown for every selected measure','PORTFOLIO_REPORT_DIMENSION_INVALID');
   if(!object(filters))return err(res,422,'Report date filters are invalid','PORTFOLIO_REPORT_FILTER_INVALID');
   const from=filters.createdFrom,to=filters.createdTo,validDate=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
   if(Object.keys(filters).some(key=>!['createdFrom','createdTo'].includes(key))||from!==undefined&&!validDate(from)||to!==undefined&&!validDate(to))return err(res,422,'Report date filters must be valid YYYY-MM-DD dates','PORTFOLIO_REPORT_FILTER_INVALID');
   if(typeof from==='string'&&typeof to==='string'&&from>to)return err(res,422,'Report start date must be on or before its end date','PORTFOLIO_REPORT_DATE_RANGE_INVALID');
  }
  if(k==='FIELD_SERVICE'&&['DISPATCHED','ACCEPTED','EN_ROUTE','ON_SITE','IN_PROGRESS'].includes(String(current.status).toUpperCase())&&['assignedTo','scheduledStart','scheduledEnd'].some(field=>Object.hasOwn(b,field)))return err(res,409,'A dispatched visit cannot be reassigned or rescheduled. Cancel it and create a new visit if the appointment must change.','FIELD_SERVICE_APPOINTMENT_LOCKED');
  if(k==='MONITORING'&&Object.hasOwn(b,'ownerId')&&b.ownerId!==current.owner_id&&!t.permissions.includes('work.assign')
     &&(current.owner_id!==null||b.ownerId!==t.actorId))
   return err(res,403,'Only someone with assignment access can change this alert owner','MONITORING_ASSIGNMENT_REQUIRED');
  const assignmentColumn=nativeResponsibilityAssignmentColumn(k);
  const assignmentField=assignmentColumn==='assigned_to'?'assignedTo':'ownerId';
  if(assignmentColumn&&Object.hasOwn(b,assignmentField)&&b[assignmentField]!==current[assignmentColumn]){
   if(!gate(t,k,'read',res))return;
   if(!t.permissions.includes('work.assign')&&(current[assignmentColumn]!=null||b[assignmentField]!==t.actorId))
    return err(res,403,'Only someone with assignment access can change this responsibility','NATIVE_RESPONSIBILITY_ASSIGNMENT_REQUIRED');
  }
  if(Object.hasOwn(b,'ownerId')||Object.hasOwn(b,'assignedTo')){
   for(const field of ['ownerId','assignedTo'] as const){if(!Object.hasOwn(b,field))continue;const value=b[field];if(value!==null&&typeof value!=='string')return err(res,422,field+' must be a team member or empty','CAPABILITY_ASSIGNEE_INVALID');if(typeof value==='string'&&value!==t.actorId&&!t.permissions.includes('work.assign'))return err(res,403,'Assigning work to another team member requires assignment access','MISSING_PERMISSION');if(!await validateActiveMember(t,value,field,res,k==='MONITORING'&&field==='ownerId'))return;}
  }
  let scheduledStart=Object.hasOwn(b,'scheduledStart')?b.scheduledStart:current.scheduled_start;
  let scheduledEnd=Object.hasOwn(b,'scheduledEnd')?b.scheduledEnd:current.scheduled_end;
  if(k==='FIELD_SERVICE'&&(scheduledStart&&scheduledEnd)&&Date.parse(String(scheduledEnd))<=Date.parse(String(scheduledStart)))return err(res,422,'The visit end must be later than its start','FIELD_SERVICE_SCHEDULE_INVALID');
  const patch:Record<string,unknown>={last_actor_id:t.actorId,updated_at:new Date().toISOString()};
  if(Object.hasOwn(b,'title'))patch.title=(b.title as string).trim();
  if(k==='PORTFOLIO_REPORTING'){
   if(Object.hasOwn(b,'metrics'))patch.metrics=b.metrics;
   if(Object.hasOwn(b,'dimensions'))patch.dimensions=b.dimensions;
   if(Object.hasOwn(b,'filters'))patch.filters=b.filters;
  }
  if(k==='MAINTENANCE'&&Object.hasOwn(b,'recurrence'))patch.recurrence=b.recurrence??{};
  if(Object.hasOwn(b,'ownerId'))patch.owner_id=b.ownerId;
  if(Object.hasOwn(b,'dueAt'))patch.due_at=b.dueAt===null?null:new Date(b.dueAt as string).toISOString();
  if(k==='FIELD_SERVICE'){
   if(Object.hasOwn(b,'assignedTo'))patch.assigned_to=b.assignedTo;
   if(Object.hasOwn(b,'scheduledStart'))patch.scheduled_start=b.scheduledStart===null?null:new Date(b.scheduledStart as string).toISOString();
   if(Object.hasOwn(b,'scheduledEnd'))patch.scheduled_end=b.scheduledEnd===null?null:new Date(b.scheduledEnd as string).toISOString();
  }
  const {data,error}=await serviceDb.from(D[k].table).update(patch).eq('organization_id',t.organizationId).eq('id',req.params.id).eq('status',current.status).eq('updated_at',current.updated_at).select('*').maybeSingle();
  if(error)throw error;if(!data)return err(res,409,'Record changed while you were editing it. Reload and try again.','CAPABILITY_CONCURRENT_UPDATE');
  return res.json({capability:k,record:data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not update capability record','CAPABILITY_EDIT_FAILED');}});
 router.get('/:capability/records/:id/events',async(req,res)=>{try{const t=await ctx(req),k=keyOf(req.params.capability);if(!k)return err(res,404,'Unknown capability','CAPABILITY_UNKNOWN');if(!gate(t,k,'read',res))return;if(k==='FIELD_SERVICE'&&fieldVisitAssigneeScope(t)){const visit=await serviceDb.from(D[k].table).select('assigned_to').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();if(visit.error)throw visit.error;if(!canSeeFieldVisit(t,visit.data))return err(res,404,'Record not found','CAPABILITY_RECORD_NOT_FOUND');}const {data,error}=await serviceDb.from('capability_operation_events').select('id,capability_key,record_id,event_type,actor_id,before_state,after_state,occurred_at').eq('organization_id',t.organizationId).eq('capability_key',k).eq('record_id',req.params.id).order('occurred_at',{ascending:true}).limit(500);if(error)throw error;const actorIds=[...new Set((data??[]).map((event:any)=>event.actor_id).filter(Boolean))];const actors=actorIds.length?await serviceDb.from('actors').select('id,display_name,email').in('id',actorIds):{data:[],error:null};if(actors.error)throw actors.error;const names=new Map((actors.data??[]).map((actor:any)=>[actor.id,(typeof actor.display_name==='string'&&actor.display_name.trim())||actor.email||null]));return res.json({capability:k,recordId:req.params.id,events:(data??[]).map((event:any)=>({...event,actor_name:names.get(event.actor_id)??null}))});}catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not read capability event history','CAPABILITY_EVENTS_FAILED');}});
 router.get('/:capability/records/:id',async(req,res)=>{try{const t=await ctx(req),k=keyOf(req.params.capability);if(!k)return err(res,404,'Unknown capability','CAPABILITY_UNKNOWN');if(!gate(t,k,'read',res))return;const {data,error}=await serviceDb.from(D[k].table).select('*').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();if(error)throw error;if(!data||k==='FIELD_SERVICE'&&!canSeeFieldVisit(t,data))return err(res,404,'Record not found','CAPABILITY_RECORD_NOT_FOUND');return res.json({capability:k,record:k==='MONITORING'?{...data,next_step:monitoringAlertNextStep(data.status,data.owner_id,t.permissions,t.actorId),monitoring_outcome_meaning:monitoringAlertOutcomeMeaning(data.status)}:data});}catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not read capability record','CAPABILITY_READ_FAILED');}});
 router.patch('/:capability/records/:id/outcome',async(req,res)=>{try{const t=await ctx(req),k=keyOf(req.params.capability);if(!k)return err(res,404,'Unknown capability','CAPABILITY_UNKNOWN');if(!gate(t,k,'write',res)||k==='FIELD_SERVICE'&&!gate(t,k,'read',res))return;const b=req.body;if(k==='FIELD_SERVICE'&&object(b)&&b.status==='COMPLETED')return err(res,409,'Complete this visit from its saved service report.','VISIT_REPORT_REQUIRED');if(!object(b)||Object.keys(b).some(f=>!['status','outcome','evidence'].includes(f))||typeof b.status!=='string'||!STATUSES[k].includes(b.status)||typeof b.outcome!=='string'||!Array.isArray(b.evidence)||proofRequiredFor(k,b.status)&&(!b.outcome.trim()||!b.evidence.length))return err(res,422,'A valid domain status, outcome statement and evidence are required','CAPABILITY_OUTCOME_EVIDENCE_REQUIRED');if(b.evidence.some(x=>!object(x)||typeof x.type!=='string'||typeof x.reference!=='string'||!x.reference.trim()))return err(res,422,'Each evidence item must identify its type and reference','CAPABILITY_EVIDENCE_INVALID');const current=await serviceDb.from(D[k].table).select('*').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();if(current.error)throw current.error;if(!current.data||k==='FIELD_SERVICE'&&!canSeeFieldVisit(t,current.data))return err(res,404,'Record not found','CAPABILITY_RECORD_NOT_FOUND');
   // A step along the way needs no proof: keep the record's earlier evidence and say what changed.
   if(!b.outcome.trim())b.outcome='Status changed to '+String(b.status).replaceAll('_',' ').toLowerCase();
   if(!b.evidence.length)b.evidence=Array.isArray(current.data.evidence)?current.data.evidence:[];if(k==='MONITORING'&&current.data.owner_id&&current.data.owner_id!==t.actorId&&!t.permissions.includes('work.assign'))return err(res,403,'Only the alert owner or an authorised manager can update this alert','MONITORING_OWNER_REQUIRED');if(k==='PAYMENT_RECONCILIATION'&&b.status!=='RESOLVED')return err(res,409,'Compare the settlement details to record a payment review','PAYMENT_REVIEW_REQUIRED');if(k==='COMMISSIONING'&&['PASSED','FAILED'].includes(b.status))return err(res,409,'Record and finalise the commissioning tests to set the result','COMMISSIONING_TEST_RESULT_REQUIRED');if(k==='COMMISSIONING'&&b.status==='ACCEPTED')return err(res,403,'Use the independent commissioning acceptance operation','COMMISSIONING_ACCEPTANCE_REQUIRED');if(k==='WARRANTY'&&['APPROVED','REJECTED'].includes(b.status))return err(res,409,'Record coverage details and evidence in the claim decision workflow','WARRANTY_COVERAGE_DECISION_REQUIRED');if(k==='INSTALLATION'&&b.status==='INSTALLED')return err(res,409,'Record the installation checklist and handover before closing the order','INSTALLATION_HANDOVER_REQUIRED');if(TERMINAL[k].includes(String(current.data.status).toUpperCase()))return err(res,409,'Terminal records cannot be changed','CAPABILITY_RECORD_TERMINAL');if(!(TRANSITIONS[k][String(current.data.status).toUpperCase()]??[]).includes(b.status))return err(res,409,'Transition is not valid for this capability lifecycle','CAPABILITY_TRANSITION_INVALID');if(k==='REMOTE_SERVICE'&&b.status==='ACTIVE'){
   if(remoteServiceSafetyRetriesEnabled()){
    const activated=await serviceDb.rpc('activate_remote_service_session_with_safety_checks',{p_organization_id:t.organizationId,p_session_id:req.params.id,p_expected_status:String(current.data.status),p_outcome:b.outcome,p_evidence:b.evidence,p_actor_id:t.actorId});
    if(activated.error){if(activated.error.code==='P0001')return err(res,422,'Record every required check as passed with evidence, using the latest attempt, before starting this session','REMOTE_SERVICE_SAFETY_CHECKS_REQUIRED');throw activated.error;}
    if(!activated.data)return err(res,409,'Remote service session changed concurrently; reload before retrying','CAPABILITY_CONCURRENT_UPDATE');
    return res.json({capability:k,record:activated.data});
   }
   const checks=await serviceDb.from('remote_service_safety_checks').select('check_key,passed,evidence').eq('organization_id',t.organizationId).eq('session_id',req.params.id).order('performed_at',{ascending:true});if(checks.error)throw checks.error;const recorded=new Map((checks.data??[]).map((check:any)=>[check.check_key,check]));const incomplete=REMOTE_SERVICE_REQUIRED_SAFETY_CHECKS.some(key=>{const check:any=recorded.get(key);return !check||check.passed!==true||!Array.isArray(check.evidence)||!check.evidence.length;});if(incomplete)return err(res,422,'Record every required check as passed with evidence before starting this session','REMOTE_SERVICE_SAFETY_CHECKS_REQUIRED');}const fieldProgress=k==='FIELD_SERVICE'&&['ACCEPTED','EN_ROUTE','ON_SITE','IN_PROGRESS','FAILED'].includes(b.status);if(fieldProgress&&current.data.assigned_to!==t.actorId)return err(res,403,'Only the assigned technician can record their visit progress',b.status==='ACCEPTED'?'FIELD_SERVICE_ACCEPTANCE_ACTOR_MISMATCH':'FIELD_SERVICE_ATTESTATION_ACTOR_MISMATCH');if(k==='FIELD_SERVICE'&&!fieldProgress&&!t.permissions.includes('work.assign')&&!t.permissions.includes('organization.manage'))return err(res,403,'Dispatch and cancellation require assignment access','FIELD_SERVICE_DISPATCH_ACCESS_REQUIRED');if(k==='FIELD_SERVICE'&&b.status==='DISPATCHED'){if(!current.data.assigned_to)return err(res,422,'Assign an active technician before dispatch','FIELD_SERVICE_DISPATCH_ASSIGNEE_REQUIRED');if(!current.data.scheduled_start||!current.data.scheduled_end)return err(res,422,'Set both appointment times before dispatch','FIELD_SERVICE_DISPATCH_SCHEDULE_REQUIRED');if(!Number.isFinite(Date.parse(current.data.scheduled_start))||!Number.isFinite(Date.parse(current.data.scheduled_end))||Date.parse(current.data.scheduled_end)<=Date.parse(current.data.scheduled_start))return err(res,422,'A valid positive appointment window is required before dispatch','FIELD_SERVICE_DISPATCH_SCHEDULE_INVALID');}if(k==='INSTALLATION'&&b.status==='SCHEDULED'){if(!current.data.owner_id)return err(res,422,'Assign an installation owner before scheduling','INSTALLATION_SCHEDULE_OWNER_REQUIRED');if(!current.data.due_at||!Number.isFinite(Date.parse(current.data.due_at)))return err(res,422,'Set a valid target installation date before scheduling','INSTALLATION_SCHEDULE_DATE_REQUIRED');if(Date.parse(current.data.due_at)<Date.now())return err(res,422,'Target installation date cannot be in the past','INSTALLATION_SCHEDULE_DATE_INVALID');}const now=new Date().toISOString();let transitionQuery=serviceDb.from(D[k].table).update({status:b.status,outcome:b.outcome,evidence:b.evidence,last_actor_id:t.actorId,resolved_at:TERMINAL[k].includes(b.status)?now:null,updated_at:now}).eq('organization_id',t.organizationId).eq('id',req.params.id).eq('status',current.data.status);if(k==='MONITORING')transitionQuery=transitionQuery.eq('updated_at',current.data.updated_at);if(k==='FIELD_SERVICE')transitionQuery=transitionQuery.eq('updated_at',current.data.updated_at);if(fieldProgress)transitionQuery=transitionQuery.eq('assigned_to',t.actorId);const {data,error}=await transitionQuery.select('*').maybeSingle();if(error)throw error;if(!data)return err(res,409,'Record changed concurrently; reload before retrying','CAPABILITY_CONCURRENT_UPDATE');return res.json({capability:k,record:k==='MONITORING'?{...data,monitoring_outcome_meaning:monitoringAlertOutcomeMeaning(data.status)}:data});}catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return openVisitBlock(e,res)??err(res,500,'Could not record capability outcome','CAPABILITY_OUTCOME_FAILED');}});

 router.get('/commissioning/sites/:siteId/handovers', async (req,res) => {
  try {
   const tenant=await ctx(req);
   if (!gate(tenant,'COMMISSIONING','read',res)) return;
   if (!tenant.operatingContext.capabilities.includes('INSTALLATION')) return res.json({orders:[],more:false});
   if (!gate(tenant,'INSTALLATION','read',res)) return;
   const page=Number(req.query.page ?? 1);
   if (!UUID.test(req.params.siteId) || !Number.isSafeInteger(page) || page<1 || page>100000)
    return err(res,422,'Choose a valid site and page','HANDOVER_QUERY_INVALID');
   const start=(page-1)*25;
   const result=await serviceDb.from('installation_orders').select('id,title,resolved_at')
    .eq('organization_id',tenant.organizationId).eq('site_id',req.params.siteId).eq('status','INSTALLED')
    .order('resolved_at',{ascending:false}).order('id').range(start,start+25);
   if (result.error) throw result.error;
   const orders=result.data ?? [];
   return res.json({orders:orders.slice(0,25),more:orders.length>25});
  } catch(error) {
   if(error instanceof TenantContextError)return err(res,error.code==='UNAUTHENTICATED'?401:403,error.message,error.code);
   return err(res,500,'Could not load installation handovers','HANDOVER_LOOKUP_FAILED');
  }
 });
 router.get('/commissioning/:id/equipment',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'COMMISSIONING','read',res))return;
  if(!t.permissions.includes('asset.read'))return err(res,403,'Equipment access is required','MISSING_PERMISSION');
  const page=Number(req.query.page??1);
  if(!UUID.test(req.params.id)||!Number.isSafeInteger(page)||page<1||page>100000)return err(res,422,'Choose a valid commissioning record and page','COMMISSIONED_ASSET_QUERY_INVALID');
  const run=await serviceDb.from('commissioning_runs').select('id').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
  if(run.error)throw run.error;if(!run.data)return err(res,404,'Commissioning run not found','RUN_NOT_FOUND');
  const result=await serviceDb.from('asset_commissioning_records').select('id,asset_id,acceptance_id,recorded_at,equipment:assets!asset_commissioning_records_asset_fk(asset_type,manufacturer,model,serial_number),corrections:asset_commissioning_corrections(id,revision,action,reason,recorded_at,actor:actors(display_name,email))')
   .eq('organization_id',t.organizationId).eq('commissioning_run_id',req.params.id).order('recorded_at',{ascending:false}).order('id').range((page-1)*25,page*25)
   .order('revision',{referencedTable:'corrections',ascending:false}).limit(1,{referencedTable:'corrections'});
  if(result.error)throw result.error;const records=result.data??[];
  return res.json({records:records.slice(0,25).map((record:any)=>{const correction=record.corrections?.[0]??null;const {corrections,...rest}=record;return {...rest,revision:correction?.revision??0,linkStatus:correction?.action==='WITHDRAW'?'WITHDRAWN':'ACTIVE',correction};}),more:records.length>25});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not load accepted equipment','COMMISSIONED_ASSET_READ_FAILED');}});
 router.post('/commissioning/:id/equipment',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'COMMISSIONING','write',res))return;
  if(!t.permissions.includes('asset.write'))return err(res,403,'Equipment editing access is required','MISSING_PERMISSION');
  const b=req.body;
  if(!UUID.test(req.params.id)||!object(b)||Object.keys(b).some(key=>!['assetId','warranty','maintenance'].includes(key))||typeof b.assetId!=='string'||!UUID.test(b.assetId))return err(res,422,'Choose registered equipment for this site','COMMISSIONED_ASSET_INPUT_INVALID');
  const warranty=b.warranty??null,maintenance=b.maintenance??null;
  if(warranty!==null&&(!object(warranty)||Object.keys(warranty).some(key=>!['policyReference','coverageType','months','evidenceReference'].includes(key))||typeof warranty.policyReference!=='string'||!warranty.policyReference.trim()||warranty.policyReference.trim().length>160||typeof warranty.coverageType!=='string'||!warranty.coverageType.trim()||warranty.coverageType.trim().length>100||!Number.isSafeInteger(warranty.months)||(warranty.months as number)<1||(warranty.months as number)>300||typeof warranty.evidenceReference!=='string'||!warranty.evidenceReference.trim()||warranty.evidenceReference.trim().length>300))return err(res,422,'Give the warranty reference, cover type, length in months (1 to 300) and where the warranty document is','COMMISSIONED_AFTERCARE_WARRANTY_INVALID');
  if(maintenance!==null&&(!object(maintenance)||Object.keys(maintenance).some(key=>!['maintenanceType','intervalDays'].includes(key))||typeof maintenance.maintenanceType!=='string'||!maintenance.maintenanceType.trim()||maintenance.maintenanceType.trim().length>100||!Number.isSafeInteger(maintenance.intervalDays)||(maintenance.intervalDays as number)<1||(maintenance.intervalDays as number)>365))return err(res,422,'Give the service type and how often it repeats (1 to 365 days)','COMMISSIONED_AFTERCARE_MAINTENANCE_INVALID');
  if(warranty!==null&&!gate(t,'WARRANTY','write',res))return;
  if(maintenance!==null&&!gate(t,'MAINTENANCE','write',res))return;
  const {data,error}=await serviceDb.rpc('record_commissioned_asset_with_aftercare',{p_organization_id:t.organizationId,p_run_id:req.params.id,p_asset_id:b.assetId,p_actor_id:t.actorId,p_warranty:warranty,p_maintenance:maintenance});
  if(error){const message=String(error.message??'');if(message.includes('AFTERCARE_WARRANTY_NOT_ENABLED'))return err(res,409,'Turn on Warranty to start cover from commissioning','WARRANTY_NOT_ENABLED');if(message.includes('AFTERCARE_MAINTENANCE_NOT_ENABLED'))return err(res,409,'Turn on Maintenance to plan servicing from commissioning','MAINTENANCE_NOT_ENABLED');if(message.includes('AFTERCARE_INVALID'))return err(res,422,'Check the warranty and service details','COMMISSIONED_AFTERCARE_INVALID');if(error.code==='23505')return err(res,409,'That warranty reference is already recorded for this equipment','WARRANTY_COVERAGE_DUPLICATE');if(message.includes('NOT_FOUND'))return err(res,404,'Equipment or commissioning record not found','COMMISSIONED_ASSET_NOT_FOUND');if(message.includes('PERMISSION_REQUIRED'))return err(res,403,'Equipment and work access are required','MISSING_PERMISSION');if(message.includes('ACCEPTANCE_REQUIRED'))return err(res,409,'Record independent commissioning acceptance first','COMMISSIONING_ACCEPTANCE_REQUIRED');if(message.includes('SITE_MISMATCH'))return err(res,409,'Choose equipment registered at this commissioning site','COMMISSIONED_ASSET_SITE_MISMATCH');if(message.includes('RETIRED'))return err(res,409,'Retired equipment cannot be added to this handover','COMMISSIONED_ASSET_RETIRED');if(message.includes('LINK_WITHDRAWN'))return err(res,409,'This equipment link was removed. Review its correction history before restoring it.','COMMISSIONED_ASSET_LINK_WITHDRAWN');throw error;}
  return res.status(data.duplicate?200:201).json(data);
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not save the equipment handover. Reload and try again.','COMMISSIONED_ASSET_SAVE_FAILED');}});
 router.get('/commissioning/:id/equipment/:recordId/corrections',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'COMMISSIONING','read',res))return;
  if(!t.permissions.includes('asset.read'))return err(res,403,'Equipment access is required','MISSING_PERMISSION');
  const page=Number(req.query.page??1);
  if(!UUID.test(req.params.id)||!UUID.test(req.params.recordId)||!Number.isSafeInteger(page)||page<1||page>100000)return err(res,422,'Choose a valid equipment record and page','ASSET_HANDOVER_QUERY_INVALID');
  const target=await serviceDb.from('asset_commissioning_records').select('id').eq('organization_id',t.organizationId).eq('commissioning_run_id',req.params.id).eq('id',req.params.recordId).maybeSingle();
  if(target.error)throw target.error;if(!target.data)return err(res,404,'Equipment handover record not found','ASSET_HANDOVER_RECORD_NOT_FOUND');
  const result=await serviceDb.from('asset_commissioning_corrections').select('id,revision,action,reason,recorded_at,actor:actors(display_name,email)')
   .eq('organization_id',t.organizationId).eq('record_id',req.params.recordId).order('revision',{ascending:false}).range((page-1)*20,page*20);
  if(result.error)throw result.error;const rows=result.data??[];
  return res.json({corrections:rows.slice(0,20),more:rows.length>20});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not load correction history','ASSET_HANDOVER_HISTORY_FAILED');}});
 router.post('/commissioning/:id/equipment/:recordId/corrections',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'COMMISSIONING','write',res))return;
  if(!t.permissions.includes('asset.write')||!t.permissions.includes('organization.manage'))return err(res,403,'An organisation manager with equipment access must record this correction','MISSING_PERMISSION');
  const b=req.body;
  if(!UUID.test(req.params.id)||!UUID.test(req.params.recordId)||!object(b)||Object.keys(b).some(key=>!['action','reason','expectedRevision','requestKey'].includes(key))||!['WITHDRAW','RESTORE'].includes(String(b.action))||typeof b.reason!=='string'||b.reason.trim().length<10||b.reason.trim().length>2000||typeof b.expectedRevision!=='number'||!Number.isSafeInteger(b.expectedRevision)||b.expectedRevision<0||b.expectedRevision>=2147483647||typeof b.requestKey!=='string'||!UUID.test(b.requestKey))return err(res,422,'Choose a correction and explain the reason in 10 to 2000 characters','ASSET_HANDOVER_CORRECTION_INVALID');
  const {data,error}=await serviceDb.rpc('correct_commissioned_asset',{p_organization_id:t.organizationId,p_run_id:req.params.id,p_record_id:req.params.recordId,p_actor_id:t.actorId,p_action:b.action,p_reason:b.reason.trim(),p_expected_revision:b.expectedRevision,p_request_key:b.requestKey});
  if(error){const message=String(error.message??'');
   if(message.includes('NOT_FOUND'))return err(res,404,'Equipment handover record not found','ASSET_HANDOVER_RECORD_NOT_FOUND');
   if(message.includes('PERMISSION_REQUIRED'))return err(res,403,'Manager and equipment access are required','MISSING_PERMISSION');
   if(message.includes('RECORD_CHANGED'))return err(res,409,'This record changed. Reload it and review the latest correction before retrying.','ASSET_HANDOVER_RECORD_CHANGED');
   if(message.includes('REQUEST_KEY_REUSED'))return err(res,409,'This request belongs to a different correction. Reload the record before trying again.','ASSET_HANDOVER_REQUEST_KEY_REUSED');
   if(message.includes('STATE_INVALID'))return err(res,409,'This correction no longer applies to the current record. Reload it to review the latest status.','ASSET_HANDOVER_CORRECTION_STATE_INVALID');
   if(message.includes('SITE_MISMATCH'))return err(res,409,'Equipment must be at the commissioning site before its acceptance link can be restored','COMMISSIONED_ASSET_SITE_MISMATCH');
   if(message.includes('RETIRED'))return err(res,409,'Retired equipment cannot have its acceptance link restored','COMMISSIONED_ASSET_RETIRED');
   if(message.includes('ACCEPTANCE_REQUIRED')||message.includes('NOT_ENABLED'))return err(res,409,'Commissioning must be enabled and independently accepted before restoring this link','COMMISSIONING_ACCEPTANCE_REQUIRED');
   throw error;
  }
  return res.status(data.duplicate?200:201).json(data);
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,500,'Could not save this correction. Your explanation can be used to retry.','ASSET_HANDOVER_CORRECTION_FAILED');}});
 router.get('/commissioning/:id/tests', async (req, res) => {
  try {
   const tenant = await ctx(req);
   if (!gate(tenant, 'COMMISSIONING', 'read', res)) return;
   if (!UUID.test(req.params.id)) return err(res, 400, 'Invalid commissioning run', 'INVALID_RUN');
   const page = Number(req.query.page ?? 1);
   if (!Number.isSafeInteger(page) || page < 1 || page > 100000) return err(res, 400, 'Invalid page', 'INVALID_PAGE');
   const run = await serviceDb.from('commissioning_runs').select('id,status')
    .eq('organization_id', tenant.organizationId).eq('id', req.params.id).maybeSingle();
   if (run.error) throw run.error;
   if (!run.data) return err(res, 404, 'Commissioning run not found', 'RUN_NOT_FOUND');
   const result = await serviceDb.from('commissioning_test_results')
    .select('id,test_code,test_name,result,is_required,measured_value,acceptance_criteria,evidence,performed_at', {count:'exact'})
    .eq('organization_id', tenant.organizationId).eq('commissioning_run_id', req.params.id)
    .order('performed_at', {ascending:false}).order('id', {ascending:false}).range((page-1)*20, page*20-1);
   if (result.error) throw result.error;
   // Say before the form is filled in that the person who ran the tests cannot accept them.
   let acceptance: 'ALLOWED' | 'SOMEONE_ELSE' | 'OWNER' | null = run.data.status === 'PASSED' ? 'OWNER' : null;
   if (run.data.status === 'PASSED' && tenant.permissions.includes('organization.manage')) {
    const own = await serviceDb.from('commissioning_test_results').select('id')
     .eq('organization_id', tenant.organizationId).eq('commissioning_run_id', req.params.id).eq('performed_by', tenant.actorId).limit(1);
    if (own.error) throw own.error;
    acceptance = 'ALLOWED';
    if (own.data?.length) {
     const self = await serviceDb.rpc('organization_allows_self_signoff', {p_organization_id:tenant.organizationId,p_actor_id:tenant.actorId,p_area:'commissioning'});
     if (self.error) throw self.error;
     if (self.data !== true) acceptance = 'SOMEONE_ELSE';
    }
   }
   return res.json({attempts:result.data ?? [], total:result.count ?? 0, acceptance});
  } catch (error) {
   if (error instanceof TenantContextError) return err(res,error.code==='UNAUTHENTICATED'?401:403,error.message,error.code);
   return err(res,500,'Could not load commissioning checks','COMMISSIONING_CHECKS_READ_FAILED');
  }
 });
 router.post('/commissioning/:id/acceptance',async(req,res)=>{try{
  const t=await ctx(req);if(!t.operatingContext.capabilities.includes('COMMISSIONING'))return err(res,409,'Capability is not enabled','CAPABILITY_NOT_ENABLED');
  if(!t.permissions.includes('organization.manage'))return err(res,403,'Independent commissioning acceptance requires organisation management authority','MISSING_PERMISSION');
  const b=req.body;
  if(!object(b)||Object.keys(b).some(f=>!['acceptanceStatement','evidence'].includes(f))||typeof b.acceptanceStatement!=='string'||!b.acceptanceStatement.trim()||b.acceptanceStatement.length>2000||!Array.isArray(b.evidence)||!b.evidence.length||b.evidence.some((x:unknown)=>!object(x)||typeof x.type!=='string'||!x.type.trim()||typeof x.reference!=='string'||!x.reference.trim()))return err(res,422,'Acceptance requires a statement and traceable evidence','COMMISSIONING_ACCEPTANCE_INVALID');
  const {data,error}=await serviceDb.rpc('accept_commissioning_run',{p_organization_id:t.organizationId,p_run_id:req.params.id,p_actor_id:t.actorId,p_acceptance_statement:b.acceptanceStatement,p_evidence:b.evidence});
  if(error)throw error;
  return res.status(200).json({capability:'COMMISSIONING',...data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);const reason=String((e as {message?:unknown})?.message??'');if(reason.includes('COMMISSIONING_ACCEPTOR_MUST_BE_INDEPENDENT'))return err(res,409,'You ran these tests, so someone else must accept them. Small teams can let owners and managers sign off their own tests in Settings, Approvals.','COMMISSIONING_ACCEPTOR_MUST_BE_INDEPENDENT');if(reason.includes('REQUIRED_TESTS_MISSING'))return err(res,409,'Record the required commissioning tests before accepting.','COMMISSIONING_REQUIRED_TESTS_MISSING');if(reason.includes('REQUIRED_TESTS_NOT_PASSED'))return err(res,409,'Every required test must pass before acceptance.','COMMISSIONING_REQUIRED_TESTS_NOT_PASSED');if(reason.includes('NOT_READY_FOR_ACCEPTANCE'))return err(res,409,'Finalise the test results so the run is marked passed before accepting.','COMMISSIONING_RUN_NOT_READY_FOR_ACCEPTANCE');return err(res,409,'Commissioning acceptance was rejected; verify run status, required tests and independent approver','COMMISSIONING_ACCEPTANCE_REJECTED');}});
 router.post('/commissioning/:id/tests',async(req,res)=>{try{
  const t=await ctx(req);if(!gate(t,'COMMISSIONING','write',res))return;
  const b=req.body;
  if(!object(b)||typeof b.testCode!=='string'||typeof b.testName!=='string'||(typeof b.result!=='string'||!['PASS','FAIL','NOT_APPLICABLE'].includes(b.result))||typeof b.isRequired!=='boolean'||typeof b.finalize!=='boolean'||!Array.isArray(b.evidence)||!b.evidence.length||b.evidence.some((x:unknown)=>!object(x)||typeof x.type!=='string'||typeof x.reference!=='string'||!x.reference.trim())||(b.acceptanceCriteria!==undefined&&!object(b.acceptanceCriteria)))return err(res,422,'Commissioning check requires a code, name, result, required flag and evidence','COMMISSIONING_TEST_INVALID');
  const {data,error}=await serviceDb.rpc('record_commissioning_test',{p_organization_id:t.organizationId,p_run_id:req.params.id,p_actor_id:t.actorId,p_test_code:b.testCode,p_test_name:b.testName,p_result:b.result,p_is_required:b.isRequired,p_measured_value:b.measuredValue??null,p_acceptance_criteria:b.acceptanceCriteria??{},p_evidence:b.evidence,p_finalize:b.finalize});
  if(error)throw error;
  return res.status(201).json({capability:'COMMISSIONING',...data});
 }catch(e){if(e instanceof TenantContextError)return err(res,e.code==='UNAUTHENTICATED'?401:403,e.message,e.code);return err(res,409,'Commissioning check could not be recorded','COMMISSIONING_TEST_REJECTED');}});
 return router;
}
