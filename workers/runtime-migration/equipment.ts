import {createClient} from '@supabase/supabase-js';
import {createBoundedFetch} from '../../server/src/platform/supabase/bounded-fetch.js';
import {checkDueConnections} from '../../server/src/services/equipment/checker.js';
import {EQUIPMENT_ADAPTERS} from '../../server/src/services/equipment/index.js';
type Env={WAKE?:{send(body:unknown):Promise<void>};SUPABASE_URL:string,SUPABASE_SERVICE_ROLE_KEY:string,EQUIPMENT_CONNECTIONS_ENABLED?:string,EQUIPMENT_CONNECTIONS_PREVIEW_ORGANIZATION_ID?:string};
type Message={body:unknown,ack:()=>void,retry:()=>void};
function valid(body:unknown){return !!body&&typeof body==='object'&&Object.keys(body).length===2&&(body as any).version===1&&(body as any).kind==='equipment-check';}
async function run(env:Env){
 const preview=env.EQUIPMENT_CONNECTIONS_PREVIEW_ORGANIZATION_ID?.trim(),global=env.EQUIPMENT_CONNECTIONS_ENABLED==='true';
 if(!global&&!preview)return;
 if(!global&&!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(preview!))throw Error('EQUIPMENT_PREVIEW_SCOPE_INVALID');
 if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY)throw Error('CANONICAL_DATABASE_REQUIRED');
 const db=createClient(env.SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{autoRefreshToken:false,persistSession:false},global:{fetch:createBoundedFetch()}});
 let failed=false;
 await checkDueConnections(db,EQUIPMENT_ADAPTERS,{limit:1,fenced:true,organizationId:global?undefined:preview,onError:()=>{failed=true}});
 if(failed)throw Error('EQUIPMENT_CHECK_FAILED');
}
export default {async queue(batch:{messages:Message[]},env:Env){const messages=batch.messages.filter(m=>valid(m.body));for(const m of batch.messages)if(!valid(m.body))m.ack();if(!messages.length)return;try{await run(env);for(const m of messages)m.ack();}catch{for(const m of messages)m.retry();}},async scheduled(_controller:unknown,env:Env){if(env.EQUIPMENT_CONNECTIONS_ENABLED==='true'||env.EQUIPMENT_CONNECTIONS_PREVIEW_ORGANIZATION_ID){if(!env.WAKE)throw Error('EQUIPMENT_WAKE_REQUIRED');await env.WAKE.send({version:1,kind:'equipment-check'});}}};
