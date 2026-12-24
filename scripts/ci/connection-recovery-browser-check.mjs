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
    const providers=[['GOOGLE_WORKSPACE','Google Workspace'],['WHATSAPP_BUSINESS','WhatsApp Business']];
    const catalogue={categories:[{key:'MESSAGING',label:'Communications',description:''}],integrations:providers.map(([providerKey,name])=>({
      providerKey,name,category:'MESSAGING',connectionMethod:'fixture',availability:'AVAILABLE',capabilities:providerKey==='GOOGLE_WORKSPACE'?[{key:'gmail_send',availability:'AVAILABLE'},{key:'sheets_picker',availability:'AVAILABLE'}]:[],description:'',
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
        permissions:org===scope?['organization.manage']:[],operatingContext:{capabilities:[]},capabilityActivation:[]}});
      if (p==='/api/workspace/capabilities') return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:[],connections:[]}}});
      if (!p.startsWith('/api/integrations/connections')) return route.fulfill({json:{}});
      if(org!==scope){ crossScope++; return route.fulfill({status:403,json:{}}); }
      if (p.endsWith('/jobs')) return route.fulfill({json:{organizationId:scope,jobs:[{
        key:'MESSAGE_CUSTOMERS',title:'Message customers',example:'Read messages',workAreas:['CUSTOMER_SUPPORT'],
        freeWay:{title:'Manual',how:'Use your phone',status:'AVAILABLE'},tools:[
          {key:'gmail',providerKey:'GOOGLE_WORKSPACE',name:'Gmail',adds:'Read your mailbox',setup:'ONE_TAP',steps:[],whoPays:'Free',status:'AVAILABLE',state:(newGoogle||google.status==='ACTIVE')?'CONNECTED':'NOT_CONNECTED',connectionId:newGoogle?.id||google.id},
          {key:'whatsapp-business',providerKey:'WHATSAPP_BUSINESS',name:'WhatsApp Business',adds:'Reply from cases',setup:'ONE_TAP',steps:[],whoPays:'Provider pricing',status:'AVAILABLE',state:whatsapp.status==='ACTIVE'?'CONNECTED':'NOT_CONNECTED',connectionId:whatsapp.id}
        ]}] }});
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
      if (p.endsWith('/google/sheets-picker/status'))return route.fulfill({json:{organizationId:scope,connectionId:google.id,authorized:false}});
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
    await page.getByRole('button',{name:'Manage Google Workspace'}).click();
    const googleRow=page.locator('article.connection-row').filter({hasText:'Field support Gmail'});
    await googleRow.getByRole('button',{name:'Open Gmail',exact:true}).waitFor();
    await googleRow.getByRole('button',{name:'Allow Gmail sending'}).waitFor();
    await googleRow.getByRole('button',{name:'Allow Google Sheets access'}).waitFor();
    assert.equal(await googleRow.getByRole('link',{name:'Open Google Sheets'}).count(),0);
    assert.equal(await page.getByRole('heading',{name:'Tools',exact:true}).isVisible().catch(()=>false),false);
    if(process.env.TOOLS_REVIEW_SHOTS)await page.screenshot({path:process.env.TOOLS_REVIEW_SHOTS+'/google-settings-'+width+'.png',fullPage:true});
    for(const name of ['Reconnect Google','Sync Gmail','Recent activity','Review linked records','Pause','Disconnect']){
      assert.equal(await googleRow.getByRole('button',{name,exact:true}).count(),0);
    }
    await googleRow.getByText('Manage connection',{exact:true}).click();
    await googleRow.getByRole('button',{name:'Reconnect Google'}).waitFor();
    assert.equal(await googleRow.getByRole('button',{name:'Sync Gmail'}).count(),0);
    assert.equal(await page.getByText('Verified activity',{exact:true}).count(),0);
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
    assert.equal(await googleRow.getByRole('button',{name:'Reconnect Google'}).count(),0);
    assert.equal(await googleRow.getByRole('button',{name:'Open Gmail',exact:true}).count(),0);
    await page.getByText('Could not check for updates.',{exact:false}).waitFor();
    failList=false;
    await page.getByRole('button',{name:'Try again',exact:true}).click();
    await page.getByRole('button',{name:'All tools',exact:true}).click();
    await page.getByRole('button',{name:'Connect Google Workspace',exact:true}).click();
    await page.getByRole('button',{name:/Connect Gmail|Connect Google again/}).click();
    await page.getByText('Fixture paused before external authorization',{exact:false}).waitFor();
    assert.deepEqual(paths,['create','/api/integrations/connections/fresh-google/google/oauth-url']);
    await page.getByRole('button',{name:'All tools',exact:true}).click();
    await page.getByRole('button',{name:'Manage WhatsApp Business'}).click();
    const waRow=page.locator('article.connection-row').filter({hasText:'Service WhatsApp'});
    assert.equal(await waRow.getByRole('button',{name:'Disconnect',exact:true}).count(),0);
    await waRow.getByText('Manage connection',{exact:true}).click();
    await waRow.getByRole('button',{name:'Disconnect',exact:true}).click();
    await waRow.getByRole('button',{name:'Confirm disconnect'}).click();
    await waRow.getByText('Disconnected from Enerlectra. We could not verify whether the provider removed its authorization.',{exact:false}).waitFor();
    assert.equal(await waRow.getByRole('button',{name:'Open WhatsApp messages'}).count(),0);
    assert.deepEqual(statusRequests,['/api/integrations/connections/old-google/status','/api/integrations/connections/live-whatsapp/status']);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    await page.getByRole('button',{name:'Switch organisation'}).click();
    await page.getByRole('menuitem',{name:/QA viewer/}).click();
    await page.goto(origin+'/workspace/settings/connections',{waitUntil:'domcontentloaded'});
    await page.getByText('Your membership does not grant permission to manage external connections.').waitFor();
    assert.equal(crossScope,0);
    assert.deepEqual(errors,[]);
    await context.close();
  }
  console.log('PASS: real Settings route, disconnect confirmation and readback, fresh Google reconnect, lost WhatsApp reply, and Viewer denial at 360px and 1440px.');
} finally {
  await browser.close();
}
