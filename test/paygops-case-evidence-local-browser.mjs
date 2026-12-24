#!/usr/bin/env node
// Isolated app/browser test. The intercepted API never calls PaygOps or a real database.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from '../client/node_modules/vite/dist/node/index.js';

const stub='https://stub-project.supabase.co';
const now='2026-12-11T15:00:00.000Z';
const orgId='f659a22b-08c1-4ab5-927a-4ac56568786a';
const otherOrg='12dfa511-57b7-424a-9754-41dbd63eef7c';
const caseId='7a44cf17-9b42-4369-9b29-554e984d49c7';
const permissions=['organization.read','organization.manage','customer.read'];
const keys=['PAYMENT_RECONCILIATION','CONTRACT_MANAGEMENT'];
const user={id:'79386309-8b53-4718-a16d-56159c57d568',email:'fixture@example.com',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{},created_at:now};
const session={access_token:'fixture-token',refresh_token:'fixture-refresh',expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user};
const payment='/capability-operations/payment-reconciliation/records/'+caseId+'/paygops-evidence';
const vite=await createServer({root:process.cwd()+'/client',server:{host:'127.0.0.1',port:0},define:{
 'import.meta.env.VITE_SUPABASE_URL':JSON.stringify(stub),
 'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY':JSON.stringify('sb_publishable_ci_browser_fixture_only')
}});
let browser;
try{
 await vite.listen();
 const origin='http://127.0.0.1:'+vite.httpServer.address().port;
 browser=await chromium.launch({...(process.env.BROWSER_PATH?{executablePath:process.env.BROWSER_PATH}:{}),args:['--no-sandbox']});
 for(const width of [390,1360]){
  const context=await browser.newContext({viewport:{width,height:800}});
  try{
   let checks=0,evidenceReads=0, mode='retry';
   let releaseDelayed;
   const delayed=new Promise(resolve=>{releaseDelayed=resolve;});
   await context.addInitScript(({session,orgId})=>{
    localStorage.setItem('sb-stub-project-auth-token',JSON.stringify(session));
    sessionStorage.setItem('enerlectra.activeOrganizationId',orgId);
   },{session,orgId});
   await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    if(url.origin===stub&&path==='/auth/v1/user')return route.fulfill({json:user});
    if(url.origin!==origin)return route.abort();
    if(!path.startsWith('/api/'))return route.continue();
    assert.equal(req.method(),'GET');
    if(path==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:orgId,name:'Fixture solar',roles:['OWNER']}]}});
    if(path==='/api/organization/context')return route.fulfill({json:{organizationId:orgId,permissions,canManage:true,capabilityActivation:keys.map(key=>({key,state:'AVAILABLE',supportedWorkflows:[],missingWorkflows:[],explanation:'Fixture'})),operatingContext:{profileName:'Fixture',capabilities:keys,capabilityConfiguration:{},capabilityStatuses:{},policies:{}}}});
    if(path==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:orgId,capabilities:[],registry:{entries:keys.map(key=>({key,label:key,kind:'NATIVE',enabled:true,authorized:true,readiness:'AVAILABLE'})),connectionsVisible:false,connections:[]}}});
    if(path==='/api/capability-operations/PAYMENT_RECONCILIATION/records')return route.fulfill({json:{actorId:user.id,records:[{id:caseId,title:'Sample paid-but-off check',status:'OPEN',provider_key:'PAYGOPS',provider_transaction_reference:'TX-01',transaction_amount:150,currency:'ZMW',created_at:now}],total:1}});
    if(path==='/api'+payment+'/readiness'){
     checks++;
     assert.equal(req.headers()['x-organization-id'],orgId);
     if(mode==='retry'&&checks===1)return route.fulfill({status:503,json:{error:'Temporary unavailability'}});
     if(mode==='denied')return route.fulfill({status:403,json:{error:'Request denied'}});
     if(mode==='unavailable')return route.fulfill({json:{ready:false}});
     if(mode==='delayed')await delayed;
     return route.fulfill({json:{ready:true}});
    }
    if(path==='/api'+payment){
     evidenceReads++;
     assert.equal(req.headers()['x-organization-id'],orgId);
     return route.fulfill({json:{caseId,evidence:{source:'PAYGOPS',organizationId:orgId,payment:'RECORDED',credit:'POSTED_LINKED_REPAYMENT',settlement:'UNVERIFIED',deviceUnlock:'UNVERIFIED'},nextStep:{code:'CONFIRM_POWER_RESTORED',resolution:'OPEN'}}});
    }
    return route.fulfill({json:{organizationId:orgId,items:[],records:[],customers:[],sites:[],assets:[],members:[],imports:[]}});
   });
   const page=await context.newPage();
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   const panel=page.getByRole('region',{name:'PaygOps evidence'});
   const retry=panel.getByRole('button',{name:'Retry evidence check'});
   const check=panel.getByRole('button',{name:'Check PaygOps evidence'});
   const authEvent=(event,current=session)=>page.evaluate(({event,current})=>{
    const c=new BroadcastChannel('sb-stub-project-auth-token');
    c.postMessage({event,session:current});c.close();
   },{event,current});
   const readinessResponse=()=>page.waitForResponse(r=>new URL(r.url()).pathname==='/api'+payment+'/readiness');
   await page.goto(origin+'/workspace/capabilities/PAYMENT_RECONCILIATION?recordId='+caseId);
   await retry.waitFor();assert.equal(checks,1);
   await retry.click();await check.waitFor();assert.equal(checks,2);
   await check.click();await panel.getByText('Settlement and device unlock: Not verified.').waitFor();assert.equal(evidenceReads,1);

   let rechecked=readinessResponse();
   await authEvent('TOKEN_REFRESHED');
   assert.equal((await rechecked).status(),200);
   await check.waitFor();
   assert.equal(await panel.getByText('Settlement and device unlock: Not verified.').count(),0);

   mode='denied';rechecked=readinessResponse();await authEvent('SIGNED_IN');
   assert.equal((await rechecked).status(),403);
   await panel.waitFor({state:'hidden'});

   mode='unavailable';rechecked=readinessResponse();await authEvent('USER_UPDATED');
   assert.equal((await rechecked).status(),200);
   await panel.waitFor({state:'hidden'});

   mode='delayed';
   const request=page.waitForRequest(r=>new URL(r.url()).pathname==='/api'+payment+'/readiness');
   await authEvent('SIGNED_IN');await request;
   const pending=readinessResponse();
   await authEvent('SIGNED_IN',{...session,user:{...user,id:'56cffc77-ec9a-4df1-b432-26ddb7076dc8'}});
   await page.evaluate(otherOrg=>{
    sessionStorage.setItem('enerlectra.activeOrganizationId',otherOrg);
    window.dispatchEvent(new CustomEvent('enerlectra:organization-changed',{detail:otherOrg}));
   },otherOrg);
   releaseDelayed();await (await pending).finished();
   await panel.waitFor({state:'hidden'});
   assert.equal(await retry.count(),0);
   assert.equal(evidenceReads,1);
   assert.deepEqual(errors,[]);
   console.log('PaygOps readiness retry, auth recheck, unavailable and stale-scope rejection passed at '+width+'px');
  }finally{await context.close();}
 }
}finally{await browser?.close();await vite.close();}
