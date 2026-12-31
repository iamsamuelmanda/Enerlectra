import {createClient} from '@supabase/supabase-js';
import {createBoundedFetch} from '../../server/src/platform/supabase/bounded-fetch.js';
import {runAgentQueue,createAgentStepHandlers,runAgentMaterializers,type AgentStepHandlerRegistry} from '../../server/src/services/agentRuntimeWorker.js';
import {createEllieActionAdapters} from '../../server/src/services/agentActionAdapters.js';
type Env={SUPABASE_URL:string,SUPABASE_SERVICE_ROLE_KEY:string,DISABLE_ELLIE_FOLLOW_UP_EXECUTION?:string};
type Message={body:unknown,ack:()=>void,retry:()=>void};
function valid(body:unknown){return !!body&&typeof body==='object'&&Object.keys(body).length===2&&(body as any).version===1&&(body as any).kind==='agent-work';}
function db(env:Env){if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY)throw Error('CANONICAL_DATABASE_REQUIRED');return createClient(env.SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{autoRefreshToken:false,persistSession:false},global:{fetch:createBoundedFetch()}});}
// Test handler injection is only an explicit build-time entry-point choice;
// the production default never accepts actions/SQL/handlers in Queue payload.
export function createWorker(testHandlers?:AgentStepHandlerRegistry){
 return {
  async queue(batch:{messages:Message[]},env:Env){
   const messages=batch.messages.filter(m=>valid(m.body));for(const m of batch.messages)if(!valid(m.body))m.ack();if(!messages.length)return;
   try{const service=db(env);const handlers=testHandlers??createAgentStepHandlers(env.DISABLE_ELLIE_FOLLOW_UP_EXECUTION==='true'?{}:createEllieActionAdapters(service));
     await runAgentQueue(service,handlers,{limit:1,leaseSeconds:90});for(const m of messages)m.ack();
   }catch{for(const m of messages)m.retry();}
  },
  async scheduled(controller:{cron:string},env:Env){
   const service=db(env);const handlers=testHandlers??createAgentStepHandlers(env.DISABLE_ELLIE_FOLLOW_UP_EXECUTION==='true'?{}:createEllieActionAdapters(service));
   // Scheduled sweeps remain necessary if a crash occurs before enqueue.
   await runAgentMaterializers(service,controller.cron==='*/15 * * * *'?'daily':'minute',{limit:5});
   await runAgentQueue(service,handlers,{limit:1,leaseSeconds:90});
  }
 };
}
export default createWorker();
