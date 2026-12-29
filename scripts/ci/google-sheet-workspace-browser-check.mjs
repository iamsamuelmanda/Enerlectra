#!/usr/bin/env node
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const origin=process.env.BASE_URL, supabase=process.env.VITE_SUPABASE_URL||'https://stub-project.supabase.co';
if(!origin)throw new Error('BASE_URL required');
const org='31bb0000-0000-4000-8000-000000000001',conn='31bb0000-0000-4000-8000-000000000002';
const user={id:'31bb0000-0000-4000-8000-000000000003',aud:'authenticated',role:'authenticated',email:'fixture@example.invalid',app_metadata:{},user_metadata:{},created_at:'2026-01-01T00:00:00Z'};
const session={access_token:'fixture',token_type:'bearer',expires_at:Math.floor(Date.now()/1000)+3600,refresh_token:'fixture',user};
const configured={spreadsheetId:'returnsSheet-0123',sheetTitle:'Returns',range:'A1:D101'};
const connection={id:conn,provider_key:'GOOGLE_WORKSPACE',status:'ACTIVE',display_name:'Fixture Google',sync_status:'SUCCEEDED',configuration:{provider_identity:{email:user.email},granted_provider_scopes:['https://www.googleapis.com/auth/spreadsheets.readonly'],google_sheets_range:configured}};
const view={connectionId:conn,providerKey:'GOOGLE_WORKSPACE',displayName:connection.display_name,status:'ACTIVE',grantedRead:true,lastSyncAt:null};
const capability={key:'google.sheets',label:'Google Sheets',providerKey:'GOOGLE_WORKSPACE',connectionId:conn,connectionName:connection.display_name,rendererKey:'connected-records',resourceKeys:['google_sheets'],access:'READ',requiredPermission:'organization.read',lastSyncAt:null};
const browser=await chromium.launch({...(process.env.BROWSER_PATH?{executablePath:process.env.BROWSER_PATH}:{}),args:['--no-sandbox']});
let assertions=0;
try{for(const width of [390,1360]){
 const context=await browser.newContext({viewport:{width,height:840}});
 try {
  await context.addInitScript(({key,value,org})=>{localStorage.setItem(key,JSON.stringify(value));sessionStorage.setItem('enerlectra.activeOrganizationId',org);},{key:'sb-'+new URL(supabase).hostname.split('.')[0]+'-auth-token',value:session,org});
  let synced=false,fail=false,canManage=true,homeRangeSetup=false;
  let listFails=true, listReads=0, displayName=connection.display_name, googlePending=false;
  const requests=[];
  const pendingConnection={...connection,configuration:{},authorization_required:true,sync_status:'PENDING_AUTH'};
  const pendingView={...view,providerKey:'GOOGLE_WORKSPACE',readiness:'PARTIAL',syncStatus:'PENDING_AUTH',missingRequirements:['PROVIDER_AUTHORIZATION_REQUIRED']};
  await context.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname;
   if(p.startsWith('/auth/v1/'))return route.fulfill({json:user});
   if(url.origin!==origin)return route.abort();
   if(!p.startsWith('/api/'))return route.continue();
   if(p==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:org,name:'Fixture',roles:['OWNER']}]}});
   assert.equal(req.headers()['x-organization-id'],org);
   requests.push([p,req.method()]);
   if(p==='/api/organization/context')return route.fulfill({json:{organizationId:org,permissions:canManage?['organization.read','organization.manage','payments.manage','communication.read']:['organization.read'],canManage,capabilityActivation:[],operatingContext:{capabilities:[],capabilityConfiguration:{},capabilityStatuses:{},policies:{}}}});
   if(p==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:org,capabilities:synced?[capability]:[],registry:{
    entries:[{...capability,kind:'CONNECTED',enabled:true,authorized:true,readiness:synced?'AVAILABLE':'PARTIAL',
      missingWorkflows:synced?[]:[homeRangeSetup?'SHEETS_RANGE_NOT_CONFIGURED':'SHEETS_RANGE_NOT_SYNCHRONIZED']}],
    connectionsVisible:canManage,connections:canManage?[googlePending?pendingView:view]:[]}}});
   if(p==='/api/integrations/connections/jobs')return route.fulfill({json:{organizationId:org,jobs:[]}});
   if(p==='/api/integrations/connections/catalogue')return route.fulfill({json:{integrations:[{providerKey:'GOOGLE_WORKSPACE',name:'Google',category:'COMMUNICATION',connectionMethod:'OAUTH',capabilities:[{key:'sheets_read',label:'Google Sheets',availability:'AVAILABLE',access:'READ'}],availability:'AVAILABLE',description:'Source tools'}]}});
   if(p==='/api/integrations/connections'){
    listReads++;
    return listFails
      ? route.fulfill({status:503,json:{error:'Unavailable'}})
      : route.fulfill({json:{organizationId:org,connections:[{...(googlePending?pendingConnection:connection),display_name:displayName}]}});
   }
   if(p==='/api/integrations/connections/'+conn+'/google/sheets-range'){
    assert.equal(req.method(),'PUT');assert.deepEqual(req.postDataJSON(),configured);
    return route.fulfill({json:{organizationId:org,connectionId:conn,rangeConfigured:true}});
   }
   if(p==='/api/integrations/connections/'+conn+'/sync'){
    assert.equal(req.method(),'POST');assert.equal(url.searchParams.get('resource'),'google_sheets');if(fail)return route.fulfill({status:503,json:{error:'Unavailable'}});
    synced=true;return route.fulfill({json:{status:'SUCCEEDED'}});
   }
   if(p==='/api/integrations/connections/'+conn+'/records'){
    assert.equal(url.searchParams.get('resourceKeys'),'google_sheets');
    return route.fulfill({json:{organizationId:org,providerKey:'GOOGLE_WORKSPACE',records:synced?[{id:'sample',resource_key:'google_sheets',last_seen_at:'2026-12-11T19:00:00Z',current_normalized:{...configured,epistemicStatus:'REPORTED',headers:['Reference','Stock'],rows:[{rowKey:'alpha',values:['Returned battery',12]}]}}]:[]}});
   }
   return route.fulfill({json:{organizationId:org,items:[],records:[]}});
  });
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/workspace/settings/connections');
  await page.getByRole('alert').filter({hasText:'Could not load connected apps.'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Refresh',exact:true}).count(),0);
  listFails=false;
  await page.getByRole('button',{name:'Try again'}).click();
  await page.getByRole('button',{name:/Google/}).first().click();
  assert.equal(await page.getByRole('button',{name:'Open Gmail',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Review Google access'}).count(),0);
  await page.getByText('Manage connection',{exact:true}).click();
  await page.getByRole('button',{name:'Review Google access'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Review Google access'}).count(),1);
  await page.getByText('Manage connection',{exact:true}).click();
  assertions+=4;
  let before=listReads;
  const foregroundEvents=()=>page.evaluate(()=>{
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  displayName='Fixture Google (checked on return)';
  await foregroundEvents();
  await page.getByText(displayName,{exact:true}).waitFor();
  assert.equal(listReads,before+1);
  assertions+=2;
  const setup=page.getByRole('region',{name:'Google Sheets',exact:true});
  await setup.getByRole('link',{name:'Open saved spreadsheet'}).waitFor();
  assert.equal(await page.getByLabel('Spreadsheet link').count(),0);
  assert.equal(await page.getByLabel('Cells to sync').count(),0);assertions+=2;
  // Leave the debounce window without making the test depend on real clock jitter.
  await page.waitForTimeout(1100);
  listFails=true;
  before=listReads;
  await foregroundEvents();
  await page.getByRole('alert').filter({hasText:'Showing the last loaded connections.'}).waitFor();
  await page.getByText(displayName,{exact:true}).waitFor();
  assert.equal(listReads,before+1);
  listFails=false;
  await page.getByRole('button',{name:'Try again'}).click();
  await page.getByRole('alert').filter({hasText:'Showing the last loaded connections.'}).waitFor({state:'hidden'});
  assertions+=3;
  await setup.getByRole('link',{name:'Open saved spreadsheet'}).click();
  await page.getByText(/No saved rows/).waitFor();assertions++;
  await page.getByRole('button',{name:'Sync selected spreadsheet'}).click();
  await page.getByRole('cell',{name:'Returned battery'}).waitFor();assertions++;
  await page.getByText(/not verified payments/).waitFor();assertions++;
  await page.getByRole('textbox',{name:'Find a row'}).fill('does-not-exist');
  await page.getByText(/No rows match/).waitFor();assertions++;
  await page.getByRole('textbox',{name:'Find a row'}).fill('');
  fail=true;await page.getByRole('button',{name:'Sync selected spreadsheet'}).click();
  await page.getByText(/Could not complete sync/).waitFor();
  await page.getByRole('cell',{name:'Returned battery'}).waitFor();assertions+=2;
  canManage=false;await page.reload();
  await page.getByRole('cell',{name:'Returned battery'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Sync selected spreadsheet'}).count(),0);assertions++;
  assert.deepEqual(errors,[]);assertions++;
  assert.equal(requests.filter(([p,method])=>p.endsWith('/sync')&&method==='POST').length,2);
  canManage=true;
  googlePending=true;
  await page.goto(origin+'/workspace/messages/google.gmail?connection='+conn);
  await page.getByText('Finish Google sign-in before your messages can open here.').waitFor();
  await page.getByRole('button',{name:'Continue Google connection'}).click();
  await page.getByRole('region',{name:'Connect a tool'}).getByRole('button',{name:'Continue Google connection'}).waitFor();
  assert.equal(new URL(page.url()).pathname,'/workspace/messages/google.gmail','Finishing the sign-in happens here, not in Settings');
  assert.equal(await page.getByRole('button',{name:'Open Gmail',exact:true}).count(),0);
  assert.equal(requests.filter(([p,method])=>p.endsWith('/sync')&&method==='POST').length,2);
  assertions+=4;
  homeRangeSetup=true;googlePending=false;synced=false;fail=false;canManage=false;
  // Home: someone who cannot open or set up Google Sheets is not shown it; a manager is.
  await page.goto(origin+'/workspace');
  await page.getByRole('heading',{name:'Work areas'}).waitFor();
  assert.equal(await page.getByText('Google Sheets',{exact:true}).count(),0);
  canManage=true;
  await page.goto(origin+'/workspace');
  await page.getByRole('region',{name:'Tools'}).getByRole('button',{name:'Google Sheets',exact:true}).waitFor();
  assertions+=2;
  const startingWrites=requests.length;
  await page.goto(origin+'/workspace/tools/google.sheets?connection='+conn);
  await page.getByText('Spreadsheet editing is not yet enabled for this workspace.').waitFor();
  assert.equal(await page.getByLabel('Spreadsheet link').count(),0);
  assert.equal(await page.getByLabel('Cells to sync').count(),0);
  assert.equal(await page.getByRole('button',{name:'Save and import range'}).count(),0);
  assert.deepEqual(requests.slice(startingWrites).filter(([,method])=>method!=='GET'),[]);
  assert.deepEqual(errors,[]);
  assertions+=8;
 }finally{await context.close();}
}}finally{await browser.close();}
console.log('Google Sheets: '+assertions+' browser checks on mobile and desktop.');
