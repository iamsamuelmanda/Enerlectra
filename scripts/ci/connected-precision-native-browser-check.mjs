#!/usr/bin/env node
// Visual and read-only route coverage for the actual authenticated shell.
// This is not end-to-end approval, payments, device or provider evidence.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const captureDir = process.env.CP_NATIVE_CAPTURE_DIR;
if (captureDir) await mkdir(captureDir,{recursive:true});
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const key = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
const org = '330b7a3b-7ff1-4df3-a26f-cf5237811089';
const locationId = '34b86676-c53d-492e-984f-64c76628fca1';
const customerId = '34b86676-c53d-492e-984f-64c76628fca2';
const user = {id:'5360a776-a1c4-4314-a479-96cd70dd6c58',email:'owner@example.invalid',aud:'authenticated'};
const session = {access_token:'fixture-only',refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3600,user};
const capabilities = [
  ['CUSTOMER_MANAGEMENT','Customers'], ['SITE_MANAGEMENT','Sites'],
  ['INSTALLATION','Installations'], ['COMMISSIONING','Commissioning'], ['WARRANTY','Warranty'],
  ['MAINTENANCE','Maintenance'], ['FIELD_SERVICE','Site visits'], ['PAYMENT_RECONCILIATION','Payment reconciliation'],
  ['COLLECTIONS','Payment follow-ups'], ['CUSTOMER_SUPPORT','Customer support'], ['REMOTE_SERVICE','Remote service'],
  ['MONITORING','Monitoring'], ['CONTRACT_MANAGEMENT','Contracts'], ['PORTFOLIO_REPORTING','Reports'],
];
const owner = ['organization.manage','customer.read','customer.write','relationship.read','relationship.write',
  'site.read','site.write','asset.read','asset.write','work.read','work.execute','work.assign','situation.read','event.read'];
const browser = await chromium.launch({...(process.env.BROWSER_PATH?{executablePath:process.env.BROWSER_PATH}:{}),args:['--no-sandbox']});

