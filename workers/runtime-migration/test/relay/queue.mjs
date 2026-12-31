import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {makeDb} from './fixture.mjs';import {createHmac} from 'node:crypto';import assert from 'node:assert/strict';
const {db,secret}=await makeDb(),q=(s,p=[])=>db.query(s,p);
const appSecret='synthetic-whatsapp-app-secret';
const first='{\n "object": "whatsapp_business_account", "entry": [], "note": "Zambia ✓"\n}';
const second='{ "object":"whatsapp_business_account", "entry":[], "note":"different bytes" }';
const sig='sha256='+createHmac('sha256',appSecret).update(first).digest('hex');
for(const raw of [first,second])await q("select public.relay_webhook($1,'WHATSAPP','/api/integrations/whatsapp/webhook',$2,$3)",[secret,JSON.stringify({'x-hub-signature-256':sig,'content-type':'application/json'}),Buffer.from(raw).toString('base64')]);
let claims=0,finishes=0;const response=data=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
const mf=new Miniflare(convertV4MiniflareOptions({workers:[
 {name:'relay',modules:true,scriptPath:'workers/runtime-migration/dist/relay.mjs',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat','fetch_redirect_error'],bindings:{SUPABASE_URL:'https://synthetic-db.invalid',SUPABASE_SERVICE_ROLE_KEY:'only-synthetic-fixture-key'},serviceBindings:{API:{name:'api',entrypoint:'SignedRelayIngress'}},queueProducers:{WAKE:'relay-proof'},queueConsumers:{'relay-proof':{maxBatchSize:1,maxBatchTimeout:0.1,maxRetries:1}},outboundService:async(req)=>{
  const url=new URL(req.url);assert.equal(url.hostname,'synthetic-db.invalid');const b=await req.json();
  if(url.pathname.endsWith('/claim_relayed_webhooks_fenced')){claims++;return response((await q('select * from public.claim_relayed_webhooks_fenced($1)',[b.p_limit])).rows);}
  if(url.pathname.endsWith('/finish_relayed_webhook_fenced')){const r=(await q('select public.finish_relayed_webhook_fenced($1,$2,$3) ok',[b.p_id,b.p_lease,b.p_status])).rows[0].ok;finishes++;return response(r);}
  throw Error('unexpected endpoint');
 }},
 {name:'api',modules:true,scriptPath:'workers/runtime-migration/dist/api.mjs',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat','fetch_redirect_error'],bindings:{NODE_ENV:'production',PORT:'4000',SUPABASE_URL:'https://synthetic-db.invalid',SUPABASE_ANON_KEY:'synthetic-only',SUPABASE_SERVICE_ROLE_KEY:'synthetic-only',BYOC_WHATSAPP_APP_SECRET:appSecret},durableObjects:{RATE_LIMITS:{className:'RateCounter',useSQLite:true}},outboundService:async()=>{throw Error('Unexpected external call from API')}}
]}));
try{
 await mf.ready;const queue=await mf.getQueueProducer('WAKE','relay');
 await queue.send({version:1,kind:'relay-drain'});await queue.send({version:1,kind:'relay-drain'});await queue.send({version:1,kind:'relay-drain'});await queue.send({version:1,kind:'relay-drain',path:'/attacker'});
 for(let i=0;i<50;i++){if(claims===3&&finishes===2)break;await new Promise(r=>setTimeout(r,200));}
 const rows=(await q('select body_base64,status,last_status,attempts from public.webhook_relay_inbox')).rows;
 console.log(rows);assert.equal(claims,3);assert.equal(finishes,2);
 const ok=rows.find(r=>Buffer.from(r.body_base64,'base64').toString()===first),bad=rows.find(r=>Buffer.from(r.body_base64,'base64').toString()===second);
 assert.equal(ok.status,'DELIVERED');assert.equal(ok.last_status,200);assert.equal(ok.attempts,1);assert.equal(bad.status,'REJECTED');assert.equal(bad.last_status,401);
 console.log('PASS actual workerd Queue + internal API service binding + canonical HMAC route: whitespace/Unicode preserved, modified bytes rejected, duplicate wake harmless');
}finally{await mf.dispose().catch(()=>{});await db.close()}
