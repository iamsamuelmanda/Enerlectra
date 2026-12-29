#!/usr/bin/env node
// Site activity links and closing an inspection that never happened, on phone and desktop.
// Local fixtures only.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const origin=process.env.BASE_URL;assert.equal(new URL(origin).hostname,'127.0.0.1');
const authOrigin=process.env.VITE_SUPABASE_URL;
const key='sb-'+new URL(authOrigin).hostname.split('.')[0]+'-auth-token',org='330b7a3b-7ff1-4df3-a26f-cf5237811089',runId='8dd52f0e-7a4d-4a53-9b61-0d5f2f6f1c11',customerId='11d52f0e-7a4d-4a53-9b61-0d5f2f6f1c11',siteId='22d52f0e-7a4d-4a53-9b61-0d5f2f6f1c11',workId='44d52f0e-7a4d-4a53-9b61-0d5f2f6f1c11',installId='55d52f0e-7a4d-4a53-9b61-0d5f2f6f1c11',memberId='33d52f0e-7a4d-4a53-9b61-0d5f2f6f1c11';
const user={id:'5360a776-a1c4-4314-a479-96cd70dd6c58',email:'owner@example.invalid',aud:'authenticated'};
const session={access_token:'fixture-only',refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3600,user};
const browser=await chromium.launch({args:['--no-sandbox']});
try{for(const width of [390,1280]){
 const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
 await context.addInitScript(({key,session,org})=>{localStorage.setItem(key,JSON.stringify(session));sessionStorage.setItem('enerlectra.activeOrganizationId',org);},{key,session,org});
 let owner=null,due=null,status='OPEN',version=0;const moves=[],edits=[],unexpected=[];
 const run=()=>({id:runId,title:'Roof inspection',status,customer_id:customerId,site_id:siteId,owner_id:owner,due_at:due,evidence:[],details:{description:'Roof access from the north',steps:[]},created_at:'2026-12-20T07:00:00Z',updated_at:'2026-12-20T10:00:0'+version+'Z'});
 await context.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname;
  if(url.origin===authOrigin)return route.fulfill({json:user});
  if(url.origin!==origin)return route.abort();
  if(!path.startsWith('/api/'))return route.continue();
  if(path==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:org,name:'Fixture',roles:['OWNER']}]}});
  if(path==='/api/organization/context')return route.fulfill({json:{organizationId:org,canManage:true,permissions:['organization.read','organization.manage','payments.manage','site.read','site.write','asset.read','asset.write','work.execute','work.assign','work.read','customer.read'],capabilityActivation:[{key:'SITE_MANAGEMENT',enabled:true,available:true,explanation:'',missingWorkflows:[],missingDependencies:[]}],operatingContext:{profileName:'Fixture',profileConfiguration:{},capabilities:['SITE_MANAGEMENT','INSTALLATION'],policies:{}}}});
  if(path==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:[{kind:'NATIVE',key:'SITE_MANAGEMENT',label:'Sites',authorized:true,enabled:true,readiness:'AVAILABLE'}],connections:[]}}});
  const base='/api/capability-operations/SITE_MANAGEMENT/records';
  if(path===base+'/'+runId+'/outcome'){const body=req.postDataJSON();moves.push(body);status=body.status;version++;return route.fulfill({json:{record:run()}});}
  if(path===base+'/'+runId&&req.method()==='PATCH'){const body=req.postDataJSON();edits.push(body);owner=body.ownerId??owner;due=body.dueAt??due;version++;return route.fulfill({json:{record:run()}});}
  if(path===base)return route.fulfill({json:{actorId:user.id,records:[run()],total:1}});
  if(path===base+'/'+runId)return route.fulfill({json:{actorId:user.id,record:run()}});
  if(path==='/api/resources/operations-history')return route.fulfill({json:{organizationId:org,targetId:siteId,history:[['SITE_MANAGEMENT',runId,'Roof inspection'],['INSTALLATION',installId,'Clinic solar install'],['WORK',workId,'Replace the fuse']].map(([source,id,title])=>({source,id,title,status:'OPEN',occurredAt:'2026-12-20T07:00:00Z',dueAt:null}))}});
  if(req.method()!=='GET')unexpected.push(req.method()+' '+path);
  return route.fulfill({json:{organizationId:org,items:[],records:[],steps:[],events:[],teams:[],assets:[],customers:[{id:customerId,name:'Kabwe Clinic',status:'ACTIVE'}],sites:[{id:siteId,name:'Main ward',customer_id:customerId}],members:[{membershipId:'m1',actorId:memberId,name:'Ada Phiri',status:'ACTIVE',roles:[]}],total:0,page:1,pageSize:25,totalPages:1}});
 });
 context.setDefaultTimeout(12000);const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(origin+'/workspace/capabilities/SITE_MANAGEMENT');
 // Every entry in a site's activity opens its own record.
 await page.getByRole('button',{name:'View activity'}).first().click();
 const activity=page.locator('[aria-live="polite"]').filter({has:page.getByRole('heading',{name:/Location activity/})});
 assert.equal(await activity.getByRole('link',{name:/^Replace the fuse/}).getAttribute('href'),'/workspace/work/'+workId);
 assert.equal(await activity.getByRole('link',{name:/^Clinic solar install/}).getAttribute('href'),'/workspace/capabilities/INSTALLATION?recordId='+installId);
 await activity.getByText(/Installation · Not planned yet/).waitFor();
 if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/activity-'+width+'.png',fullPage:true});
 await activity.getByRole('link',{name:/^Roof inspection/}).click();
 await page.waitForURL(url=>url.searchParams.get('recordId')===runId);
 // Closing without a visit asks why, not for proof. Closing after an inspection still needs proof.
 await page.getByRole('button',{name:'Update status',exact:true}).click();
 const choice=page.getByLabel('New status');
 assert.equal(await choice.locator('option[value="CLOSED"]').innerText(),'Closed without inspection');
 await choice.selectOption('SCHEDULED');await page.getByLabel('Note (optional)').waitFor();
 assert.equal(await page.getByLabel('Proof').count(),0,'a step along the way needs no proof');
 await choice.selectOption('CLOSED');
 assert.equal(await page.getByLabel('Proof').count(),0);
 const save=page.getByRole('button',{name:'Save status'});assert.equal(await save.isDisabled(),true);
 await page.getByLabel('Why was there no inspection?').fill('Customer moved away');
 if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/no-inspection-'+width+'.png',fullPage:true});
 await save.click();
 await page.getByText(/^Closed ·/).first().waitFor();
 assert.deepEqual(moves,[{status:'CLOSED',outcome:'Closed without inspection: Customer moved away',evidence:[{type:'CLOSED_WITHOUT_INSPECTION',reference:'No inspection was done'}]}]);
 status='INSPECTED';await page.reload();
 await page.getByRole('button',{name:'Update status',exact:true}).click();
 assert.equal(await choice.locator('option[value="CLOSED"]').innerText(),'Closed');
 await choice.selectOption('CLOSED');await page.getByLabel('What happened').fill('All good');
 assert.equal(await save.isDisabled(),true,'a completed inspection still needs proof');
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scrolling');
 assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
 await context.close();console.log('Site activity and closed-without-inspection checks passed at '+width+'px');
}}finally{await browser.close();}
