import type {SupabaseClient} from '@supabase/supabase-js';
import type {TenantContext} from '../platform/tenant/context.js';
import {createAgentRunWithPlan} from './agentRuntimeStore.js';
import {getCapabilityInvocationForAction,hasCapabilityInvocationBinding,resolveCapabilityInvocation,validateCapabilityInvocationTarget} from './capabilityInvocationRegistry.js';
import {canReviewOperation} from './ellieConversationOperations.js';
import {readOperationOutcome} from './ellieOperationOutcome.js';
import {reviewedNativeOperationsEnabled} from './nativeOperationRollout.js';
import {isEllieConsequenceClassBlocked} from './agentRuntimeAuthorization.js';
import {recoverCommittedActionResult} from './agentExecutionReceipt.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export class EllieNativeRequestError extends Error {
 constructor(readonly code:string,readonly status:number){super(code);}
}

export async function readEllieNativeRequest(db:SupabaseClient,tenant:TenantContext,actionId:string){
 if(!UUID.test(actionId))throw new EllieNativeRequestError('ELLIE_REQUEST_ID_INVALID',400);
 actionId=actionId.toLowerCase();
 const action=await db.from('actions').select('id,status,action_type,consequence_class,scope_type,scope_key,work_item_id,target,metadata,created_at').eq('organization_id',tenant.organizationId)
  .eq('id',actionId).eq('requested_by_actor_id',tenant.actorId).maybeSingle();
 if(action.error)throw new EllieNativeRequestError('ELLIE_REQUEST_LOOKUP_FAILED',503);
 if(!action.data)throw new EllieNativeRequestError('ELLIE_REQUEST_NOT_FOUND',404);
 const definition=getCapabilityInvocationForAction(action.data.action_type);
 if(!definition?.nativeCapabilityKey||definition.actionScope!=='ORGANIZATION'||action.data.scope_type!=='ORGANIZATION'||
  action.data.scope_key!==definition.organizationScopeKey||action.data.work_item_id!==null||
  action.data.consequence_class!==definition.consequenceClass||!hasCapabilityInvocationBinding(action.data.metadata,definition)){
  throw new EllieNativeRequestError('ELLIE_REQUEST_OPERATION_UNSUPPORTED',422);
 }
 if(!canReviewOperation(definition,tenant.permissions))throw new EllieNativeRequestError('ELLIE_REQUEST_PERMISSION_REQUIRED',403);
 const target=validateCapabilityInvocationTarget(definition,action.data.target);
 const r=await db.from('agent_runs').select('id,status,input,created_at,finished_at,error_code')
  .eq('organization_id',tenant.organizationId).eq('requested_by_actor_id',tenant.actorId)
  .eq('agent_key','ellie').eq('idempotency_key','native-action:'+actionId).maybeSingle();
 if(r.error)throw new EllieNativeRequestError('ELLIE_REQUEST_LOOKUP_FAILED',503);
 const run=r.data;
 if(run&&(run.input?.source!=='NATIVE_CAPABILITY_REQUEST'||run.input?.actionId!==actionId||
  run.input?.capabilityKey!==definition.capabilityKey||run.input?.operationKey!==definition.operationKey)){
  throw new EllieNativeRequestError('ELLIE_REQUEST_PLAN_CONFLICT',409);
 }
 let blockedReason:string|null=null;
 try{resolveCapabilityInvocation(definition,tenant.permissions);if(!tenant.permissions.includes('action.create'))blockedReason='MISSING_PERMISSION';}
 catch{blockedReason='MISSING_PERMISSION';}
 if(tenant.operatingContext.capabilityStatuses?.[definition.nativeCapabilityKey]!=='ENABLED')blockedReason='CAPABILITY_NOT_ENABLED';
 if(isEllieConsequenceClassBlocked(tenant.operatingContext.policies.ellie_governance,definition.consequenceClass))blockedReason='BLOCKED_BY_POLICY';
 if(!reviewedNativeOperationsEnabled())blockedReason='ELLIE_REQUEST_ROLLOUT_PAUSED';
 const steps=run?await db.from('agent_steps').select('id,step_type,input')
  .eq('organization_id',tenant.organizationId).eq('agent_run_id',run.id):{data:[],error:null};
 if(steps.error)throw new EllieNativeRequestError('ELLIE_REQUEST_LOOKUP_FAILED',503);
 const executionSteps=(steps.data??[]).filter(step=>step.step_type==='EXECUTE_ACTION'&&step.input?.actionId===actionId);
 const receipt=run&&executionSteps.length===1?await recoverCommittedActionResult(db,tenant.organizationId,
  run.id,executionSteps[0].id,actionId,`agent:${run.id}:${executionSteps[0].id}`):null;
 const canReadVerification=tenant.permissions.includes('verification.read');
 let verificationStatus:'REQUIRED'|'VERIFIED'|'RESTRICTED'=canReadVerification?'REQUIRED':'RESTRICTED',verificationId:string|null=null;
 if(canReadVerification&&receipt?.status==='SUCCEEDED'&&typeof receipt.output?.receiptId==='string'){
  const link=await db.from('agent_execution_receipt_verifications').select('verification_id')
   .eq('organization_id',tenant.organizationId).eq('receipt_id',receipt.output.receiptId).maybeSingle();
  if(link.error)throw new EllieNativeRequestError('ELLIE_REQUEST_LOOKUP_FAILED',503);
  if(link.data){
   const verified=await db.from('verifications').select('id,status,action_id')
    .eq('organization_id',tenant.organizationId).eq('id',link.data.verification_id).eq('action_id',actionId).eq('status','VERIFIED').maybeSingle();
   if(verified.error)throw new EllieNativeRequestError('ELLIE_REQUEST_LOOKUP_FAILED',503);
   if(verified.data){verificationStatus='VERIFIED';verificationId=verified.data.id;}
  }
 }
 const actionStatus=action.data.status;
 const outcome=receipt?.status==='SUCCEEDED'&&typeof receipt.output?.receiptId==='string'
  ?await readOperationOutcome(db,tenant,definition.actionType,target,receipt.output.receiptId):null;
 const executionStatus=receipt?.status==='SUCCEEDED'?'SUCCEEDED':receipt?.errorCode==='AGENT_ACTION_EXECUTION_UNKNOWN'?'UNKNOWN':
  receipt?.status==='FAILED'?'FAILED':['SUCCEEDED','FAILED','EXECUTION_UNKNOWN'].includes(actionStatus)?'UNCONFIRMED':
  actionStatus==='CANCELLED'?'CANCELLED':run?'PENDING':'NOT_STARTED';
 return {actionId,capabilityKey:definition.capabilityKey,operationKey:definition.operationKey,target,
  actionStatus,runId:run?.id??null,runStatus:run?.status??null,createdAt:run?.created_at??action.data.created_at,
  finishedAt:run?.finished_at??null,errorCode:run?.error_code??null,
  canStart:!blockedReason&&actionStatus==='PROPOSED'&&!run,
  canResume:!blockedReason&&actionStatus==='PROPOSED'&&run?.status==='QUEUED'&&!steps.data?.length,
  blockedReason,executionStatus,receiptId:receipt?.output?.receiptId??null,
  verificationRequired:true,verificationStatus,verificationId,outcome};
}

