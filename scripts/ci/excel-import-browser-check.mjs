#!/usr/bin/env node
// A business chooses the Excel file it already uses, on phone and desktop: a stock sheet with title rows,
// totals and no item codes, and a customer list whose phone numbers lost their first 0. API replies are fixtures.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
const origin=process.env.BASE_URL;assert.equal(new URL(origin).hostname,'127.0.0.1');
const authOrigin=process.env.VITE_SUPABASE_URL,file=name=>fileURLToPath(new URL('../../test/fixtures/'+name,import.meta.url));
const key='sb-'+new URL(authOrigin).hostname.split('.')[0]+'-auth-token',org='330b7a3b-7ff1-4df3-a26f-cf5237811089';
const user={id:'5360a776-a1c4-4314-a479-96cd70dd6c58',email:'owner@example.invalid',aud:'authenticated'};
const session={access_token:'fixture-only',refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3600,user};
const permissions=['organization.read','organization.manage','payments.manage','customer.read','customer.write','relationship.read','stock.read','stock.write'];
const area=(name,label)=>({kind:'NATIVE',key:name,label,authorized:true,enabled:true,readiness:'AVAILABLE'});
const areas=['CUSTOMER_MANAGEMENT','STOCK'];
const browser=await chromium.launch({args:['--no-sandbox']});
try{await Promise.all([360,1280].map(async width=>{
 const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
 await context.addInitScript(({key,session,org})=>{localStorage.setItem(key,JSON.stringify(session));sessionStorage.setItem('enerlectra.activeOrganizationId',org);},{key,session,org});
 const stock=[],customers=[],locations=['Kitwe shop','Van 2'].map((name,i)=>({id:'loc-'+i,name,location_type:'SHOP',site_id:null,status:'ACTIVE'}));
 const products=[{id:'p1',sku:'BAT-200',name:'Battery 200Ah',category:null,unit:'each',tracks_serials:false,reorder_level:0,unit_cost:null,sale_price:null,currency:'ZMW',status:'ACTIVE',onHand:3,hasStockLedger:true,levels:[{locationId:'loc-0',quantity:3}],low:false}];
 await context.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname;
  if(url.origin===authOrigin)return route.fulfill({json:user});
  if(url.origin!==origin)return route.abort();
  if(!path.startsWith('/api/'))return route.continue();
  if(path==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:org,name:'Fixture',roles:['OWNER']}]}});
  if(path==='/api/organization/context')return route.fulfill({json:{organizationId:org,canManage:true,permissions,capabilityActivation:areas.map(key=>({key,state:'AVAILABLE',supportedWorkflows:[],missingWorkflows:[]})),operatingContext:{capabilities:areas,capabilityConfiguration:{},capabilityStatuses:Object.fromEntries(areas.map(key=>[key,'ENABLED'])),policies:{},profileConfiguration:{}}}});
  if(path==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:[area('CUSTOMER_MANAGEMENT','Customers'),area('STOCK','Stock')],connections:[]}}});
  if(path==='/api/stock/import'){const body=req.postDataJSON();stock.push(body);
   return route.fulfill({json:{results:body.rows.map((row,i)=>({row:i+1,sku:row.sku,product:i===1?'existing':'created',...(i===1?{kept:true}:{received:Number(row.quantity)})})),imported:body.rows.length,failed:0}});}
  if(path==='/api/resources/customers/import/preview'){const rows=req.postDataJSON().rows;customers.push(rows);return route.fulfill({json:{rows:rows.map((_,rowIndex)=>({rowIndex,duplicate:null,nameMatch:null}))}});}
  if(path==='/api/resources/customers/import'){const body=req.postDataJSON();return route.fulfill({json:{imported:body.rows.length,skipped:0,invalid:0,savedEarlier:0,checkedEarlier:0,results:[]}});}
  assert.equal(req.method(),'GET',path);
  if(/^\/api\/stock\/?$|\/api\/stock\/summary/.test(path))return route.fulfill({json:{products,locations,faulty:[],canWrite:true}});
  return route.fulfill({json:{organizationId:org,items:[],records:[],customers:[],parties:[],relationshipTypes:[],groups:[],movements:[],locations:[],products:[],faulty:[],sites:[],counts:[],suppliers:[],orders:[],purchaseOrders:[],units:[],invoices:[],swaps:[],total:0,page:1,pageSize:25,totalPages:1}});
 });
 const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(origin+'/workspace/capabilities/STOCK');
 page.setDefaultTimeout(12000);await page.getByText('Import from a spreadsheet',{exact:true}).click();
 await page.getByLabel('Excel or CSV file').setInputFiles(file('stock-sheet.xlsx'));
 await page.getByText('found in stock-sheet.xlsx, sheet Stock Dec').waitFor();
 // Two locations exist, so the one thing the sheet cannot say is asked once, not on every row.
 const save=page.getByRole('button',{name:'Import 3 products'});assert.equal(await save.isDisabled(),true);
 await page.getByLabel('Where is this stock kept?').selectOption('Kitwe shop');
 await page.getByText('1 product is already counted in Enerlectra. Its count stays as it is.').waitFor();
 await page.getByText('None in stock · sells at 9800').waitFor();await page.getByText('Already counted here · sells at 1250.3').waitFor();
 if(process.env.JOBS_SHOT_DIR)await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/excel-stock-'+width+'.png',fullPage:true});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scrolling');
 await save.click();await page.getByText('2 added · 1 kept the count already here').waitFor();
 assert.deepEqual(stock[0].rows.map(row=>[row.sku,row.quantity,row.location??null]),[['450-W-PANEL','27','Kitwe shop'],['BAT-200','4','Kitwe shop'],['INVERTER-5KVA','0',null]]);
 if(process.env.JOBS_SHOT_DIR)await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/excel-stock-done-'+width+'.png',fullPage:true});

 await page.goto(origin+'/workspace/capabilities/CUSTOMER_MANAGEMENT?view=import');
 await page.getByRole('tab',{name:/^Spreadsheet/}).click();
 await page.getByLabel('Choose a spreadsheet file').setInputFiles(file('customer-accounts.xlsx'));
 await page.getByText('Chanda Mulenga',{exact:true}).waitFor();
 if(process.env.JOBS_SHOT_DIR)await page.screenshot({path:process.env.JOBS_SHOT_DIR+'/excel-customers-'+width+'.png',fullPage:true});
 await page.getByRole('button',{name:/^Save \d+ customers?$/}).click();
 await page.getByRole('status').filter({hasText:'Customers saved'}).waitFor();
 assert.deepEqual(customers[0].map(row=>[row.name,row.phone]),[['Chanda Mulenga','0977123456'],['Mrs Banda','0966 111 222']]);
 assert.deepEqual(errors,[]);await context.close();
}));}finally{await browser.close();}
console.log('PASS: Excel stock sheet and customer list opened, checked and imported on phone and desktop.');
