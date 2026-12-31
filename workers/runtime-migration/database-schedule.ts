import {createClient} from '@supabase/supabase-js';
import {createBoundedFetch} from '../../server/src/platform/supabase/bounded-fetch.js';
type Env={SUPABASE_URL:string,SUPABASE_SERVICE_ROLE_KEY:string,PAYGO_TOKEN_WATCH_DISABLED?:string,PAYGO_TOKEN_DEADLINE_MINUTES?:string,ELLIE_OPERATIONAL_LEARNING_DISABLED?:string};
type Message={body:unknown,ack:()=>void,retry:()=>void};
function isWake(body:unknown){return !!body&&typeof body==='object'&&Object.keys(body).length===2&&(body as any).version===1&&(body as any).kind==='database-schedule';}
async function run(env:Env){
 if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY)throw Error('CANONICAL_DATABASE_REQUIRED');
 const db=createClient(env.SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{autoRefreshToken:false,persistSession:false},global:{fetch:createBoundedFetch()}});
 const candidate=Number(env.PAYGO_TOKEN_DEADLINE_MINUTES??15);
 const minutes=Number.isInteger(candidate)&&candidate>=1&&candidate<=1440?candidate:15;
 const jobs:string[]=[];
 if(env.PAYGO_TOKEN_WATCH_DISABLED!=='true')jobs.push('PAYGO_TOKEN_WATCH');
 if(env.ELLIE_OPERATIONAL_LEARNING_DISABLED!=='true')jobs.push('ELLIE_OPERATIONAL_LEARNING');
 const results=await Promise.all(jobs.map(async job=>{
  const reply=await db.rpc('run_runtime_schedule',{p_job:job,p_minutes:minutes,p_limit:5});
  if(reply.error)throw Error('DATABASE_SCHEDULE_FAILED');return reply.data;
 }));
 return results;
}
export default {async queue(batch:{messages:Message[]},env:Env){const valid=batch.messages.filter(m=>isWake(m.body));for(const m of batch.messages)if(!isWake(m.body))m.ack();if(!valid.length)return;try{await run(env);for(const m of valid)m.ack();}catch{for(const m of valid)m.retry();}},async scheduled(_controller:unknown,env:Env){await run(env)}};
