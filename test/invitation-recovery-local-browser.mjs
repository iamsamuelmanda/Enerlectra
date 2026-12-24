import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const cacheDir=await mkdtemp(join(tmpdir(),'invitation-vite-'));
const client=resolve('client');
const { createServer }=await import(join(client,'node_modules/vite/dist/node/index.js'));
const host='https://invite-fixture.supabase.co';
const storageKey='sb-invite-fixture-auth-token';
const token='a'.repeat(64);
const invitation='/invitations/accept';
const session=email=>({access_token:'fixture-'+email,refresh_token:'fixture-refresh',expires_in:3600,
 expires_at:Math.floor(Date.now()/1000)+3600,user:{id:email,email,aud:'authenticated'}});
process.chdir(client);
const vite=await createServer({root:client,cacheDir,configFile:join(client,'vite.config.ts'),
 server:{host:'127.0.0.1',port:0},define:{
  'import.meta.env.VITE_SUPABASE_URL':JSON.stringify(host),
  'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY':JSON.stringify('sb_publishable_ci_compile_fixture_only'),
 }});
let browser;
try {
 await vite.listen();
 const root='http://127.0.0.1:'+vite.httpServer.address().port;
 browser=await chromium.launch({executablePath:process.env.INVITATION_CHROMIUM,headless:true,args:['--no-sandbox']});
 const context=await browser.newContext({viewport:{width:360,height:800}});
 const page=await context.newPage();
 page.setDefaultTimeout(10000);
 await page.addInitScript(({storageKey, fixture, invited})=>{
   if (!sessionStorage.getItem('invite-fixture-seeded')) {
     localStorage.setItem(storageKey,JSON.stringify(fixture));
     sessionStorage.setItem('invite-fixture-seeded','1');
   }
   if (location.pathname === '/workspace' && location.search === '?fixture-google-return=1') {
     localStorage.setItem(storageKey,JSON.stringify(invited));
   }
 },{storageKey,fixture:session('wrong@example.test'),invited:session('invited@example.test')});
 let oauth;
 const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*'};
 await context.route(host+'/**',route=>{
   const url=new URL(route.request().url());
   if (route.request().method()==='OPTIONS') return route.fulfill({status:204,headers:cors});
   if (url.pathname.endsWith('/settings')) return route.fulfill({headers:cors,json:{external:{google:true}}});
   if (url.pathname.endsWith('/authorize')) {
     oauth=url;
     return route.fulfill({status:302,headers:{location:root+'/workspace?fixture-google-return=1'}});
   }
   return route.abort();
 });
 let accepted = false;
 let activeRole = 'VIEWER';
 let saved = false;
 const chatRequests = [];
 const issuedRoles = [];
 const conversation = { id:'sample-thread', title:'Sample conversation', status:'ACTIVE', last_message_at:null };
 const alertId='7a44cf17-9b42-4369-9b29-554e984d49c7';
 const alertTitle='Check inverter temperature';
 const alertHref='/workspace/capabilities/MONITORING?recordId='+alertId;
 const monitorCapability={key:'MONITORING',label:'Monitoring',kind:'NATIVE',requiredPermission:'situation.read',enabled:true,authorized:true,readiness:'PARTIAL'};
 let exactRecordReads=0;
 const rolePermissions = role => ['organization.read','recommendation.read','situation.read', ...(role === 'OPERATOR' || role === 'OWNER' ? ['recommendation.generate'] : [])];
 await context.route('**/api/**', route => {
   const request = route.request();
   const path = new URL(request.url()).pathname;
   if (path === '/api/onboarding/organizations') return route.fulfill({json:{organizations:accepted ? [{id:'test-org', name:'Sample Services', roles:[activeRole]}] : []}});
   if (path === '/api/evidence/documents') return route.fulfill({json:{organizationId:'test-org',documents:[]}});
   if (path === '/api/organization/context') return route.fulfill({json:{
     organizationId:'test-org', operatingContext:{profileName:'Service operations',profileConfiguration:{},capabilities:['MONITORING'],capabilityStatuses:{MONITORING:'ENABLED'}},
     permissions:rolePermissions(activeRole), canManage:activeRole === 'OWNER', capabilityActivation:[{key:'MONITORING',state:'PARTIAL'}],
   }});
   if (path === '/api/workspace/capabilities') return route.fulfill({json:{organizationId:'test-org',capabilities:[],registry:{entries:[monitorCapability],connectionsVisible:false,connections:[]}}});
   if (path === '/api/capability-operations/monitoring/attention') return route.fulfill({json:{
     organizationId:'test-org',items:[{id:alertId,title:alertTitle,severity:'MEDIUM',nextStep:'Review the alert',href:alertHref}],more:false,
   }});
   if (path === '/api/capability-operations/MONITORING/records') {
     assert.equal(new URL(request.url()).searchParams.get('recordId'),alertId);
     assert.equal(request.headers()['x-organization-id'],'test-org');
     assert.equal(request.headers().authorization,'Bearer fixture-invited@example.test');
     assert.equal(request.method(),'GET');
     exactRecordReads++;
     return route.fulfill({json:{organizationId:'test-org',records:[{id:alertId,title:alertTitle,status:'OPEN',next_step:'This alert is read-only in your role.',created_at:'2026-12-10T08:00:00Z'}]}});
   }
   if (path === '/api/organization/members') return route.fulfill({json:{organizationId:'test-org',members:[]}});
   if (path === '/api/organization/members/roles') return route.fulfill({json:{roles:['VIEWER','OPERATOR'].map(key=>({
     key, name:key, permissions:rolePermissions(key).map(key=>({key})),
   }))}});
   if (path === '/api/organization/members/invitations') {
     if (request.method() !== 'POST') return route.fulfill({json:{invitations:[]}});
     assert.equal(request.headers()['x-organization-id'],'test-org');
     assert.equal(request.headers().authorization,'Bearer fixture-invited@example.test');
     const {email, roleKey} = request.postDataJSON();
     issuedRoles.push(roleKey);
     return route.fulfill({status:201,json:{invitation:{email,role_key:roleKey,token:'b'.repeat(64),expires_at:'2027-01-01'}}});
   }
   if (path === '/api/intelligence/ellie/conversations') {
     if (request.method() === 'POST') {
       chatRequests.push(path);
       if (activeRole !== 'OPERATOR') return route.fulfill({status:403,json:{code:'MISSING_PERMISSION'}});
       saved = true;
       return route.fulfill({json:{conversation}});
     }
     return route.fulfill({json:{conversations:saved ? [conversation] : []}});
   }
   if (path === '/api/intelligence/ellie') {
     chatRequests.push(path);
     if (activeRole !== 'OPERATOR') return route.fulfill({status:403,json:{code:'MISSING_PERMISSION'}});
     return route.fulfill({json:{conversationId:conversation.id}});
   }
   if (path === '/api/intelligence/ellie/conversations/sample-thread/messages') return route.fulfill({json:{
     messages:[{id:'ellie-answer',role:'ASSISTANT',content:'Here is the information for your workspace.',created_at:'2026-12-10'}],
   }});
   return route.fulfill({json:{}});
 });
 const acceptCalls=[];
 await context.route('**/api/organization/members/invitations/accept',route=>{
   const req=route.request();
   acceptCalls.push({token:req.postDataJSON().token,authorization:req.headers().authorization});
   if (req.headers().authorization !== 'Bearer fixture-invited@example.test') {
     return route.fulfill({status:403,json:{code:'INVITATION_EMAIL_MISMATCH'}});
   }
   if(!accepted){
     accepted = true;
     return route.abort('failed'); // The membership saved, but the acceptance receipt was lost.
   }
   return route.fulfill({json:{organization_id:'test-org'}});
 });
 await page.goto(root+invitation+'#'+token);
 await page.getByText('wrong@example.test',{exact:true}).waitFor();
 assert.equal(await page.getByLabel('Invitation code').count(),0,'a valid link needs no code entry');
 await page.getByRole('button',{name:'Accept invitation',exact:true}).click();
 await page.getByRole('alert').filter({hasText:'This invitation was sent to a different email address'}).waitFor();
 assert.equal(await page.getByText('INVITATION_EMAIL_MISMATCH',{exact:true}).count(),0);
 assert.equal(await page.getByRole('button',{name:'Accept invitation',exact:true}).count(),0);
 const switchButton=page.getByRole('button',{name:'Switch account',exact:true});
 assert.ok((await switchButton.boundingBox()).width>200,'main recovery action must be visible and wide on mobile');
 await switchButton.click();
 await page.getByText('Use the email address that received your workspace invitation.',{exact:false}).waitFor();
 assert.ok(!page.url().includes(token));
 await page.getByRole('button',{name:'Continue with Google',exact:true}).click();
 await page.getByText('invited@example.test',{exact:true}).waitFor();
 assert.equal(new URL(page.url()).pathname,invitation);
 assert.equal(oauth.searchParams.get('prompt'),'select_account');
 assert.equal(oauth.searchParams.get('redirect_to'),root+'/workspace');
 assert.ok(!oauth.href.includes(token));
 assert.equal(acceptCalls.length,1,'switching accounts must not accept automatically');
 await page.getByRole('button',{name:'Accept invitation',exact:true}).click();
 await page.getByRole('alert').filter({hasText:'We couldn’t confirm the result'}).waitFor();
 assert.equal(await page.getByText('You joined the workspace.',{exact:true}).count(),0);
 assert.equal(await page.getByRole('link',{name:'Open workspace Home'}).count(),0);
 await page.reload();
 await page.getByText('invited@example.test',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Accept invitation',exact:true}).click();
 await page.getByText('You joined the workspace.',{exact:true}).waitFor();
 assert.equal(acceptCalls[1].token,token);
 assert.equal(acceptCalls[1].authorization,'Bearer fixture-invited@example.test');
 assert.deepEqual(acceptCalls[2],acceptCalls[1]);
 assert.equal(await page.evaluate(()=>sessionStorage.getItem('enerlectra.invitationRecovery')),null);
 await page.getByText('Your role: Viewer',{exact:true}).waitFor();
 await page.getByText('Sample Services',{exact:true}).waitFor();
 assert.ok(!page.url().includes(token),'the joined confirmation must not retain the invitation code');
 await page.getByRole('link',{name:'Open workspace Home'}).click();
 await page.waitForURL(root+'/workspace');
 const assignment=page.getByRole('link',{name:new RegExp('^'+alertTitle)});
 await assignment.click();
 await page.waitForURL(root+alertHref);
 await page.getByText('This alert is read-only in your role.',{exact:true}).waitFor();
 assert.ok(exactRecordReads>=1);
 assert.equal(await page.getByRole('button',{name:'Update status'}).count(),0);
 assert.equal(await page.getByRole('button',{name:'Assign alert'}).count(),0);
 await page.goto(root+'/workspace/ellie');
 await page.getByText('Ellie is read-only for your role',{exact:true}).waitFor();
 await page.getByText('You don’t have any saved conversations in this workspace.',{exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'New chat',exact:true}).count(),0);
 assert.equal(await page.getByRole('combobox',{name:'Choose a saved Ellie conversation'}).count(),0);
 assert.equal(await page.getByRole('textbox',{name:'Message Ellie'}).count(),0);
 assert.equal(chatRequests.length,0);
 saved = true;
 await page.reload();
 await page.getByText('Here is the information for your workspace.',{exact:true}).waitFor();
 assert.equal(await page.getByRole('combobox',{name:'Choose a saved Ellie conversation'}).count(),1);
 assert.equal(await page.getByRole('textbox',{name:'Message Ellie'}).count(),0);
 activeRole = 'OPERATOR';
 saved = false;
 await page.reload();
 await page.getByRole('textbox',{name:'Message Ellie'}).fill('Find my work');
 await page.getByRole('button',{name:'Send',exact:true}).click();
 await page.getByText('Here is the information for your workspace.',{exact:true}).waitFor();
 assert.deepEqual(chatRequests,['/api/intelligence/ellie/conversations','/api/intelligence/ellie']);
 activeRole = 'OWNER';
 await page.goto(root+'/workspace/settings/people');
 await page.getByRole('button',{name:'Invite a person',exact:true}).click();
 const inviteForm = page.locator('form').filter({has:page.getByRole('heading',{name:'Invite a person'})});
 await inviteForm.waitFor();
 const role = inviteForm.getByLabel('Access role');
 const create = inviteForm.getByRole('button',{name:'Create invitation',exact:true});
 assert.equal(await create.isEnabled(),false,'invitation requires an explicit role');
 await role.selectOption('VIEWER');
 await inviteForm.getByText(/cannot start a chat or send messages/).waitFor();
 await role.selectOption('OPERATOR');
 await inviteForm.getByText(/Can chat with Ellie/).waitFor();
 await role.selectOption('VIEWER');
 await inviteForm.getByLabel('Email address').fill('viewer@example.test');
 await create.click();
 await page.getByText('Viewer invitation created. Not emailed.',{exact:true}).waitFor();
 assert.deepEqual(issuedRoles,['VIEWER']);
 await page.getByText(/They need to sign in with that address/).waitFor();
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw new DOMException('Clipboard denied','NotAllowedError');}}}));
 await page.getByRole('button',{name:'Copy invitation link'}).click();
 await page.getByRole('status').filter({hasText:'Couldn’t copy automatically'}).waitFor();
 const manualLink=page.getByLabel('Invitation link',{exact:true});
 assert.equal(await manualLink.getAttribute('readonly'),'');
 assert.ok(await manualLink.evaluate(field=>document.activeElement===field&&field.selectionStart===0&&field.selectionEnd===field.value.length));
 assert.equal(await manualLink.inputValue(),root+invitation+'#'+'b'.repeat(64));

 const anonymous=await browser.newContext({viewport:{width:360,height:800}});
 const guest=await anonymous.newPage();
 guest.setDefaultTimeout(10000);
 await guest.goto(root+invitation+'#'+token);
 await guest.getByRole('button',{name:'Sign in with invited email'}).waitFor();
 assert.equal(await guest.getByRole('button',{name:'Accept invitation',exact:true}).count(),0);
 assert.equal(await guest.getByLabel('Invitation code').count(),0);
 await guest.goto(root+invitation+'#%E0%A4%A');
 await guest.getByLabel('Invitation code').waitFor();
 assert.equal(await guest.getByRole('button',{name:'Sign in with invited email'}).isEnabled(),false);
 console.log('PASS: mobile invite account mismatch, account chooser, same-tab return, lost-join receipt retry, exact read-only Monitoring record, Viewer empty/read states, Operator chat, intentional role selection, signed-out and broken-link states (mock providers).');
} finally {
 await browser?.close();
 await vite.close();
 await rm(cacheDir,{recursive:true,force:true});
}