/** Admit the existing immutable Action into the shared run/step runtime in
 * one transaction. A retry recovers the same complete plan and fixed expiry. */
export async function startEllieNativeRequest(db:SupabaseClient,tenant:TenantContext,actionId:string,conversationId?:string){
 if(!UUID.test(actionId)||conversationId!==undefined&&!UUID.test(conversationId))throw new EllieNativeRequestError('ELLIE_REQUEST_ID_INVALID',400);
 if(!reviewedNativeOperationsEnabled())throw new EllieNativeRequestError('ELLIE_REQUEST_ROLLOUT_PAUSED',503);
 actionId=actionId.toLowerCase();conversationId=conversationId?.toLowerCase();
 if(!tenant.permissions.includes('action.create'))throw new EllieNativeRequestError('ELLIE_REQUEST_PERMISSION_REQUIRED',403);
 const actionResult=await db.from('actions').select('id,organization_id,requested_by_actor_id,action_type,consequence_class,scope_type,scope_key,work_item_id,status,target,metadata')
  .eq('organization_id',tenant.organizationId).eq('id',actionId).eq('requested_by_actor_id',tenant.actorId).maybeSingle();
 if(actionResult.error)throw new EllieNativeRequestError('ELLIE_REQUEST_LOOKUP_FAILED',503);
 const action=actionResult.data;
 if(!action)throw new EllieNativeRequestError('ELLIE_REQUEST_NOT_FOUND',404);
 const definition=getCapabilityInvocationForAction(action.action_type);
 if(!definition||!definition.nativeCapabilityKey||definition.actionScope!=='ORGANIZATION'||
  action.scope_type!=='ORGANIZATION'||action.work_item_id!==null||action.scope_key!==definition.organizationScopeKey||
  action.consequence_class!==definition.consequenceClass||!hasCapabilityInvocationBinding(action.metadata,definition)){
  throw new EllieNativeRequestError('ELLIE_REQUEST_OPERATION_UNSUPPORTED',422);
 }
 resolveCapabilityInvocation(definition,tenant.permissions);
 validateCapabilityInvocationTarget(definition,action.target);
 if(tenant.operatingContext.capabilityStatuses?.[definition.nativeCapabilityKey]!=='ENABLED')throw new EllieNativeRequestError('CAPABILITY_NOT_ENABLED',409);
 if(isEllieConsequenceClassBlocked(tenant.operatingContext.policies.ellie_governance,definition.consequenceClass))throw new EllieNativeRequestError('ELLIE_REQUEST_BLOCKED_BY_POLICY',403);
 if(conversationId){
  const conversation=await db.from('ellie_conversations').select('id').eq('organization_id',tenant.organizationId)
   .eq('id',conversationId).eq('actor_id',tenant.actorId).eq('status','ACTIVE').is('archived_at',null).maybeSingle();
  if(conversation.error)throw new EllieNativeRequestError('ELLIE_CONVERSATION_LOOKUP_FAILED',503);
  if(!conversation.data)throw new EllieNativeRequestError('ELLIE_CONVERSATION_NOT_FOUND',404);
 }
 if(action.metadata?.proposalSource==='ELLIE_CONVERSATION'&&action.metadata.sourceConversationId!==conversationId?.toLowerCase()){
  throw new EllieNativeRequestError('ELLIE_REQUEST_CONVERSATION_MISMATCH',409);
 }
 const requestKey='native-action:'+actionId;
 const prior=await db.from('agent_runs').select('id').eq('organization_id',tenant.organizationId).eq('agent_key','ellie').eq('idempotency_key',requestKey).maybeSingle();
 if(prior.error)throw new EllieNativeRequestError('ELLIE_REQUEST_LOOKUP_FAILED',503);
 if(!prior.data&&action.status!=='PROPOSED')throw new EllieNativeRequestError('ELLIE_REQUEST_REQUIRES_PROPOSAL',409);
 const created=await createAgentRunWithPlan(db,{
  organizationId:tenant.organizationId,requestedByActorId:tenant.actorId,agentKey:'ellie',
  objective:definition.actionType==='CREATE_CUSTOMER'?'Create the reviewed customer record':'Save the reviewed draft purchase order',idempotencyKey:requestKey,correlationId:tenant.correlationId,
  input:{source:'NATIVE_CAPABILITY_REQUEST',actionId,capabilityKey:definition.capabilityKey,
   operationKey:definition.operationKey,conversationId:conversationId??null},maxAttempts:8,
  steps:[
   {stepKey:'approval',sequenceNumber:0,stepType:'REQUEST_APPROVAL',input:{actionId,
    consequenceClass:definition.consequenceClass,reason:definition.actionType==='CREATE_CUSTOMER'?'Create this customer with the reviewed details.':'Save this draft order with the reviewed details.'},maxAttempts:3},
   {stepKey:'execute',sequenceNumber:1,stepType:'EXECUTE_ACTION',input:{actionId},maxAttempts:3},
  ],
 });
 const run=created.run;
 return {runId:run.id,actionId,status:run.status,duplicate:created.duplicate,approvalRequired:true,verificationRequired:true};
}
