#!/usr/bin/env node
// Real Messages entry point; synthetic login/API fixtures; all external requests blocked.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin=process.env.BASE_URL||'http://127.0.0.1:4209';
const authOrigin=process.env.VITE_SUPABASE_URL||'https://stub-project.supabase.co';
const user={id:'gmail-fixture-owner',aud:'authenticated',email:'fixture@example.test',app_metadata:{},user_metadata:{}};
const session={access_token:'fixture-token',refresh_token:'fixture-refresh',expires_at:Math.floor(Date.now()/1000)+3600,user};
const storageKey='sb-'+new URL(authOrigin).hostname.split('.')[0]+'-auth-token';
const scope='gmail-fixture-org';
const date='2026-12-12T00:00:00.000Z';
const connectionId='901a1387-47dc-4919-b328-c458de0d1d84';
const capability={key:'google.gmail',label:'Gmail',providerKey:'GOOGLE_WORKSPACE',connectionId,connectionName:'QA field support',
  rendererKey:'connected-records',resourceKeys:['gmail_messages'],access:'READ',canReply:true,requiredPermission:'communication.read',lastSyncAt:date};
const original={id:'72e3b05e-7d24-45a4-90b9-eee30797dbfb',connection_id:connectionId,contact_id:null,channel:'EMAIL',
  direction:'INBOUND',message_type:'EMAIL',text_body:'Battery already inspected',delivery_status:'RECEIVED',
  occurred_at:date,provenance:{},content:{subject:'Prior imported inspection',from:'Customer <customer@example.test>'},contact:null};
