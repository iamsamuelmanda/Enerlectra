#!/usr/bin/env node
// A business asks a customer to pay from the amount owed; the workspace opens without queued reads; and Home's brief
// hands what is outstanding to Ellie. Phone and desktop. API replies are fixtures.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const origin=process.env.BASE_URL;assert.equal(new URL(origin).hostname,'127.0.0.1');
const authOrigin=process.env.VITE_SUPABASE_URL;
const key='sb-'+new URL(authOrigin).hostname.split('.')[0]+'-auth-token',org='330b7a3b-7ff1-4df3-a26f-cf5237811089';
const user={id:'5360a776-a1c4-4314-a479-96cd70dd6c58',email:'owner@example.invalid',aud:'authenticated'};
const session={access_token:'fixture-only',refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3600,user};
const permissions=['organization.read','organization.manage','payments.manage','sales.read','sales.write','recommendation.read','recommendation.generate','customer.read','customer.write','relationship.read'];
const area=(name,label)=>({kind:'NATIVE',key:name,label,authorized:true,enabled:true,readiness:'AVAILABLE'});
const areas=['CUSTOMER_MANAGEMENT','COLLECTIONS','SALES'];
async function assertSoon(ok,message){for(let i=0;i<150;i++){if(ok())return;await new Promise(resolve=>setTimeout(resolve,100));}assert.fail(message);}
const browser=await chromium.launch({args:['--no-sandbox']});
try{await Promise.all([360,1280].map(async width=>{
 const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
 await context.addInitScript(({key,session,org})=>{localStorage.setItem(key,JSON.stringify(session));sessionStorage.setItem('enerlectra.activeOrganizationId',org);},{key,session,org});
 const owed='7a2b7f6e-3a55-4c0e-9d0a-0c8a3a1f3f10',account='0b6c1d2e-4f5a-4b6c-8d7e-9f0a1b2c3d4e',sent=[],requests=[],asked=[];let testMoney=false,canAsk=true,outstanding=2,answer='pending',allow,list;
 const allowed=new Promise(resolve=>{allow=resolve;}),listed=new Promise(resolve=>{list=resolve;});
 const obligation=()=>({id:owed,customer_id:user.id,description:'Invoice INV-0001',amount_due:500,amount_allocated:0,currency:'ZMW',status:'OPEN',due_at:null,external_reference:null});
 const invoice=()=>({id:'5d1c2b3a-4e5f-4a6b-8c7d-0e1f2a3b4c5d',invoice_number:'INV-0001',customer_id:user.id,site_id:null,quote_id:null,status:'ISSUED',issue_date:'2026-12-01',due_date:'2026-12-20',currency:'ZMW',notes:null,subtotal:500,tax_total:0,total:500,collection_obligation_id:owed,void_reason:null,created_at:'2026-12-01',updated_at:'2026-12-01',paid:0,outstanding:500,paymentStatus:'UNPAID'});
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname;
  if(url.origin===authOrigin)return route.fulfill({json:user});
  if(url.origin!==origin)return route.abort();
  if(!path.startsWith('/api/'))return route.continue();
  if(req.method()==='GET')asked.push(path);
  if(path==='/api/onboarding/organizations'){await listed;return route.fulfill({json:{organizations:[{id:org,name:'Fixture',roles:['OWNER']}]}});}
  if(path==='/api/organization/context'){await allowed;return route.fulfill({json:{organizationId:org,canManage:true,permissions,capabilityActivation:areas.map(key=>({key,state:'AVAILABLE',supportedWorkflows:[],missingWorkflows:[]})),operatingContext:{capabilities:areas,capabilityConfiguration:{},capabilityStatuses:Object.fromEntries(areas.map(key=>[key,'ENABLED'])),policies:{},profileConfiguration:{}}}});}
  if(path==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:[area('CUSTOMER_MANAGEMENT','Customers'),area('COLLECTIONS','Payment follow-ups'),area('SALES','Quotes and invoices')],connections:[]}}});
  if(path==='/api/intelligence/ellie/brief')return route.fulfill({json:{organizationId:org,generatedAt:new Date().toISOString(),counts:{overduePaymentsCount:outstanding}}});
  if(path==='/api/sales/summary')return route.fulfill({json:{quotes:[],invoices:[invoice()],outstanding:500,canWrite:true}});
  if(path==='/api/sales/invoices/'+invoice().id)return route.fulfill({json:{invoice:invoice(),lines:[],creditNotes:[]}});
  if(path==='/api/collections/obligations')return route.fulfill({json:{obligations:[obligation()]}});
  if(path==='/api/integrations/connections')return route.fulfill({json:{organizationId:org,connections:[{id:account,display_name:'pawaPay',provider_key:'PAWAPAY_MOBILE_MONEY',status:'ACTIVE',access_scopes:{read:true,proposed_write:canAsk},configuration:{account_verified:true,environment:testMoney?'sandbox':'production',enabled_operators:['mtn','airtel']}}]}});
  const payments='/api/integrations/connections/'+account+'/pawapay/collections';
  if(path===payments&&req.method()==='POST'){const body=req.postDataJSON();sent.push(body);
   if(sent.length===1)return route.fulfill({status:502,json:{error:'We could not confirm the request with pawaPay. Try again.',code:'PAWAPAY_UNCONFIRMED'}});
   requests.unshift({reference:'payment-'+sent.length,amount:body.amountZmw,currency:'ZMW',phone:body.phone,operator:body.operator,status:'pending',provider_reference:null,failure_reason:null,initiated_at:new Date().toISOString()});
   return route.fulfill({status:201,json:{reference:requests[0].reference,status:'pending',providerReference:null,failureReason:null}});}
  if(path===payments)return route.fulfill({json:{collections:requests,environment:'production'}});
  if(path.startsWith(payments+'/')){Object.assign(requests[0],{status:answer,failure_reason:answer==='failed'?'INSUFFICIENT_BALANCE':null});return route.fulfill({json:{collection:requests[0],providerStatus:null,foundAtProvider:true,mismatch:null}});}
  assert.equal(req.method(),'GET',path);
  return route.fulfill({json:{organizationId:org,items:[],records:[],customers:[{id:user.id,organization_id:org,name:'Fixture Farm',status:'ACTIVE',phone:'0973 456 789'}],parties:[],relationshipTypes:[],groups:[],movements:[],locations:[],products:[],faulty:[],sites:[],counts:[],suppliers:[],orders:[],purchaseOrders:[],units:[],invoices:[],swaps:[],obligation:obligation(),attempts:[],allocations:[],events:[],reminders:[],messages:[],conversations:[],documents:[],total:0,page:1,pageSize:25,totalPages:1}});
 });
 const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(20000);
 // Opening a work area asks for the workspaces, this workspace's access and its tools together, not one after another.
 await page.goto(origin+'/workspace/capabilities/COLLECTIONS?recordId='+owed);
 await assertSoon(()=>asked.includes('/api/organization/context')&&asked.includes('/api/workspace/capabilities'),'access and tools are asked for while the workspace list is on its way');
 assert.ok(!asked.includes('/api/collections/obligations'),'no records are asked for before access is confirmed');
 allow();list();
 const ask=page.getByRole('region',{name:'Ask for payment'}),history=page.getByRole('region',{name:'Payment requests'}),button=name=>ask.getByRole('button',{name,exact:true});
 await button('Ask for payment').click();
 // The number, its network and the amount left are already filled in from the customer's record.
 assert.equal(await ask.getByLabel('Customer’s mobile money number').inputValue(),'0973 456 789');
 assert.equal(await ask.getByLabel('Network').inputValue(),'airtel');assert.equal(await ask.getByLabel('Amount (ZMW)').inputValue(),'500');
 await ask.getByLabel('Amount (ZMW)').fill('200');
 if(process.env.JOBS_SHOT_DIR)await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/ask-payment-'+width+'.png',fullPage:true});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scrolling');
 await button('Send request').click();await ask.getByText(/could not confirm/).waitFor();
 await button('Send request').click();await history.getByText('Waiting for the customer to approve it on their phone').waitFor();
 assert.equal(sent.length,2);assert.equal(sent[0].requestKey,sent[1].requestKey,'an unclear answer is retried as the same request');
 assert.deepEqual({...sent[1],requestKey:''},{requestKey:'',amountZmw:200,phone:'260973456789',operator:'airtel'});
 // Nobody is asked twice while a request is still waiting on their phone.
 await button('Ask for payment').click();await ask.getByText('A request is already waiting on this phone.').waitFor();assert.ok(await button('Send request').isDisabled());await button('Cancel').click();
 await history.getByRole('button',{name:'Check now'}).click();await history.getByText('Still waiting for the customer.').waitFor();
 answer='failed';await history.getByRole('button',{name:'Check now'}).click();await history.getByText('Not paid. The customer didn’t have enough money.').waitFor();
 answer='successful';await button('Ask for payment').click();await button('Send request').click();await history.getByRole('button',{name:'Check now'}).click();
 await history.getByText('Paid. Record it on the amount owed').waitFor();assert.notEqual(sent[2].requestKey,sent[1].requestKey,'asking again is a new request');
 if(process.env.JOBS_SHOT_DIR)await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/ask-payment-history-'+width+'.png',fullPage:true});
 // The same request can be made from the invoice itself.
 await page.goto(origin+'/workspace/capabilities/SALES');await page.getByRole('button',{name:'Invoices (1)'}).click();
 await page.getByRole('article').filter({hasText:'INV-0001'}).getByRole('button').first().click();
 await button('Ask for payment').click();assert.equal(await ask.getByLabel('Amount (ZMW)').inputValue(),'500');assert.equal(await ask.getByLabel('Network').inputValue(),'airtel');
 if(process.env.JOBS_SHOT_DIR)await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/ask-invoice-'+width+'.png',fullPage:true});
 await button('Send request').click();await ask.getByText('Sent. The customer approves it on their phone.').waitFor();assert.equal(sent.length,4);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scrolling on the invoice');
 answer='successful';Object.assign(requests[0],{status:'successful'});await page.goto(origin+'/workspace/capabilities/COLLECTIONS?recordId='+owed);
 // Test money says so, and is never called paid.
 testMoney=true;await page.reload();await history.getByText('Test payment completed, no real money').first().waitFor();assert.equal(await history.getByText(/^Paid\./).count(),0);
 await button('Ask for payment').click();await ask.getByText('This is a test account. No real money will move.').waitFor();
 // Until Settings allows payment requests, nothing here offers them.
 canAsk=false;await page.reload();await page.getByRole('button',{name:'Record a payment'}).waitFor();assert.equal(await ask.count(),0);
 // The brief hands what is outstanding to Ellie: the question is ready in the box, and only the person sends it.
 await page.goto(origin+'/workspace');await page.getByRole('link',{name:'Go through these with Ellie'}).click();
 const box=page.locator('textarea');await box.waitFor();assert.equal(await box.inputValue(),'What needs my attention today?');
 await assertSoon(()=>!new URL(page.url()).searchParams.has('prompt'),'the question is taken out of the address');
 if(process.env.JOBS_SHOT_DIR)await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/ask-ellie-'+width+'.png'});
 outstanding=0;await page.goto(origin+'/workspace');await page.getByRole('link',{name:'Open Ellie',exact:true}).waitFor();
 assert.deepEqual(errors,[]);await context.close();
}));}finally{await browser.close();}
console.log('PASS: payment asked for from the amount owed, access and tools read together, and the brief handed to Ellie, on phone and desktop.');
