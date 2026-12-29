#!/usr/bin/env node
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const origin = process.env.BASE_URL;
const supabase = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
if (!origin) throw new Error('BASE_URL is required');
const organizationId = '2aa11111-0000-4000-8000-000000000001';
const messageId = '2aa11111-0000-4000-8000-000000000002';
const wrongMessageId = '2aa11111-0000-4000-8000-000000000003';
const deniedMessageId = '2aa11111-0000-4000-8000-000000000004';
const caseId = '2aa11111-0000-4000-8000-000000000005';
const unlinkedMessageId = '2aa11111-0000-4000-8000-000000000006';
const errorMessageId = '2aa11111-0000-4000-8000-000000000007';
const user = {id:'2aa11111-0000-4000-8000-000000000008',aud:'authenticated',role:'authenticated',email:'fixture@example.invalid',app_metadata:{},user_metadata:{},created_at:'2026-01-01T00:00:00Z'};
const session = {access_token:'fixture',token_type:'bearer',expires_at:Math.floor(Date.now()/1000)+3600,refresh_token:'fixture',user};
const organization = {id:organizationId,name:'Sample Support',roles:['OPERATOR']};
const link = {caseId,title:'Exact inverter case',status:'WAITING_CUSTOMER'};
let checks = 0;
const browser = await chromium.launch({...(process.env.BROWSER_PATH ? {executablePath:process.env.BROWSER_PATH}:{}),args:['--no-sandbox']});
try {
  for (const width of [390, 1360]) {
    const context = await browser.newContext({viewport:{width,height:840}});
    try {
      await context.addInitScript(({ key, value, org })=>{
        localStorage.setItem(key,JSON.stringify(value));
        sessionStorage.setItem('enerlectra.activeOrganizationId',org);
      },{ key:'sb-'+new URL(supabase).hostname.split('.')[0]+'-auth-token',value:session,org:organizationId });
      const calls = [];
      let failOnce = true;
      const question = 'What does dispatch require?';
      let release, sends = 0, answered = false, stalled = false;
      const hold = new Promise(resolve => { release = resolve; });
      await context.route('**/*', route => {
        const req = route.request(), url = new URL(req.url()), p = url.pathname;
        if (p.startsWith('/auth/v1/')) return route.fulfill({json:user});
        if (url.origin !== origin) return route.abort();
        if (!p.startsWith('/api/')) return route.continue();
        calls.push({method:req.method(),path:p});
        if (p === '/api/onboarding/organizations') return route.fulfill({json:{organizations:[organization]}});
        assert.equal(req.headers()['x-organization-id'],organizationId);
        if (p === '/api/organization/context') return route.fulfill({json:{organizationId,permissions:['organization.read','recommendation.read','recommendation.generate','customer.read','communication.read'],canManage:false,capabilityActivation:[],operatingContext:{profileName:'Support',capabilities:['CUSTOMER_SUPPORT'],capabilityConfiguration:{},capabilityStatuses:{},policies:{}}}});
        if (p === '/api/workspace/capabilities') return route.fulfill({json:{organizationId,capabilities:[],registry:{entries:[],connectionsVisible:false,connections:[]}}});
        if (p === '/api/intelligence/ellie/conversations' && req.method()==='POST')
          return route.fulfill({json:{conversation:{id:caseId,title:question}}});
        if (p === '/api/intelligence/ellie' && req.method()==='POST') {
          sends++;
          if (sends === 3) return route.fulfill({status:502,body:''});
          if (sends === 4) {
            assert.equal(req.postDataJSON().retryMessageId,errorMessageId);
            return route.fulfill({json:{}});
          }
          if (sends > 1) return route.fulfill({status:400,json:{error:'Test send rejected'}});
          return hold.then(()=>{answered=true;return route.fulfill({json:{}});});
        }
        if (p === '/api/intelligence/ellie/conversations/'+caseId+'/messages')
          return route.fulfill({json:{messages:answered ? [
            {id:messageId,role:'USER',content:question},
            {id:wrongMessageId,role:'ASSISTANT',content:'A technician and appointment.'},
            ...(sends >= 3 ? [{id:errorMessageId,role:'USER',content:'What happens next?',
              metadata:{deliveryStatus:sends===4?'COMPLETED':'PENDING',retryStalled:stalled}}] : []),
            ...(sends===4 ? [{id:unlinkedMessageId,role:'ASSISTANT',content:'The technician accepts.',metadata:{attentionList:true},
              sources:[{id:caseId,kind:'record',title:'Attention case',status:'OPEN',updatedAt:null,href:'/workspace/capabilities/CUSTOMER_SUPPORT?recordId='+caseId}]}] : [])
          ] : []}});
        if (p === '/api/intelligence/ellie/conversations') return route.fulfill({json:{conversations:[]}});
        const id = p.match(/^\/api\/communications\/messages\/([^/]+)\/support-links$/)?.[1];
        if (id) {
          assert.equal(req.method(),'GET');
          if (id === deniedMessageId) return route.fulfill({status:403,json:{error:'Read unavailable'}});
          if (id === wrongMessageId) return route.fulfill({json:{organizationId:'foreign-org',messageId:id,links:[{...link,title:'Foreign tenant case'}]}});
          if (id === unlinkedMessageId) return route.fulfill({json:{organizationId,messageId:id,links:[]}});
          if (id === errorMessageId && failOnce) { return route.fulfill({status:503,json:{error:'Temporarily unavailable'}}); }
          return route.fulfill({json:{organizationId,messageId:id,links:[link]}});
        }
        return route.fulfill({json:{organizationId,items:[],documents:[]}});
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e=>errors.push(e.message));
      const open = id=>page.goto(origin+'/workspace/ellie?messageId='+id);
      const panel = page.getByRole('complementary',{name:'Message context'});
      await open(messageId);
      const exact = panel.getByRole('link',{name:'Exact inverter case'});
      await exact.waitFor();
      assert.equal(await exact.getAttribute('href'),'/workspace/capabilities/CUSTOMER_SUPPORT?recordId='+caseId);
      await panel.getByText('waiting customer',{exact:true}).waitFor();
      await panel.getByText(/doesn’t verify what the message claims/).waitFor();
      checks += 3;
      await panel.getByRole('link',{name:'Clear message context'}).click();
      await panel.waitFor({state:'hidden'}); checks++;
      await open(wrongMessageId);
      await panel.getByText(/isn’t available to look up/).waitFor();
      assert.equal(await panel.getByText('Foreign tenant case').count(),0); checks++;
      await open(deniedMessageId);
      await panel.getByText(/isn’t available to look up/).waitFor(); checks++;
      await open(unlinkedMessageId);
      await panel.getByText(/No visible case is linked to this exact message/).waitFor(); checks++;
      await open(errorMessageId);
      await panel.getByRole('alert').waitFor(); failOnce=false;
      await panel.getByRole('button',{name:'Try again'}).click();
      await exact.waitFor(); checks++;
      const prior = calls.filter(call=>call.path.includes('/support-links')).length;
      await open('not-a-message-id');
      await panel.getByText(/isn’t available to look up/).waitFor();
      assert.equal(calls.filter(call=>call.path.includes('/support-links')).length,prior); checks++;
      assert.deepEqual(calls.filter(call=>call.method !== 'GET'),[]);
      assert.deepEqual(errors,[]); checks+=2;
      const composer=page.getByRole('textbox',{name:'Message Ellie'});
      const thread=page.getByRole('region',{name:'Conversation',exact:true});
      const pending=thread.getByText(question,{exact:true});
      await composer.fill(question);
      await page.getByRole('button',{name:'Send',exact:true}).click();
      await pending.waitFor();
      const next='What happens next?';
      await composer.fill(next);
      await composer.press('Enter');
      assert.equal(await composer.inputValue(),next);
      release();
      await thread.getByText('A technician and appointment.',{exact:true}).waitFor();
      assert.equal(await pending.count(),1);
      assert.equal(sends,1);
      assert.equal(await composer.inputValue(),next);
      await composer.press('Enter');
      await page.getByRole('alert').filter({hasText:'Test send rejected'}).waitFor();
      await thread.getByText(next,{exact:true}).waitFor({state:'hidden'});
      assert.equal(await composer.inputValue(),next);
      assert.equal(sends,2);
      assert.deepEqual(errors,[]); checks+=7;
      await composer.press('Enter');
      await page.getByRole('button',{name:'Check for reply'}).waitFor();
      assert.equal(await page.getByRole('alert').count(),0);
      assert.equal(await composer.inputValue(),'');
      stalled=true;
      await page.getByRole('button',{name:'Check for reply'}).click();
      await page.getByRole('button',{name:'Retry question'}).click();
      await thread.getByText('The technician accepts.',{exact:true}).waitFor();
      assert.equal(await thread.getByRole('link',{name:'Attention case'}).getAttribute('href'),'/workspace/capabilities/CUSTOMER_SUPPORT?recordId='+caseId);
      assert.equal(sends,4);
      assert.equal(await thread.getByText(next,{exact:true}).count(),1);
      assert.equal(await page.getByRole('button',{name:'Retry question'}).count(),0);
      assert.deepEqual(errors,[]); checks+=6;
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
console.log('Ellie message context: '+checks+' browser checks on phone and desktop.');