const browser=await chromium.launch({executablePath:process.env.BROWSER_PATH,args:['--no-sandbox']});
try {
  for (const width of [360,1440]) {
    const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
    await context.addInitScript(({key,session,scope})=>{
      localStorage.setItem(key,JSON.stringify(session));
      sessionStorage.setItem('enerlectra.activeOrganizationId',scope);
    },{key:storageKey,session,scope});
    let mode='expired', syncCalls=0, forbiddenWrites=0, sendCalls=0;
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin===authOrigin&&url.pathname==='/auth/v1/user')return route.fulfill({json:user});
      if(url.origin!==origin)return route.abort();
      const p=url.pathname,org=req.headers()['x-organization-id'];
      if(!p.startsWith('/api/'))return route.continue();
      if(p==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:scope,name:'QA Gmail',roles:['OWNER']}]}});
      if(p==='/api/organization/context')return route.fulfill({json:{organizationId:org,canManage:true,
        permissions:['organization.manage','payments.manage','communication.read','communication.send'],operatingContext:{capabilities:[]},capabilityActivation:[]}});
      if(p==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:[capability],
        registry:{entries:[],connections:[],connectedCapabilities:[capability]}}});
      if(p==='/api/communications/messages')return route.fulfill({json:{messages:mode==='empty'?[]:[original],nextBefore:null}});
      if(p==='/api/communications/gmail/'+connectionId+'/reply/'+original.id)return route.fulfill({json:{to:'customer@example.test',subject:'Re: Prior imported inspection'}});
      if(p==='/api/communications/gmail/'+connectionId+'/send'){
        assert.equal(req.headers()['x-organization-id'],scope);
        assert.equal(req.method(),'POST');
        const body=req.postDataJSON();
        assert.ok(body.attemptId);
        if(sendCalls===0){assert.equal(body.to,'supplier@example.test');assert.equal(body.subject,'Equipment');assert.equal(body.body,'Can you supply a battery?');}
        else{assert.equal(body.replyToId,original.id);assert.equal(body.to,'customer@example.test');assert.equal(body.subject,'Re: Prior imported inspection');}
        sendCalls++;
        return route.fulfill({json:{message:{id:'mock-send-'+sendCalls,delivery_status:sendCalls===1?'SENT':'UNKNOWN'}}});
      }
      if(p==='/api/integrations/connections/'+connectionId+'/sync'){
        assert.equal(req.headers()['x-organization-id'],scope);
        assert.equal(req.headers().authorization,'Bearer '+session.access_token);
        assert.equal(req.method(),'POST');
        assert.deepEqual(req.postDataJSON(),{});
        syncCalls++;
        if(mode==='expired')return route.fulfill({status:409,json:{error:'Internal provider detail',code:'GOOGLE_REFRESH_FAILED'}});
        if(mode==='temporary')return route.fulfill({status:502,json:{error:'Provider timed out',code:'PROVIDER_UNAVAILABLE'}});
        return route.fulfill({json:{status:mode==='partial'?'PARTIAL':'SUCCEEDED',recordsSeen:mode==='empty'?0:1}});
      }
      if(req.method()!=='GET')forbiddenWrites++;
      return route.fulfill({json:{}});
    });
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin+'/workspace/messages/google.gmail?connection='+connectionId,{waitUntil:'domcontentloaded'});
    await page.getByText('Prior imported inspection').waitFor();
    await page.getByRole('button',{name:'Write email',exact:true}).click();
    let composer=page.getByRole('form',{name:'Write email'});
    await composer.getByLabel('To (email address)').fill('supplier@example.test');
    await composer.getByLabel('Subject').fill('Equipment');
    await composer.getByLabel('Message',{exact:true}).fill('Can you supply a battery?');
    await composer.getByRole('button',{name:'Send email'}).click();
    await page.getByRole('status').getByText('Email sent.',{exact:true}).waitFor();
    assert.equal(await composer.count(),0);
    await page.locator('summary').filter({hasText:'Prior imported inspection'}).click();
    await page.getByRole('button',{name:'Reply',exact:true}).click();
    composer=page.getByRole('form',{name:'Reply to email'});
    assert.equal(await composer.getByLabel('To (email address)').inputValue(),'customer@example.test');
    await composer.getByLabel('Message',{exact:true}).fill('We will call on Friday.');
    await composer.getByRole('button',{name:'Send email'}).click();
    await composer.getByText('Gmail could not confirm sending.',{exact:false}).waitFor();
    assert.equal(await composer.getByRole('button',{name:'Send email'}).isDisabled(),true);
    await composer.getByRole('button',{name:'Close',exact:true}).click();
    assert.equal(sendCalls,2);

    await page.getByRole('button',{name:'Sync now',exact:true}).click();
    await page.getByRole('alert').getByText('Google needs you to sign in again.',{exact:false}).waitFor();
    await page.getByRole('alert').getByRole('button',{name:'Sign in to Google again'}).waitFor();
    assert.equal(await page.getByText('Internal provider detail').count(),0);
    assert.equal(await page.getByText('Prior imported inspection').count(),1);
    assert.equal(await page.getByText('Last synced',{exact:false}).count(),1);
    mode='temporary';
    await page.getByRole('button',{name:'Sync now',exact:true}).click();
    await page.getByText('Couldn’t confirm that Gmail was checked.',{exact:false}).waitFor();
    assert.equal(await page.getByRole('link',{name:'Check Google access in Settings'}).count(),0);
    assert.equal(await page.getByText('Prior imported inspection').count(),1);
    mode='partial';
    await page.getByRole('button',{name:'Sync now',exact:true}).click();
    await page.getByText('some messages still need to be matched to the right contacts.',{exact:false}).waitFor();
    await page.getByRole('button',{name:'Sync now',exact:true}).waitFor();
    mode='empty';
    await page.getByRole('button',{name:'Sync now',exact:true}).click();
    await page.getByText('The sync did not find any messages to import.',{exact:false}).waitFor();
    await page.getByText('No imported email to show',{exact:true}).waitFor();
    // Google ended the permission earlier: opening Gmail says so at once, with saved email still there.
    mode='expired';Object.assign(capability,{savedOnly:true,signInNeeded:true,canReply:false});
    await page.reload({waitUntil:'domcontentloaded'});
    await page.getByRole('alert').getByText('Google needs you to sign in again.',{exact:false}).waitFor();
    await page.getByRole('alert').getByRole('button',{name:'Sign in to Google again'}).waitFor();
    await page.getByText('Prior imported inspection').waitFor();
    assert.equal(await page.getByRole('button',{name:'Sync now'}).count(),0,'No button that cannot work');
    assert.equal(await page.getByRole('button',{name:'Write email',exact:true}).count(),0);
    assert.equal(await page.getByText('Showing saved Gmail messages.',{exact:false}).count(),0,'One message about one problem');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'No sideways scrolling');
    if(process.env.JOBS_SHOT_DIR)await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/gmail-sign-in-'+width+'.png'});
    delete capability.savedOnly;delete capability.signInNeeded;capability.canReply=true;mode='expired';
    assert.equal(syncCalls,4);
    assert.equal(forbiddenWrites,0);
    assert.deepEqual(errors,[]);
    await context.close();
  }
  console.log('PASS: Gmail Messages on mobile and desktop: access failure, transient failure, saved history, partial sync and confirmed empty read, native compose, verified reply address and unknown send protection.');
} finally {
  await browser.close();
}
