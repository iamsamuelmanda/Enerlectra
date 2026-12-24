#!/usr/bin/env node
// Actual Platform routes with a scoped synthetic API, including controlled location writes.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const origin=process.env.BASE_URL;
assert.equal(new URL(origin).hostname,'127.0.0.1');
const authOrigin=process.env.VITE_SUPABASE_URL||'https://stub-project.supabase.co';
const org='330b7a3b-7ff1-4df3-a26f-cf5237811089';
const siteId='34b86676-c53d-492e-984f-64c76628fca1';
const otherSiteId='34b86676-c53d-492e-984f-64c76628fca2';
const assetId='34b86676-c53d-492e-984f-64c76628fca3';
const user={id:'5360a776-a1c4-4314-a479-96cd70dd6c58',email:'owner@example.invalid',aud:'authenticated'};
const session={access_token:'fixture-only',refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3600,user};
const sitePath='/workspace/capabilities/SITE_MANAGEMENT';
const browser=await chromium.launch({...(process.env.BROWSER_PATH?{executablePath:process.env.BROWSER_PATH}:{}),args:['--no-sandbox']});
try{
 for(const [width,canWrite] of [[390,true],[1440,false]]){
  const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block'});
  try{
   let site={id:siteId,organization_id:org,name:'North Clinic',status:'ACTIVE',address:'Market Road',customer_id:null,latitude:null,longitude:null};
   const other={...site,id:otherSiteId,name:'South Clinic'};
   const assets=[
    {id:assetId,organization_id:org,site_id:siteId,customer_id:null,asset_type:'Inverter',manufacturer:'Deye',model:'SUN-5K',serial_number:'QA-001',status:'ACTIVE'},
    {id:'34b86676-c53d-492e-984f-64c76628fca4',organization_id:org,site_id:otherSiteId,customer_id:null,asset_type:'Battery',serial_number:'WRONG-SITE',status:'ACTIVE'},
   ];
   const permissions=['organization.read','site.read','asset.read',...(canWrite?['site.write']:[])];
   const registry=[{kind:'NATIVE',key:'SITE_MANAGEMENT',label:'Sites',enabled:true,authorized:true,readiness:'AVAILABLE'}];
   const writes=[];let scopedReads=0;
   let releaseOld;const oldGate=new Promise(resolve=>{releaseOld=resolve;});
   await context.addInitScript(({key,session,org})=>{localStorage.setItem(key,JSON.stringify(session));sessionStorage.setItem('enerlectra.activeOrganizationId',org);},{key:'sb-'+new URL(authOrigin).hostname.split('.')[0]+'-auth-token',session,org});
   await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());const path=url.pathname;
    if(url.origin===authOrigin&&path.startsWith('/auth/v1/'))return route.fulfill({json:user});
    if(url.origin!==origin)return route.abort();
    if(!path.startsWith('/api/'))return route.continue();
    if(path==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:org,name:'QA Solar',roles:[canWrite?'OWNER':'VIEWER']}] }});
    assert.equal(req.headers()['x-organization-id'],org);
    if(path==='/api/organization/context')return route.fulfill({json:{organizationId:org,permissions,canManage:canWrite,operatingContext:{profileName:'Site services',capabilities:['SITE_MANAGEMENT'],profileConfiguration:{}},capabilityActivation:[{key:'SITE_MANAGEMENT',state:'AVAILABLE',supportedWorkflows:[],missingWorkflows:[],explanation:'Fixture'}]}});
    if(path==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:registry,connections:[]}}});
    if(path==='/api/resources/sites/'+siteId&&req.method()==='PATCH'){
      assert.ok(canWrite);assert.deepEqual(req.postDataJSON(),{name:'North Clinic',address:'Back entrance'});
      writes.push('address');site={...site,...req.postDataJSON()};return route.fulfill({json:{success:true,site,organizationId:org}});
    }
    if(path==='/api/resources/sites/'+siteId+'/location'&&req.method()==='PUT'){
      assert.ok(canWrite);assert.deepEqual(req.postDataJSON(),{latitude:-14.42,longitude:28.44});
      writes.push('pin');site={...site,...req.postDataJSON()};return route.fulfill({json:{site,organizationId:org}});
    }
    assert.equal(req.method(),'GET');
    const base={organizationId:org,items:[],records:[],sites:[],assets:[],parties:[],customers:[],relationshipTypes:[],total:0,totalPages:1};
    if(path==='/api/resources/sites'){
      const q=url.searchParams.get('search');const exact=url.searchParams.get('recordId');
      if(q==='South'){await oldGate;return route.fulfill({json:{...base,sites:[other],total:1}});}
      const sites=exact?[site].filter(row=>row.id===exact):q?[site,other].filter(row=>row.name.toLowerCase().includes(q.toLowerCase())):[site,other];
      return route.fulfill({json:{...base,sites,total:sites.length}});
    }
    if(path==='/api/resources/assets'){
      const scoped=url.searchParams.get('siteId');
      if(scoped){assert.equal(scoped,siteId);scopedReads++;}
      // Include a different site's asset intentionally to prove the display doesn't accept it.
      return route.fulfill({json:{...base,assets,total:assets.length}});
    }
    if(path==='/api/resources/operations-history')return route.fulfill({json:{organizationId:org,targetId:url.searchParams.get('siteId')||url.searchParams.get('assetId'),history:[]}});
    return route.fulfill({json:base});
   });
   const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto(origin+sitePath);
   const input=page.getByRole('textbox',{name:'Find a site by name or address'});
   await page.getByRole('link',{name:'North Clinic',exact:true}).waitFor();
   await Promise.all([page.waitForRequest(req=>new URL(req.url()).searchParams.get('search')==='South'),input.fill('South')]);
   await input.fill('North');
   await page.getByRole('link',{name:'North Clinic',exact:true}).waitFor();
   releaseOld();
   await page.waitForTimeout(400);
   assert.equal(await page.getByRole('link',{name:'South Clinic',exact:true}).count(),0);
   assert.equal(await input.inputValue(),'North');
   assert.equal(await page.getByRole('button',{name:'Search saved sites'}).count(),0);
   await page.getByRole('link',{name:'North Clinic',exact:true}).click();
   await page.getByRole('heading',{name:'North Clinic',exact:true}).waitFor();
   const equipment=page.getByRole('region',{name:'Equipment at this site'});
   await equipment.getByRole('link',{name:/Deye SUN-5K/}).waitFor();
   assert.equal(await equipment.getByText('WRONG-SITE',{exact:false}).count(),0);
   assert.ok(scopedReads>0);
   if(canWrite){
     await page.getByRole('button',{name:'Edit location',exact:true}).click();
     const form=page.getByRole('form',{name:'Edit site location'});
     assert.equal(await form.getByLabel('Location name').inputValue(),'North Clinic');
     await form.getByLabel('Where is the site?').fill('Back entrance');
     await form.getByRole('button',{name:'Save location'}).click();
     await page.getByText('Location updated.',{exact:true}).waitFor();
     await page.getByText('Back entrance',{exact:true}).waitFor();
     await page.getByRole('button',{name:'Add pin'}).click();
     const pinForm=page.getByRole('form',{name:'Save site map pin'});
     await pinForm.getByRole('textbox',{name:'Paste a pin'}).fill('-14.42, 28.44');
     await pinForm.getByRole('button',{name:'Use pasted pin'}).click();
     assert.deepEqual(writes,['address']);
     await pinForm.getByRole('button',{name:'Save map pin'}).click();
     await page.getByText('Map pin saved.',{exact:true}).waitFor();
     await page.getByRole('link',{name:'Directions',exact:true}).waitFor();
     const directions=new URL(await page.getByRole('link',{name:'Directions',exact:true}).getAttribute('href'));
     assert.equal(directions.searchParams.get('destination'),'-14.42,28.44');
     await page.getByRole('button',{name:'Edit pin'}).click();
     await page.getByRole('form',{name:'Save site map pin'}).getByRole('button',{name:'Cancel'}).click();
     assert.deepEqual(writes,['address','pin']);
   }else{
     assert.equal(await page.getByRole('button',{name:'Edit location',exact:true}).count(),0);
     assert.equal(await page.getByRole('button',{name:'Add pin',exact:true}).count(),0);
     assert.deepEqual(writes,[]);
   }
   await equipment.getByRole('link',{name:/Deye SUN-5K/}).click();
   await page.getByRole('heading',{name:'Deye SUN-5K'}).waitFor();
   assert.deepEqual(errors,[]);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
   console.log('Site search, scoped equipment and '+(canWrite?'confirmed location writes':'read-only access')+' passed at '+width+'px.');
  }finally{await context.close();}
 }
}finally{await browser.close();}
