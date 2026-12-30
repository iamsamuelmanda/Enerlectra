import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';

const tools=process.env.VISIT_BROWSER_TOOLS_DIR;
const toolRequire=tools?createRequire(join(tools,'package.json')):null;
const {chromium}=toolRequire?toolRequire('playwright-core'):await import('playwright');
const pkg=toolRequire?.('@sparticuz/chromium');
const portable=pkg?.default??pkg;
// The CI suite already has a Vite server. Reuse its compiled module graph
// instead of launching a second cold dependency optimizer just for this fixture.
const sharedOrigin=process.env.VITE_SUPABASE_URL==='https://stub-project.supabase.co'?process.env.BASE_URL:undefined;
const fixtureSupabase=sharedOrigin?process.env.VITE_SUPABASE_URL:'https://field-fixture.supabase.co';
if (sharedOrigin) {
 const url=new URL(sharedOrigin);
 assert.equal(url.origin,sharedOrigin);
 assert.equal(url.protocol,'http:');
 assert.equal(url.hostname,'127.0.0.1');
 assert.equal(fixtureSupabase,'https://stub-project.supabase.co');
}
const storageKey='sb-'+new URL(fixtureSupabase).hostname.split('.')[0]+'-auth-token';
let cacheDir,vite;
let browser;
const siteId='f4f0433d-3e65-4e1e-af67-9810e2f5c68b';
const visitId='d0d0fd55-b6e6-4201-a65b-ec5eba588734';
const organizationId='fixture-org',actorId='fixture-actor';
let visit={id:visitId,organization_id:organizationId,assigned_to:actorId,site_id:siteId,status:'DISPATCHED',title:'Inspect the Kabwe inverter',
 scheduled_start:'2026-12-11T07:00:00.000Z',scheduled_end:'2026-12-11T08:00:00.000Z',details:{serviceRequest:{purpose:'Check the inverter display and note the fault code.'}}};
