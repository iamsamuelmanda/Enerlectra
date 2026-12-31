const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const assert=require('node:assert/strict');
const env={NODE_ENV:'test',PORT:'4000',SUPABASE_URL:'https://synthetic-db.invalid',SUPABASE_ANON_KEY:'synthetic-audit-only',SUPABASE_SERVICE_ROLE_KEY:'synthetic-audit-only',POSTHOG_PROJECT_TOKEN:'synthetic-audit-only',DISABLE_AGENT_WORKER:'true',DISABLE_INTEGRATION_EVENT_WORKER:'true',DISABLE_GMAIL_SYNC_WORKER:'true',ENABLE_INTEGRATION_IDENTITY_WORKER:'false',MARKET_SOURCING_WORKER_ENABLED:'false',MARKET_DEMAND_WORKER_ENABLED:'false',API_RATE_LIMIT_PER_MINUTE:'300',AI_RATE_LIMIT_PER_MINUTE:'3',AI_DAILY_QUOTA_PER_ACTOR:'2'};
const shared={modules:true,scriptPath:'workers/runtime-migration/dist/api.mjs',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat','fetch_redirect_error'],bindings:env,outboundService:async()=>{throw Error('Unexpected non-fixture egress from API');}};
const mf=new Miniflare(convertV4MiniflareOptions({workers:[{...shared,name:'first',durableObjects:{RATE_LIMITS:{className:'RateCounter',useSQLite:true}}},{...shared,name:'second',durableObjects:{RATE_LIMITS:{className:'RateCounter',scriptName:'first',useSQLite:true}}},{...shared,name:'missing'}]}));
const token=(sub)=>'Bearer e30.'+Buffer.from(JSON.stringify({sub})).toString('base64url')+'.invalid';
let checks=0;const ok=(name,truth)=>{assert.ok(truth,name);checks++;console.log('PASS',name)};
const json=async res=>({status:res.status,body:await res.text(),headers:res.headers});

(async()=>{try{
await mf.ready;const workers=[await mf.getWorker('first'),await mf.getWorker('second')];
const cases=[
 ['/api/public/market/posts',10,'MARKET_POST_LIMIT'],
 ['/api/public/market/sourcing/requests',5,'TOO_MANY_REQUESTS'],
 ['/api/public/market/sourcing/requests/invalid/view',60,'TOO_MANY_REQUESTS'],
 ['/api/public/customer-status/resolve',30,'Too many attempts. Wait a minute, then try again.'],
 ['/api/public/quote-review/resolve',30,'Too many attempts. Wait a minute, then try again.'],
 ['/api/public/market/follow',5,'MARKET_FOLLOW_LIMIT'],
 ['/api/public/market/follow/confirm',30,null],
 ['/api/integrations/whatsapp/webhook',120,'INTEGRATION_RATE_LIMITED'],
 ['/api/integrations/mobile-money/pawapay/10000000-0000-4000-8000-000000000001',120,'INTEGRATION_RATE_LIMITED'],
 ['/api/integrations/resend/market-sourcing',120,'INTEGRATION_RATE_LIMITED'],
 ['/api/integrations/resend/market-demand',120,'INTEGRATION_RATE_LIMITED']
];
for(let t=0;t<cases.length;t++){
 const [path,limit,error]=cases[t]; const rs=[];
 for(let i=0;i<limit+2;i++){
   const r=await workers[i%2].fetch('https://local.invalid'+path,{method:'POST',headers:{'cf-connecting-ip':'192.0.2.'+(30+t),'x-vercel-forwarded-for':'203.0.113.'+i,'content-type':'application/json'},body:'{}'});
   rs.push({status:r.status,text:await r.text()});
 }
 const denied=rs.filter(r=>r.status===429);
 ok(path+' shared '+limit+' hits; exact two denials',denied.length===2&&(!error||denied.every(r=>r.text.includes(error))));
}
console.log('PASS',checks);
}catch(e){console.error('FAIL',e.stack);process.exitCode=1;}finally{await mf.dispose().catch(()=>{})}})();
