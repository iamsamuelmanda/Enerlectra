import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve,join,isAbsolute} from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';

// Local browser rehearsal with a stub API, not authenticated release evidence.
const tools=process.env.VISIT_BROWSER_TOOLS_DIR;
assert.ok(tools&&isAbsolute(tools),'Set VISIT_BROWSER_TOOLS_DIR to a local Chromium and Playwright fixture install');
const toolRequire=createRequire(join(tools,'package.json'));
const pkg=process.env.VISIT_BROWSER_EXECUTABLE?null:toolRequire('@sparticuz/chromium');
const bundled=pkg?.default??pkg??{executablePath:()=>process.env.VISIT_BROWSER_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage']};
const {chromium}=toolRequire('playwright-core');
const client=resolve('client');
const casePath='/workspace/capabilities/WARRANTY?recordId=f4f0433d-3e65-4e1e-af67-9810e2f5c68b';
const fixturePath='/test/visit-recovery-local.html';
const fixtureSession={
 access_token:'fixture-session',refresh_token:'fixture-refresh',expires_in:3600,
 expires_at:Math.floor(Date.now()/1000)+3600,user:{id:'test-user'},
};
const {createServer}=await import(pathToFileURL(join(client,'node_modules/vite/dist/node/index.js')));
const cacheDir=await mkdtemp(join(tmpdir(),'visit-recovery-vite-'));
const vite=await createServer({cacheDir,root:client,configFile:join(client,'vite.config.ts'),server:{host:'127.0.0.1',port:0},plugins:[{name:'visit-browser-test-routing',configureServer(server){
 server.middlewares.use((req,_res,next)=>{
  const path=req.url?.split('?')[0];
  if(path==='/signin'||path==='/workspace'||path==='/workspace/capabilities/WARRANTY')req.url=fixturePath;
  next();
 });
}}],define:{
 'import.meta.env.VITE_SUPABASE_URL':JSON.stringify('https://visit-test-fixture.supabase.co'),
 'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY':JSON.stringify('sb_publishable_ci_compile_fixture_only'),
}});
let browser;
try{
 await vite.listen();const root='http://127.0.0.1:'+vite.httpServer.address().port;
 browser=await chromium.launch({executablePath:await bundled.executablePath(),headless:true,args:bundled.args});
 const context=await browser.newContext({viewport:{width:360,height:800}});
 const page=await context.newPage();
 page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(session=>{
   window.sessionStorage.setItem('enerlectra.activeOrganizationId','test-org');
   window.localStorage.setItem('sb-visit-test-fixture-auth-token',JSON.stringify(session));
 },fixtureSession);
 let googleRedirect;
 await context.route('https://visit-test-fixture.supabase.co/**',route=>{
   const url=new URL(route.request().url());
   const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*'};
   if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:cors});
   if(url.pathname.endsWith('/settings'))return route.fulfill({headers:cors,json:{external:{google:true}}});
   if(url.pathname.endsWith('/token'))return route.fulfill({headers:cors,json:fixtureSession});
   if(url.pathname.endsWith('/authorize')){
    googleRedirect=url.searchParams.get('redirect_to');
    return route.fulfill({status:302,headers:{location:googleRedirect??root+'/workspace'}});
   }
   return route.abort();
 });
 const bodies=[];
 const stored=new Map();
 let finishFirst;
 let scenario='lost-success';
 let rejectedAttempts=0;
 await page.route('**/api/capability-operations/service-cases/**',async route=>{
   if(route.request().method()==='GET')return route.fulfill({json:{organizationId:'test-org',available:true,canCreate:true,page:1,total:0,visits:[]}});
   const body=route.request().postDataJSON();bodies.push(body);
   if(scenario==='rejected'){
    rejectedAttempts++;
    if(rejectedAttempts===1)return route.abort('connectionreset');
    if(rejectedAttempts===2)return route.fulfill({status:422,json:{code:'SERVICE_VISIT_TECHNICIAN_INVALID',error:'Choose an active team member who can carry out work.'}});
    stored.set(body.id,body);
    return route.fulfill({json:{organizationId:'test-org',visit:{id:body.id}}});
   }
   if(bodies.length===1){
     stored.set(body.id,body);
     await new Promise(resolve=>{finishFirst=resolve;});
     return route.abort('connectionreset');
   }
   if(bodies.length===2)return route.fulfill({status:401,json:{code:'UNAUTHENTICATED',error:'Fixture session expired'}});
   const saved=stored.get(body.id);
   if(!saved)return route.fulfill({status:409,json:{code:'SERVICE_VISIT_REQUEST_CONFLICT',error:'Request identity changed.'}});
   return route.fulfill({json:{organizationId:'test-org',visit:{id:body.id}}});
 });
 await page.goto(root+'/test/visit-recovery-local.html');
 await page.getByRole('button',{name:'Book a visit'}).click();
 await page.getByRole('button',{name:'Create visit'}).click();
 await page.getByText('Describe what this visit should achieve.',{exact:true}).waitFor();
 const purpose=page.getByLabel('What should this visit achieve?');
 await purpose.fill('Inspect fixture inverter and verify the first reading.');
 await context.setOffline(true);
 await page.getByText('You’re offline. Reconnect before saving.').waitFor();
 assert.equal(await page.getByRole('button',{name:'Create visit'}).isEnabled(),false);
 assert.equal(bodies.length,0);
 await context.setOffline(false);
 await page.getByRole('button',{name:'Create visit'}).click();
 await page.getByText('Still checking whether the visit was saved.',{exact:false}).waitFor();
 assert.equal(typeof finishFirst,'function');
 finishFirst(); finishFirst=undefined;
 await page.getByRole('button',{name:'Retry this request'}).waitFor();
 await page.reload();
 await page.getByRole('button',{name:'Continue checking your visit'}).click();
 assert.equal(await purpose.inputValue(),'Inspect fixture inverter and verify the first reading.');
 await page.getByRole('button',{name:'Retry this request'}).click();
 await page.getByRole('link',{name:'Sign in and return to this case'}).click();
 await page.getByRole('heading',{name:'Sign in'}).waitFor();
 assert.match(page.url(),/signin\?reauth=1&redirect=/);
 await page.getByRole('textbox',{name:'Email',exact:true}).fill('fixture@example.invalid');
 await page.getByLabel('Password',{exact:true}).fill('synthetic-password-only');
 await page.getByRole('button',{name:'Sign in',exact:true}).click();
 await page.waitForURL(root+casePath);
 await page.getByRole('button',{name:'Continue checking your visit'}).click();
 await page.getByRole('button',{name:'Retry this request'}).click();
 await page.getByText('Field Service visit destination').waitFor();
 assert.equal(bodies.length,3);assert.equal(stored.size,1);
 assert.deepEqual(bodies[0],bodies[1]);assert.deepEqual(bodies[0],bodies[2]);
 assert.equal(await page.evaluate(()=>Object.keys(sessionStorage).some(k=>k.startsWith('enerlectra.visit-recovery.v1:'))),false);
 // Lost response with no committed write, followed by an authoritative rejection on replay.
 scenario='rejected';
 await page.goto(root+fixturePath);
 await page.getByRole('button',{name:'Book a visit'}).click();
 await purpose.fill('Check a fixture inverter after the technician changed.');
 await page.getByText('Technician and appointment (optional now)').click();
 await page.getByRole('combobox',{name:/^Assigned technician/}).selectOption({label:'Fixture technician'});
 const retry=page.getByRole('button',{name:'Retry this request'});
 await page.getByRole('button',{name:'Create visit'}).click();
 await retry.click();
 await page.getByText('Choose an active team member who can carry out work.',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Discard unsaved visit'}).waitFor();
 assert.equal(await page.getByRole('combobox',{name:/^Assigned technician/}).isEnabled(),true);
 await page.waitForFunction(()=>document.activeElement?.getAttribute('name')==='assignedTo');
 assert.deepEqual(bodies[3],bodies[4]);
 await page.getByRole('combobox',{name:/^Assigned technician/}).selectOption('');
 await page.getByRole('button',{name:'Create visit'}).click();
 await page.getByText('Field Service visit destination').waitFor();
 assert.notEqual(bodies[3].id,bodies[5].id);
 assert.equal(bodies[5].assignedTo,undefined);
 assert.equal(stored.size,2);

 const authUrl=root+'/signin?reauth=1&redirect='+encodeURIComponent(casePath);
 await page.goto(authUrl);
 await page.getByRole('button',{name:'Continue with Google'}).click();
 await page.waitForURL(root+casePath);
 assert.equal(googleRedirect,root+casePath);
 assert.deepEqual(errors,[]);
 console.log('PASS at 360px: offline/slow/reload/password recovery, safe retry unlock and one corrected write, Google case destination.');
}finally{await browser?.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
