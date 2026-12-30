#!/usr/bin/env node
// Synthetic UI journeys. No provider, credentials or production data is contacted.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const origin=process.env.BASE_URL||'http://127.0.0.1:4196',supabase=process.env.VITE_SUPABASE_URL||'https://stub-project.supabase.co';
assert.equal(new URL(origin).hostname,'127.0.0.1');
const id=n=>'72222222-0000-4000-8000-'+String(n).padStart(12,'0');
const [org,conn,userId]=[1,2,3].map(id);
const user={id:userId,aud:'authenticated',role:'authenticated',email:'owner@example.test',app_metadata:{},user_metadata:{}};
const token={access_token:'synthetic',refresh_token:'synthetic-refresh',expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user};
const perms=['organization.manage','organization.read','communication.read','communication.send','work.assign'];
const scopes=['User.Read','Mail.Read','Mail.Send','Calendars.ReadWrite','Files.ReadWrite'];
const defs=[['outlook','Outlook','communication.read','microsoft_outlook'],['excel','Excel','organization.read','microsoft_excel'],['onedrive','OneDrive','organization.read','microsoft_onedrive'],['calendar','Microsoft Calendar','work.assign','microsoft_calendar']];
const capabilities=defs.map(([key,label,requiredPermission,resource])=>({key:'microsoft.'+key,label,requiredPermission,resourceKeys:[resource],connectionId:conn,connectionName:'Microsoft 365',providerKey:'MICROSOFT_365',access:'READ',rendererKey:'connected-records',lastSyncAt:null}));
const message={id:'msg1',subject:'Fixture installation',from:'customer@example.test',fromName:'Fixture Customer',to:['office@example.test'],when:'2026-12-30T10:00:00Z',preview:'Please arrange delivery',body:'Please arrange delivery',replyTo:'customer@example.test',hasAttachments:false};
const workbook={id:'book1',name:'Fixture Stock.xlsx',excel:true,folder:false,size:10000,modified:'2026-12-30T00:00:00Z',webUrl:'https://example.sharepoint.com/fixture.xlsx'};
const event={id:'event1',title:'Fixture visit',start:'2026-12-31T09:00:00Z',end:'2026-12-31T10:00:00Z',allDay:false,location:'Fixture site',notes:'',canEdit:true,etag:'"test-etag"'};
const browser=await chromium.launch({...(process.env.BROWSER_PATH?{executablePath:process.env.BROWSER_PATH}:{}),args:['--no-sandbox']});
const noOverflow=async p=>assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'No sideways document overflow');
const kat=(key)=>'/workspace/tools/'+key+'?connection='+conn;
async function fixture(width,permissions=perms){
 const context=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block'});
 const owner=permissions.includes('organization.manage'),visible=capabilities.filter(item=>permissions.includes(item.requiredPermission));
 await context.addInitScript(({storageKey,session,org})=>{localStorage.setItem(storageKey,JSON.stringify(session));sessionStorage.setItem('enerlectra.activeOrganizationId',org);},{storageKey:'sb-'+new URL(supabase).hostname.split('.')[0]+'-auth-token',session:token,org});
 const observed={sends:[],fileSelections:[],cell:12,calendar:[event],writes:[],requests:[],selected:[]};
 await context.route('**/*',async route=>{
  const req=route.request(),u=new URL(req.url()),p=u.pathname,json=data=>route.fulfill({json:data});
  if(u.origin===supabase&&p.startsWith('/auth/v1/'))return json(user);
  if(u.origin!==origin)return route.abort();
  if(!p.startsWith('/api/'))return route.continue();
  if(p==='/api/onboarding/organizations')return json({organizations:[{id:org,name:'Fixture Solar',roles:[owner?'OWNER':'MEMBER']}]});
  if(p==='/api/organization/context')return json({organizationId:org,canManage:owner,permissions,capabilityActivation:[],operatingContext:{profileName:'Installer',capabilities:[],capabilityConfiguration:{},capabilityStatuses:{},policies:{}}});
  if(p==='/api/workspace/capabilities')return json({organizationId:org,capabilities:visible,registry:{connectionsVisible:true,connections:[],entries:visible.map(c=>({...c,kind:'CONNECTED',enabled:true,authorized:true,readiness:'AVAILABLE'}))}});
  if(p==='/api/integrations/connections/catalogue')return json({integrations:[{providerKey:'MICROSOFT_365',name:'Microsoft 365',availability:'SETUP_REQUIRED',capabilities:[]}]});
  if(p==='/api/integrations/connections')return json({organizationId:org,connections:[]});
  if(p==='/api/integrations/connections/jobs')return json({organizationId:org,jobs:[]});
  if(p.startsWith('/api/microsoft/')){
   assert.equal(req.headers()['x-organization-id'],org,'Tool stays inside this workspace');
   observed.requests.push([p,req.method()]);
   const data=req.method()==='GET'?null:req.postDataJSON();
   const root='/api/microsoft/'+conn;
   if(p==='/api/microsoft/status')return json({organizationId:org,enabled:true,connection:{connectionId:conn,status:'ACTIVE',syncStatus:'HEALTHY',account:'office@example.test',scopes,connected:true}});
   if(p===root+'/mail')return json({organizationId:org,messages:[message],incomplete:false,canSend:permissions.includes('communication.send')});
   if(p===root+'/mail/msg1')return json({organizationId:org,message});
   if(p===root+'/mail/send'){observed.sends.push(data);return json({organizationId:org,outcome:'ACCEPTED'});}
   if(p===root+'/files')return json({organizationId:org,selected:observed.selected,canChoose:owner,canOpenExcel:true,...(u.searchParams.get('browse')==='1'?{files:[workbook],incomplete:false}:{})});
   if(p===root+'/files/select'){observed.fileSelections.push(data);observed.selected=[workbook];return json({organizationId:org,file:workbook});}
   if(p===root+'/excel/book1/worksheets')return json({organizationId:org,worksheets:[{id:'sheet1',name:'Stock'}]});
   if(p===root+'/excel/book1/sheet1/range')return json({organizationId:org,range:'A1:B2',values:[['Item', 'Quantity'],['Panel',observed.cell]],formulas:[['Item','Quantity'],['Panel',observed.cell]]});
   if(p===root+'/excel/book1/sheet1/cell'){observed.writes.push(data);observed.cell=data.value;return json({organizationId:org,value:data.value});}
   if(p===root+'/calendar')return json({organizationId:org,events:observed.calendar,incomplete:false});
   if(p===root+'/calendar/events'&&req.method()==='POST'){const row={...event,id:'e-new',title:data.title,start:data.start,end:data.end};observed.calendar=[...observed.calendar,row];return json({organizationId:org,event:row});}
   if(p===root+'/calendar/events/e-new'&&req.method()==='PATCH'){const row={...event,id:'e-new',title:data.title,start:data.start,end:data.end};observed.calendar=observed.calendar.map(v=>v.id===row.id?row:v);return json({organizationId:org,event:row});}
   if(p===root+'/calendar/events/e-new/delete'){observed.calendar=observed.calendar.filter(v=>v.id!=='e-new');return json({organizationId:org,deleted:true});}
   assert.fail('Unexpected Microsoft request '+p);
  }
  return json({organizationId:org,items:[],records:[],customers:[],sites:[],assets:[],parties:[],members:[],links:[],contacts:[],cues:[],apps:[],total:0});
 });
 const page=await context.newPage();page.setDefaultTimeout(20000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
 return {page,context,observed,errors};
}
const home=async p=>{await p.goto(origin+'/workspace',{waitUntil:'domcontentloaded'});return p.getByRole('region',{name:'Tools',exact:true});};
try{
 for(const width of [390,768,1360]){
   const {page,context,observed,errors}=await fixture(width);
   try{
    let tools=await home(page);await tools.getByRole('button',{name:/^Outlook/}).click();
    await page.getByRole('heading',{name:'Outlook',exact:true}).waitFor();await page.getByRole('button',{name:/Fixture installation/}).click();
    await page.getByRole('button',{name:'Reply',exact:true}).click();
    assert.equal(await page.getByLabel('To',{exact:true}).inputValue(),'customer@example.test');
    await page.getByLabel('Message',{exact:true}).fill('Synthetic reply from Outlook tool');assert.equal(observed.sends.length,0);
    await page.getByRole('button',{name:'Send email',exact:true}).click();await page.getByText(/Accepted by Microsoft/).waitFor();
    assert.equal(observed.sends.length,1);assert.equal(observed.sends[0].replyToId,'msg1');await noOverflow(page);
    tools=await home(page);await tools.getByRole('button',{name:/^OneDrive/}).click();await page.getByRole('heading',{name:'OneDrive',exact:true}).waitFor();
    await page.getByRole('button',{name:'Choose files'}).click();await page.getByRole('button',{name:'Add to workspace'}).click();
    await page.getByText('File added to this workspace.').waitFor();assert.deepEqual(observed.fileSelections,[{id:'book1'}]);await noOverflow(page);
    await page.getByRole('link',{name:'Open in Excel'}).click();await page.getByRole('heading',{name:'Excel',exact:true}).waitFor();
    await page.getByRole('button',{name:'Edit cell B2'}).click();await page.getByLabel('Value',{exact:true}).fill('15');await page.getByRole('button',{name:'Save cell'}).click();
    await page.getByText('Saved and confirmed in Excel.').waitFor();assert.deepEqual(observed.writes,[{address:'B2',previous:12,value:15}]);await noOverflow(page);
    tools=await home(page);await tools.getByRole('button',{name:/^Microsoft Calendar/}).click();await page.getByRole('heading',{name:'Microsoft Calendar',exact:true}).waitFor();
    await page.getByRole('button',{name:'New appointment'}).click();await page.getByLabel('Title',{exact:true}).fill('Synthetic dispatch');await page.getByRole('button',{name:'Save appointment'}).click();await page.getByText('Synthetic dispatch',{exact:true}).last().waitFor();
    const appointment=page.locator('.ms-file-row').filter({hasText:'Synthetic dispatch'});
    await appointment.getByRole('button',{name:'Edit',exact:true}).click();await page.getByLabel('Title',{exact:true}).fill('Dispatch changed');await page.getByRole('button',{name:'Save appointment'}).click();
    const changed=page.locator('.ms-file-row').filter({hasText:'Dispatch changed'});await changed.getByRole('button',{name:'Remove',exact:true}).click();await page.getByRole('button',{name:'Confirm removal'}).click();await page.getByText('Appointment removed.').waitFor();await noOverflow(page);
    assert.equal(await page.getByRole('button',{name:/^Refresh|Sync now/}).count(),0);
    await page.goto(origin+'/workspace/settings/connections?microsoft=settings');await page.getByRole('region',{name:'Microsoft 365 account'}).getByText('office@example.test').waitFor();
    assert.equal(await page.getByRole('region',{name:'Microsoft 365 account'}).getByRole('link').count(),4);await noOverflow(page);
    assert.deepEqual(errors,[]);console.log('Microsoft 365 connected account + four native tools passed at '+width+'px');
   }finally{await context.close();}
 }
 const {page,context,observed}=await fixture(390,['organization.read','communication.read']);
 try{
  await page.goto(origin+kat('microsoft.outlook'));await page.getByRole('button',{name:/Fixture installation/}).click();
  await page.getByText('Please arrange delivery',{exact:true}).last().waitFor();
  assert.equal(await page.getByRole('button',{name:/Reply|Write email/}).count(),0);
  observed.selected=[workbook];await page.goto(origin+kat('microsoft.excel')+'&file=book1');
  await page.getByRole('cell',{name:'Panel',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:/Edit cell/}).count(),0);
  assert.equal(await page.getByRole('button',{name:/Choose workbooks|Choose files/}).count(),0);
  await page.goto(origin+kat('microsoft.calendar'));await page.getByText('This Microsoft tool is not connected for your workspace or role.').waitFor();
 }finally{await context.close();}
 console.log('Microsoft 365 mobile restricted-reader role passed.');
}finally{await browser.close();}