let report=null,transitionCount=0,completionCount=0;
let failFirstHistory=true;
const visitHistory=[{id:'fixture-created',event_type:'CREATED',actor_id:'fixture-dispatcher',actor_name:'Fixture dispatcher',before_state:null,after_state:{status:'DISPATCHED'},occurred_at:'2026-12-11T07:00:00.000Z'}];
let simulateUncertainFailure=false, failureRequests=0;
let noSignal=false; const reportPosts=[];
const exact='/workspace/capabilities/FIELD_SERVICE?recordId='+visitId;
try{
 let origin=sharedOrigin;
 if(!origin){
  cacheDir=await mkdtemp(join(tmpdir(),'field-focus-'));
  const {createServer}=await import(pathToFileURL(resolve('client/node_modules/vite/dist/node/index.js')));
  vite=await createServer({root:resolve('client'),cacheDir,server:{host:'127.0.0.1',port:0},
   define:{'import.meta.env.VITE_SUPABASE_URL':JSON.stringify(fixtureSupabase),
   'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY':JSON.stringify('sb_publishable_ci_compile_fixture_only')}});
  await vite.listen();
  origin='http://127.0.0.1:'+vite.httpServer.address().port;
 }
 browser=await chromium.launch({executablePath:portable?await portable.executablePath():process.env.BROWSER_PATH,args:portable?.args??['--no-sandbox'],headless:true});
 const page=await browser.newPage({viewport:{width:360,height:760}});
 page.setDefaultTimeout(12000);
 const unexpected=[],failures=[];
 page.on('pageerror',e=>failures.push(e.message));
 await page.addInitScript(key=>{
  window.sessionStorage.setItem('enerlectra.activeOrganizationId','fixture-org');
  window.localStorage.setItem(key,JSON.stringify({
   access_token:'fixture-only',refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3000,user:{id:'user-field-fixture'},
  }));
 },storageKey);
 await page.route(fixtureSupabase+'/**',route=>route.abort());
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),method=request.method();
  assert.equal(request.headers()['x-organization-id'],organizationId);
  if(url.pathname.endsWith('/native-responsibilities'))return route.fulfill({json:{organizationId,items:visit.status==='COMPLETED'?[]:[{id:visitId,capability:'FIELD_SERVICE',capabilityLabel:'Field Service',title:visit.title,nextStep:'Open the assigned visit to see its next step.',href:exact}],more:[]}});
  if(url.pathname.endsWith('/FIELD_SERVICE/records')&&url.searchParams.get('recordId')===visitId)return route.fulfill({json:{actorId,records:[visit],page:1,pageSize:1,total:1}});
  if(url.pathname.endsWith('/'+visitId+'/events')){
   if(failFirstHistory){failFirstHistory=false;return route.fulfill({status:503,json:{error:'Fixture history temporarily unavailable'}});}
   return route.fulfill({json:{events:[...visitHistory].reverse()}});
  }
  if(url.pathname.endsWith('/'+visitId+'/outcome')&&method==='PATCH'){
   const body=request.postDataJSON();
   if (simulateUncertainFailure) {
    assert.equal(body.status,'FAILED');
    assert.equal(body.evidence[0].reference,'Could not enter the locked test site.');
    failureRequests++;
    if(failureRequests%2===1)return route.abort('connectionreset'); // no write
    visit={...visit,...body,last_actor_id:actorId,updated_at:new Date().toISOString()};
    return route.fulfill({json:{record:visit}});
   }
   const target=['ACCEPTED','EN_ROUTE','ON_SITE','IN_PROGRESS'][transitionCount++];
   assert.equal(body.status,target);
   assert.equal(body.evidence[0].type,'TECHNICIAN_ATTESTATION');
   assert.equal(body.evidence[0].reference,target==='ON_SITE'?body.outcome:'Observed fixture progress: '+target);
   const before=visit;
   visit={...visit,...body,last_actor_id:actorId,updated_at:new Date().toISOString()};
   visitHistory.push({id:'fixture-'+target,event_type:'UPDATED',actor_id:actorId,actor_name:'Fixture technician',before_state:before,after_state:visit,occurred_at:visit.updated_at});
   if(target==='ACCEPTED')return route.abort('connectionreset'); // commit simulated before response loss
   return route.fulfill({json:{record:visit}});
  }
  if(url.pathname.endsWith('/resources/sites')&&url.searchParams.get('recordId')===siteId)return route.fulfill({json:{organizationId,sites:[{id:siteId,organization_id:organizationId,name:'Kabwe test site',address:'Test road',status:'ACTIVE'}]}});
  if(url.pathname.endsWith('/'+visitId+'/reports')){
   if(method==='POST'){
    const {id,...body}=request.postDataJSON();
    reportPosts.push(id);
    if(noSignal)return route.abort('internetdisconnected');
    report={id,revision:1,body,recorded_by_name:'Fixture technician',performed_by_name:'Fixture technician',created_at:new Date().toISOString()};
    return route.fulfill({json:{organizationId,report}});
   }
   return route.fulfill({json:{organizationId,visit,latest:report,reports:report?[report]:[],page:1,total:report?1:0,canRecord:visit.status==='IN_PROGRESS',canComplete:!!report&&visit.status==='IN_PROGRESS'}});
  }
  if(url.pathname.endsWith('/'+visitId+'/reports/complete')&&method==='POST'){
    assert.equal(request.postDataJSON().reportId,report.id);
    completionCount++;
    visit={...visit,status:'COMPLETED',completion_report_id:report.id,updated_at:new Date().toISOString()};
    return route.fulfill({json:{organizationId,visit,report}});
  }
  unexpected.push(method+' '+url.pathname);
  return route.fulfill({status:404,json:{error:'Unexpected fixture endpoint'}});
 });
 const openAssignedVisit=async()=>{
  // Check the fixture document, then wait for its actual rendered assignment,
  // not the unrelated window load event for all assets.
  const response=await page.goto(origin+'/test/focused-field-visit.html',{waitUntil:'commit',timeout:30000});
  assert.ok(response?.ok(),'Field visit fixture document failed to load');
  await page.getByRole('link',{name:/Inspect the Kabwe inverter/}).click({timeout:30000});
 };
 await openAssignedVisit();
 await page.waitForURL(origin+exact);
 await page.getByRole('heading',{name:visit.title}).waitFor();
 await page.getByText('Kabwe test site · Test road',{exact:false}).waitFor();
 const activity=page.getByRole('region',{name:'Visit activity'});
 await activity.getByText('Couldn’t load visit activity.').waitFor();
 await activity.getByRole('button',{name:'Try again'}).click();
 await activity.getByText('Visit created',{exact:true}).waitFor();
 await page.getByText('Check the inverter display and note the fault code.',{exact:false}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Update status',exact:true}).count(),0);
 assert.equal(await page.getByRole('button',{name:'Complete visit',exact:true}).count(),0);
 const update=async(label,status,noted=true)=>{
  await page.getByRole('heading',{name:label,exact:true}).waitFor();
  const text=page.getByRole('textbox');
  if(noted)await text.fill('Observed fixture progress: '+status);
  else assert.equal(await text.inputValue(),'','moving a job along needs no note');
  await page.getByRole('button',{name:label,exact:true}).click();
 };
 await update('Accept dispatch','ACCEPTED');
 await page.getByRole('button',{name:'Check saved status'}).click();
 await page.getByText('Your update was saved.',{exact:true}).waitFor();
 await activity.getByText('Observed fixture progress: ACCEPTED',{exact:false}).waitFor();
 await activity.getByText(/Fixture technician/).waitFor();
 assert.deepEqual(await activity.locator('li strong').allTextContents(),['Visit created','Accepted']);
 await update('Record departure','EN_ROUTE');
 await update('Record arrival','ON_SITE',false);
 await update('Start work on site','IN_PROGRESS');
 await page.getByRole('button',{name:'Record visit report'}).click();
 const dialog=page.getByRole('dialog',{name:'Record visit report'});
 await dialog.getByLabel('What was done?').fill('Inspected the inverter, recorded its diagnostic display and restored the test unit.');
 await dialog.getByLabel('Why was confirmation not obtained?').fill('No customer was at the fixture site.');
 await dialog.getByLabel('Evidence reference 1').fill('Fixture inspection note FS-01');
 // No signal on site: the report is kept on the phone, then sent once with the same id.
 noSignal=true;
 await dialog.getByRole('button',{name:'Save report',exact:true}).click();
 await page.getByText('The report is kept on this phone',{exact:false}).waitFor();
 await page.getByText('1 report is waiting on this phone to be sent.',{exact:false}).waitFor();
 assert.equal(await dialog.isVisible(),false,'the technician can move on');
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('enerlectra.visitReportOutbox.v1')||'[]').length),1);
 noSignal=false;
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await page.getByText('The report kept on this phone has been sent and saved.',{exact:false}).waitFor();
 assert.equal(await page.getByText('waiting on this phone',{exact:false}).count(),0);
 assert.equal(new Set(reportPosts).size,1,'every attempt used the same report id');
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('enerlectra.visitReportOutbox.v1')||'[]').length),0);
 await page.getByRole('button',{name:'Complete visit'}).click();
 await page.getByText('Status: Completed',{exact:true}).waitFor();
 assert.equal(transitionCount,4);assert.equal(completionCount,1);
 simulateUncertainFailure=true;
 for(const stage of ['EN_ROUTE','IN_PROGRESS']){
   visit={...visit,status:stage,completion_report_id:null,updated_at:new Date().toISOString()};report=null;
   await openAssignedVisit();
   await page.getByRole('button',{name:'Could not complete this job',exact:true}).click();
   const note=page.getByRole('textbox',{name:/What prevented the visit/});
   await note.fill('Could not enter the locked test site.');
   const failAction=page.getByRole('button',{name:'Record unsuccessful visit',exact:true});
   await failAction.click();
   await page.getByRole('button',{name:'Check saved status'}).click();
   await page.getByText(/The job still shows the earlier status/).waitFor();
   assert.equal(await note.inputValue(),'Could not enter the locked test site.');
   await failAction.click();
   await page.getByText('Status: Failed',{exact:true}).waitFor();
   await openAssignedVisit();
   const saved=page.getByLabel('Saved job outcome');
   await saved.getByText('Could not enter the locked test site.',{exact:false}).waitFor();
 }
 assert.equal(failureRequests,4);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
 assert.deepEqual(unexpected,[]);assert.deepEqual(failures,[]);
 console.log('PASS: Home → exact assigned visit at 360 px; confirmed lost response, four native statuses, one saved report and report-backed completion.');
}finally{await browser?.close();await vite?.close();if(cacheDir)await rm(cacheDir,{recursive:true,force:true});}
