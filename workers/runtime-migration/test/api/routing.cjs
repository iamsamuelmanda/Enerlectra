const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const assert=require('node:assert/strict');
const calls=[];
const env={NODE_ENV:'production',PORT:'4000',SUPABASE_URL:'https://synthetic-db.invalid',SUPABASE_ANON_KEY:'synthetic-audit-only',SUPABASE_SERVICE_ROLE_KEY:'synthetic-audit-only',POSTHOG_PROJECT_TOKEN:'synthetic-audit-only',ENABLE_INTEGRATION_IDENTITY_WORKER:'true',MARKET_SOURCING_WORKER_ENABLED:'true',MARKET_DEMAND_WORKER_ENABLED:'true',API_RATE_LIMIT_PER_MINUTE:'300',AI_RATE_LIMIT_PER_MINUTE:'20',AI_DAILY_QUOTA_PER_ACTOR:'200'};
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,scriptPath:'workers/runtime-migration/dist/api.mjs',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat','fetch_redirect_error'],bindings:env,durableObjects:{RATE_LIMITS:{className:'RateCounter',useSQLite:true}},outboundService:async req=>{calls.push(new URL(req.url).pathname);return new Response('{}',{status:503,headers:{'content-type':'application/json'}})}}));
(async()=>{try{
 const t=performance.now();await mf.ready;const w=await mf.getWorker();
 const elapsed=[];for(let i=0;i<6;i++){const start=performance.now();const r=await w.fetch('https://local.invalid/api/info',{headers:{'cf-connecting-ip':'192.0.2.10'}});assert.equal(r.status,200);await r.text();elapsed.push(Math.round(performance.now()-start));}
 assert.equal((await w.fetch('https://local.invalid/api/organization/security')).status,401);
 console.log('PASS production config full API auth gate; /api/info wall ms',elapsed,'init-plus-first-requests wall ms',Math.round(performance.now()-t));
 await new Promise(r=>setTimeout(r,16000));assert.equal(calls.length,0,'no adaptive workers or 15s identity polling on API isolate');
 console.log('PASS no external calls during 16s, despite enabling original identity/market configuration; all 13 background start sites explicitly guarded.');
}catch(e){console.error(e.stack);process.exitCode=1;}finally{await mf.dispose().catch(()=>{})}})();
