#!/usr/bin/env node
// Real browser app with isolated auth, workspace and settings fixtures. No mail or provider calls.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
const origin = process.env.BASE_URL || 'http://127.0.0.1:4184';
const outDir = process.env.OUT_DIR || '/tmp/first-work-entry-browser';
const supabase = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const storageKey = 'sb-' + new URL(supabase).hostname.split('.')[0] + '-auth-token';
const user = { id:'79386309-8b53-4718-a16d-56159c57d568', email:'test.user@example.com', aud:'authenticated', role:'authenticated', app_metadata:{}, user_metadata:{}, created_at:new Date().toISOString() };
const token = 'fixture-access-token';
const session = { access_token:token, token_type:'bearer', expires_at:Math.floor(Date.now()/1000)+3600, refresh_token:'fixture-refresh', user };
const orgId = 'f659a22b-08c1-4ab5-927a-4ac56568786a';
const differentOrg = '973869ad-46e5-41f7-b14e-550f18008b50';
const name='Fixture Solar';
const browser=await chromium.launch({...(process.env.BROWSER_PATH?{executablePath:process.env.BROWSER_PATH}:{}),args:['--no-sandbox']});
await mkdir(outDir,{recursive:true});

async function run(mode) {
  const signup = mode==='signup';
  const startupRecovery = mode==='startup-recovery';
  const returning = mode==='returning' || startupRecovery;
  const connected = mode==='connected';
  const field = mode==='field';
  const lostAccess = mode==='denied';
  const customerDenied = mode==='customer-denied';
  const customer = mode==='customer' || customerDenied;
  const slowRegistry = mode==='slow-registry';
  const decidesLater = mode==='later' || slowRegistry;
  const currentId = returning?differentOrg:orgId;
  let orgExists = returning;
  let connections = connected;
  let signups = 0;
  let workspaceCreates = 0;
  let discoveryReads = 0;
  let releaseDiscovery;
  const discoveryDelay = new Promise(resolve => { releaseDiscovery = resolve; });
  let releaseRegistry;
  const registryDelay = new Promise(resolve => { releaseRegistry = resolve; });
  let blockedRegistry = false;
  let markRegistryBlocked;
  const registryBlocked = new Promise(resolve => { markRegistryBlocked = resolve; });
  let capabilityChanges = 0;
  let profileChanges = 0;
  let profileConfiguration = {};
  let previews = 0;
  let imports = 0;
  let enabled = new Set(connected?['CUSTOMER_SUPPORT']:field?['FIELD_SERVICE']:[]);
  const authPermissions = [
    'organization.read','customer.read','site.read','communication.read',
    ...(returning||lostAccess?[]:customer?['organization.manage', ...(customerDenied?[]:['customer.write'])]:['work.execute','organization.manage']),
  ];
  const role=returning?'VIEWER':'OWNER';
  const workAreas = [
    ['CUSTOMER_SUPPORT','Customer support','customer.read'],['FIELD_SERVICE','Field service','site.read'],['CUSTOMER_MANAGEMENT','Customer management','customer.read'],['WAREHOUSE','Warehouse','organization.manage'],
  ];
  const source = {
    key:'whatsapp.inbox',label:'WhatsApp inbox',providerKey:'WHATSAPP_BUSINESS',connectionId:differentOrg,
    connectionName:'Service line',rendererKey:'connected-records',resourceKeys:['whatsapp_messages'],access:'READ',canReply:false,
    requiredPermission:'communication.read',lastSyncAt:new Date().toISOString(),
  };
  const orgData={id:currentId,name,roles:[role]};
  const native = () => workAreas.map(([key,label,requiredPermission])=>({key,label,requiredPermission,kind:'NATIVE',enabled:enabled.has(key),authorized:authPermissions.includes(requiredPermission),readiness:'PARTIAL'}));
  function contextData() {
    return {organizationId:currentId,permissions:authPermissions,canManage: !(returning||lostAccess),capabilityActivation:native().map(x=>({key:x.key,state:x.enabled?'PARTIAL':'NOT_AVAILABLE',supportedWorkflows:[],missingWorkflows:[],explanation:'Fixture workflow'})),operatingContext:{profileName:'Sample operations',profileConfiguration,capabilities:[...enabled],capabilityConfiguration:{},capabilityStatuses:Object.fromEntries([...enabled].map(key=>[key,'ENABLED'])),policies:{}}};
  }
  const mobile=mode!=='connected';
  const context = await browser.newContext({viewport:{width:mobile?390:1280,height:900},isMobile:mobile,hasTouch:mobile,deviceScaleFactor:mobile?2:1});
  if(!signup)await context.addInitScript(({key,value})=>{localStorage.setItem(key,JSON.stringify(value));},{key:storageKey,value:session});
  if(returning)await context.addInitScript(({userId,orgId})=>sessionStorage.setItem('enerlectra.workspaceFirstWork.v1',JSON.stringify({job:'FIELD_SERVICE',userId,organizationId:orgId,expiresAt:Date.now()+30_000})),{userId:user.id,orgId});
  const logs=[];
  await context.route('**/*', async route=>{
    const req=route.request(), url=new URL(req.url()), method=req.method();
    if(url.pathname==='/auth/v1/signup'){
      signups++;
      const body=req.postDataJSON();
      assert.equal(body.email,user.email);
      assert.ok(!('firstJob' in body) && !('role' in body));
      return route.fulfill({json:user});
    }
    if(url.pathname.startsWith('/auth/v1/'))return route.fulfill({json:user});
    if(url.origin!==origin)return route.abort();
    if(!url.pathname.startsWith('/api/'))return route.continue();
    logs.push(method+' '+url.pathname);
    const path=url.pathname.slice(4);
    if(path==='/onboarding/organizations'){
      if(method==='GET') {
        discoveryReads++;
        if(startupRecovery && discoveryReads===1) {
          await discoveryDelay;
          // Simulate a delayed/no-membership response from an expired attempt.
          return route.fulfill({json:{organizations:[]}}).catch(()=>undefined);
        }
        return route.fulfill({json:{organizations:orgExists?[orgData]:[]}});
      }
      assert.equal(method,'POST');
      assert.deepEqual(req.postDataJSON(),{name,intent:'OWNER'});
      assert.equal(req.headers().authorization,'Bearer '+token);
      workspaceCreates++;orgExists=true;
      return route.fulfill({status:201,json:{organization:{id:currentId,name,onboarding_state:'ACTIVE'}}});
    }
    assert.equal(req.headers()['x-organization-id'],currentId);
    if(path==='/organization/context'){
      if(method==='PUT'){
        const payload=req.postDataJSON();
        assert.ok(!lostAccess, 'A member who cannot manage the workspace never saves setup');
        profileChanges++;
        const next = new Set(payload.capabilities.filter(item => item.status === 'ENABLED').map(item => item.key));
        assert.ok(payload.capabilities.every(item => ['ENABLED','DISABLED'].includes(item.status)));
        assert.equal(new Set(payload.capabilities.map(item=>item.key)).size,payload.capabilities.length);
        if(decidesLater){
          assert.deepEqual(payload.profileConfiguration.business_models,['PAYGO_PROVIDER','MINI_GRID']);
          assert.equal(Object.hasOwn(payload.profileConfiguration,'business_type'),false);
          assert.ok(next.has('PAYGO') && next.has('MONITORING'));
        } else {
          const job = customer?'CUSTOMER_MANAGEMENT':field?'FIELD_SERVICE':'CUSTOMER_SUPPORT';
          const newAreas=[...next].filter(key=>!enabled.has(key));
          assert.ok([...enabled].every(key=>next.has(key)), 'Setup preserves already enabled work areas');
          assert.ok(newAreas.every(key=>key===job), 'Only the selected job may turn on a new work area');
          if(newAreas.length){
            capabilityChanges++;
            if(signup&&capabilityChanges===1) return route.fulfill({status:503,json:{error:'Temporary fixture outage'}});
          }
        }
        if(payload.profileConfiguration.setup_completed_at) assert.ok(Number.isFinite(Date.parse(payload.profileConfiguration.setup_completed_at)));
        profileConfiguration=payload.profileConfiguration;
        enabled=next;
      }
      return route.fulfill({json:contextData()});
    }
    if(path==='/workspace/capabilities' && slowRegistry && profileChanges===2 && !blockedRegistry) {
      blockedRegistry=true;
      markRegistryBlocked();
      await registryDelay;
    }
    if(path==='/workspace/capabilities')return route.fulfill({json:{organizationId:currentId,capabilities:connections?[source]:[],registry:{entries:[...native(),...(connections?[{...source,kind:'CONNECTED',enabled:true,authorized:true,readiness:'AVAILABLE'}]:[])],connectionsVisible:true,connections:[]}}});
    if(path==='/integrations/connections/catalogue')return route.fulfill({json:{integrations:[],organizationId:currentId}});
    if(path==='/integrations/connections')return route.fulfill({json:{connections:[],organizationId:currentId}});
    if(customer&&method==='GET'&&path==='/resources/customers'){
      return route.fulfill({json:{organizationId:currentId,customers:imports?[{id:differentOrg,name:'Fixture Customer',status:'ACTIVE'}]:[]}});
    }
    if(customer&&!customerDenied&&method==='POST'&&path==='/resources/customers/import/preview'){
      previews++;
      assert.deepEqual(req.postDataJSON().rows,[{name:'Fixture Customer',email:'',phone:'',externalRef:''}]);
      return route.fulfill({json:{rows:[{rowIndex:0,duplicate:null}]}});
    }
    if(customer&&!customerDenied&&method==='POST'&&path==='/resources/customers/import'){
      imports++;
      const payload=req.postDataJSON();
      assert.ok(payload.batchId);
      assert.deepEqual(payload.rows,[{name:'Fixture Customer',email:'',phone:'',externalRef:'',duplicateMode:'skip'}]);
      assert.equal(previews,1);
      return route.fulfill({json:{imported:1,skipped:0,invalid:0}});
    }
    assert.equal(method,'GET','No external sends, invitations, connections, or test records should be created by setup');
    return route.fulfill({json:{organizationId:currentId,items:[],records:[],customers:[],notifications:[],more:[]}});
  });
  const page=await context.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  try {
    if(returning){
      await page.goto(origin+'/workspace', {waitUntil:'domcontentloaded', timeout:60_000});
      if(startupRecovery) {
        await page.getByText('Opening Enerlectra…',{exact:true}).waitFor();
        await page.getByText('Your workspace took too long to load. Check your connection and try again.',{exact:true}).waitFor({timeout:30000});
        assert.equal(await page.getByRole('heading',{name:'You and your business'}).count(),0);
        await page.getByRole('button',{name:'Retry organization check',exact:true}).click();
        await page.getByRole('heading',{name:'Business overview',exact:true}).waitFor();
        releaseDiscovery();
        assert.equal(discoveryReads,2);
      }
      await page.getByRole('heading',{name:'Work areas'}).waitFor();
      assert.equal(await page.getByText('Your first job',{exact:true}).count(),0);
      assert.equal(workspaceCreates,0);
      return console.log('PASS',mode);
    }
    if(signup){
      await page.goto(origin+'/signin?mode=signup', {waitUntil:'domcontentloaded', timeout:60_000});
      assert.equal(await page.getByRole('radio').count(),0,'Signup asks for credentials, not a first job');
      await page.getByLabel('Email',{exact:true}).fill(user.email);
      await page.getByLabel('Create password').fill('Fixture-Only-B3ta!');
      await page.getByRole('button',{name:'Create account',exact:true}).click();
      await page.getByRole('status').filter({hasText:'Check your email'}).waitFor();
      assert.equal(await page.evaluate(()=>sessionStorage.getItem('enerlectra.signupFirstWork.v1')),null);
      assert.equal(signups,1);
      // Model return from confirmation to the same browser tab with the signed-in fixture identity.
      await page.evaluate(({key,value})=>localStorage.setItem(key,JSON.stringify(value)),{key:storageKey,value:session});
    }
    await page.goto(origin+'/workspace', {waitUntil:'domcontentloaded', timeout:60_000});
    await page.getByRole('heading',{name:'You and your business'}).waitFor();
    assert.equal(await page.getByRole('link',{name:/Already invited/}).getAttribute('href'),'/invitations/accept');
    if(mobile) {
      const dimensions=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));
      assert.deepEqual(dimensions,{width:390,scroll:390},'Phone must receive the phone viewport, not a desktop layout');
    }
    // Check the rendered colors, not just raw token values or an illustrative design.
    const palette = await page.getByRole('button',{name:'Continue',exact:true}).evaluate(button => {
      const style = getComputedStyle(button);
      const luminance = color => {
        const rgb = color.match(/[\d.]+/g).slice(0,3).map(Number).map(v => v/255)
          .map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
        return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
      };
      const [light,dark] = [luminance(style.color),luminance(style.backgroundColor)].sort((a,b)=>b-a);
      return {contrast:(light+.05)/(dark+.05), fill:style.backgroundColor, height:button.getBoundingClientRect().height};
    });
    assert.equal(palette.fill,'rgb(24, 34, 29)','Workspace creation uses the shared ink-coloured primary action');
    assert.ok(palette.contrast>=4.5 && palette.height>=44,'Primary action has readable contrast and a usable touch height');
    assert.equal(await page.getByRole('radio').count(),0,'No job choices before the workspace exists');
    assert.equal(await page.locator('form input').count(),2,'Only your name and the business name are asked before creation');
    assert.equal(capabilityChanges,0);
    if(decidesLater) await page.screenshot({path:outDir+'/'+mode+'-step1.png'});
    await page.getByLabel('Your name').fill('Chanda Mwale');
    await page.getByLabel('Business name').fill(name);
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.getByRole('heading',{name:'How does '+name+' operate?'}).waitFor();
    await page.getByText(/Step 2 of 5/).waitFor();
    assert.equal(workspaceCreates,1);
    assert.equal(capabilityChanges,0,'A new workspace starts with nothing switched on');
    assert.equal(await page.getByRole('button',{name:/invite (a |your )?teammate/i}).count(),0);
    const setup=page.locator('.workspace-setup');
    if(decidesLater){
      await setup.getByRole('button',{name:/^Pay-as-you-go solar/}).click();
      await setup.getByRole('button',{name:/^Mini-grid operator/}).click();
      await setup.getByRole('button',{name:'Pay-as-you-go accounts',exact:true}).waitFor();
      await page.screenshot({path:outDir+'/'+mode+'-step2.png',fullPage:true});
      await setup.getByRole('button',{name:'Apply & continue',exact:true}).click();
      await page.getByRole('heading',{name:'How do you run daily work?'}).waitFor();
      assert.equal(profileChanges,1,'The business type and its work areas are saved together');
      await setup.getByRole('button',{name:'Continue',exact:true}).click();
      if(slowRegistry) await Promise.race([registryBlocked,new Promise((_,reject)=>setTimeout(()=>reject(Error('Registry refresh did not start')),5000).unref())]);
      await page.getByRole('heading',{name:'Bring information and tools in'}).waitFor({timeout:slowRegistry?5000:30000});
      if(slowRegistry) releaseRegistry();
      assert.equal(profileChanges,2,'The team plan is saved without invitations');
      await page.screenshot({path:outDir+'/'+mode+'-step3.png'});
      await page.reload({waitUntil:'domcontentloaded'});
      await page.getByRole('heading',{name:'Bring information and tools in'}).waitFor();
      await setup.getByRole('button',{name:'Continue',exact:true}).click();
      await page.getByRole('heading',{name:'Start your first real job'}).waitFor();
      await page.screenshot({path:outDir+'/'+mode+'.png'});
      await setup.getByRole('button',{name:'Open my workspace Home'}).click();
      await page.getByRole('heading',{name:'Work areas'}).waitFor();
      assert.equal(await page.locator('.workspace-setup').count(),0);
      await page.reload({waitUntil:'domcontentloaded'});
      await page.getByRole('heading',{name:'Work areas'}).waitFor();
      assert.equal(await page.locator('.workspace-setup').count(),0,'Setup does not come back once finished');
    } else {
      await setup.getByRole('button',{name:'Skip',exact:true}).click();
      await page.getByRole('heading',{name:'How do you run daily work?'}).waitFor();
      await setup.getByRole('button',{name:'Continue',exact:true}).click();
      if(lostAccess){
        await setup.getByRole('alert').filter({hasText:'Your role cannot change this business setup'}).waitFor();
        assert.equal(profileChanges,0); assert.equal(capabilityChanges,0);
        return console.log('PASS',mode);
      }
      await page.getByRole('heading',{name:'Bring information and tools in'}).waitFor();
      await setup.getByRole('button',{name:'Continue',exact:true}).click();
      await page.getByRole('heading',{name:'Start your first real job'}).waitFor();
      assert.equal(capabilityChanges,0,'Skipping turns nothing on');
      const job=setup.getByRole('button',{name:customer?/^Bring in your customers/:field?/^Book a service or repair job/:/^Help a customer/});
      if(!customer) await page.screenshot({path:outDir+'/'+mode+'.png'});
      await job.click();
      if(customerDenied || lostAccess){
        await setup.getByRole('alert').filter({hasText:'Your role can’t start this job here.'}).waitFor();
        assert.equal(capabilityChanges,0);
        assert.equal(imports,0);
      } else if(customer){
        await page.waitForURL('**/workspace/capabilities/CUSTOMER_MANAGEMENT?view=import');
        await page.getByRole('heading',{name:'Bring your customers in'}).waitFor();
        assert.equal(capabilityChanges,1,'Starting a job switches on its work area');
        assert.equal(previews,0);
        assert.equal(imports,0);
        await page.getByRole('tab',{name:/^Spreadsheet/}).click();
        await page.getByLabel('Choose a spreadsheet file').setInputFiles({name:'customer.csv',mimeType:'text/csv',buffer:Buffer.from('Name\nFixture Customer\n')});
        await page.getByRole('button',{name:'Check for duplicates before saving'}).click();
        await page.getByText('New customer',{exact:true}).waitFor();
        assert.equal(imports,0);
        await page.getByRole('button',{name:/^Save \d+ customers?$/}).click();
        await page.getByRole('status').filter({hasText:'Customers saved'}).waitFor();
        assert.equal(imports,1);
        await page.getByRole('button',{name:/^Back to (relationships|customers)$/}).click();
        await page.locator('button.native-record-open').filter({hasText:'Fixture Customer'}).waitFor();
        assert.equal(imports,1);
        await page.getByRole('button',{name:'Home',exact:true}).click();
        await page.getByRole('region',{name:'Start work',exact:true}).getByRole('link',{name:/Bring customers in/}).click();
        await page.getByRole('heading',{name:'Bring your customers in'}).waitFor();
        assert.equal(imports,1,'Reopening ordinary work from Home does not re-import records');
      } else if(field || connected){
        const destination=field?'FIELD_SERVICE':'CUSTOMER_SUPPORT';
        await page.waitForURL('**/workspace/capabilities/'+destination);
        assert.equal(capabilityChanges,0,'A work area that is already on opens in one tap');
      } else {
        if(signup) {
          await setup.getByRole('alert').waitFor();
          assert.equal(new URL(page.url()).pathname,'/workspace');
          await job.click();
        }
        await page.waitForURL('**/workspace/capabilities/CUSTOMER_SUPPORT');
        assert.equal(capabilityChanges,signup?2:1);
      }
      if(!customerDenied && !lostAccess){
        await page.goto(origin + '/workspace', {waitUntil:'domcontentloaded', timeout:60_000});
        await page.getByRole('heading',{name:'Work areas'}).waitFor();
        assert.equal(await page.locator('.workspace-setup').count(),0,'Starting a job finishes setup');
      }
    }
    assert.equal(logs.filter(path=>path.startsWith('POST /api/integrations')).length,0);
    assert.equal(logs.filter(path=>/^POST .*invitations(?:\/|\s|$)/i.test(path)).length,0);
    assert.deepEqual(errors,[]);
    console.log('PASS',mode);
  } finally {releaseDiscovery();releaseRegistry();await context.close();}
}

try{for(const mode of (process.env.FIRST_WORK_TEST_MODES?.split(',') || ['signup','connected','field','returning','startup-recovery','denied','later','slow-registry','customer','customer-denied'])) await run(mode);}
finally{await browser.close();}
