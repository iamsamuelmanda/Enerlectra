#!/usr/bin/env node
// Installations on phone and desktop: details in names and plain words, and scheduling that asks for
// the owner and date first. Local fixtures only.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const origin=process.env.BASE_URL;assert.equal(new URL(origin).hostname,'127.0.0.1');
const authOrigin=process.env.VITE_SUPABASE_URL;
const key='sb-'+new URL(authOrigin).hostname.split('.')[0]+'-auth-token',org='330b7a3b-7ff1-4df3-a26f-cf5237811089',runId='8dd52f0e-7a4d-4a53-9b61-0d5f2f6f1c11',customerId='11d52f0e-7a4d-4a53-9b61-0d5f2f6f1c11',siteId='22d52f0e-7a4d-4a53-9b61-0d5f2f6f1c11',memberId='33d52f0e-7a4d-4a53-9b61-0d5f2f6f1c11';
const user={id:'5360a776-a1c4-4314-a479-96cd70dd6c58',email:'owner@example.invalid',aud:'authenticated'};
const session={access_token:'fixture-only',refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3600,user};
const browser=await chromium.launch({args:['--no-sandbox']});
try{for(const width of [390,1280]){
 const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
 await context.addInitScript(({key,session,org})=>{localStorage.setItem(key,JSON.stringify(session));sessionStorage.setItem('enerlectra.activeOrganizationId',org);},{key,session,org});
 let owner=null,due=null,status='PLANNED',version=0;const moves=[],edits=[],unexpected=[];
 const run=()=>({id:runId,title:'Clinic solar install',status,customer_id:customerId,site_id:siteId,owner_id:owner,due_at:due,evidence:[],details:{description:'Roof access from the north',steps:[]},created_at:'2026-12-20T07:00:00Z',updated_at:'2026-12-20T10:00:0'+version+'Z'});
 await context.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname;
  if(url.origin===authOrigin)return route.fulfill({json:user});
  if(url.origin!==origin)return route.abort();
  if(!path.startsWith('/api/'))return route.continue();
  if(path==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:org,name:'Fixture',roles:['OWNER']}]}});
  if(path==='/api/organization/context')return route.fulfill({json:{organizationId:org,canManage:true,permissions:['organization.read','organization.manage','payments.manage','site.read','site.write','asset.read','asset.write','work.execute','work.assign','work.read','customer.read'],capabilityActivation:[{key:'INSTALLATION',enabled:true,available:true,explanation:'',missingWorkflows:[],missingDependencies:[]}],operatingContext:{profileName:'Fixture',profileConfiguration:{},capabilities:['INSTALLATION'],policies:{}}}});
  if(path==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:[{kind:'NATIVE',key:'INSTALLATION',label:'Installations',authorized:true,enabled:true,readiness:'AVAILABLE'}],connections:[]}}});
  const base='/api/capability-operations/INSTALLATION/records';
  if(path===base+'/'+runId+'/outcome'){const body=req.postDataJSON();moves.push(body);status=body.status;version++;return route.fulfill({json:{record:run()}});}
  if(path===base+'/'+runId&&req.method()==='PATCH'){const body=req.postDataJSON();edits.push(body);owner=body.ownerId??owner;due=body.dueAt??due;version++;return route.fulfill({json:{record:run()}});}
  if(path===base)return route.fulfill({json:{actorId:user.id,records:[run()],total:1}});
  if(path===base+'/'+runId)return route.fulfill({json:{actorId:user.id,record:run()}});
  if(req.method()!=='GET')unexpected.push(req.method()+' '+path);
  return route.fulfill({json:{organizationId:org,items:[],records:[],steps:[],events:[],teams:[],assets:[],customers:[{id:customerId,name:'Kabwe Clinic',status:'ACTIVE'}],sites:[{id:siteId,name:'Main ward',customer_id:customerId}],members:[{membershipId:'m1',actorId:memberId,name:'Ada Phiri',status:'ACTIVE',roles:[]}],total:0,page:1,pageSize:25,totalPages:1}});
 });
 context.setDefaultTimeout(12000);const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(origin+'/workspace/capabilities/INSTALLATION');
 await page.getByText('Clinic solar install',{exact:true}).waitFor();
 await page.getByRole('button',{name:'View details',exact:true}).click();
 const details=page.locator('dl').filter({hasText:'Kabwe Clinic'});await details.waitFor();
 const text=await details.innerText();
 assert.match(text,/Main ward/);assert.match(text,/Roof access from the north/);assert.doesNotMatch(text,/[0-9a-f]{8}-|[{}\[\]]/);
 assert.equal(await page.getByRole('link',{name:'Create a team and add its members'}).getAttribute('href'),'/workspace/settings/people');
 // Scheduling names what is missing before anything is typed, and opens the place to add it.
 await page.getByRole('button',{name:'Update status',exact:true}).click();
 const choice=page.getByLabel('New status');
 assert.equal(await choice.locator('option[value="INSTALLED"]').count(),0);
 await choice.selectOption('SCHEDULED');
 await page.getByText('Choose an installation owner and a target installation date before scheduling.').waitFor();
 assert.equal(await page.getByRole('button',{name:'Save status'}).isDisabled(),true);
 if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/schedule-'+width+'.png',fullPage:true});
 await page.getByRole('button',{name:'Add these now'}).click();
 await page.getByRole('combobox',{name:'Installation owner'}).selectOption(memberId);
 await page.getByLabel('Target installation date',{exact:true}).fill('2099-01-15T09:00');
 await page.getByRole('button',{name:'Save details'}).click();
 await details.getByText('Ada Phiri').waitFor();await details.getByText('15 Jan 2099').waitFor();
 await page.getByRole('button',{name:'Update status',exact:true}).click();
 await choice.selectOption('SCHEDULED');
 // Scheduling is not a final outcome: the owner/date are still mandatory, but duplicate proof is not.
 assert.equal(await page.getByLabel('What happened').count(),0);assert.equal(await page.getByLabel('Proof').count(),0);
 await page.getByRole('button',{name:'Save status'}).click();
 await page.getByText(/^Scheduled ·/).waitFor();
 assert.equal(edits.length,1);assert.equal(edits[0].ownerId,memberId);assert.deepEqual(moves,[{status:'SCHEDULED',outcome:'',evidence:[]}]);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scrolling');
 assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
 await context.close();console.log('Installation details and scheduling checks passed at '+width+'px');
}}finally{await browser.close();}
