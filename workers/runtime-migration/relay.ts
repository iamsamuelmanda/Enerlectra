import {createClient} from '@supabase/supabase-js';
import {createBoundedFetch} from '../../server/src/platform/supabase/bounded-fetch.js';
import {drainFencedRelayedWebhooks} from './relay-drain.js';
type Env={SUPABASE_URL:string,SUPABASE_SERVICE_ROLE_KEY:string,API:{fetch(r:Request):Promise<Response>}};
type Message={body:unknown,ack:()=>void,retry:()=>void};
function valid(body:unknown){return !!body&&typeof body==='object'&&Object.keys(body).length===2&&(body as any).version===1&&(body as any).kind==='relay-drain';}
function run(env:Env,limit:number){if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY||!env.API)throw Error('RELAY_BINDINGS_REQUIRED');const db=createClient(env.SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{autoRefreshToken:false,persistSession:false},global:{fetch:createBoundedFetch()}});return drainFencedRelayedWebhooks(db,env.API,limit);}
export default {
 async queue(batch:{messages:Message[]},env:Env){const validMessages=batch.messages.filter(m=>valid(m.body));for(const m of batch.messages)if(!valid(m.body))m.ack();if(!validMessages.length)return;try{await run(env,1);for(const m of validMessages)m.ack();}catch{for(const m of validMessages)m.retry();}},
 async scheduled(_:unknown,env:Env){await run(env,3);}
};
