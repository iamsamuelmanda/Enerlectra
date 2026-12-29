#!/usr/bin/env node
// Exercises the production router and authenticated API boundary with synthetic records only.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const origin=process.env.BASE_URL||'http://127.0.0.1:4191';
const supabase=process.env.VITE_SUPABASE_URL||'https://stub-project.supabase.co';
const orgId='f659a22b-08c1-4ab5-927a-4ac56568786a';
const assetId='7a44cf17-9b42-4369-9b29-554e984d49c7';
const alertId='b4884359-ee94-4550-9dbe-88f97614e70b';
const alertPath='/workspace/capabilities/MONITORING?recordId='+alertId;
const alert={id:alertId,kind:'alert',title:'Inverter offline at North Clinic',detail:'Monitoring alert',status:'OPEN',href:alertPath};
const paymentId='a3799ff0-49ee-4d0c-884f-0877a4d2bbc5';
const siteId='f4baa332-b6d4-42c6-a661-bbf7c5db11fd';
const ellieId='0e17a742-2cc7-43e2-9ad5-897b9b38b29e';
const internalCitation='native:MONITORING:'+alertId;
const userEllieCopy='Why do I see '+internalCitation+'?';
const assistantRawCopy='Look at `'+internalCitation+'`. Business reference PAY-OLD-042.';
const assistantDisplayCopy='Look at monitoring alert. Business reference PAY-OLD-042.';
const exactAlertQuestion='What is the status and next step for monitoring alert '+alert.title+'?';
const exactAlertReply='Here’s the exact alert. Its current status and next step are below.';
const exactAlertNext='Assign this alert to someone who can investigate it.';
const customerId='270bbdc3-cc99-4349-9d27-90d0e74afe7c';
const sitePath='/workspace/capabilities/SITE_MANAGEMENT';
const assetPath=sitePath+'?assetId='+assetId;
const paymentPath='/workspace/capabilities/PAYMENT_RECONCILIATION?recordId='+paymentId;
const siteLink=sitePath+'?siteId='+siteId;
const customerPath='/workspace/customers/'+customerId;
const user={id:'79386309-8b53-4718-a16d-56159c57d568',aud:'authenticated',role:'authenticated',email:'fictional@example.com',app_metadata:{},user_metadata:{},created_at:'2026-01-01T00:00:00Z'};
const session={access_token:'qa-fixture-token',token_type:'bearer',expires_at:Math.floor(Date.now()/1000)+3600,refresh_token:'qa-fixture',user};
const when='2025-10-17T11:00:00Z';
const payment={id:paymentId,kind:'payment',title:'Old payment PAY-OLD-042',detail:'PAY-OLD-042',status:'open',href:paymentPath};
const qaTitle='QA Settlement 500', qaTransaction='QA-TXN-01', qaSettlement='QA-SET-01';
const qaPaymentId='cedbdcd5-6125-4d42-8645-05fa6997ebb8';
const qaPaymentPath='/workspace/capabilities/PAYMENT_RECONCILIATION?recordId='+qaPaymentId;
const qaPayment={...payment,id:qaPaymentId,title:qaTitle,detail:'Transaction ref: '+qaTransaction+' · Settlement ref: '+qaSettlement,href:qaPaymentPath};
const site={id:siteId,kind:'site',title:'North Clinic',detail:'Market Road',href:siteLink};
const customer={id:customerId,kind:'customer',title:'Sample Customer',detail:'Fictional record',href:customerPath};
const asset={id:assetId,kind:'asset',title:'Old inverter VX-004',detail:'SN-OLD-004',href:assetPath};
const activity={id:assetId,kind:'activity',title:'Recent inverter review',detail:'Equipment record',occurredAt:when,href:assetPath};
const browser=await chromium.launch({...(process.env.BROWSER_PATH?{executablePath:process.env.BROWSER_PATH}:{}),args:['--no-sandbox']});
let checks=0;
try {
for(const width of [390,1360]){
  const permissions=['organization.read','customer.read','asset.read','site.read','organization.manage','payments.manage','situation.read','recommendation.read','recommendation.generate'];
  const operationKeys=['SITE_MANAGEMENT','PAYMENT_RECONCILIATION','CUSTOMER_MANAGEMENT','MONITORING','COLLECTIONS','FIELD_SERVICE'];
  const registry=operationKeys.map(key=>({key,label:key.toLowerCase().replaceAll('_',' '),kind:'NATIVE',enabled:true,authorized:true,readiness:'AVAILABLE'}));
  const operatingContext={profileName:'Operations',capabilities:operationKeys,capabilityConfiguration:{},capabilityStatuses:{},policies:{}};
  const organization={id:orgId,name:'Search Fixture Solar',roles:['OPERATOR']};
  const context=await browser.newContext({viewport:{width,height:840}});
  await context.addInitScript(({key,value,orgId})=>{
    localStorage.setItem(key,JSON.stringify(value));
    sessionStorage.setItem('enerlectra.activeOrganizationId',orgId);
    if(window.speechSynthesis){
      window.speechSynthesis.speak=utterance=>{window.__qaEllieSpoken=utterance.text;};
    }
  },{key:'sb-'+new URL(supabase).hostname.split('.')[0]+'-auth-token',value:session,orgId});
  const calls=[];
  let ellieAsked=false;
  let alertAsked=false;
  let restrictAliases=false;
  let attemptedPartial=false;
  let completeOldQuery;
  const oldQueryGate=new Promise(resolve=>{completeOldQuery=resolve;});
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    if(path.startsWith('/auth/v1/'))return route.fulfill({json:user});
    if(url.origin!==origin)return route.abort();
    if(!path.startsWith('/api/'))return route.continue();
    calls.push({path,query:url.searchParams,org:req.headers()['x-organization-id']});
    if(path==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[organization]}});
    assert.equal(req.headers()['x-organization-id'],orgId);
    if(path==='/api/intelligence/ellie'&&req.method()==='POST'){
      const input=req.postDataJSON();
      assert.equal(input.recordLinks,true);
      if(input.message===exactAlertQuestion){
        alertAsked=true;
        return route.fulfill({json:{conversationId:ellieId,inference:{summary:exactAlertReply,rationale:''}}});
      }
      assert.equal(input.message,userEllieCopy);
      ellieAsked=true;
      return route.fulfill({json:{conversationId:ellieId,inference:{summary:assistantRawCopy,rationale:''}}});
    }
    assert.equal(req.method(),'GET');
    if(path==='/api/evidence/documents')return route.fulfill({json:{documents:[]}});
    if(path==='/api/intelligence/ellie/conversations')return route.fulfill({json:{conversations:[{id:ellieId,title:'Fixture chat',status:'ACTIVE',last_message_at:when}]}});
    if(path==='/api/intelligence/ellie/conversations/'+ellieId+'/messages'){
      return route.fulfill({json:{conversationId:ellieId,canProposeNative:true,messages:ellieAsked?[
        {id:'user-turn',role:'USER',content:userEllieCopy,metadata:{deliveryStatus:'COMPLETED'},created_at:when},
        {id:'assistant-turn',role:'ASSISTANT',content:assistantRawCopy,created_at:when,
          sources:[{kind:'MONITORING',id:alertId,title:'Sample live alert',status:'OPEN',updatedAt:when}]},
        ...(alertAsked?[
          {id:'alert-user-turn',role:'USER',content:exactAlertQuestion,metadata:{recordLookup:true,deliveryStatus:'COMPLETED'},created_at:when},
          {id:'alert-assistant-turn',role:'ASSISTANT',content:exactAlertReply,metadata:{recordLookup:true},created_at:when,
           sources:[{...alert,nextStep:exactAlertNext}]},
        ]:[]),
      ]:[]}});
    }
    if(path==='/api/organization/context')return route.fulfill({json:{organizationId:orgId,permissions,canManage:false,capabilityActivation:registry.map(({key})=>({key,state:'AVAILABLE',supportedWorkflows:[],missingWorkflows:[],explanation:'Fixture'})),operatingContext}});
    if(path==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:orgId,capabilities:[],registry:{entries:registry.map(entry=>!restrictAliases?entry:
        entry.key==='PAYMENT_RECONCILIATION'?{...entry,enabled:false}:
        ['COLLECTIONS','SITE_MANAGEMENT','FIELD_SERVICE'].includes(entry.key)?{...entry,authorized:false}:entry),connectionsVisible:false,connections:[]}}});
    if(path==='/api/workspace/search'){
      const q=url.searchParams.get('q');
      let results=[];
      if(q==='')results=restrictAliases?[]:[activity];
      else if(q==='old query'){await oldQueryGate;results=[{...asset,title:'Stale old-query result'}];}
      else if(q==='SN-OLD-004')results=[asset];
      else if(q==='PAY-OLD-042')results=[payment];
      else if([qaTitle,qaTransaction,qaSettlement].includes(q))results=[qaPayment];
      else if(q==='Inverter offline at North Clinic')results=[alert];
      else if(q==='North Clinic')results=[site];
      else if(q==='Sample Customer')results=[customer];
      else if(q==='retry') {
        if(!attemptedPartial){attemptedPartial=true;return route.fulfill({json:{results:[],partial:true}});}
        results=[asset];
      }
      return route.fulfill({json:{results,partial:false}});
    }
    if(path==='/api/resources/assets'){
      const assets=url.searchParams.get('recordId')===assetId?[{id:assetId,organization_id:orgId,site_id:siteId,customer_id:customerId,asset_type:'Inverter',manufacturer:'Old inverter',model:'VX-004',serial_number:'SN-OLD-004',status:'ACTIVE'}]:[];
      return route.fulfill({json:{assets,organizationId:orgId,total:assets.length,totalPages:1}});
    }
    if(path==='/api/resources/sites'){
      const sites=url.searchParams.get('recordId')===siteId?[{id:siteId,organization_id:orgId,customer_id:customerId,name:'North Clinic',address:'Market Road',status:'ACTIVE'}]:[];
      return route.fulfill({json:{sites,organizationId:orgId,total:sites.length,totalPages:1}});
    }
    if(path==='/api/resources/customers/'+customerId+'/overview')return route.fulfill({json:{organizationId:orgId,customer:{id:customerId,name:'Sample Customer',status:'ACTIVE',created_at:when},sites:[{id:siteId,name:'North Clinic',address:'Market Road',status:'ACTIVE',created_at:when}],assets:[],observations:[],situations:[],work:[],operations:[],permissions:{}}});
    if(path==='/api/resources/operations-history')return route.fulfill({json:{organizationId:orgId,targetId:url.searchParams.get('assetId')||url.searchParams.get('siteId'),history:url.searchParams.has('assetId')?[{id:paymentId,source:'MONITORING',title:'Old inverter alert activity',status:'OPEN',occurredAt:when,dueAt:null}]:[]}});
    if(path==='/api/capability-operations/MONITORING/records'){
      const records=url.searchParams.get('recordId')===alertId?[{id:alertId,title:alert.title,status:'OPEN',created_at:when}]:[];
      return route.fulfill({json:{records,page:1,pageSize:1,total:records.length}});
    }
    if(path==='/api/capability-operations/PAYMENT_RECONCILIATION/records'){
      const id=url.searchParams.get('recordId');
      const records=id===paymentId?[{id,title:payment.title,provider_transaction_reference:'PAY-OLD-042',status:'OPEN',created_at:when}]:
        id===qaPaymentId?[{id,title:qaTitle,provider_transaction_reference:qaTransaction,settlement_reference:qaSettlement,status:'OPEN',created_at:when}]:[];
      return route.fulfill({json:{records,page:1,pageSize:1,total:records.length}});
    }
    return route.fulfill({json:{organizationId:orgId,customers:[],items:[],records:[],history:[]}});
  });
  try{
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',message=>{if(message.text().includes('Encountered two children with the same key'))errors.push('Duplicate workspace header key');});
    await page.goto(origin+'/workspace');
    const trigger=page.getByRole('button',{name:'Search Enerlectra'});
    await trigger.click();
    const dialog=page.getByRole('dialog',{name:'Search Enerlectra'});
    const input=dialog.getByRole('textbox',{name:'Search by name, serial number, payment reference or alert title'});
    await dialog.getByRole('button',{name:/Recent inverter review/}).waitFor();checks++;
    await input.fill('old query');
    await page.waitForRequest(request=>new URL(request.url()).searchParams.get('q')==='old query');
    await input.fill('SN-OLD-004');
    await dialog.getByRole('button',{name:/Old inverter VX-004/}).waitFor();
    completeOldQuery();
    assert.equal(await dialog.getByText('Stale old-query result').count(),0);checks++;
    assert.equal(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth),true);checks++;
    await dialog.getByRole('button',{name:/Old inverter VX-004/}).click();
    await page.waitForURL(url=>url.pathname+url.search===assetPath);
    await page.getByRole('heading',{name:'Old inverter VX-004'}).waitFor();
    await page.getByRole('link',{name:'Old inverter alert activity'}).waitFor();
    assert.ok(calls.some(call=>call.path==='/api/resources/assets'&&call.query.get('recordId')===assetId));checks+=3;
    await page.getByRole('link',{name:'Open site'}).click();
    await page.waitForURL(url=>url.pathname+url.search===siteLink);
    await page.getByRole('heading',{name:'North Clinic'}).waitFor();checks+=2;
    await trigger.click();
    await input.fill('Sample Customer');
    await dialog.getByRole('button',{name:/Sample Customer/}).click();
    await page.waitForURL(url=>url.pathname===customerPath);
    await page.getByRole('heading',{name:'Sample Customer'}).waitFor();
    assert.equal(await page.getByRole('link',{name:/North Clinic/}).getAttribute('href'),siteLink);checks+=3;
    await trigger.click();
    await input.fill('PAY-OLD-042');
    await dialog.getByRole('button',{name:/Old payment PAY-OLD-042/}).click();
    await page.waitForURL(url=>url.pathname+url.search===paymentPath);
    await page.getByText('Old payment PAY-OLD-042',{exact:true}).waitFor();checks+=2;
    for(const term of [qaTitle,qaTransaction,qaSettlement]){
      await trigger.click();
      await input.fill(term);
      const match=dialog.getByRole('button',{name:/QA Settlement 500/});
      await match.getByText(qaPayment.detail,{exact:false}).waitFor();
      await match.click();
      await page.waitForURL(url=>url.pathname+url.search===qaPaymentPath);
      await page.getByText(qaTitle,{exact:true}).waitFor();
      assert.ok(calls.some(call=>call.path==='/api/capability-operations/PAYMENT_RECONCILIATION/records'&&call.query.get('recordId')===qaPaymentId));
      checks+=3;
    }
    await trigger.click();
    await input.fill(alert.title);
    await dialog.getByRole('button',{name:/Inverter offline at North Clinic/}).click();
    await page.waitForURL(url=>url.pathname+url.search===alertPath);
    await page.getByText(alert.title,{exact:true}).first().waitFor();
    assert.ok(calls.some(call=>call.path==='/api/capability-operations/MONITORING/records'&&call.query.get('recordId')===alertId));checks+=3;
    await trigger.click();
    await input.fill('not-a-match');
    await dialog.getByText('No matches. Try a customer name, site address, equipment serial, payment reference or alert title.',{exact:true}).waitFor();checks++;
    await input.fill('retry');
    await dialog.getByText('Some results could not be loaded.').waitFor();
    await dialog.getByRole('button',{name:'Try again'}).click();
    await dialog.getByRole('button',{name:/Old inverter VX-004/}).waitFor();checks+=2;
    await page.keyboard.press('Escape');
    assert.equal(await dialog.count(),0);
    assert.equal(await trigger.evaluate(node=>node===document.activeElement),true);checks+=2;
    await trigger.click();
    for(const phrase of ['payments','payment','check payments']){
      await input.fill(phrase);
      await dialog.getByRole('button',{name:/Payment reconciliation/}).waitFor();
      await dialog.getByRole('button',{name:/Payment follow-ups/}).waitFor();
      checks+=2;
    }
    for(const phrase of ['equipment','gear','systems']){
      await input.fill(phrase);
      const shortcut=dialog.getByRole('button',{name:/Sites and equipment/});
      await shortcut.waitFor();
      assert.equal(await shortcut.count(),1);
      checks++;
    }
    for(const phrase of ['book a visit','site visit']){
      await input.fill(phrase);
      await dialog.getByRole('button',{name:/Service & repair jobs/}).waitFor();
      checks++;
    }
    await dialog.getByRole('button',{name:/Service & repair jobs/}).click();
    await page.waitForURL(url=>url.pathname==='/workspace/capabilities/FIELD_SERVICE');
    checks++;
    await page.goto(origin+'/workspace/ellie');
    await page.waitForFunction(id=>document.querySelector('[aria-label="Choose a saved Ellie conversation"]')?.value===id,ellieId);
    await page.getByRole('textbox',{name:'Message Ellie'}).fill(userEllieCopy);
    await page.getByRole('button',{name:'Send',exact:true}).click();
    await page.getByText(assistantDisplayCopy,{exact:true}).waitFor();
    assert.equal(await page.getByText(assistantRawCopy,{exact:true}).count(),0);
    await page.getByText(userEllieCopy,{exact:true}).waitFor();
    const replyWithSource=page.locator('article.ellie-dialog-answer').filter({has:page.getByText(assistantDisplayCopy,{exact:true})});
    const supportingRecords=replyWithSource.locator('details.ellie-dispatch-evidence > summary');
    await supportingRecords.click();
    assert.equal(await replyWithSource.getByRole('link',{name:'Sample live alert'}).getAttribute('href'),alertPath);
    await page.getByRole('button',{name:'Create a request'}).waitFor();
    await page.getByRole('button',{name:'Listen',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.__qaEllieSpoken),assistantDisplayCopy);
    checks+=6;
    await page.getByRole('textbox',{name:'Message Ellie'}).fill(exactAlertQuestion);
    await page.getByRole('button',{name:'Send',exact:true}).click();
    await page.getByText(exactAlertReply,{exact:true}).waitFor();
    const exactReply=page.locator('article.ellie-dialog-answer').filter({has:page.getByText(exactAlertReply,{exact:true})});
    await exactReply.locator('details.ellie-dispatch-evidence > summary').click();
    const currentAlertLink=exactReply.getByRole('link',{name:alert.title,exact:true});
    assert.equal(await currentAlertLink.getAttribute('href'),alertPath);
    const parent=currentAlertLink.locator('..');
    await parent.getByText('Monitoring alert · open',{exact:true}).waitFor();
    await parent.getByText('Current next step: '+exactAlertNext,{exact:true}).waitFor();
    assert.equal(await parent.getByText(/follow-up|native:/i).count(),0);
    assert.equal(await page.getByRole('button',{name:'Create a request'}).count(),1,'exact alert lookup should not expose an action proposal');
    await currentAlertLink.click();
    await page.waitForURL(url=>url.pathname+url.search===alertPath);
    checks+=5;
    restrictAliases=true;
    await page.goto(origin+'/workspace');
    await trigger.click();
    await dialog.getByText('No recent activity to show. Search for a record to view its history.',{exact:true}).waitFor();checks++;
    await input.fill('x');
    await dialog.getByText('Type one more character to search records.',{exact:true}).waitFor();checks++;
    for(const phrase of ['payments','equipment','site visit']){
      await input.fill(phrase);
      await dialog.getByText(/No matches. Try/).waitFor();
      assert.equal(await dialog.getByRole('button',{name:/Payment reconciliation|Payment follow-ups|Sites and equipment|Service & repair jobs/}).count(),0);
      checks++;
    }
    assert.deepEqual(errors,[]);checks++;
  }finally{completeOldQuery();await context.close();}
}
}finally{await browser.close();}
console.log('Workspace search: '+checks+' browser checks passed on phone and desktop.');
