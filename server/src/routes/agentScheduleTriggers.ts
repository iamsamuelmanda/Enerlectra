import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';

type RouteRequest = Request & { requestId?: string };
type ConsequenceClass = 'OBSERVATIONAL' | 'COMMUNICATION' | 'OPERATIONAL' | 'FINANCIAL' | 'PHYSICAL' | 'EXTERNAL_SYSTEM';
const CONSEQUENCE_CLASSES: readonly ConsequenceClass[] = ['OBSERVATIONAL','COMMUNICATION','OPERATIONAL','FINANCIAL','PHYSICAL','EXTERNAL_SYSTEM'];
const STEP_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;
function bearer(req: Request): string { const value=req.headers.authorization; return typeof value==='string'&&value.startsWith('Bearer ')?value.slice(7).trim():''; }
function object(value: unknown): value is Record<string, unknown> { return value!==null&&typeof value==='object'&&!Array.isArray(value); }
function bad(res: Response,message: string) { return res.status(400).json({error:message,code:'INVALID_AGENT_SCHEDULE'}); }
function plan(value: unknown, operatingContext: Record<string, unknown>): Array<Record<string, unknown>> | null {
  if(!Array.isArray(value)||value.length!==4)return null;
  const allowed=['OBSERVE_OPERATIONAL_STATE','ANALYZE_OPERATIONAL_STATE','PLAN_OPERATIONAL_RESPONSE','REQUEST_APPROVAL'];
  const seen=new Set<string>(); const validated:Array<Record<string,unknown>>=[];
  for(let i=0;i<value.length;i+=1){
    const step:unknown=value[i];
    if(!object(step)||Object.keys(step).some(k=>!['stepKey','sequenceNumber','stepType','input','maxAttempts'].includes(k)))return null;
    if(typeof step.stepKey!=='string'||!STEP_KEY.test(step.stepKey)||seen.has(step.stepKey)||step.sequenceNumber!==i||step.stepType!==allowed[i])return null;
    if(!object(step.input))return null;
    if(step.stepType==='REQUEST_APPROVAL'){
      if(Object.keys(step.input).some(k=>!['consequenceClass','reason'].includes(k))||!CONSEQUENCE_CLASSES.includes(step.input.consequenceClass as ConsequenceClass)||typeof step.input.reason!=='string'||step.input.reason.trim().length<1||step.input.reason.length>2000)return null;
    } else if(step.stepType==='OBSERVE_OPERATIONAL_STATE'){
      if(Object.keys(step.input).some(k=>k!=='limit')||(step.input.limit!==undefined&&(!Number.isInteger(step.input.limit)||(step.input.limit as number)<1||(step.input.limit as number)>50)))return null;
    } else if(Object.keys(step.input).length!==0)return null;
    const attempts=step.maxAttempts===undefined?3:step.maxAttempts;
    if(!Number.isInteger(attempts)||(attempts as number)<1||(attempts as number)>5)return null;
    seen.add(step.stepKey);
    const input=step.stepType==='REQUEST_APPROVAL'?{consequenceClass:step.input.consequenceClass,reason:(step.input.reason as string).trim()}:step.stepType==='OBSERVE_OPERATIONAL_STATE'?(step.input.limit===undefined?{}:{limit:step.input.limit}):step.stepType==='PLAN_OPERATIONAL_RESPONSE'?{operatingContext}:{};
    validated.push({step_key:step.stepKey,sequence_number:i,step_type:step.stepType,input,max_attempts:attempts});
  }
  return validated;
}
export function createAgentScheduleTriggersRouter(authDb:SupabaseClient,serviceDb:SupabaseClient):Router {
  const router=Router(); const resolver=createTenantContextResolver(authDb);
  async function tenant(req:RouteRequest) {
    return resolver.resolve({accessToken:bearer(req),organizationId:typeof req.headers['x-organization-id']==='string'?req.headers['x-organization-id']:undefined,
      correlationId:typeof req.headers['x-correlation-id']==='string'?req.headers['x-correlation-id']:crypto.randomUUID(),
      requestId:req.requestId??crypto.randomUUID(),source:'api'});
  }
  function manage(permissions:readonly string[],res:Response):boolean {
    if(permissions.includes('organization.manage'))return true;
    res.status(403).json({error:'Forbidden',code:'MISSING_PERMISSION',permission:'organization.manage'});return false;
  }
  router.get('/',async(req:RouteRequest,res:Response)=>{
    try {
      const t=await tenant(req);if(!manage(t.permissions,res))return;
      const {data,error}=await serviceDb.from('agent_schedule_trigger_rules')
        .select('id,organization_id,agent_key,objective,interval_seconds,starts_at,next_run_at,ends_at,max_occurrences,occurrence_count,plan,enabled,created_at,updated_at')
        .eq('organization_id',t.organizationId).order('created_at',{ascending:false}).limit(100);
      if(error)return res.status(500).json({error:'Failed to list schedules',code:'AGENT_SCHEDULE_LIST_FAILED'});
      return res.json({schedules:data??[],organizationId:t.organizationId});
    } catch(error) {
      if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});
      return res.status(500).json({error:'Failed to list schedules',code:'AGENT_SCHEDULE_LIST_FAILED'});
    }
  });
  router.post('/',async(req:RouteRequest,res:Response)=>{
    try {
      const t=await tenant(req);if(!manage(t.permissions,res))return;
      const b=req.body??{};
      if(Object.keys(b).some(k=>!['objective','intervalSeconds','startsAt','endsAt','maxOccurrences','plan','enabled'].includes(k)))return bad(res,'Unknown schedule fields are not accepted');
      if(typeof b.objective!=='string'||b.objective.trim().length<1||b.objective.length>2000)return bad(res,'objective must contain 1–2000 characters');
      if(!Number.isInteger(b.intervalSeconds)||b.intervalSeconds<60||b.intervalSeconds>2592000)return bad(res,'intervalSeconds must be between 60 and 2592000');
      if(typeof b.startsAt!=='string'||!ISO_TIMESTAMP.test(b.startsAt)||!Number.isFinite(Date.parse(b.startsAt)))return bad(res,'startsAt must be an ISO-8601 timestamp with an explicit timezone');
      const starts=new Date(b.startsAt);if(starts.getTime()<=Date.now())return bad(res,'Choose a start time that is still to come');
      if(b.endsAt!==undefined&&b.endsAt!==null&&(typeof b.endsAt!=='string'||!ISO_TIMESTAMP.test(b.endsAt)||!Number.isFinite(Date.parse(b.endsAt))))return bad(res,'endsAt must be an ISO-8601 timestamp with an explicit timezone');
      const ends=b.endsAt===undefined||b.endsAt===null?null:new Date(b.endsAt);
      if(ends&&ends<=starts)return bad(res,'The end must be after the start');
      const max=b.maxOccurrences===undefined?100:b.maxOccurrences;
      if(!Number.isInteger(max)||max<1||max>10000)return bad(res,'maxOccurrences must be between 1 and 10000');
      if(b.enabled!==undefined&&typeof b.enabled!=='boolean')return bad(res,'enabled must be boolean');
      const operatingContext={profileId:t.operatingContext.profileId,profileName:t.operatingContext.profileName,profileConfiguration:t.operatingContext.profileConfiguration,capabilities:[...t.operatingContext.capabilities],policies:t.operatingContext.policies};
      const validated=plan(b.plan,operatingContext);if(!validated||validated.length!==4)return bad(res,'plan must be the ordered observation, analysis, operating-model planning and approval sequence');
      const {data,error}=await serviceDb.from('agent_schedule_trigger_rules').insert({
        organization_id:t.organizationId,agent_key:'ellie',objective:b.objective.trim(),interval_seconds:b.intervalSeconds,
        starts_at:starts.toISOString(),next_run_at:starts.toISOString(),ends_at:ends?.toISOString()??null,
        max_occurrences:max,plan:validated,enabled:b.enabled??true,created_by_actor_id:t.actorId??null,operating_context:operatingContext
      }).select('id,organization_id,agent_key,objective,interval_seconds,starts_at,next_run_at,ends_at,max_occurrences,occurrence_count,plan,enabled,created_at,updated_at').single();
      if(error)return res.status(500).json({error:'Failed to create schedule',code:'AGENT_SCHEDULE_CREATE_FAILED'});
      return res.status(201).json({schedule:data,organizationId:t.organizationId});
    } catch(error) {
      if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});
      return res.status(500).json({error:'Failed to create schedule',code:'AGENT_SCHEDULE_CREATE_FAILED'});
    }
  });
  router.patch('/:scheduleId/enabled',async(req:RouteRequest,res:Response)=>{
    try {
      const t=await tenant(req);if(!manage(t.permissions,res))return;
      if(Object.keys(req.body??{}).some(k=>k!=='enabled')||typeof req.body?.enabled!=='boolean')return bad(res,'enabled boolean is required');
      const {data,error}=await serviceDb.from('agent_schedule_trigger_rules').update({enabled:req.body.enabled,updated_at:new Date().toISOString()})
        .eq('id',req.params.scheduleId).eq('organization_id',t.organizationId)
        .select('id,organization_id,enabled,next_run_at,occurrence_count,max_occurrences').maybeSingle();
      if(error)return res.status(500).json({error:'Failed to update schedule',code:'AGENT_SCHEDULE_UPDATE_FAILED'});
      if(!data)return res.status(404).json({error:'Schedule not found'});
      return res.json({schedule:data,organizationId:t.organizationId});
    } catch(error) {
      if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});
      return res.status(500).json({error:'Failed to update schedule',code:'AGENT_SCHEDULE_UPDATE_FAILED'});
    }
  });
  return router;
}
