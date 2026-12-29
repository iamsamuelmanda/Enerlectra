#!/usr/bin/env node
// Real staff/customer screens against synthetic intercepted records. No messages or money.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const base=process.env.BASE_URL||'http://127.0.0.1:4191';assert.equal(new URL(base).hostname,'127.0.0.1');
const auth=process.env.VITE_SUPABASE_URL||'https://stub-project.supabase.co';
const storageKey='sb-'+new URL(auth).hostname.split('.')[0]+'-auth-token';
const id=n=>'aaaaaaaa-0000-4000-8000-'+String(n).padStart(12,'0');
const [org,customer,site,quoteId,linkId,invoiceId,installId,productId]=[1,2,3,4,5,6,7,8].map(id);
const user={id:id(9),aud:'authenticated',role:'authenticated',email:'owner@example.test',app_metadata:{},user_metadata:{}};
const session={access_token:'fixture-token',refresh_token:'fixture-refresh',expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user};
const permissions=['organization.read','organization.manage','payments.manage','sales.read','sales.write','customer.read','customer.write','site.read','site.write','work.read','work.execute','asset.read','stock.read','situation.read','communication.read','communication.send','relationship.read','relationship.write'];
const keys=['SALES','INSTALLATION','COLLECTIONS','CUSTOMER_MANAGEMENT','SITE_MANAGEMENT','STOCK','FIELD_SERVICE'];
const browser=await chromium.launch({...(process.env.BROWSER_PATH?{executablePath:process.env.BROWSER_PATH}:{}),args:['--no-sandbox']});
try{
 for(const width of [390,1280]){
  const staff=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
  const receiver=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
  const token='a'.repeat(43),version=new Date().toISOString(),expiresAt=new Date(Date.now()+86400000).toISOString();
  const quote={id:quoteId,status:'SENT',quote_number:'Q-FIXTURE',customer_id:customer,site_id:site,currency:'ZMW',
   total:250,subtotal:250,tax_total:0,valid_until:expiresAt.slice(0,10),updated_at:version};
  const lines=[{line_number:1,description:'Fixture inverter',quantity:1,unit_price:250,line_subtotal:250,line_tax:0,product_id:productId}];
  const invoice={id:invoiceId,status:'ISSUED',invoice_number:'INV-FIXTURE',quote_id:quoteId,customer_id:customer,site_id:site,currency:'ZMW',
    total:250,subtotal:250,tax_total:0,paid:0,outstanding:250,paymentStatus:'UNPAID',issue_date:version,due_date:expiresAt};
  let review=null,issued=0,invoices=0,handoffs=0,decisionCalls=0,quoteMessages=0,replyWindowOpen=false;
  const quoteContact=id(10),otherContact=id(11),quoteMessageId=id(12),prospectParty=id(14),prospectContact=id(15);
  let prospectQuote=null,prospectLines=[],prefillOnly=true;
  await staff.addInitScript(({storageKey,session,org})=>{
   localStorage.setItem(storageKey,JSON.stringify(session));
   sessionStorage.setItem('enerlectra.activeOrganizationId',org);
   Object.defineProperty(navigator,'share',{value:async data=>{window.fixtureShare=data.url;}});
  },{storageKey,session,org});
  await staff.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url()),p=u.pathname;
   if(u.origin===auth&&p.startsWith('/auth/v1/'))return route.fulfill({json:user});
   if(u.origin!==base)return route.abort();
   if(!p.startsWith('/api/'))return route.continue();
   const json=data=>route.fulfill({json:data});
   if(p==='/api/onboarding/organizations')return json({organizations:[{id:org,name:'Fixture Solar',roles:['OWNER']}]});
   if(p==='/api/organization/context')return json({organizationId:org,canManage:true,permissions,capabilityActivation:keys.map(key=>({key,state:'AVAILABLE',supportedWorkflows:[],missingWorkflows:[],explanation:'Synthetic fixture'})),
      operatingContext:{profileName:'Installer',capabilities:keys,capabilityConfiguration:{},capabilityStatuses:Object.fromEntries(keys.map(key=>[key,'ENABLED'])),policies:{}}});
   if(p==='/api/workspace/capabilities')return json({organizationId:org,capabilities:[],registry:{entries:keys.map(key=>({key,label:key,kind:'NATIVE',enabled:true,authorized:true,readiness:'AVAILABLE'})),connections:[],connectionsVisible:true}});
   if(p==='/api/resources/parties/'+prospectParty)return json({party:{id:prospectParty,display_name:'Fixture prospect',party_kind:'PERSON'},organizationId:org,relationships:[],associations:[]});
   if(p==='/api/resources/customers')return json({customers:(!prefillOnly||u.searchParams.get('recordId')===customer)?[{id:customer,name:'Fixture customer',status:'ACTIVE'}]:[],organizationId:org,total:1});
   if(p==='/api/resources/sites')return json({sites:(!prefillOnly||u.searchParams.get('recordId')===site)?[{id:site,name:'Fixture site',customer_id:customer,status:'ACTIVE'}]:[],organizationId:org,total:1,pages:1});
   if(p==='/api/stock/summary')return json({products:[],locations:[]});
   if(p==='/api/sales/summary')return json({quotes:[quote,...(prospectQuote?[prospectQuote]:[])],invoices:invoices?[invoice]:[],outstanding:invoices?250:0,canWrite:true});
   if(p==='/api/sales/quote-enquiry/'+id(16)){assert.equal(u.searchParams.get('prospectId'),prospectParty);return json({organizationId:org,enquiry:{id:id(16),channel:'WHATSAPP',text:'How much is a controller?',at:version}});}
   if(p==='/api/sales/quotes/'+quoteId)return json({quote,lines});
   if(prospectQuote&&p==='/api/sales/quotes/'+prospectQuote.id)return json({quote:prospectQuote,lines:prospectLines,enquiry:{id:id(16),channel:'WHATSAPP',text:'How much is a controller?',at:version}});
   if(p==='/api/sales/quotes'&&req.method()==='POST'){
     const b=req.postDataJSON();assert.equal(b.prospectPartyId,prospectParty);assert.equal(b.sourceEnquiryMessageId,id(16));assert.ok(!JSON.stringify(b).includes('How much is a controller?'));assert.ok(!('customerId' in b));assert.equal(prospectQuote,null);
     assert.equal(b.lines[0].description,'Replacement controller');assert.equal(b.lines[0].quantity,1);assert.equal(b.lines[0].unitPrice,100);
     prospectQuote={id:b.id,quote_number:'Q-PROSPECT',customer_id:null,prospect_party_id:prospectParty,prospectName:'Fixture prospect',site_id:null,status:'DRAFT',currency:'ZMW',total:100,subtotal:100,tax_total:0,updated_at:version};
     prospectLines=[{line_number:1,description:'Replacement controller',quantity:1,unit_price:100,tax_rate:0,line_subtotal:100,line_tax:0}];
     return json({quote:prospectQuote});
   }
   if(p.includes('/make-customer'))assert.fail('Do not convert a prospect just to prepare a quote');
   if(p==='/api/sales/invoices/'+invoiceId)return json({invoice,lines});
   if(p==='/api/sales/quotes/'+quoteId+'/customer-review'){
    if(req.method()==='GET')return json({reviews:review?[review]:[]});
    assert.deepEqual(req.postDataJSON(),{expectedVersion:version});issued++;
    review={id:linkId,quote_version:version,expires_at:expiresAt,revoked_at:null,decision:null};
    return json({review:{id:linkId,expiresAt},token});
   }
   if(p==='/api/sales/quotes/'+quoteId+'/customer-review/'+linkId+'/finalize'){
    assert.equal(review.decision,'APPROVED');assert.equal(invoices,0);
    assert.deepEqual(req.postDataJSON(),{});invoices++;
    review.finalized_invoice_id=invoiceId;quote.status='ACCEPTED';quote.updated_at=expiresAt;
    return json({invoice});
   }
   if(p==='/api/sales/quotes/'+quoteId+'/installation-handoff'){
    if(req.method()==='GET')return json({enabled:true,installationId:handoffs?installId:null,installations:[],payment:{currency:'ZMW',applied:0,outstanding:250,status:'OPEN'}});
    assert.equal(invoices,1);assert.equal(handoffs,0);
    assert.deepEqual(req.postDataJSON(),{siteId:site,expectedVersion:expiresAt,installationId:null,lineNumbers:[1]});
    handoffs++;return json({installationId:installId,duplicate:false});
   }
   if(p==='/api/capability-operations/INSTALLATION/records')return json({actorId:user.id,records:[{
    id:installId,customer_id:customer,site_id:site,title:'Installation for quote Q-FIXTURE',status:'OPEN',updated_at:version,created_at:version,
    details:{nativeQuoteHandoff:{quoteNumber:'Q-FIXTURE',equipment:[{lineNumber:1,description:'Fixture inverter',quantity:1}]}}
   }],total:1});

   if(p==='/api/communications/conversations')return json({conversations:[
     {kind:'CUSTOMER',key:'customer:'+customer+':WHATSAPP',customerId:customer,contactId:quoteContact,name:'Fixture customer',phone:'+260971234567',channels:['WHATSAPP'],replyContacts:{WHATSAPP:quoteContact},last:{text:'Please send the quote',direction:'INBOUND',channel:'WHATSAPP',status:'RECEIVED',at:version},needsReply:true},
     {kind:'CUSTOMER',key:'customer:'+id(99)+':WHATSAPP',customerId:id(99),contactId:otherContact,name:'Other customer',phone:'+260971234568',channels:['WHATSAPP'],replyContacts:{WHATSAPP:otherContact},last:{text:'Hello',direction:'INBOUND',channel:'WHATSAPP',status:'RECEIVED',at:version},needsReply:true},
     {kind:'PROSPECT',key:'prospect:'+prospectParty+':WHATSAPP',customerId:null,prospectPartyId:prospectParty,contactId:prospectContact,name:'Fixture prospect',phone:'+260971234569',channels:['WHATSAPP'],replyContacts:{WHATSAPP:prospectContact},last:{text:'How much is a controller?',direction:'INBOUND',channel:'WHATSAPP',status:'RECEIVED',at:version},needsReply:true,topics:['ENQUIRY']},
   ]});
   if(p==='/api/communications/messages'){
     assert.equal(u.searchParams.get('channel'),'WHATSAPP');
     if(u.searchParams.get('contactId')===prospectContact)return json({messages:[{id:id(16),direction:'INBOUND',channel:'WHATSAPP',text_body:'How much is a controller?',occurred_at:version,delivery_status:'RECEIVED'}]});
     assert.equal(u.searchParams.get('contactId'),quoteContact);
     return json({messages:[{id:id(13),direction:'INBOUND',channel:'WHATSAPP',occurred_at:new Date(Date.now()-(replyWindowOpen?3600000:48*3600000)).toISOString()}]});
   }
   if(p==='/api/communications/whatsapp/send'){
     assert.equal(quoteMessages++,0);
     const body=req.postDataJSON();
     assert.equal(body.contactId,quoteContact);
     assert.equal(body.idempotencyKey,'quote-review:'+linkId);
     assert.equal(body.textBody,'Please review quote Q-FIXTURE: '+base+'/quote-review#'+token);
     return json({message:{id:quoteMessageId,delivery_status:'SENT'}});
   }
   if(p.includes('whatsapp/send')||p.includes('settlement')||p.includes('charge'))assert.fail('Unexpected external action '+p);
   return json({organizationId:org,items:[],records:[],customers:[],sites:[],assets:[],parties:[],members:[],imports:[],visits:[],total:0});
  });
  const sharePage=await staff.newPage();
  // A customer outside the initial list is resolved by exact ID from both quick actions.
  const fromCustomer='?start=1&customerId='+customer+'&siteId='+site;
  await sharePage.goto(base+'/workspace/capabilities/SALES'+fromCustomer,{waitUntil:'domcontentloaded'});
  await sharePage.getByRole('heading',{name:'Write a quote'}).waitFor();
  const quoteCustomer=sharePage.getByRole('combobox',{name:/^Customer/});
  await quoteCustomer.getByRole('option',{name:'Fixture customer'}).waitFor({state:'attached'});
  assert.equal(await quoteCustomer.inputValue(),customer);
  const quoteSite=sharePage.getByRole('combobox',{name:'Site',exact:true});
  await quoteSite.getByRole('option',{name:'Fixture site'}).waitFor({state:'attached'});assert.equal(await quoteSite.inputValue(),site);
  await sharePage.goto(base+'/workspace/capabilities/FIELD_SERVICE'+fromCustomer+'&title=Service%20job',{waitUntil:'domcontentloaded'});
  const visitForm=sharePage.locator('#native-create-record');
  const visitCustomer=visitForm.getByRole('combobox',{name:/^Customer/});
  await visitCustomer.getByRole('option',{name:'Fixture customer'}).waitFor({state:'attached'});assert.equal(await visitCustomer.inputValue(),customer);
  const visitSite=visitForm.getByRole('combobox',{name:/^Location/});
  await visitSite.getByRole('option',{name:'Fixture site'}).waitFor({state:'attached'});assert.equal(await visitSite.inputValue(),site);
  prefillOnly=false;
  await sharePage.goto(base+'/workspace/capabilities/SALES',{waitUntil:'domcontentloaded'});
  await sharePage.getByRole('button',{name:'Open',exact:true}).click();
  const staffReview=sharePage.getByRole('region',{name:'Customer quote approval'});
  await staffReview.getByRole('button',{name:'Create review link'}).click();
  const url=await staffReview.getByLabel('Private review link').inputValue();
  assert.equal(new URL(url).hash,'#'+token);assert.equal(new URL(url).search,'');
  await staffReview.getByRole('button',{name:'Share on WhatsApp or copy link'}).click();
  assert.equal(await sharePage.evaluate(()=>window.fixtureShare),url);
  assert.equal(issued,1);
  await staffReview.getByRole('button',{name:'Find linked business WhatsApp chat'}).click();
  await staffReview.getByRole('alert').filter({hasText:'reply window is closed'}).waitFor();
  assert.equal(quoteMessages,0);
  replyWindowOpen=true;
  await staffReview.getByRole('button',{name:'Find linked business WhatsApp chat'}).click();
  await staffReview.getByText(/Fixture customer · \+260971234567/).waitFor();
  assert.equal(quoteMessages,0,'Checking the recipient must not send the quote.');
  await staffReview.getByRole('button',{name:'Send review link from business WhatsApp'}).click();
  await staffReview.getByText('Business WhatsApp: Sent',{exact:false}).waitFor();
  assert.equal(quoteMessages,1);
  assert.equal(await staffReview.getByRole('button',{name:'Send review link from business WhatsApp'}).count(),0);
  await receiver.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url());
   if(u.origin!==base)return route.abort();
   if(u.pathname.startsWith('/api/')){
    assert.equal(req.method(),'POST');assert.ok(!req.url().includes(token));assert.ok(!req.headers().authorization);
    assert.equal(req.postDataJSON().token,token);
    if(u.pathname.endsWith('/resolve'))return route.fulfill({json:{businessName:'Fixture Solar',quoteNumber:'Q-FIXTURE',currency:'ZMW',
      total:250,subtotal:250,tax:0,expiresAt,lines:[{description:'Fixture inverter',quantity:1,unitPrice:250,lineTotal:250}]}});
    assert.equal(u.pathname,'/api/public/quote-review/decide');
    assert.deepEqual(req.postDataJSON(),{token,decision:'APPROVED',name:'Fixture customer'});
    decisionCalls++;
    review={...review,decision:'APPROVED',decided_at:version,decided_by_name:'Fixture customer'};
    return route.fulfill({json:{decision:'APPROVED',decidedAt:version}});
   }
   return route.continue();
  });
  const customerPage=await receiver.newPage();
  await customerPage.goto(url,{waitUntil:'domcontentloaded'});
  await customerPage.getByRole('heading',{name:'Fixture Solar'}).waitFor();
  assert.equal(new URL(customerPage.url()).hash,'');
  await customerPage.getByRole('button',{name:'Approve this quote'}).click();
  await customerPage.getByLabel('Your name').fill('Fixture customer');
  await customerPage.getByRole('button',{name:'Confirm approval'}).click();
  await customerPage.getByRole('heading',{name:'Approval recorded'}).waitFor();
  assert.equal(decisionCalls,1);assert.equal(invoices,0);assert.equal(handoffs,0);
  await staffReview.getByRole('button',{name:'Check for customer response'}).click();
  await staffReview.getByText(/name supplied/).waitFor();
  assert.equal(await sharePage.getByRole('button',{name:'Accept and raise invoice',exact:true}).count(),0);
  await staffReview.getByRole('button',{name:'Raise invoice from customer approval'}).click();
  await sharePage.getByText(/INVOICE INV-FIXTURE/).waitFor();
  assert.equal(invoices,1);assert.equal(handoffs,0);
  // Continue immediately from the newly raised invoice, instead of navigating back
  // to Sales. The shortcut must use the accepted quote's existing linked handoff.
  await sharePage.getByRole('button',{name:'Plan installation',exact:true}).click();
  const handoff=sharePage.getByRole('region',{name:'Handoff to Installation'});
  await handoff.waitFor();
  assert.equal(await handoff.evaluate(el=>el===document.activeElement),true,'Plan installation focuses the handoff');
  assert.ok(sharePage.url().includes('/workspace/capabilities/SALES'));
  assert.equal(handoffs,0,'Planning must not create an unlinked installation');
  await handoff.getByText(/ZMW 0.00 applied · ZMW 250.00 outstanding/).waitFor();
  await handoff.getByText(/This quote has no deposit rule/).waitFor();
  await handoff.getByRole('checkbox',{name:/Fixture inverter/}).check();
  await handoff.getByLabel('Installation order').selectOption('new');
  await handoff.getByRole('checkbox',{name:/checked this customer/}).check();
  await handoff.getByRole('button',{name:'Hand off to Installation'}).click();
  await handoff.getByRole('link',{name:'Open the linked installation'}).click();
  await sharePage.waitForURL(u=>u.searchParams.get('recordId')===installId);
  const nativeEquipment=sharePage.getByRole('region',{name:'Equipment handed off from Sales'});
  await sharePage.getByText(/Accepted quote/).first().click();
  await nativeEquipment.getByText('1 × Fixture inverter').waitFor();
  assert.equal(handoffs,1);assert.equal(invoices,1);
  // An actual enquiry in the existing inbox can become a quotation without
  // first inventing a customer, and the original prospect identity stays on it.
  await sharePage.goto(base+'/workspace/messages',{waitUntil:'domcontentloaded'});
  await sharePage.getByRole('region',{name:'Conversations'}).getByRole('button').filter({hasText:'Fixture prospect'}).click();
  const prospective=sharePage.getByRole('region',{name:'Conversation with Fixture prospect'});
  await prospective.getByRole('button',{name:'Prepare quote'}).click();
  await sharePage.getByText('Their existing contact stays a prospect until the quote is accepted.').waitFor();
  await sharePage.getByRole('complementary',{name:'Original enquiry'}).getByText('How much is a controller?').waitFor();
  await sharePage.getByLabel('Description',{exact:false}).first().fill('Replacement controller');
  await sharePage.getByLabel('Unit price',{exact:false}).first().fill('100');
  await sharePage.getByLabel('VAT %',{exact:true}).fill('0');
  await sharePage.getByRole('button',{name:'Save quote',exact:true}).click();
  await sharePage.getByText('Prospect — not a customer yet',{exact:true}).waitFor();
  await sharePage.getByRole('complementary',{name:'Original enquiry'}).getByText('How much is a controller?').waitFor();
  assert.equal(prospectQuote.prospect_party_id,prospectParty);assert.equal(prospectQuote.customer_id,null);assert.equal(invoices,1);
  await Promise.all([staff.close(),receiver.close()]);
 }
 console.log('Native quote review browser check passed: staff sharing, customer approval, explicit invoice and linked Installation on phone and desktop.');
} finally {await browser.close();}
