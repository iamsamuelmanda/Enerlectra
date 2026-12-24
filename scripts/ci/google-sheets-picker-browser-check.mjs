#!/usr/bin/env node
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const origin=process.env.BASE_URL, supabase=process.env.VITE_SUPABASE_URL||'https://stub-project.supabase.co';
if(!origin)throw new Error('BASE_URL required');
const org='31bb0000-0000-4000-8000-000000000001',conn='31bb0000-0000-4000-8000-000000000002';
const user={id:'31bb0000-0000-4000-8000-000000000003',aud:'authenticated',role:'authenticated',email:'fixture@example.invalid',app_metadata:{},user_metadata:{},created_at:'2026-01-01T00:00:00Z'};
const session={access_token:'fixture',token_type:'bearer',expires_at:Math.floor(Date.now()/1000)+3600,refresh_token:'fixture',user};
const fileA='returnsSheet-0123',fileB='stockLedger-4567';
const configuration={key:'public-key-fixture',projectNumber:'123456',clientId:'isolated-client-fixture'};
const personal={organizationId:org,connectionId:conn};
const base='/api/integrations/connections/'+conn+'/google/sheets-picker';
const view={connectionId:conn,providerKey:'GOOGLE_WORKSPACE',displayName:'Fixture Google',status:'ACTIVE',grantedRead:true,lastSyncAt:null};
const capability={key:'google.sheets',label:'Google Sheets',providerKey:'GOOGLE_WORKSPACE',connectionId:conn,connectionName:'Fixture Google',rendererKey:'connected-records',resourceKeys:['google_sheets_picker'],access:'READ',requiredPermission:'organization.read',lastSyncAt:null};
const stubSDK=`
 window.gapi={load(name,opts){opts.callback();}};
 window.google={accounts:{oauth2:{initTokenClient(config){return{requestAccessToken(){
   if(config.scope!=='https://www.googleapis.com/auth/drive.file'||config.include_granted_scopes!==false)throw new Error('Bad scope');
   config.callback({scope:config.scope,access_token:'do-not-upload-browser-token'});
 }}}}},picker:{Feature:{MULTISELECT_ENABLED:'multi'},ViewId:{SPREADSHEETS:'SPREADSHEETS'},DocsViewMode:{LIST:'list'},
 DocsView:class{setMimeTypes(mime){if(mime!=='application/vnd.google-apps.spreadsheet')throw new Error('Bad MIME');return this;}setMode(){return this;}},
 PickerBuilder:class{
  enableFeature(f){window.pickerMulti=f==='multi';return this;}
  setDeveloperKey(){return this;}setAppId(){return this;}setOAuthToken(){return this;}setOrigin(){return this;}setTitle(){return this;}addView(){return this;}
  setCallback(cb){this.cb=cb;return this;}build(){return{setVisible:open=>{if(open)queueMicrotask(()=>this.cb(window.cancelFixturePicker?
    {action:'cancel'}:{action:'picked',docs:[{id:'${fileA}',mimeType:'application/vnd.google-apps.spreadsheet'},{id:'${fileB}',mimeType:'application/vnd.google-apps.spreadsheet'}]}));}};}
 }}};
`;
const books=()=>({
 [fileA]:{title:'Returns tracker',tabs:{4:{title:'Installation',rows:[['Site','Installer'],['Kabwata','Mwila']]},5:{title:'Warranty',rows:[['Record','Status'],['Fixture battery','Returned']]}}},
 [fileB]:{title:'Stock ledger',tabs:{9:{title:'Panels',rows:[['Item','Qty'],['450W panel','12']]}}},
});
const browser=await chromium.launch({...(process.env.BROWSER_PATH?{executablePath:process.env.BROWSER_PATH}:{}),args:['--no-sandbox']});
try{for(const width of [390,1360]){
 const context=await browser.newContext({viewport:{width,height:840}});
 try {
  await context.addInitScript(({key,value,org})=>{localStorage.setItem(key,JSON.stringify(value));sessionStorage.setItem('enerlectra.activeOrganizationId',org);},{key:'sb-'+new URL(supabase).hostname.split('.')[0]+'-auth-token',value:session,org});
  let canManage=true,library=[],data=books(),changedInGoogle=false, liveReads=0;
  const writes=[];
  const live=(id,sheetId,requestedRows=200)=>{const b=data[id],ids=Object.keys(b.tabs).map(Number),tab=sheetId??ids[0];
   return {id,title:b.title,tabs:ids.map(i=>({id:i,title:b.tabs[i].title})),tab:{id:tab,title:b.tabs[tab].title,rowCount:1000,columnCount:26},
    values:b.tabs[tab].rows.slice(0,requestedRows).map(r=>[...r]),rowEnd:Math.min(requestedRows,1000),columnEnd:26,more:requestedRows<1000};};
  await context.route('**/*', route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname;
   if(p.startsWith('/auth/v1/'))return route.fulfill({json:user});
   if(url.href==='https://apis.google.com/js/api.js'||url.href==='https://accounts.google.com/gsi/client')return route.fulfill({body:stubSDK,contentType:'application/javascript'});
   if(url.origin!==origin){assert.notEqual(url.hostname,'sheets.googleapis.com','Browser must not read Sheets directly');return route.abort();}
   if(!p.startsWith('/api/'))return route.continue();
   if(p==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:org,name:'Fixture',roles:['OWNER']}]}});
   assert.equal(req.headers()['x-organization-id'],org);
   if(p==='/api/organization/context')return route.fulfill({json:{organizationId:org,permissions:canManage?['organization.read','organization.manage']:['organization.read'],canManage,capabilityActivation:[],operatingContext:{capabilities:[],capabilityConfiguration:{},capabilityStatuses:{},policies:{}}}});
   if(p==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:library.length?[capability]:[],registry:{
    entries:[{...capability,kind:'CONNECTED',enabled:true,authorized:true,readiness:library.length?'AVAILABLE':'PARTIAL',sheetsPicker:true,missingWorkflows:library.length?[]:['SHEETS_PICKER_CHOOSE_FILE']}],
    connectionsVisible:canManage,connections:canManage?[view]:[]}}});
   if(p===base)return route.fulfill({json:{...personal,files:library,snapshot:null}});
   if(p===base+'/status'&&canManage)return route.fulfill({json:{...personal,configuration,authorized:true,accountHint:'test-subject'}});
   if(p===base+'/tabs'&&canManage){const b=req.postDataJSON();data[b.fileId].tabs[13]={title:b.title,rows:[]};return route.fulfill({status:201,json:{...personal,tab:{id:13,title:b.title}}});}
   if(p===base+'/new'&&canManage){const b=req.postDataJSON();assert.ok(/^[0-9a-f-]{36}$/.test(b.requestId));assert.equal(b.title,'Daily operations');assert.deepEqual(b.columns,['Customer','Status']);const created='fixture_new_sheet_789';data[created]={title:b.title,tabs:{12:{title:'Sheet 1',rows:[b.columns]}}};library.push({id:created,title:b.title,addedAt:'2026-12-24T08:00:00Z',openedAt:null});
    writes.push('new:'+created);return route.fulfill({status:201,json:{...personal,fileId:created}});}
   if(p===base+'/files'&&canManage){const {fileId}=req.postDataJSON();assert.ok(data[fileId]);writes.push('files:'+fileId);
    if(!library.some(f=>f.id===fileId))library.push({id:fileId,title:data[fileId].title,addedAt:'2026-12-15T10:00:00Z',openedAt:null});
    return route.fulfill({json:{...personal,receipt:'31bb0000-0000-4000-8000-000000000004',fileId,title:data[fileId].title,tabs:[]}});
   }
   if(p===base+'/files/remove'&&canManage){const {fileId}=req.postDataJSON();writes.push('remove:'+fileId);library=library.filter(f=>f.id!==fileId);
    return route.fulfill({json:{...personal,files:library}});}
   if(p===base+'/live'){liveReads++;const {fileId,sheetId,rows}=req.postDataJSON();assert.ok(library.some(f=>f.id===fileId),'Only listed spreadsheets open');
    return route.fulfill({json:{...personal,canEdit:canManage,sheet:live(fileId,sheetId,rows),readAt:new Date().toISOString()}});}
   if(p===base+'/cells'){assert.ok(canManage,'Read-only people cannot write');const b=req.postDataJSON();
    const rows=data[b.fileId].tabs[b.sheetId].rows;
    if(changedInGoogle){changedInGoogle=false;rows[b.row][b.column]='Changed in Google';return route.fulfill({status:409,json:{code:'SHEETS_PICKER_CELL_CHANGED'}});}
    b.expected.forEach((v,i)=>assert.equal(rows[b.row]?.[b.column+i]??'',v));
    while(rows.length<=b.row)rows.push([]);b.values.forEach((v,i)=>{rows[b.row][b.column+i]=v;});writes.push('cells:'+b.row+':'+b.column);
    return route.fulfill({json:{...personal,saved:{id:b.fileId,tab:{id:b.sheetId,title:''},row:b.row,column:b.column,values:b.values}}});}
   assert.ok(!(p.includes('/google/sheets-range')||p.endsWith('/sync')||p.endsWith('/import')),'Sheets app must not use legacy range, sync or one-tab import');
   return route.fulfill({json:{organizationId:org,items:[],records:[]}});
  });
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/workspace');
  await page.getByRole('region',{name:'Tools'}).getByRole('button',{name:'Google Sheets',exact:true}).click();
  const choose=page.getByRole('button',{name:'Choose spreadsheets',exact:true});
  assert.equal(await page.getByLabel('Spreadsheet link').count(),0);
  await page.evaluate(()=>{window.cancelFixturePicker=true;}); await choose.click();
  await choose.waitFor({state:'visible'}); assert.deepEqual(writes,[]);
  await page.evaluate(()=>{window.cancelFixturePicker=false;}); await choose.click();
  const files=page.getByRole('navigation',{name:'Your spreadsheets'});
  await files.getByRole('button',{name:'Stock ledger'}).waitFor();
  assert.ok(await page.evaluate(()=>window.pickerMulti),'Picker must allow several spreadsheets');
  assert.deepEqual(writes,['files:'+fileA,'files:'+fileB]);
  await page.getByRole('cell',{name:/450W panel/}).waitFor();
  // Every tab and listed spreadsheet opens within Enerlectra.
  await files.getByRole('button',{name:'Returns tracker'}).click();
  const tabs=page.getByRole('tablist',{name:'Tabs'});
  await tabs.getByRole('tab',{name:'Installation'}).waitFor();
  await page.getByRole('cell',{name:/Kabwata/}).waitFor();
  await tabs.getByRole('tab',{name:'Warranty'}).click();
  await page.getByRole('cell',{name:/Fixture battery/}).waitFor();
  assert.equal(await page.getByRole('link',{name:'Open in Google Sheets'}).count(),0,'No external editor is needed');
  // Edit a cell.
  await page.getByRole('button',{name:'Status, row 2: Returned'}).click();
  const cell=page.getByRole('textbox',{name:'Edit Status, row 2'});
  await cell.fill('Replaced');await cell.press('Enter');
  await page.getByRole('status').filter({hasText:'Saved to Google Sheets.'}).waitFor();
  await page.getByRole('button',{name:'Status, row 2: Replaced'}).waitFor();
  assert.equal(data[fileA].tabs[5].rows[1][1],'Replaced');
  // Someone changed the same cell in Google Sheets meanwhile: never overwritten, latest shown.
  changedInGoogle=true;
  await page.getByRole('button',{name:'Status, row 2: Replaced'}).click();
  await page.getByRole('textbox',{name:'Edit Status, row 2'}).fill('Mine');
  await page.getByRole('textbox',{name:'Edit Status, row 2'}).press('Enter');
  await page.getByRole('alert').filter({hasText:'changed this in Google Sheets'}).waitFor();
  await page.getByRole('button',{name:'Status, row 2: Changed in Google'}).waitFor();
  // Add a row.
  await page.getByRole('button',{name:'Add a row'}).click();
  const form=page.getByRole('form',{name:'New row'});
  await form.getByLabel('Record').fill('Inverter 5kW');await form.getByLabel('Status').fill('Received');
  await form.getByRole('button',{name:'Save row'}).click();
  await page.getByRole('button',{name:'Record, row 3: Inverter 5kW'}).waitFor();
  assert.deepEqual(data[fileA].tabs[5].rows[2],['Inverter 5kW','Received']);
  // Create a workbook by name and plain-language columns entirely in Enerlectra.
  await page.getByRole('button',{name:'New spreadsheet'}).click();
  const create=page.getByRole('form',{name:'New spreadsheet'});
  await create.getByLabel('Spreadsheet name').fill('Daily operations');
  await create.getByLabel('Column name 1').fill('Customer');await create.getByLabel('Column name 2').fill('Status');
  await create.getByRole('button',{name:'Create spreadsheet'}).click();
  await page.getByRole('status').filter({hasText:'Spreadsheet created'}).waitFor();
  await files.getByRole('button',{name:'Daily operations'}).waitFor();
  await page.getByRole('button',{name:'Add a row'}).click();
  const row=page.getByRole('form',{name:'New row'});await row.getByLabel('Customer').fill('Fixture customer');await row.getByLabel('Status').fill('Waiting');await row.getByRole('button',{name:'Save row'}).click();
  await page.getByRole('button',{name:'Customer, row 2: Fixture customer'}).waitFor();
  assert.deepEqual(data['fixture_new_sheet_789'].tabs[12].rows,[['Customer','Status'],['Fixture customer','Waiting']]);
  await page.getByRole('button',{name:'Rename column Status'}).click();
  await page.getByRole('textbox',{name:'Edit column Status'}).fill('Job status');
  await page.getByRole('textbox',{name:'Edit column Status'}).press('Enter');
  await page.getByRole('button',{name:'Rename column Job status'}).waitFor();
  await page.getByRole('textbox',{name:'Find in this spreadsheet'}).fill('missing');
  await page.getByRole('status').filter({hasText:'No matching records'}).waitFor();
  await page.getByRole('textbox',{name:'Find in this spreadsheet'}).fill('Fixture customer');
  await page.getByRole('button',{name:'Customer, row 2: Fixture customer'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Read latest'}).count(),0);
  // A focus-driven read finds an external change without clearing the search.
  data['fixture_new_sheet_789'].tabs[12].rows[1][1]='Done in Google';
  await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+31_000;window.dispatchEvent(new Event('focus'));});
  await page.getByRole('button',{name:'Job status, row 2: Done in Google'}).waitFor();
  assert.equal(await page.getByRole('textbox',{name:'Find in this spreadsheet'}).inputValue(),'Fixture customer');
  await page.getByRole('button',{name:'Customer, row 2: Fixture customer'}).click();
  const editingCustomer=page.getByRole('textbox',{name:'Edit Customer, row 2'});
  await editingCustomer.fill('Unsaved customer');
  const safeReads=liveReads;
  await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+61_000;window.dispatchEvent(new Event('focus'));});
  await page.waitForTimeout(200);
  assert.equal(liveReads,safeReads,'Background read must not disturb an unsaved edit');
  assert.equal(await editingCustomer.inputValue(),'Unsaved customer');
  await editingCustomer.press('Escape');
  await page.getByRole("button",{name:"New tab"}).click();
  await page.getByLabel("Tab name").fill("Repairs");
  await page.getByRole("button",{name:"Create tab"}).click();
  await tabs.getByRole("tab",{name:"Repairs"}).waitFor();
  assert.ok(data["fixture_new_sheet_789"].tabs[13]);
  // Shown in Home once in use.
  await page.goto(origin+'/workspace');
  await page.getByRole('region',{name:'Tools'}).getByRole('button',{name:'Google Sheets',exact:true}).click();
  await files.getByRole('button',{name:'Returns tracker'}).waitFor();
  // Read-only people see live data but cannot change it.
  canManage=false;await page.reload();

  await page.getByRole('cell',{name:/450W panel|Inverter 5kW|Kabwata|Fixture customer/}).first().waitFor();
  assert.equal(await page.getByRole('button',{name:/Add spreadsheets|Choose spreadsheets/}).count(),0);
  assert.equal(await page.locator('.sheets-app-cell').count(),0);
  assert.equal(await page.getByRole('button',{name:'Add a row'}).count(),0);
  assert.equal(await page.getByRole('button',{name:'New spreadsheet'}).count(),0);
  // Remove a spreadsheet from the list (Drive keeps it).
  canManage=true;await page.reload();
  await files.getByRole('button',{name:'Stock ledger'}).click();
  await page.getByRole('button',{name:'Remove from list'}).click();
  await page.getByRole('status').filter({hasText:'unchanged in Google Drive'}).waitFor();
  assert.equal(await files.getByRole('button',{name:'Stock ledger'}).count(),0);
  await page.screenshot({path:process.env.SHEETS_SHOT_DIR?process.env.SHEETS_SHOT_DIR+'/sheets-'+width+'.png':'/dev/null'}).catch(()=>{});
  assert.deepEqual(errors,[]);
 }finally{await context.close();}
}}finally{await browser.close();}
console.log('Google Sheets app passed on mobile and desktop: Home → several spreadsheets → every tab live → edit, conflict, create spreadsheet, rename columns, add rows, search, read-only → remove.');
