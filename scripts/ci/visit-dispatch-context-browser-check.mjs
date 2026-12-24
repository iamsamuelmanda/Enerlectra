#!/usr/bin/env node
// Actual Platform routes with a scoped synthetic API, read-only dispatch context.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const origin=process.env.BASE_URL;
assert.equal(new URL(origin).hostname,'127.0.0.1');
const authOrigin=process.env.VITE_SUPABASE_URL||'https://stub-project.supabase.co';
const org='330b7a3b-7ff1-4df3-a26f-cf5237811089';
const siteId='34b86676-c53d-492e-984f-64c76628fca1';
const otherSiteId='34b86676-c53d-492e-984f-64c76628fca2';
const assetId='34b86676-c53d-492e-984f-64c76628fca3';
const visitId='34b86676-c53d-492e-984f-64c76628fca9';
const technicianId='34b86676-c53d-492e-984f-64c76628fcb1';
const user={id:'5360a776-a1c4-4314-a479-96cd70dd6c58',email:'owner@example.invalid',aud:'authenticated'};
const session={access_token:'fixture-only',refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3600,user};
const browser=await chromium.launch({...(process.env.BROWSER_PATH?{executablePath:process.env.BROWSER_PATH}:{}),args:['--no-sandbox']});
try{
 for(const [width,canWrite] of [[390,true],[1440,false]]){
  const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block'});
  try{
   const site={id:siteId,organization_id:org,name:'North Clinic',status:'ACTIVE',address:'Market Road',customer_id:null,latitude:null,longitude:null};
   const other={...site,id:otherSiteId,name:'South Clinic'};
   const assets=[
    {id:assetId,organization_id:org,site_id:siteId,customer_id:null,asset_type:'Inverter',manufacturer:'Deye',model:'SUN-5K',serial_number:'QA-001',status:'ACTIVE'},
    {id:'34b86676-c53d-492e-984f-64c76628fca4',organization_id:org,site_id:otherSiteId,customer_id:null,asset_type:'Battery',serial_number:'WRONG-SITE',status:'ACTIVE'},
   ];
   const permissions=['organization.read','site.read','asset.read',...(canWrite?['site.write','work.execute','work.assign']:[])];
   const registry=[{kind:'NATIVE',key:'SITE_MANAGEMENT',label:'Sites',enabled:true,authorized:true,readiness:'AVAILABLE'},{kind:'NATIVE',key:'FIELD_SERVICE',label:'Site visits',enabled:true,authorized:true,readiness:'AVAILABLE'}];
   const actorId=canWrite?'fixture-dispatcher':technicianId;
   const visit={id:visitId,title:'Inspect North Clinic inverter',status:'DISPATCHED',created_at:'2026-12-23T07:00:00Z',scheduled_start:'2026-12-24T13:00:00Z',scheduled_end:'2026-12-24T14:00:00Z',site_id:siteId,assigned_to:technicianId,details:{}};
   
   
   await context.addInitScript(({key,session,org})=>{localStorage.setItem(key,JSON.stringify(session));sessionStorage.setItem('enerlectra.activeOrganizationId',org);},{key:'sb-'+new URL(authOrigin).hostname.split('.')[0]+'-auth-token',session,org});
   await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());const path=url.pathname;
    if(url.origin===authOrigin&&path.startsWith('/auth/v1/'))return route.fulfill({json:user});
    if(url.origin!==origin)return route.abort();
    if(!path.startsWith('/api/'))return route.continue();
    if(path==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:org,name:'QA Solar',roles:[canWrite?'OWNER':'VIEWER']}] }});
    assert.equal(req.headers()['x-organization-id'],org);
    if(path==='/api/organization/context')return route.fulfill({json:{organizationId:org,permissions,canManage:canWrite,operatingContext:{profileName:'Site services',capabilities:registry.map(entry=>entry.key),profileConfiguration:{}},capabilityActivation:registry.map(entry=>({key:entry.key,state:'AVAILABLE',supportedWorkflows:[],missingWorkflows:[],explanation:'Fixture'}))}});
    if(path==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:registry,connections:[]}}});
    assert.equal(req.method(),'GET');
    const base={organizationId:org,items:[],records:[],sites:[],assets:[],parties:[],customers:[],relationshipTypes:[],total:0,totalPages:1};
    if(path==='/api/resources/sites'){
      const q=url.searchParams.get('search');const exact=url.searchParams.get('recordId');

      const sites=exact?[site].filter(row=>row.id===exact):q?[site,other].filter(row=>row.name.toLowerCase().includes(q.toLowerCase())):[site,other];
      return route.fulfill({json:{...base,sites,total:sites.length}});
    }
    if(path==='/api/resources/assets'){
      const scoped=url.searchParams.get('siteId');
      if(scoped)assert.equal(scoped,siteId);
      // Include a different site's asset intentionally to prove the display doesn't accept it.
      return route.fulfill({json:{...base,assets,total:assets.length}});
    }
    if(path==='/api/capability-operations/assignable-members')return route.fulfill({json:{members:canWrite?[{actorId:technicianId,name:'Fixture Technician',label:'Fixture Technician'}]:[]}});
    if(path==='/api/capability-operations/FIELD_SERVICE/records')return route.fulfill({json:{...base,actorId,records:[visit],total:1,page:1,pageSize:50}});
    if(path.endsWith('/'+visitId+'/events'))return route.fulfill({json:{events:[]}});
    if(path.endsWith('/'+visitId+'/reports'))return route.fulfill({json:{organizationId:org,visit,latest:null,reports:[],page:1,total:0,canRecord:false,canComplete:false}});
    if(path==='/api/resources/operations-history')return route.fulfill({json:{organizationId:org,targetId:url.searchParams.get('siteId')||url.searchParams.get('assetId'),history:[]}});
    return route.fulfill({json:base});
   });
   const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto(origin+'/workspace/capabilities/FIELD_SERVICE');
   const visitRow=page.getByRole('article').filter({hasText:'Inspect North Clinic inverter'});
   await visitRow.getByText('Created 23 Dec 2026',{exact:false}).waitFor();
   await visitRow.getByText(/Appointment: 24 Dec 2026/).waitFor();
   await visitRow.getByText(canWrite?'Technician: Fixture Technician':'Technician: You',{exact:true}).waitFor();
   await visitRow.getByRole('link',{name:'North Clinic',exact:true}).waitFor();
   const visitTitle=visitRow.getByRole('link',{name:'Inspect North Clinic inverter',exact:true});
   assert.equal(await visitTitle.getAttribute('href'),'/workspace/capabilities/FIELD_SERVICE?recordId='+visitId+(canWrite?'&manageVisit=1':''));
   if(canWrite){await visitTitle.click();await page.waitForURL(url=>url.searchParams.get('recordId')===visitId);await page.getByText(/Technician: Fixture Technician/).waitFor();}
   assert.deepEqual(errors,[]);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
   console.log('Visit appointment and assignment read-only context passed at '+width+'px.');
  }finally{await context.close();}
 }
}finally{await browser.close();}
