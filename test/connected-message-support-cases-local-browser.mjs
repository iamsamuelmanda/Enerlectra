import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { isAbsolute, join, resolve } from 'node:path';
import { mkdtemp, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

// Synthetic UI/HTTP rehearsal only; not an authenticated provider or release test.
const tools = process.env.SUPPORT_BROWSER_TOOLS_DIR;
const executablePath = process.env.SUPPORT_BROWSER_EXECUTABLE;
if(tools) assert.ok(isAbsolute(tools));
if(executablePath) assert.ok(isAbsolute(executablePath));
const { chromium } = tools?createRequire(join(tools,'package.json'))('playwright-core'):await import('playwright');
// The browser gate already has a warmed Vite server. Use it only with
// the known, loopback-only fixture configuration; standalone runs stay isolated.
const sharedOrigin=process.env.VITE_SUPABASE_URL==='https://stub-project.supabase.co'?process.env.BASE_URL:undefined;
if(sharedOrigin){
  const url=new URL(sharedOrigin);
  assert.equal(url.origin,sharedOrigin);
  assert.equal(url.protocol,'http:');
  assert.equal(url.hostname,'127.0.0.1');
}
const fixtureSupabase=sharedOrigin?'https://stub-project.supabase.co':'https://support-browser-fixture.supabase.co';
const storageKey='sb-'+new URL(fixtureSupabase).hostname.split('.')[0]+'-auth-token';
let cacheDir,vite;
let browser;
const paths = '/test/connected-message-support-cases-local.html';
const customer = '12345678-0000-4000-8000-000000000011';
const caseId = '12345678-0000-4000-8000-000000000012';
const secondCaseId = '12345678-0000-4000-8000-000000000013';
const messageId = '12345678-0000-4000-8000-000000000014';
const linkId = '12345678-0000-4000-8000-000000000015';
const saved = { id:caseId, source:'CUSTOMER_SUPPORT', title:'Inverter fan inspection', status:'IN_PROGRESS', occurredAt:'2026-12-10T10:00:00Z', dueAt:null };
const contact = {id:'verified-contact',channel:'WHATSAPP',display_name:'Fixture customer',external_contact_id:'wa:260970000001',verification_status:'VERIFIED',customer_id:customer};
const msg = {id:messageId,connection_id:'fixture-connection',contact_id:contact.id,channel:'WHATSAPP',direction:'INBOUND',message_type:'TEXT',text_body:'Synthetic: the inverter’s fan stopped.',delivery_status:'RECEIVED',occurred_at:'2026-12-10T10:03:00Z',contact};
try {
  let root=sharedOrigin;
  if(!root){
    const client=resolve('client');
    const {createServer}=await import(pathToFileURL(join(client,'node_modules/vite/dist/node/index.js')));
    cacheDir=await mkdtemp(join(tmpdir(),'message-support-vite-'));
    vite=await createServer({root:client,configFile:join(client,'vite.config.ts'),cacheDir,
      server:{host:'127.0.0.1',port:0,fs:{allow:[client,await realpath(join(client,'node_modules'))]}},
      define:{
        'import.meta.env.VITE_SUPABASE_URL':JSON.stringify(fixtureSupabase),
        'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY':JSON.stringify('sb_publishable_browser_fixture_only'),
      },
    });
    await vite.listen();
    root='http://127.0.0.1:'+vite.httpServer.address().port;
  }
  browser = await chromium.launch({executablePath:executablePath||process.env.BROWSER_PATH,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  const context = await browser.newContext({viewport:{width:385,height:800}});
  await context.addInitScript(key => {
    sessionStorage.setItem('enerlectra.activeOrganizationId','test-org');
    const session = {access_token:'fixture-session',refresh_token:'fixture-refresh', expires_in:3600,
      expires_at:Math.floor(Date.now()/1000)+3600,user:{id:'test-user'}};
    localStorage.setItem(key,JSON.stringify(session));
  },storageKey);
  await context.route(fixtureSupabase+'/**',route => route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(15000);
  let scenario = 'multiple', lookups = 0, writes = 0, unblock, linked = false;
  await page.route('**/api/**',async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/communications/messages/'+messageId+'/support-links') {
      const links = linked && scenario!=='unconfirmed' ? [{caseId,evidenceLinkId:linkId,title:saved.title,status:saved.status,occurredAt:saved.occurredAt}] : [];
      return route.fulfill({json:{organizationId:'test-org',messageId,canAttach:true,links}});
    }
    if (path.startsWith('/api/capability-operations/customer-support/') && path.endsWith('/evidence-link-readiness')) {
      if (scenario==='readiness-denied') return route.fulfill({status:403,json:{code:'SUPPORT_EVIDENCE_FORBIDDEN'}});
      assert.equal(path,'/api/capability-operations/customer-support/'+caseId+'/evidence-link-readiness');
      assert.equal(new URL(route.request().url()).searchParams.get('messageId'),messageId);
      return route.fulfill({json:{ready:true,organizationId:'test-org',caseId,customerId:customer,messageId}});
    }
    if (route.request().method() !== 'GET') {
      writes++;
      assert.equal(path,'/api/capability-operations/customer-support/'+caseId+'/evidence-links');
      assert.equal(route.request().headers()['x-organization-id'],'test-org');
      assert.deepEqual(route.request().postDataJSON(),{evidence:{kind:'communication.message',id:messageId}});
      linked=true;
      return route.fulfill({status:201,json:{caseId,evidenceLinkId:linkId,duplicate:false}});
    }
    if (path === '/api/communications/messages') return route.fulfill({json:{messages:[msg,
      {...msg,id:'unmatched-message',text_body:'Synthetic: an unfamiliar sender.',contact:{...contact,verification_status:'REVIEW'}}],nextBefore:null}});
    if (path === '/api/communications/contacts') return route.fulfill({json:{contacts:[]}});
    if (path !== '/api/resources/customers/'+customer+'/overview') return route.abort();
    lookups++;
    if (scenario === 'denied') return route.fulfill({status:403,json:{error:'forbidden'}});
    if (scenario === 'late') await new Promise(done => { unblock=done; });
    const operations = scenario === 'empty' ? [] : scenario === 'multiple' ?
      [saved,{...saved,id:secondCaseId,title:'Battery return'}, {...saved,source:'WARRANTY',title:'Do not show the warranty item'}] : [saved];
    return route.fulfill({json:{organizationId:scenario==='wrong-org'?'other-org':'test-org',customer:{id:customer},operations}});
  });
  const find = () => page.getByRole('button',{name:'Find Support cases'});
  const hide = () => page.getByRole('button',{name:'Hide Support cases'});
  await page.goto(root+paths,{waitUntil:'domcontentloaded'});
  await find().waitFor();
  assert.equal(await page.getByText('This sender isn’t matched to a customer yet',{exact:false}).count(), 1);
  assert.equal(await find().count(),1);
  assert.equal(lookups,0);
  await find().click();
  await page.getByText('This customer has more than one recent case.',{exact:false}).waitFor();
  assert.equal(await page.getByText(msg.text_body,{exact:true}).isVisible(),true);
  assert.equal(await page.getByText('Do not show the warranty item').count(),0);
  assert.equal(await page.getByRole('link',{name:'Open Inverter fan inspection in Support'}).getAttribute('href'),'/workspace/capabilities/CUSTOMER_SUPPORT?recordId='+caseId);
  assert.equal(await page.getByRole('link',{name:'Open Battery return in Support'}).isVisible(),true);
  for (const [mode, expectation] of [
    ['single','Check this email is about the case below.'],
    ['empty','This customer has no recent support cases.'],
    ['denied','Your role doesn’t include this customer’s support cases.'],
    ['wrong-org','Couldn’t load this customer’s support cases.'],
  ]) {
    await hide().click(); scenario=mode; await find().click();
    await page.getByText(expectation,{exact:false}).waitFor();
    if (mode!=='single') assert.equal(await page.getByRole('link',{name:'Open Inverter fan inspection in Support'}).count(),0);
  }
  await hide().click(); scenario='late'; await find().click();
  await page.getByText('Looking for this customer’s support cases…').waitFor();
  while (!unblock) await new Promise(done => setTimeout(done,10));
  await page.evaluate(() => {
    sessionStorage.setItem('enerlectra.activeOrganizationId','different-org');
    window.dispatchEvent(new CustomEvent('enerlectra:organization-changed'));
  });
  unblock();
  await find().waitFor();
  assert.equal(await page.getByRole('link',{name:'Open Inverter fan inspection in Support'}).count(),0);
  const priorLookups = lookups;
  await page.goto(root+paths+'?access=none',{waitUntil:'domcontentloaded'});
  await page.getByText('Your role doesn’t include customers.').first().waitFor();
  assert.equal(await find().count(),0);
  assert.equal(lookups,priorLookups);
  assert.equal(writes,0);
  scenario='readiness-denied';
  await page.goto(root+paths+'?access=writer',{waitUntil:'domcontentloaded'});
  await find().click();
  await page.getByRole('button',{name:'Check link to '+saved.title}).click();
  await page.getByText('This message can’t be linked to this case',{exact:false}).waitFor();
  assert.equal(await page.getByRole('button',{name:/^Link message to/}).count(),0);
  assert.equal(writes,0);
  await hide().click(); scenario='unconfirmed'; await find().click();
  await page.getByRole('button',{name:'Check link to '+saved.title}).click();
  await page.getByRole('button',{name:'Link message to '+saved.title}).click();
  await page.getByText('Couldn’t confirm that the link was saved.',{exact:false}).waitFor();
  assert.equal(await page.getByRole('link',{name:/^Open linked case/}).count(),0);
  assert.equal(writes,1);
  scenario='recovered';
  await page.getByRole('button',{name:'Check saved links'}).click();
  await page.getByText('Linked to this message',{exact:true}).waitFor();
  assert.equal(await page.getByRole('link',{name:'Open linked case: '+saved.title}).getAttribute('href'),'/workspace/capabilities/CUSTOMER_SUPPORT?recordId='+caseId);
  assert.equal(await page.getByRole('link',{name:'Ask Ellie about linked cases'}).getAttribute('href'),'/workspace/ellie?messageId='+messageId);
  assert.equal(await page.getByRole('button',{name:/^Check link to/}).count(),0);
  assert.equal(writes,1);
  await hide().click(); linked=false; await find().click();
  await page.getByRole('button',{name:'Check link to '+saved.title}).click();
  await page.getByRole('button',{name:'Link message to '+saved.title}).click();
  await page.getByRole('link',{name:'Open linked case: '+saved.title}).waitFor();
  assert.equal(writes,2);
  console.log('PASS mobile inbox handoff: summary, exact case links, ambiguous/unmatched/no cases, denied/wrong scope/stale responses, read-only suggestions, exact authorised writes, independent receipt readback and Ellie navigation');
} finally {
  await browser?.close();
  await vite?.close();
  if(cacheDir)await rm(cacheDir,{recursive:true,force:true});
}