try {
  for (const [width,height,hasTouch] of [[390,844,true],[834,1194,true],[1440,1024,false]]) {
    const context = await browser.newContext({viewport:{width,height},hasTouch,serviceWorkers:'block'});
    try {
      let role='OWNER';
      let disabled='';
      const writes=[];
      await context.addInitScript(({key,session,org})=>{
        localStorage.setItem(key,JSON.stringify(session));
        sessionStorage.setItem('enerlectra.activeOrganizationId',org);
      },{key,session,org});
      await context.route('**/*',async route=>{
        const req=route.request(), url=new URL(req.url());
        if(url.origin===authOrigin&&url.pathname.startsWith('/auth/v1/'))return route.fulfill({json:user});
        if(url.origin!==origin)return route.abort();
        if(!url.pathname.startsWith('/api/'))return route.continue();
        if(req.method()!=='GET'){writes.push(req.method()+' '+url.pathname);return route.abort();}
        const permissions=role==='OWNER'?owner:['customer.read'];
        const natives=capabilities.map(([key,label])=>({kind:'NATIVE',key,label,authorized:role==='OWNER'||key==='CUSTOMER_MANAGEMENT',
          enabled:key!==disabled,readiness:'AVAILABLE'}));
        const base = {organizationId:org,items:[],records:[],sites:[],assets:[],customers:[],parties:[],reports:[],
          definitions:[],relationshipTypes:[],groups:[],history:[],events:[],attempts:[],obligations:[],reminders:[],approvals:[],
          imports:[],metrics:[],providers:[],available:[],links:[],
          members:[],total:0,page:1,pageSize:25,totalPages:1};
        if(url.pathname==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:org,name:'Example renewable operations',roles:[role]}]}});
        assert.equal(req.headers()['x-organization-id'],org);
        if(url.pathname==='/api/organization/context')return route.fulfill({json:{organizationId:org,permissions,canManage:role==='OWNER',
          operatingContext:{profileName:'Renewable operations',capabilities:natives.filter(x=>x.enabled).map(x=>x.key),profileConfiguration:{}},
          capabilityActivation:natives.map(({key})=>({key,state:'AVAILABLE',supportedWorkflows:[],missingWorkflows:[],explanation:'Fixture'}))}});
        if(url.pathname==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:natives,connections:[]}}});
        if(url.pathname==='/api/resources/parties'){
          const q=url.searchParams.get('search')??'';
          if(q==='old'){await new Promise(resolve=>setTimeout(resolve,1000));}
          return route.fulfill({json:{...base,parties:q==='solar'?[{id:customerId,customerId,party_kind:'PERSON',display_name:'Solar test customer',email:null,phone:null,relationships:[]}]:q==='old'?[{id:'old',party_kind:'PERSON',display_name:'Old result',email:null,phone:null,relationships:[]}]:[]}});
        }
        if(url.pathname==='/api/resources/sites'&&url.searchParams.get('recordId')===locationId)
          return route.fulfill({json:{...base,sites:[{id:locationId,organization_id:org,name:'Example inverter site',status:'ACTIVE'}]}});
        if(url.pathname==='/api/resources/operations-history')return route.fulfill({json:{...base,targetId:locationId}});
        if(url.pathname==='/api/resources/customers/'+customerId+'/overview')return route.fulfill({status:404,json:{error:'No fixture customer selected'}});
        return route.fulfill({json:base});
      });
      const page=await context.newPage();
      const errors=[]; page.on('pageerror',error=>errors.push(error.message));
      const go=(kind,query='')=>page.goto(origin+'/workspace/capabilities/'+kind+query);
      function surface(kind){return page.locator('[data-native-capability="'+kind+'"]');}
      async function assertFit(){
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),'no horizontal page overflow');
      }
      async function capture(name){
        if (captureDir) await page.screenshot({path:join(captureDir,name+'-'+width+'.png')});
      }
      for(const [kind,title] of capabilities){
        await go(kind);
        const root=surface(kind);
        const heading=root.getByRole('heading',{name:title,exact:true,level:1}).first();
        await heading.waitFor();
        assert.equal(await root.getAttribute('data-native-view'),'directory');
        assert.equal(await heading.evaluate(el=>getComputedStyle(el).color),'rgb(24, 34, 29)','heading uses the public Enerlectra site’s ink');
        assert.ok(await heading.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))>=30,'native page title uses the shared hierarchy');
        await assertFit();
        if(['MONITORING','PAYMENT_RECONCILIATION','PORTFOLIO_REPORTING'].includes(kind)) await capture(kind.toLowerCase());
      }
      await go('CUSTOMER_MANAGEMENT');
      const search=page.getByRole('textbox',{name:'Find a customer or contact'});
      await search.fill('old');
      await page.waitForRequest(request=>new URL(request.url()).searchParams.get('search')==='old');
      await search.fill('solar');
      await page.getByRole('button',{name:/Solar test customer/}).waitFor();
      await page.waitForTimeout(1100);
      assert.equal(await page.getByText('Old result',{exact:true}).count(),0,'older server response is not shown');
      assert.equal(await search.inputValue(),'solar');
      await Promise.all([
        page.waitForResponse(response=>new URL(response.url()).pathname==='/api/resources/parties'&&new URL(response.url()).searchParams.get('search')==='solar'),
        page.evaluate(()=>window.dispatchEvent(new Event('focus'))),
      ]);
      assert.equal(await search.inputValue(),'solar','background refresh preserves the current search');
      await page.getByRole('button',{name:/Solar test customer/}).waitFor();
      await page.getByRole('button',{name:'Clear search'}).click();
      await page.getByText('No customers yet. Add your first one, or import a spreadsheet.').waitFor();
      await go('CUSTOMER_MANAGEMENT','?view=import');
      await surface('CUSTOMER_MANAGEMENT').getByRole('button',{name:'Back to customers'}).waitFor();
      assert.equal(await surface('CUSTOMER_MANAGEMENT').getAttribute('data-native-view'),'import');
      await assertFit();
      await go('SITE_MANAGEMENT','?siteId='+locationId);
      await surface('SITE_MANAGEMENT').getByRole('heading',{name:'Example inverter site'}).waitFor();
      assert.equal(await surface('SITE_MANAGEMENT').getAttribute('data-native-view'),'site');
      await assertFit();
      await capture('site-detail');
      await page.goto(origin+'/workspace/customers/'+customerId);
      await surface('CUSTOMER_MANAGEMENT').getByRole('button',{name:'Back to customers'}).waitFor();
      assert.equal(await surface('CUSTOMER_MANAGEMENT').getAttribute('data-native-view'),'customer');
      role='VIEWER';
      await go('MONITORING');
      await surface('MONITORING').getByText(/You don’t have access to this work area/).waitFor();
      assert.equal(await surface('MONITORING').getByRole('button',{name:'Assign alert'}).count(),0);
      role='OWNER';disabled='COMMISSIONING';
      await go('COMMISSIONING');
      await surface('COMMISSIONING').getByText(/This work area is switched off/).waitFor();
      await assertFit();
      assert.deepEqual(writes,[]);
      assert.deepEqual(errors,[]);
      console.log('Connected Precision: 14 native routes plus focused and permission states at '+width+'px.');
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
