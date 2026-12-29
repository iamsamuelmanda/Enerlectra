#!/usr/bin/env node
// Commissioning on phone and desktop: a failed check is retested in place, the person who ran the
// tests is told someone else must accept, and a second manager gets the form. Local fixtures only.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const origin=process.env.BASE_URL;assert.equal(new URL(origin).hostname,'127.0.0.1');
const authOrigin=process.env.VITE_SUPABASE_URL;
const key='sb-'+new URL(authOrigin).hostname.split('.')[0]+'-auth-token',org='330b7a3b-7ff1-4df3-a26f-cf5237811089',runId='8dd52f0e-7a4d-4a53-9b61-0d5f2f6f1c11';
const user={id:'5360a776-a1c4-4314-a479-96cd70dd6c58',email:'owner@example.invalid',aud:'authenticated'};
const session={access_token:'fixture-only',refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3600,user};
const browser=await chromium.launch({args:['--no-sandbox']});
try{for(const width of [390,1280]){
 const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
 await context.addInitScript(({key,session,org})=>{localStorage.setItem(key,JSON.stringify(session));sessionStorage.setItem('enerlectra.activeOrganizationId',org);},{key,session,org});
 let status='FAILED',acceptance=null,failTest=true,version=0;const moves=[],saves=[],unexpected=[];
 const attempts=[
  {id:'a2',test_code:'earth-check',test_name:'Earth check',result:'PASS',is_required:true,performed_at:'2026-12-20T09:00:00Z',measured_value:null,acceptance_criteria:{},evidence:[{reference:'Photo 2'}]},
  {id:'a1',test_code:'voltage-check',test_name:'Voltage check',result:'FAIL',is_required:true,performed_at:'2026-12-20T08:00:00Z',measured_value:'190 V',acceptance_criteria:{expectedResult:'220 to 240 V'},evidence:[{reference:'Photo 1'}]}];
 const run=()=>({id:runId,title:'Clinic handover tests',status,created_at:'2026-12-20T07:00:00Z',updated_at:'2026-12-20T10:00:0'+version+'Z',details:{}});
 await context.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname;
  if(url.origin===authOrigin)return route.fulfill({json:user});
  if(url.origin!==origin)return route.abort();
  if(!path.startsWith('/api/'))return route.continue();
  if(path==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:org,name:'Fixture',roles:['OWNER']}]}});
  if(path==='/api/organization/context')return route.fulfill({json:{organizationId:org,canManage:true,permissions:['organization.read','organization.manage','payments.manage','site.read','site.write','asset.read','asset.write','work.execute'],capabilityActivation:[{key:'COMMISSIONING',enabled:true,available:true,explanation:'',missingWorkflows:[],missingDependencies:[]}],operatingContext:{profileName:'Fixture',profileConfiguration:{},capabilities:['COMMISSIONING'],policies:{}}}});
  if(path==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:[{kind:'NATIVE',key:'COMMISSIONING',label:'Commissioning',authorized:true,enabled:true,readiness:'AVAILABLE'}],connections:[]}}});
  const base='/api/capability-operations/';
  if(path===base+'COMMISSIONING/records/'+runId+'/outcome'){const body=req.postDataJSON();moves.push(body);status=body.status;version++;return route.fulfill({json:{record:run()}});}
  if(path===base+'COMMISSIONING/records')return route.fulfill({json:{actorId:user.id,records:[run()],total:1}});
  if(path===base+'COMMISSIONING/records/'+runId)return route.fulfill({json:{actorId:user.id,record:run()}});
  if(path===base+'commissioning/'+runId+'/tests'){
   if(req.method()==='GET')return route.fulfill({json:{attempts,total:attempts.length,acceptance}});
   const body=req.postDataJSON();saves.push(body);
   if(failTest){failTest=false;return route.fulfill({status:409,json:{error:'Commissioning check could not be recorded'}});}
   attempts.unshift({id:'a3',test_code:body.testCode,test_name:body.testName,result:body.result,is_required:body.isRequired,performed_at:'2026-12-20T11:00:00Z',measured_value:body.measuredValue??null,acceptance_criteria:body.acceptanceCriteria??{},evidence:body.evidence});
   status='PASSED';acceptance='SOMEONE_ELSE';version++;
   return route.fulfill({status:201,json:{capability:'COMMISSIONING',test:attempts[0],runStatus:status,finalized:true}});
  }
  if(req.method()!=='GET')unexpected.push(req.method()+' '+path);
  return route.fulfill({json:{organizationId:org,items:[],records:[],sites:[],assets:[],customers:[],members:[],teams:[],total:0,page:1,pageSize:25,totalPages:1}});
 });
 context.setDefaultTimeout(12000);const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(origin+'/workspace/capabilities/COMMISSIONING');
 const history=page.getByRole('region',{name:'Commissioning test history'});
 await history.getByText('Voltage check (voltage-check)',{exact:true}).waitFor();
 assert.equal(await history.getByRole('button',{name:/^Retest/}).count(),1,'only the failed check offers a retest');
 await history.getByRole('button',{name:'Retest Voltage check',exact:true}).click();
 await page.getByRole('heading',{name:'Retest: Voltage check'}).waitFor();
 assert.equal(await page.getByLabel('Check reference *').inputValue(),'voltage-check');
 assert.equal(await page.getByLabel('Expected result (optional)').inputValue(),'220 to 240 V');
 assert.equal(await page.getByLabel(/This is the last test/).isChecked(),true);
 await page.getByLabel('Result',{exact:true}).selectOption('PASS');
 await page.getByLabel('Evidence reference *').fill('Photo 3');
 if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/retest-'+width+'.png',fullPage:true});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scrolling');
 // The first save fails after the run is reopened: what was typed stays, and the run is not reopened twice.
 const save=page.getByRole('button',{name:'Record test',exact:true});
 await save.click();
 await page.getByText('Commissioning check could not be recorded').first().waitFor();
 assert.equal(await page.getByLabel('Evidence reference *').inputValue(),'Photo 3');
 await save.click();
 // The tester is told why they cannot accept, instead of being refused after filling in a form.
 await page.getByRole('heading',{name:'Someone else needs to accept this'}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Accept commissioning run'}).count(),0);
 assert.deepEqual(moves.map(move=>move.status),['REQUIRES_RETEST']);
 assert.equal(saves.length,2);assert.deepEqual(saves[0],saves[1]);
 assert.equal(saves[1].testCode,'voltage-check');assert.equal(saves[1].finalize,true);
 assert.equal(await history.getByRole('button',{name:/^Retest/}).count(),0,'the newest result passed');
 if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/accept-'+width+'.png',fullPage:true});
 acceptance='ALLOWED';await page.reload();
 await page.getByRole('button',{name:'Accept commissioning run'}).waitFor();
 assert.equal(await page.getByRole('heading',{name:'Someone else needs to accept this'}).count(),0);
 assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
 await context.close();console.log('Commissioning retest and acceptance checks passed at '+width+'px');
}}finally{await browser.close();}
