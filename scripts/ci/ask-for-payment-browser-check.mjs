#!/usr/bin/env node
// A business asks a customer to pay an amount owed, on phone and desktop: declined, asked again, paid. An unclear
// answer is retried as the same request, and test money is never called paid. Paying from the invoice settles the
// invoice. The workspace opens without queued reads, and Home's brief goes to Ellie. API replies are fixtures.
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
 const owed='7a2b7f6e-3a55-4c0e-9d0a-0c8a3a1f3f10',account='0b6c1d2e-4f5a-4b6c-8d7e-9f0a1b2c3d4e',second='8b3c8f7e-4b66-4d1f-8e1b-1d9b4b2f4f21',sent=[],requests=[],asked=[];let answer='',testMoney=false,left=500,canAsk=true,several=false,outstanding=2,allow,list;
 const allowed=new Promise(resolve=>{allow=resolve;}),listed=new Promise(resolve=>{list=resolve;});
 const obligation=()=>({id:owed,customer_id:user.id,description:'Invoice INV-0001',amount_due:500,amount_allocated:500-left,currency:'ZMW',status:left?'OPEN':'PAID',due_at:null,external_reference:null});
 const invoice=()=>({id:'5d1c2b3a-4e5f-4a6b-8c7d-0e1f2a3b4c5d',invoice_number:'INV-0001',customer_id:user.id,site_id:null,quote_id:null,status:'ISSUED',issue_date:'2026-12-01',due_date:'2026-12-20',currency:'ZMW',notes:null,subtotal:500,tax_total:0,total:500,collection_obligation_id:owed,void_reason:null,created_at:'2026-12-01',updated_at:'2026-12-01',paid:500-left,outstanding:left,paymentStatus:!left?'PAID':left<500?'PART_PAID':'UNPAID'});
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname;
  if(url.origin===authOrigin)return route.fulfill({json:user});
  if(url.origin!==origin)return route.abort();
  if(!path.startsWith('/api/'))return route.continue();
  if(req.method()==='GET')asked.push(path);
  if(path==='/api/onboarding/organizations')await listed;
  if(path==='/api/organization/context')await allowed;
  if(path==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:org,name:'Fixture',roles:['OWNER']}]}});
  if(path==='/api/organization/context')return route.fulfill({json:{organizationId:org,canManage:true,permissions,capabilityActivation:areas.map(key=>({key,state:'AVAILABLE',supportedWorkflows:[],missingWorkflows:[]})),operatingContext:{capabilities:areas,capabilityConfiguration:{},capabilityStatuses:Object.fromEntries(areas.map(key=>[key,'ENABLED'])),policies:{},profileConfiguration:{}}}});
  if(path==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:[area('CUSTOMER_MANAGEMENT','Customers'),area('COLLECTIONS','Payment follow-ups'),area('SALES','Quotes and invoices')],connections:[]}}});
  if(path==='/api/intelligence/ellie/brief')return route.fulfill({json:{organizationId:org,generatedAt:new Date().toISOString(),counts:{overduePaymentsCount:outstanding}}});
  if(path==='/api/sales/summary')return route.fulfill({json:{quotes:[],invoices:[invoice()],outstanding:left,canWrite:true, vat: { standard: 16, products: {}, choices: [{ code: 'A', label: 'Standard VAT, 16%', rate: 16 }, { code: 'C3', label: 'Zero-rated, 0%', rate: 0 }, { code: 'D', label: 'Exempt, no VAT', rate: 0 }] }}});
  if(path==='/api/sales/invoices/'+invoice().id)return route.fulfill({json:{invoice:invoice(),lines:[],creditNotes:[]}});
  if(path==='/api/capability-operations/invoices/'+invoice().id+'/payments')return route.fulfill({json:{enabled:false}});
  if(path==='/api/collections/obligations')return route.fulfill({json:{obligations:several?[obligation(),{...obligation(),id:second,description:'Invoice INV-0002',amount_due:40}]:[obligation()]}});
  if(path==='/api/collections/payment-options'){const one={options:!canAsk?[]:[{connectionId:account,name:'pawaPay',operators:['mtn','airtel'],testMoney}],amountLeft:left,currency:'ZMW',phone:'0973 456 789',requests};
   if(!several){assert.equal(url.searchParams.get('obligationId'),owed);return route.fulfill({json:one});}
   const ids=url.searchParams.get('obligationIds').split(',');return route.fulfill({json:{views:Object.fromEntries(ids.map(id=>[id,{...one,amountLeft:id===owed?500:40}]))}});}
  if(path==='/api/collections/obligations/'+owed+'/payment-requests'){const body=req.postDataJSON();sent.push(body);
   if(sent.length===1)return route.fulfill({status:500,json:{error:'The payment request could not be sent. Open this amount again to see whether it is waiting before you try again.',code:'PAYMENT_REQUEST_FAILED'}});
   requests.unshift({attemptId:'attempt-'+sent.length,amount:body.amount,currency:'ZMW',status:'PENDING',failureReason:null,operator:body.operator,phoneEnding:body.phone.slice(-3),testMoney,createdAt:new Date().toISOString()});
   return route.fulfill({status:202,json:{request:{attemptId:requests[0].attemptId,status:'pending',failureReason:null}}});}
  if(path.startsWith('/api/collections/payment-requests/')){assert.ok(path.endsWith(requests[0].attemptId+'/check'));
   if(answer){Object.assign(requests[0],{status:answer,failureReason:answer==='FAILED'?'INSUFFICIENT_BALANCE':null});if(answer==='SUCCEEDED'&&!testMoney)left-=requests[0].amount;}
   return route.fulfill({json:{request:{attemptId:requests[0].attemptId,status:answer?'final':'pending',failureReason:null,canStopWaiting:false}}});}
  assert.equal(req.method(),'GET',path);
  return route.fulfill({json:{organizationId:org,items:[],records:[],customers:[{id:user.id,organization_id:org,name:'Fixture Farm',status:'ACTIVE',phone:'0973 456 789'}],parties:[],relationshipTypes:[],groups:[],movements:[],locations:[],products:[],faulty:[],sites:[],counts:[],suppliers:[],orders:[],purchaseOrders:[],units:[],invoices:[],swaps:[],obligation:obligation(),attempts:[],allocations:[],events:[],reminders:[],messages:[],conversations:[],documents:[],total:0,page:1,pageSize:25,totalPages:1}});
 });
 const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
 page.setDefaultTimeout(20000);const open=()=>page.goto(origin+'/workspace/capabilities/COLLECTIONS?recordId='+owed),ask=page.getByRole('region',{name:'Ask for payment'});
 const button=name=>ask.getByRole('button',{name,exact:true});
 // Opening a work area asks for the workspaces, this workspace's access and its tools together, not one after another.
 await open();await assertSoon(()=>asked.includes('/api/organization/context')&&asked.includes('/api/workspace/capabilities'),'access and tools are asked for while the workspace list is on its way');
 assert.ok(!asked.includes('/api/collections/obligations'),'no records are asked for before access is confirmed');allow();list();
 await button('Ask for payment').click();
 // The number and its network are already filled in from the customer's record.
 assert.equal(await ask.getByLabel('Customer’s mobile money number').inputValue(),'0973 456 789');
 assert.equal(await ask.getByLabel('Network').inputValue(),'airtel');assert.equal(await ask.getByLabel('Amount (ZMW)').inputValue(),'500');
 await ask.getByLabel('Amount (ZMW)').fill('200');
 if(process.env.JOBS_SHOT_DIR)await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/ask-payment-'+width+'.png',fullPage:true});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scrolling');
 await button('Send request').click();await ask.getByRole('alert').getByText(/could not be sent/).waitFor();
 await button('Send request').click();await ask.getByText('Waiting for the customer to approve it on their phone').waitFor();
 assert.equal(sent.length,2);assert.equal(sent[0].requestKey,sent[1].requestKey,'an unclear answer is retried as the same request');
 assert.equal(await button('Ask again').count(),0,'no second request while one is waiting');
 await button('Check now').click();await ask.getByText('Still waiting for the customer.').waitFor();
 answer='FAILED';await button('Check now').click();await ask.getByText('Not paid. The customer didn’t have enough money.').waitFor();
 answer='';await button('Ask again').click();await ask.getByLabel('Amount (ZMW)').fill('200');await button('Send request').click();await button('Check now').waitFor();
 assert.notEqual(sent[2].requestKey,sent[1].requestKey,'asking again is a new request');
 answer='SUCCEEDED';await button('Check now').click();await ask.getByText(/^Paid ·/).waitFor();await page.getByText('ZMW 300.00 left to pay').waitFor();await button('Ask for the rest').waitFor();
 // Test money says so before and after, and changes nothing.
 testMoney=true;answer='';requests.length=0;await open();await button('Ask for payment').click();await ask.getByText('This is a test account. No real money will move and the balance won’t change.').waitFor();
 await button('Send request').click();await button('Check now').waitFor();answer='SUCCEEDED';await button('Check now').click();await ask.getByText(/^Test payment completed, no real money/).waitFor();await page.getByText('ZMW 300.00 left to pay').waitFor();
 // The rest is paid from the invoice itself, with Payment reconciliation switched off: it says so, and the invoice's
 // balance goes to nothing without reopening it.
 testMoney=false;answer='';requests.length=0;await page.goto(origin+'/workspace/capabilities/SALES');await page.getByRole('button',{name:'Invoices (1)'}).click();
 await page.getByRole('article').filter({hasText:'INV-0001'}).getByRole('button').first().click();
 await button('Ask for payment').click();assert.equal(await ask.getByLabel('Amount (ZMW)').inputValue(),'300');assert.equal(await ask.getByLabel('Network').inputValue(),'airtel');
 if(process.env.JOBS_SHOT_DIR)await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/ask-invoice-'+width+'.png',fullPage:true});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scrolling on the invoice');
 await button('Send request').click();await ask.getByText('Waiting for the customer to approve it on their phone').waitFor();
 answer='SUCCEEDED';await button('Check now').click();await ask.getByText(/^Paid ·/).waitFor();await page.getByText(/ZMW 0\.00 to collect/).waitFor();
 assert.equal(await page.getByText('Waiting for the customer to approve it on their phone').count(),0,'a paid request stops saying it is waiting');assert.equal(await button('Ask for payment').count(),0);
 if(process.env.JOBS_SHOT_DIR)await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/ask-invoice-paid-'+width+'.png',fullPage:true});
 left=500;requests.length=0;
 // A list of amounts owed asks about all of them in one go, and each keeps its own amount.
 several=true;asked.length=0;await page.goto(origin+'/workspace/capabilities/COLLECTIONS');
 await page.getByRole('article').filter({hasText:'INV-0002'}).getByRole('button',{name:'Ask for payment'}).click();
 assert.equal(await ask.getByLabel('Amount (ZMW)').inputValue(),'40');assert.equal(await page.getByRole('button',{name:'Ask for payment',exact:true}).count(),1);
 assert.equal(asked.filter(path=>path==='/api/collections/payment-options').length,1,'one question for the whole list');several=false;
 // Until Settings allows payment requests, nothing here offers them.
 canAsk=false;await open();await page.getByRole('button',{name:'Record a payment'}).waitFor();assert.equal(await ask.count(),0);
 // The brief hands what is outstanding to Ellie: the question is ready in the box, and only the person sends it.
 await page.goto(origin+'/workspace');await page.getByRole('link',{name:'Go through these with Ellie'}).click();
 const box=page.locator('textarea');await box.waitFor();assert.equal(await box.inputValue(),'What needs my attention today?');
 await assertSoon(()=>!new URL(page.url()).searchParams.has('prompt'),'the question is taken out of the address');
 if(process.env.JOBS_SHOT_DIR)await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/ask-ellie-'+width+'.png'});
 outstanding=0;await page.goto(origin+'/workspace');await page.getByRole('link',{name:'Open Ellie',exact:true}).waitFor();
 assert.deepEqual(errors,[]);await context.close();
}));}finally{await browser.close();}
console.log('PASS: a payment was asked for, declined, asked again and paid once, from the amount owed and from the invoice, on phone and desktop.');
