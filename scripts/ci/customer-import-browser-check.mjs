#!/usr/bin/env node
// Customer import on phone and desktop: a pasted table, a bad row fixed or left out, a possible
// name match, and an honest receipt for a repeated list. Every API reply is a local fixture.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const origin=process.env.BASE_URL;assert.equal(new URL(origin).hostname,'127.0.0.1');
const authOrigin=process.env.VITE_SUPABASE_URL;
const key='sb-'+new URL(authOrigin).hostname.split('.')[0]+'-auth-token',org='330b7a3b-7ff1-4df3-a26f-cf5237811089';
const user={id:'5360a776-a1c4-4314-a479-96cd70dd6c58',email:'owner@example.invalid',aud:'authenticated'};
const session={access_token:'fixture-only',refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3600,user};
const browser=await chromium.launch({args:['--no-sandbox']});
try{for(const width of [390,1280]){
 const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
 await context.addInitScript(({key,session,org})=>{localStorage.setItem(key,JSON.stringify(session));sessionStorage.setItem('enerlectra.activeOrganizationId',org);},{key,session,org});
 let repeat=false,failNext=false;const previews=[],imports=[];
 await context.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname;
  if(url.origin===authOrigin)return route.fulfill({json:user});
  if(url.origin!==origin)return route.abort();
  if(!path.startsWith('/api/'))return route.continue();
  if(path==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:org,name:'Fixture',roles:['OWNER']}]}});
  if(path==='/api/organization/context')return route.fulfill({json:{organizationId:org,canManage:true,permissions:['organization.read','organization.manage','payments.manage','customer.read','customer.write','relationship.read','relationship.write'],capabilityActivation:[{key:'CUSTOMER_MANAGEMENT',state:'AVAILABLE',supportedWorkflows:[],missingWorkflows:[]}],operatingContext:{capabilities:['CUSTOMER_MANAGEMENT'],capabilityConfiguration:{},capabilityStatuses:{CUSTOMER_MANAGEMENT:'ENABLED'},policies:{},profileConfiguration:{}}}});
  if(path==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:[{kind:'NATIVE',key:'CUSTOMER_MANAGEMENT',label:'Customers',authorized:true,enabled:true,readiness:'AVAILABLE'}],connections:[]}}});
  if(path==='/api/resources/customers/import/preview'){
   const rows=req.postDataJSON().rows;previews.push(rows);
   return route.fulfill({json:{rows:rows.map((row,rowIndex)=>({rowIndex,duplicate:null,nameMatch:row.name==='Same Name'?{id:'old',name:'Same Name',phone:'0977 000111'}:null}))}});
  }
  if(path==='/api/resources/customers/import'){
   const body=req.postDataJSON();imports.push(body);
   if(failNext){failNext=false;return route.fulfill({status:500,json:{error:'Import paused.'}});}
   const total=body.rows.length;return route.fulfill({json:{imported:total,skipped:0,invalid:0,savedEarlier:repeat?total:0,checkedEarlier:repeat?total:0,earlierRunAt:repeat?'2026-12-18T09:00:00Z':null,results:body.rows.map((row,rowIndex)=>({rowIndex,status:'IMPORTED',customerId:'customer-fixture-'+rowIndex}))}});
  }
  assert.equal(req.method(),'GET');
  return route.fulfill({json:{organizationId:org,items:[],records:[],customers:[],parties:[],relationshipTypes:[],groups:[],total:0,page:1,pageSize:25,totalPages:1}});
 });
 const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(origin+'/workspace/capabilities/CUSTOMER_MANAGEMENT?view=import');
 await page.getByRole('heading',{name:'Bring your customers in'}).waitFor();
 const paste=async text=>{const box=page.getByLabel('Pasted customer list');if(!await box.isVisible())await page.getByRole('tab',{name:/^WhatsApp \/ SMS/}).click();await box.fill(text);await page.getByRole('button',{name:'Read this list'}).click();};
 const list='name,email\nKabwe-Farms Co-op,ops@example.invalid\n,blank@example.invalid\nBad Mail,not-an-email\nSame Name,\n';
 await paste(list);
 // The heading row is not a person, punctuation stays, and good rows are not blocked by bad ones.
 await page.getByText(/^4 customers ready to check/).waitFor();
 await page.getByText('Kabwe-Farms Co-op',{exact:true}).waitFor();
 await page.getByText('2 rows have a problem and will be left out unless you fix them.').waitFor();
 await page.getByRole('button',{name:'Fix row 2',exact:true}).click();
 const form=page.getByRole('form',{name:'Row 2',exact:true});
 assert.equal(await form.getByRole('button',{name:'Done'}).isDisabled(),true);
 await form.getByLabel('Name').fill('Fixed Name');
 await form.getByRole('button',{name:'Done'}).click();
 await page.getByText('Fixed Name',{exact:true}).waitFor();
 // Save checks first; a possible name match stops it so the owner can decide.
 await page.getByRole('button',{name:/^Save \d+ customers?$/}).click();
 // The same name with nothing else to compare is left out until someone decides.
 await page.getByText('A customer already has this name: Same Name (0977 000111)').waitFor();
 assert.deepEqual(previews[0].map(row=>row.name),['Kabwe-Farms Co-op','Fixed Name','Same Name']);
 const decision=page.getByLabel('Decision for Same Name');assert.equal(await decision.inputValue(),'leave');
 if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/import-'+width+'.png',fullPage:true});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scrolling');
 // A stopped import continues with the same rows and the same batch.
 failNext=true;await page.getByRole('button',{name:/^Save \d+ customers?$/}).click();
 await page.getByRole('alert').filter({hasText:'Import paused.'}).waitFor();
 await page.getByRole('button',{name:'Continue saving'}).click();
 const receipt=page.getByRole('status').filter({hasText:'Customers saved'});await receipt.waitFor();
 await receipt.getByText('2 saved · 2 left out',{exact:true}).waitFor();
 assert.deepEqual(imports[0],imports[1]);assert.deepEqual(imports[1].rows.map(row=>row.name),['Kabwe-Farms Co-op','Fixed Name']);
 assert.equal(await page.getByRole('button',{name:/Continue saving|^Save \d+ customers?$/}).count(),0,'a finished import has nothing to continue');
 // The same list again reports that nothing new was saved.
 repeat=true;await page.getByRole('button',{name:'Add more customers'}).click();
 // With nothing to decide, one tap checks and saves.
 await paste('Ada 0977 123456');await page.getByRole('button',{name:/^Save \d+ customers?$/}).click();
 await page.getByText('This list was already imported on 18 Dec 2026',{exact:true}).waitFor();
 await page.getByText('Nothing new was saved this time.',{exact:true}).waitFor();
 assert.equal(await page.getByRole('link',{name:'Open Ada'}).count(),0,'a repeated import is not a new customer');
 repeat=false;await page.getByRole('button',{name:'Add more customers'}).click();
 await paste('New Customer 0977 123457');await page.getByRole('button',{name:/^Save \d+ customers?$/}).click();
 await page.getByRole('link',{name:'Open New Customer'}).waitFor();
 assert.equal(await page.getByRole('link',{name:'Open New Customer'}).getAttribute('href'),'/workspace/customers/customer-fixture-0');
 assert.deepEqual(errors,[]);await context.close();
}}finally{await browser.close();}
console.log('PASS: customer import on phone and desktop: pasted table, one bad row fixed, one left out, name match, continue, and a repeated list.');
