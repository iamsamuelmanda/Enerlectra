#!/usr/bin/env node
// Actual Settings entry point with synthetic client/provider fixtures only.
// Deliberately no provider page, credentials, or outgoing email/messages.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin=process.env.BASE_URL||'http://127.0.0.1:4199';
const authOrigin=process.env.VITE_SUPABASE_URL||'https://stub-project.supabase.co';
const user={id:'fixture-connection-owner',aud:'authenticated',email:'fixture@example.test',app_metadata:{},user_metadata:{}};
const session={access_token:'fixture-token',refresh_token:'fixture-refresh',expires_at:Math.floor(Date.now()/1000)+3600,user};
const storageKey='sb-'+new URL(authOrigin).hostname.split('.')[0]+'-auth-token';
const browser=await chromium.launch({executablePath:process.env.BROWSER_PATH,args:['--no-sandbox']});
const scope='owner-org';
try {
  for (const width of [360,1440]) {
    const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
    await context.addInitScript(({key,session,scope})=>{
      localStorage.setItem(key,JSON.stringify(session));
      if (!sessionStorage.getItem('enerlectra.activeOrganizationId')) sessionStorage.setItem('enerlectra.activeOrganizationId',scope);
    },{key:storageKey,session,scope});
    const date='2026-12-12T00:00:00.000Z';
    const providers=[['GOOGLE_WORKSPACE','Google'],['WHATSAPP_BUSINESS','WhatsApp Business']];
    const catalogue={categories:[{key:'MESSAGING',label:'Communications',description:''}],integrations:providers.map(([providerKey,name])=>({
      providerKey,name,category:'MESSAGING',connectionMethod:'fixture',availability:'AVAILABLE',capabilities:[],description:'',
    }))};
    const item=(id,provider,display,configuration={})=>({
      id,connector_key:id,provider_key:provider,status:'ACTIVE',display_name:display,configuration,access_scopes:{read:true,proposed_write:false,execute:false},
      sync_status:'HEALTHY',authorization_required:false,field_mappings:{},data_categories:[],last_sync_at:date,last_event_at:null,last_error_code:null,created_at:date,
    });
    let google=item('old-google','GOOGLE_WORKSPACE','Field support Gmail',{
      provider_identity:{email:'qa-mailbox@example.test'},
      granted_provider_scopes:['https://www.googleapis.com/auth/gmail.readonly'],
    });
    let whatsapp=item('live-whatsapp','WHATSAPP_BUSINESS','Service WhatsApp');
    let newGoogle=null, failList=false, statusRequests=[], paths=[], crossScope=0;
    let finishGoogle;
    const customer={id:'0c5d9f7e-1a2b-4c3d-8e4f-5a6b7c8d9e0f',name:'Mrs Banda',phone:'+260971234567',email:null,status:'ACTIVE'}, decisions=[];
    const review={identityLinks:[{id:'link-1',source_record_id:'s1',canonical_entity_type:'CUSTOMER',canonical_entity_id:customer.id,match_method:'VERIFIED_PHONE',confidence:.9,status:'PROPOSED',evidence:{},created_at:date,canonicalRecord:customer}],
      cases:[{id:'case-1',source_record_id:'s2',entity_type:'CUSTOMER',canonical_entity_type:null,canonical_entity_id:null,conflict_key:'customer.identity',conflict_kind:'IDENTITY_AMBIGUITY',source_value:{name:'M. Banda'},canonical_value:null,evidence:{},status:'OPEN',created_at:date},
        {id:'case-2',source_record_id:'s1',entity_type:'CUSTOMER',canonical_entity_type:'CUSTOMER',canonical_entity_id:customer.id,conflict_key:'customer.email',conflict_kind:'FIELD_VALUE_MISMATCH',source_value:{email:'new@example.test'},canonical_value:{email:'old@example.test'},evidence:{},status:'OPEN',created_at:date}]};
    const releaseGoogle=new Promise(resolve=>{finishGoogle=resolve;});
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if (url.origin===authOrigin&&url.pathname==='/auth/v1/user') return route.fulfill({json:user});
      if (url.origin!==origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const p=url.pathname, org=req.headers()['x-organization-id'], verb=req.method();
      if (p==='/api/onboarding/organizations') return route.fulfill({json:{organizations:[
        {id:scope,name:'QA manager',roles:['OWNER']},{id:'viewer-org',name:'QA viewer',roles:['VIEWER']},
      ]}});
      if (p==='/api/organization/context') return route.fulfill({json:{organizationId:org,canManage:org===scope,
        permissions:org===scope?['organization.manage','payments.manage']:[],operatingContext:{capabilities:[]},capabilityActivation:[]}});
      if (p==='/api/workspace/capabilities') return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:[],connections:[]}}});
      if (p==='/api/resources/customers') return route.fulfill({json:{customers:[customer],organizationId:scope,canWrite:false,page:1,pageSize:20,total:1}});
      if (!p.startsWith('/api/integrations/connections')) return route.fulfill({json:{}});
      if(org!==scope){ crossScope++; return route.fulfill({status:403,json:{}}); }
      if (p.endsWith('/jobs')) return route.fulfill({json:{organizationId:scope,jobs:[{
        key:'MESSAGE_CUSTOMERS',title:'Message customers',example:'Read messages',workAreas:['CUSTOMER_SUPPORT'],
        freeWay:{title:'Manual',how:'Use your phone',status:'AVAILABLE'},tools:[
          {key:'gmail',providerKey:'GOOGLE_WORKSPACE',name:'Gmail',adds:'Read your mailbox',setup:'ONE_TAP',steps:[],whoPays:'Free',status:'AVAILABLE',state:(newGoogle||google.status==='ACTIVE')?'CONNECTED':'NOT_CONNECTED',connectionId:newGoogle?.id||google.id},
          {key:'whatsapp-business',providerKey:'WHATSAPP_BUSINESS',name:'WhatsApp Business',adds:'Reply from cases',setup:'ONE_TAP',steps:[],whoPays:'Provider pricing',status:'AVAILABLE',state:whatsapp.status==='ACTIVE'?'CONNECTED':'NOT_CONNECTED',connectionId:whatsapp.id}
        ]}] }});
      if (p.endsWith('/reconciliation')&&verb==='GET') return route.fulfill({json:{...review,organizationId:scope}});
      if (p.includes('/reconciliation/')){ decisions.push([p.split('/').pop(),req.postDataJSON()]); return route.fulfill({json:{resolved:true,action:'LINK'}}); }
      if (p.endsWith('/catalogue')) return route.fulfill({json:catalogue});
      if (p==='/api/integrations/connections'&&verb==='GET') return failList
        ? route.fulfill({status:503,json:{error:'Fixture temporarily unavailable'}})
        : route.fulfill({json:{connections:[google,whatsapp,...(newGoogle?[newGoogle]:[])],organizationId:scope}});
      if (p==='/api/integrations/connections'&&verb==='POST'){
        assert.equal(req.postDataJSON().providerKey,'GOOGLE_WORKSPACE');
        newGoogle={...item('fresh-google','GOOGLE_WORKSPACE','Google account'),authorization_required:true,sync_status:'PENDING_AUTH'};
        paths.push('create');
        return route.fulfill({status:201,json:{connection:newGoogle}});
      }
      if (p.endsWith('/google/oauth-url')){
        paths.push(p);
        // No URLs or navigation to an external provider in this test.
        return route.fulfill({status:503,json:{error:'Fixture paused before external authorization'}});
      }
      if (p.endsWith('/status')){
        assert.equal(verb,'PUT'); assert.equal(req.postDataJSON().status,'REVOKED');
        statusRequests.push(p);
        if(p.includes('/old-google/')){
          google={...google,status:'REVOKED',sync_status:'REVOKED'};
          await releaseGoogle;
          failList=true;
          return route.fulfill({json:{connection:google,organizationId:scope,providerAuthorizationRevoked:false}});
        }
        assert.match(p,/\/live-whatsapp\//);
        whatsapp={...whatsapp,status:'REVOKED',sync_status:'REVOKED'};
        // The write occurred but the browser never receives a response.
        await route.abort('connectionreset');
        return;
      }
      return route.fulfill({json:{}});
    });
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin+'/workspace/settings/connections',{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'Manage Google'}).click();
    const googleRow=page.locator('article.connection-row').filter({hasText:'qa-mailbox@example.test'});
    await googleRow.getByText('Field support Gmail',{exact:true}).waitFor();
    assert.equal(await googleRow.count(),1);
    await googleRow.getByRole('button',{name:'Open Gmail',exact:true}).waitFor();
    assert.equal(await googleRow.getByRole('button',{name:'Sign in to Google again'}).count(),0);
    const well=google;
    google={...google,sync_status:'ERROR',last_error_code:'GOOGLE_REFRESH_FAILED'};
    await page.goto(origin+'/workspace/settings/connections',{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:/^(Manage|Fix) Google$/}).click();
    await googleRow.getByRole('button',{name:'Sign in to Google again',exact:true}).waitFor();
    await googleRow.getByText('new email isn’t coming in',{exact:false}).waitFor();
    assert.equal(await page.getByText('Gmail ready',{exact:false}).count(),0,'A broken account is never called ready');
    if(process.env.JOBS_SHOT_DIR)await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/connection-sign-in-'+page.viewportSize().width+'.png'});
    google=well;
    await page.goto(origin+'/workspace/settings/connections',{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:/^(Manage|Fix) Google$/}).click();
    await googleRow.getByRole('button',{name:'Open Gmail',exact:true}).waitFor();
    for(const name of ['Review Google access','Recent activity','Review linked records','Pause','Disconnect']){
      assert.equal(await googleRow.getByRole('button',{name,exact:true}).count(),0);
    }
    await googleRow.getByText('Manage connection',{exact:true}).click();
    await googleRow.getByRole('button',{name:'Review Google access'}).waitFor();
    await googleRow.getByRole('button',{name:'Disconnect',exact:true}).click();
    await googleRow.getByRole('button',{name:'Keep connected'}).click();
    assert.equal(statusRequests.length,0);
    await googleRow.getByRole('button',{name:'Disconnect',exact:true}).click();
    await googleRow.getByRole('button',{name:'Confirm disconnect'}).click();
    await googleRow.getByText('Updating connection…').waitFor();
    assert.equal(await googleRow.getByRole('button',{name:'Disconnect',exact:true}).isDisabled(),true);
    finishGoogle();
    await googleRow.getByText('Disconnected', {exact:true}).waitFor();
    await googleRow.getByText('Disconnected from Enerlectra. Google did not confirm that access was removed.',{exact:false}).waitFor();
    assert.equal(await page.locator('details.google-account-history').evaluate(element=>element.open),true,'The current disconnect readback is not hidden in collapsed history');
    assert.equal(await googleRow.getByRole('button',{name:'Review Google access'}).count(),0);
    assert.equal(await googleRow.getByRole('button',{name:'Open Gmail',exact:true}).count(),0);
    await page.getByText('Could not check for updates.',{exact:false}).waitFor();
    failList=false;
    await page.getByRole('button',{name:'Try again',exact:true}).click();
    await page.getByRole('button',{name:'All tools',exact:true}).click();
    await page.getByRole('button',{name:'Connect Google',exact:true}).click();
    await page.getByRole('button',{name:/Connect Gmail|Connect Google again/}).click();
    await page.getByRole('dialog',{name:'Before connecting Google'}).getByRole('button',{name:'Agree and continue to Google'}).click();
    await page.getByText('Fixture paused before external authorization',{exact:false}).waitFor();
    assert.deepEqual(paths,['create','/api/integrations/connections/fresh-google/google/oauth-url']);
    await page.getByRole('button',{name:'All tools',exact:true}).click();
    await page.getByRole('button',{name:'Manage WhatsApp Business'}).click();
    const waRow=page.locator('article.connection-row').filter({hasText:'Service WhatsApp'});
    assert.equal(await waRow.getByRole('button',{name:'Disconnect',exact:true}).count(),0);
    await waRow.getByText('Manage connection',{exact:true}).click();
    // Linked records are decided by name, never by typing a record's ID or reading raw data.
    await waRow.getByRole('button',{name:'Review linked records'}).click();
    await waRow.getByText('Is this the same customer?').waitFor();
    await waRow.getByText('Customer’s email is different').waitFor();
    await waRow.getByText('In Enerlectra: old@example.test').waitFor();
    assert.doesNotMatch(await waRow.innerText(),/UUID|canonical|IDENTITY_|VERIFIED_|[{}]/);
    if(process.env.JOBS_SHOT_DIR) await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/linked-records-'+width+'.png',fullPage:true});
    const link=waRow.getByRole('button',{name:'Link to this customer'});
    assert.equal(await link.isDisabled(),true);
    await waRow.getByRole('button',{name:'Find customer'}).click();
    await waRow.getByRole('dialog').getByRole('button',{name:/Mrs Banda/}).click();
    await link.click();
    for(let i=0;i<30&&!decisions.length;i++) await page.waitForTimeout(100);
    assert.deepEqual(decisions,[['case-1',{action:'LINK',canonicalEntityId:customer.id}]]);
    await waRow.getByRole('button',{name:'Disconnect',exact:true}).click();
    await waRow.getByRole('button',{name:'Confirm disconnect'}).click();
    await waRow.getByText('Disconnected from Enerlectra. We could not verify whether the provider removed its authorization.',{exact:false}).waitFor();
    assert.equal(await waRow.getByRole('button',{name:'Open WhatsApp messages'}).count(),0);
    assert.deepEqual(statusRequests,['/api/integrations/connections/old-google/status','/api/integrations/connections/live-whatsapp/status']);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    await page.getByRole('button',{name:'Switch organisation'}).click();
    await page.getByRole('menuitem',{name:/QA viewer/}).click();
    await page.goto(origin+'/workspace/settings/connections',{waitUntil:'domcontentloaded'});
    await page.getByText('You don’t have access to manage tools. Ask your workspace administrator.').waitFor();
    assert.equal(crossScope,0);
    assert.deepEqual(errors,[]);
    await context.close();
  }
  console.log('PASS: real Settings route, disconnect confirmation and readback, fresh Google reconnect, lost WhatsApp reply, and Viewer denial at 360px and 1440px.');
} finally {
  await browser.close();
}
