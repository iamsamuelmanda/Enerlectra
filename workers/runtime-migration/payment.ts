import {createClient} from '@supabase/supabase-js';
import {createBoundedFetch} from '../../server/src/platform/supabase/bounded-fetch.js';
import {runDurablePaymentWatch} from '../../server/src/services/paymentWatch.js';
type Env={SUPABASE_URL:string,SUPABASE_SERVICE_ROLE_KEY:string};
type Message={body:unknown,ack:()=>void,retry:()=>void};
function valid(body:unknown){return !!body&&typeof body==='object'&&Object.keys(body).length===2&&(body as any).version===1&&(body as any).kind==='payment-watch';}
function db(env:Env){if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY)throw Error('CANONICAL_DATABASE_REQUIRED');return createClient(env.SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{autoRefreshToken:false,persistSession:false},global:{fetch:createBoundedFetch()}});}
export default {
 async queue(batch:{messages:Message[]},env:Env){
  const messages=batch.messages.filter(m=>valid(m.body));for(const m of batch.messages)if(!valid(m.body))m.ack();if(!messages.length)return;
  try{await runDurablePaymentWatch(db(env),{limit:1});for(const m of messages)m.ack();}catch{for(const m of messages)m.retry();}
 },
 async scheduled(_:unknown,env:Env){await runDurablePaymentWatch(db(env),{limit:3});}
};
