#!/usr/bin/env node
// Exercise the real Team route against a scoped API, not an invitation provider.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const origin=process.env.BASE_URL,authOrigin=process.env.VITE_SUPABASE_URL||'https://stub-project.supabase.co';
assert.equal(new URL(origin).hostname,'127.0.0.1');
const org='team-fixture';
const user={id:'fixture-user',aud:'authenticated',email:'owner@example.invalid',app_metadata:{},user_metadata:{}};
const session={access_token:'fixture-only',refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3600,user};
const browser=await chromium.launch({...(process.env.BROWSER_PATH?{executablePath:process.env.BROWSER_PATH}:{}),args:['--no-sandbox']});
try{
 for(const width of [360,1440]){
  const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block'});
  try{
   let teamCreated=false, inviteCreated=false, failRead=false;
   let invitations=[{id:'pending',email:'pending@example.invalid',status:'PENDING',created_at:'2026-12-23',expires_at:'2099-01-01',accepted_at:null}];
   invitations.push({...invitations[0],id:'revoked',email:'revoked@example.invalid',status:'REVOKED'},{...invitations[0],id:'accepted',email:'joined@example.invalid',status:'ACCEPTED'},{...invitations[0],id:'expired',email:'expired@example.invalid',expires_at:'2000-01-01'});
   const member=(id,name,role,status='ACTIVE')=>({membershipId:id,actorId:id,name,email:id+'@example.invalid',membershipStatus:status,roles:[{key:role,name:role[0]+role.slice(1).toLowerCase(),primary:true}]});
   const members=[member('owner','Jordan Owner','OWNER'),member('tech','Avery Technician','TECHNICIAN'),member('former','Old member','TECHNICIAN','SUSPENDED')];
   const teamCalls=[],writes=[];
   await context.addInitScript(({storageKey,session,org})=>{
     localStorage.setItem(storageKey,JSON.stringify(session));sessionStorage.setItem('enerlectra.activeOrganizationId',org);
     Object.defineProperty(navigator,'share',{configurable:true,value:async data=>{window.fixtureShare=data;}});
     Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw new DOMException('Clipboard denied','NotAllowedError');}}});
   },{storageKey:'sb-'+new URL(authOrigin).hostname.split('.')[0]+'-auth-token',session,org});
   await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    if(url.origin===authOrigin&&path.startsWith('/auth/v1/'))return route.fulfill({json:user});
    if(url.origin!==origin)return route.abort();
    if(!path.startsWith('/api/'))return route.continue();
    if(path==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:org,name:'QA Solar',roles:['OWNER']}]}});
    assert.equal(req.headers()['x-organization-id'],org);
    if(path==='/api/organization/context')return route.fulfill({json:{organizationId:org,canManage:true,permissions:['organization.read','organization.manage','organization.members.manage','team.manage','work.assign'],operatingContext:{profileName:'QA',capabilities:[],profileConfiguration:{}},capabilityActivation:[]}});
    if(path==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:[],connections:[]}}});
    if(path==='/api/organization/members') return failRead?route.fulfill({status:503,json:{error:'Fixture unavailable'}}):route.fulfill({json:{organizationId:org,members}});
    if(path==='/api/organization/members/roles')return route.fulfill({json:{roles:['OWNER','TECHNICIAN','VIEWER','OPERATOR'].map(key=>({key,name:key,permissions:key==='VIEWER'?[{key:'recommendation.read'}]:[{key:'recommendation.read'},{key:'recommendation.generate'}]}))}});
    if(path==='/api/organization/members/invitations'){
      if(req.method()==='POST'){
       const body=req.postDataJSON();assert.deepEqual(body,{email:'new@example.invalid',roleKey:'VIEWER'});writes.push(path);inviteCreated=true;
       invitations.unshift({id:'new',email:body.email,status:'PENDING',created_at:new Date().toISOString(),expires_at:'2099-01-01',accepted_at:null});
       return route.fulfill({status:201,json:{invitation:{invitation_id:'new',token:'a'.repeat(64),email:body.email,role_key:body.roleKey,expires_at:'2099-01-01'},delivery:'NOT_SENT'}});
      }
      return route.fulfill({json:{invitations}});
    }
    if(path==='/api/organization/teams'){
      teamCalls.push(path);
      if(req.method()==='POST'){assert.equal(req.postDataJSON().name,'Installation');writes.push(path);teamCreated=true;return route.fulfill({json:{success:true}});}
      return route.fulfill({json:{teams:teamCreated?[{id:'team-1',name:'Installation',status:'ACTIVE',description:'',organization_team_memberships:[]}]:[],canManage:true}});
    }
    if(path==='/api/organization/work-routing'){
      teamCalls.push(path);
      return route.fulfill({json:{teams:teamCreated?[{id:'team-1',name:'Installation'}]:[],rules:[],workItems:[{id:'work',title:'Visit North Clinic',work_type:'VISIT_SITE',priority:'HIGH',status:'OPEN',teamAssignment:null}],canManage:true,canAssign:true}});
    }
    assert.equal(req.method(),'GET','Unexpected write: '+path);
    return route.fulfill({json:{organizationId:org,items:[],records:[]}});
   });
   const page=await context.newPage();page.setDefaultTimeout(15000);
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto(origin+'/workspace/settings/people',{waitUntil:'domcontentloaded'});
   await page.getByText('Jordan Owner',{exact:true}).waitFor();
   assert.equal(await page.getByText('2 active members',{exact:true}).count(),1);
   assert.equal(await page.getByText('Old member',{exact:true}).isVisible(),false);
   assert.equal(await page.getByText('pending@example.invalid',{exact:true}).isVisible(),true);
   for(const email of ['revoked','joined','expired'])assert.equal(await page.getByText(email+'@example.invalid',{exact:true}).isVisible(),false);
   assert.equal(await page.getByText('1 pending',{exact:true}).count(),1);
   assert.equal(await page.getByRole('button',{name:'Refresh',exact:true}).count(),0);
   assert.equal(await page.getByRole('button',{name:'Create invitation',exact:true}).count(),0);
   assert.equal(teamCalls.length,0);
   await page.getByText('Invitation history (3)',{exact:true}).click();
   await page.getByText('revoked@example.invalid',{exact:true}).waitFor();
   await page.getByText('Invitation history (3)',{exact:true}).click();
   await page.getByText('Automatic work routing',{exact:true}).click();
   await page.getByText(/Create a team first/).waitFor();
   assert.equal(await page.getByRole('heading',{name:'Create routing rule',exact:true}).count(),0);
   assert.equal(await page.getByLabel('Route Visit North Clinic').count(),0);
   await page.locator('details > summary').filter({hasText:/^Teams$/}).click();
   await page.getByLabel('Team name',{exact:true}).fill('Installation');
   await page.getByRole('button',{name:'Create team',exact:true}).click();
   await page.getByLabel('Target team',{exact:true}).waitFor();
   assert.equal(await page.getByLabel('Target team',{exact:true}).inputValue(),'team-1');
   await page.getByLabel('Route Visit North Clinic').waitFor();
   await page.locator('details > summary').filter({hasText:/^Teams$/}).click();
   await page.getByText('Automatic work routing',{exact:true}).click();
   await page.getByRole('button',{name:'Invite a person',exact:true}).click();
   const form=page.locator('form').filter({has:page.getByRole('heading',{name:'Invite a person',exact:true})});
   await form.getByLabel('Access role').selectOption('VIEWER');
   await form.getByText(/cannot start a chat or send messages/).waitFor();
   await form.getByLabel('Email address').fill('new@example.invalid');
   await form.getByRole('button',{name:'Create invitation',exact:true}).click();
   await page.getByText('Viewer invitation created. Not emailed.',{exact:true}).waitFor();
   assert.equal(inviteCreated,true);
   await page.getByRole('button',{name:'Share invitation',exact:true}).click();
   await page.waitForFunction(()=>Boolean(window.fixtureShare));
   assert.equal(await page.evaluate(()=>window.fixtureShare.url),origin+'/invitations/accept#'+'a'.repeat(64));
   await page.getByRole('button',{name:'Copy invitation link',exact:true}).click();
   await page.getByRole('status').filter({hasText:'Couldn’t copy automatically'}).waitFor();
   assert.equal(await page.getByLabel('Invitation link',{exact:true}).inputValue(),origin+'/invitations/accept#'+'a'.repeat(64));
   assert.deepEqual(writes,['/api/organization/teams','/api/organization/members/invitations']);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   // A foreground read does not clear the invitation form or mislabel stale members as empty.
   await form.getByLabel('Email address').fill('unsaved@example.invalid');
   failRead=true;
   await new Promise(resolve=>setTimeout(resolve,1100)); // the foreground read coalescer uses a one-second window
   await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await page.getByText(/Could not check the latest member list/).waitFor();
   assert.equal(await form.getByLabel('Email address').inputValue(),'unsaved@example.invalid');
   failRead=false;
   await page.getByRole('button',{name:'Try again',exact:true}).click();
   await page.getByText(/Could not check the latest member list/).waitFor({state:'hidden'});
   assert.equal(await page.locator('.people-management .member-row b').filter({hasText:/^Jordan Owner$/}).isVisible(),true);
   assert.deepEqual(errors,[]);
   console.log('PASS Team '+width+'px: scoped members, active invites, hidden admin configuration, team creation and native share/copy, foreground failure recovery.');
  }finally{await context.close()}
 }
}finally{await browser.close()}
