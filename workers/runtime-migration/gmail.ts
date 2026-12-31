import { createClient } from '@supabase/supabase-js';
import { createBoundedFetch } from '../../server/src/platform/supabase/bounded-fetch.js';
import { createDurableGmailSyncCycle } from '../../server/src/services/gmailSyncScheduler.js';

type Env={SUPABASE_URL:string;SUPABASE_SERVICE_ROLE_KEY:string;PLATFORM_GMAIL_DURABLE_SYNC_ENABLED:string};
type Message={body:unknown;ack:()=>void;retry:()=>void};
function isWake(body:unknown){if(!body||typeof body!=='object')return false;const b=body as Record<string,unknown>;return Object.keys(b).length===2&&b.version===1&&b.kind==='gmail-sync';}
async function run(env:Env){
 if(env.PLATFORM_GMAIL_DURABLE_SYNC_ENABLED!=='true')throw new Error('GMAIL_DURABLE_SCHEDULER_NOT_ENABLED');
 if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY)throw new Error('CANONICAL_DATABASE_REQUIRED');
 const db=createClient(env.SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{autoRefreshToken:false,persistSession:false},global:{fetch:createBoundedFetch()}});
 let failed=false;
 await createDurableGmailSyncCycle(db,()=>{failed=true},undefined,{limit:1,pageSize:8})();
 if(failed)throw new Error('GMAIL_DURABLE_WAKE_FAILED');
}
export default {async queue(batch:{messages:Message[]},env:Env){const valid=batch.messages.filter(m=>isWake(m.body));for(const m of batch.messages)if(!isWake(m.body))m.ack();if(!valid.length)return;try{await run(env);for(const m of valid)m.ack();}catch{for(const m of valid)m.retry();}},async scheduled(_controller:unknown,env:Env){await run(env)}};
