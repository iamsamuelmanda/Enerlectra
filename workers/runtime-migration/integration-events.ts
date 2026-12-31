import { createClient } from '@supabase/supabase-js';
import { createBoundedFetch } from '../../server/src/platform/supabase/bounded-fetch.js';
import { isIntegrationWake, runIntegrationWake } from './integration-wake.js';

type Env = { SUPABASE_URL:string; SUPABASE_SERVICE_ROLE_KEY:string };
type Message = { body:unknown; ack:()=>void; retry:()=>void };
function connect(env:Env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('CANONICAL_DATABASE_REQUIRED');
  return createClient(env.SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{autoRefreshToken:false,persistSession:false},global:{fetch:createBoundedFetch()}});
}
export default {
  async queue(batch:{messages:Message[]}, env:Env) {
    const valid=batch.messages.filter(m=>isIntegrationWake(m.body));
    // Invalid messages cannot create actions or select credentials. Acknowledge as rejected input.
    for (const message of batch.messages) if (!isIntegrationWake(message.body)) message.ack();
    if (!valid.length) return;
    try {await runIntegrationWake(connect(env));for(const message of valid) message.ack();}
    catch {for(const message of valid) message.retry();}
  },
  async scheduled(_controller:unknown, env:Env) {await runIntegrationWake(connect(env));},
};
