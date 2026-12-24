import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';

type RouteRequest = Request & { requestId?: string };
type ConsequenceClass = 'OBSERVATIONAL' | 'COMMUNICATION' | 'OPERATIONAL' | 'FINANCIAL' | 'PHYSICAL' | 'EXTERNAL_SYSTEM';
const CONSEQUENCE_CLASSES: readonly ConsequenceClass[] = ['OBSERVATIONAL','COMMUNICATION','OPERATIONAL','FINANCIAL','PHYSICAL','EXTERNAL_SYSTEM'];
const EVENT_TYPE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+){1,5}$/;
const CONNECTOR_KEY = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const STEP_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
function bearer(req: Request): string { const value=req.headers.authorization; return typeof value==='string'&&value.startsWith('Bearer ')?value.slice(7).trim():''; }
function object(value: unknown): value is Record<string, unknown> { return value!==null&&typeof value==='object'&&!Array.isArray(value); }
function badRequest(res: Response,message: string) { return res.status(400).json({error:message,code:'INVALID_AGENT_EVENT_TRIGGER'}); }
function validatePlan(value: unknown, operatingContext: Record<string, unknown>): Array<Record<string, unknown>> | null {
  if(!Array.isArray(value)||value.length!==4)return null;
  const allowed=['OBSERVE_OPERATIONAL_STATE','ANALYZE_OPERATIONAL_STATE','PLAN_OPERATIONAL_RESPONSE','REQUEST_APPROVAL'];
  const seen=new Set<string>(); const plan:Array<Record<string,unknown>>=[];
  for(let i=0;i<value.length;i+=1){
    const step=value[i];
    if(!object(step)||Object.keys(step).some(k=>!['stepKey','sequenceNumber','stepType','input','maxAttempts'].includes(k)))return null;
    if(typeof step.stepKey!=='string'||!STEP_KEY.test(step.stepKey)||seen.has(step.stepKey)||step.sequenceNumber!==i||step.stepType!==allowed[i])return null;
    if(!object(step.input))return null;
    if(step.stepType==='REQUEST_APPROVAL'){
      if(Object.keys(step.input).some(k=>!['consequenceClass','reason'].includes(k))||!CONSEQUENCE_CLASSES.includes(step.input.consequenceClass as ConsequenceClass)||typeof step.input.reason!=='string'||step.input.reason.trim().length<1||step.input.reason.length>2000)return null;
    } else if(step.stepType==='OBSERVE_OPERATIONAL_STATE'){
      if(Object.keys(step.input).some(k=>k!=='limit')||(step.input.limit!==undefined&&(!Number.isInteger(step.input.limit)||(step.input.limit as number)<1||(step.input.limit as number)>50)))return null;
    } else if(Object.keys(step.input).length!==0)return null;
    const maxAttempts=step.maxAttempts===undefined?3:step.maxAttempts;
    if(!Number.isInteger(maxAttempts)||(maxAttempts as number)<1||(maxAttempts as number)>5)return null;
    seen.add(step.stepKey);
    const input=step.stepType==='REQUEST_APPROVAL'?{consequenceClass:step.input.consequenceClass,reason:(step.input.reason as string).trim()}:step.stepType==='OBSERVE_OPERATIONAL_STATE'?(step.input.limit===undefined?{}:{limit:step.input.limit}):step.stepType==='PLAN_OPERATIONAL_RESPONSE'?{operatingContext}:{};
    plan.push({step_key:step.stepKey,sequence_number:i,step_type:step.stepType,input,max_attempts:maxAttempts});
  }
  return plan;
}
export function createAgentEventTriggersRouter(authDb:SupabaseClient,serviceDb:SupabaseClient):Router{
  const router=Router(); const resolver=createTenantContextResolver(authDb);
  async function tenant(req:RouteRequest){
    return resolver.resolve({accessToken:bearer(req),organizationId:typeof req.headers['x-organization-id']==='string'?req.headers['x-organization-id']:undefined,
      correlationId:typeof req.headers['x-correlation-id']==='string'?req.headers['x-correlation-id']:crypto.randomUUID(),
      requestId:req.requestId??crypto.randomUUID(),source:'api'});
  }
  function manage(permissions:readonly string[],res:Response):boolean{
    if(permissions.includes('organization.manage'))return true;
    res.status(403).json({error:'Forbidden',code:'MISSING_PERMISSION',permission:'organization.manage'});return false;
  }
  router.get('/',async(req:RouteRequest,res:Response)=>{
    try{
      const t=await tenant(req);if(!manage(t.permissions,res))return;
      const {data,error}=await serviceDb.from('agent_event_trigger_rules')
        .select('id,organization_id,connector_key,event_type,agent_key,objective,plan,enabled,created_at,updated_at')
        .eq('organization_id',t.organizationId).order('created_at',{ascending:false}).limit(100);
      if(error)return res.status(500).json({error:'Failed to load event trigger rules',code:'AGENT_TRIGGER_LIST_FAILED'});
      return res.json({triggers:data??[],organizationId:t.organizationId});
    }catch(error){
      if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});
      return res.status(500).json({error:'Failed to load event trigger rules',code:'AGENT_TRIGGER_LIST_FAILED'});
    }
  });
  router.post('/',async(req:RouteRequest,res:Response)=>{
    try{
      const t=await tenant(req);if(!manage(t.permissions,res))return;
      const b=req.body??{};if(Object.keys(b).some(k=>!['connectorKey','eventType','agentKey','objective','enabled','plan'].includes(k)))return badRequest(res,'Unknown event trigger fields are not accepted');const connectorKey=b.connectorKey===null||b.connectorKey===undefined?null:b.connectorKey;
      if(typeof b.eventType!=='string'||!EVENT_TYPE.test(b.eventType))return badRequest(res,'eventType must be a canonical event identifier');
      if(connectorKey!==null&&(typeof connectorKey!=='string'||!CONNECTOR_KEY.test(connectorKey)))return badRequest(res,'connectorKey is invalid');
      if(b.agentKey!=='ellie')return badRequest(res,'Only the registered ellie agent is currently available');
      if(typeof b.objective!=='string'||b.objective.trim().length<1||b.objective.length>2000)return badRequest(res,'objective must contain 1–2000 characters');
      if(b.enabled!==undefined&&typeof b.enabled!=='boolean')return badRequest(res,'enabled must be a boolean');
      const operatingContext={profileId:t.operatingContext.profileId,profileName:t.operatingContext.profileName,profileConfiguration:t.operatingContext.profileConfiguration,capabilities:[...t.operatingContext.capabilities],policies:t.operatingContext.policies};
      const plan=validatePlan(b.plan,operatingContext);if(!plan||plan.length!==4)return badRequest(res,'plan must be the ordered observation, analysis, operating-model planning and approval sequence');
      const {data,error}=await serviceDb.from('agent_event_trigger_rules').insert({organization_id:t.organizationId,created_by_actor_id:t.actorId,operating_context:operatingContext,connector_key:connectorKey,
        event_type:b.eventType,agent_key:'ellie',objective:b.objective.trim(),plan,enabled:b.enabled??true})
        .select('id,organization_id,connector_key,event_type,agent_key,objective,plan,enabled,created_at,updated_at').single();
      if(error)return res.status(500).json({error:'Failed to create event trigger rule',code:'AGENT_TRIGGER_CREATE_FAILED'});
      return res.status(201).json({trigger:data,organizationId:t.organizationId});
    }catch(error){
      if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});
      return res.status(500).json({error:'Failed to create event trigger rule',code:'AGENT_TRIGGER_CREATE_FAILED'});
    }
  });
  router.patch('/:triggerId/enabled',async(req:RouteRequest,res:Response)=>{
    try{
      const t=await tenant(req);if(!manage(t.permissions,res))return;
      if(Object.keys(req.body??{}).some(k=>k!=='enabled')||typeof req.body?.enabled!=='boolean')return badRequest(res,'Only an enabled boolean is accepted');
      const {data,error}=await serviceDb.from('agent_event_trigger_rules').update({enabled:req.body.enabled,updated_at:new Date().toISOString()})
        .eq('id',req.params.triggerId).eq('organization_id',t.organizationId)
        .select('id,organization_id,connector_key,event_type,agent_key,objective,plan,enabled,created_at,updated_at').maybeSingle();
      if(error)return res.status(500).json({error:'Failed to update event trigger rule',code:'AGENT_TRIGGER_UPDATE_FAILED'});
      if(!data)return res.status(404).json({error:'Event trigger rule not found'});
      return res.json({trigger:data,organizationId:t.organizationId});
    }catch(error){
      if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});
      return res.status(500).json({error:'Failed to update event trigger rule',code:'AGENT_TRIGGER_UPDATE_FAILED'});
    }
  });
  return router;
}
