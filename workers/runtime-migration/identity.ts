import {createClient} from '@supabase/supabase-js';
import {createBoundedFetch} from '../../server/src/platform/supabase/bounded-fetch.js';
import {processPendingIntegrationIdentityJobs} from '../../server/src/services/integrationIdentityResolutionWorker.js';
type Env={SUPABASE_URL:string,SUPABASE_SERVICE_ROLE_KEY:string,ENABLE_INTEGRATION_IDENTITY_WORKER?:string};
type Message={body:unknown,ack:()=>void,retry:()=>void};
function isWake(body:unknown){return !!body&&typeof body==='object'&&Object.keys(body).length===2&&(body as any).version===1&&(body as any).kind==='identity-job';}
async function run(env:Env){
 if(env.ENABLE_INTEGRATION_IDENTITY_WORKER!=='true')return;
 if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY)throw Error('CANONICAL_DATABASE_REQUIRED');
 const db=createClient(env.SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{autoRefreshToken:false,persistSession:false},global:{fetch:createBoundedFetch()}});
 await processPendingIntegrationIdentityJobs(db,undefined,1,true);
}
export default {async queue(batch:{messages:Message[]},env:Env){const valid=batch.messages.filter(m=>isWake(m.body));for(const m of batch.messages)if(!isWake(m.body))m.ack();if(!valid.length)return;try{await run(env);for(const m of valid)m.ack();}catch{for(const m of valid)m.retry();}},async scheduled(_controller:unknown,env:Env){await run(env)}};
