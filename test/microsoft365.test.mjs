import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { once } from 'node:events';
import { encryptConnectorCredentials, decryptConnectorCredentials } from '../server/src/services/integrationCredentialVault.ts';
import { createMicrosoft365Router } from '../server/src/routes/microsoft365.ts';
import { microsoft365Enabled, microsoftGraph, msRange, msCellValue, msScopes, requestedMsScopes, MS_NOTICE, MS_SCOPES } from '../server/src/services/microsoft365.ts';
import { discoverConnectedWorkspaceCapabilities } from '../server/src/services/workspaceCapabilityDiscovery.ts';
import { getMarketplaceProvider } from '../server/src/services/integrationMarketplaceCatalog.ts';
import { publicConnectionConfiguration } from '../server/src/services/connectionAuthorizationReturn.ts';

const id=n=>'71111111-0000-4000-8000-'+String(n).padStart(12,'0');
const [ORG,OTHER,CONNECTION,OTHER_CONNECTION,ACTOR,USER,ROLE,MEMBER,ATTEMPT,ATTEMPT2,OTHER_ACTOR,OTHER_USER]=Array.from({length:12},(_,i)=>id(i+1));
const SCOPES=['User.Read','Mail.Read','Mail.Send','Calendars.ReadWrite','Files.ReadWrite'];
const ALL=['organization.read','organization.manage','communication.read','communication.send','work.assign'];
const env={PLATFORM_MICROSOFT365_PREVIEW_ORGANIZATION_ID:ORG,MICROSOFT365_CLIENT_ID:'fixture-id',MICROSOFT365_CLIENT_SECRET:'fixture-secret',
  MICROSOFT365_REDIRECT_URI:'https://api.example.test/api/microsoft/oauth/callback',FRONTEND_URL:'https://app.example.test',
  BYOC_OAUTH_STATE_SECRET:'s'.repeat(50),BYOC_CREDENTIAL_ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64')};
function withEnv(){
 const prior=Object.fromEntries([...Object.keys(env),'PLATFORM_MICROSOFT365_ENABLED'].map(k=>[k,process.env[k]]));
 Object.assign(process.env,env);delete process.env.PLATFORM_MICROSOFT365_ENABLED;
 return ()=>{for(const [k,v]of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}};
}
class Q {
 constructor(rows){this.rows=rows;this.filters=[];}
 select(){return this;} order(){return this;} limit(){return this;} range(){return this;} is(){return this;}
 eq(c,v){this.filters.push(r=>r[c]===v);return this;}
 in(c,v){this.filters.push(r=>v.includes(r[c]));return this;}
 update(v){this.updateValue=v;return this;}
 insert(v){this.insertValue=v;return this;}
 run(){
   if(this.insertValue){
     const v={id:id(this.rows.length+30),updated_at:new Date().toISOString(),...structuredClone(this.insertValue)};
     if(this.rows.some(r=>r.organization_id===v.organization_id&&((v.idempotency_key&&r.idempotency_key===v.idempotency_key)||(v.connector_key&&r.connector_key===v.connector_key))))
       return {data:null,error:{code:'23505'}};
     this.rows.push(v);return {data:[structuredClone(v)],error:null};
   }
   const matches=this.rows.filter(r=>this.filters.every(f=>f(r)));
   if(this.updateValue)matches.forEach(r=>Object.assign(r,structuredClone(this.updateValue)));
   return {data:structuredClone(matches),error:null};
 }
 maybeSingle(){const r=this.run();return Promise.resolve({...r,data:r.data?.[0]??null});}
 single(){return this.maybeSingle();}
 then(r,j){return Promise.resolve(this.run()).then(r,j);}
}
const credential=(scopes=SCOPES,expires=Date.now()+3600000,token='test-access')=>encryptConnectorCredentials({access_token:token,refresh_token:'test-refresh',expires_at:expires,scopes});
const makeConnection=(org=ORG,cid=CONNECTION,scopes=SCOPES)=>({id:cid,organization_id:org,connector_key:'microsoft-365',provider_key:'MICROSOFT_365',display_name:'Microsoft 365',status:'ACTIVE',
  credential_ciphertext:credential(scopes),access_scopes:{read:true,proposed_write:false,execute:false},sync_status:'HEALTHY',last_error_code:null,updated_at:new Date(Date.now()-1000).toISOString(),
  configuration:{connection_method:'oauth2',provider_identity:{subject:'ms-sub',principal:'office@example.test',email:'office@example.test'},granted_provider_scopes:scopes,
    microsoft_data_use_consent:{version:MS_NOTICE,actor_id:ACTOR},microsoft_files:[]}});
function database(permissions=ALL,seed=true){
 const rows={actors:[{id:ACTOR,auth_user_id:USER,status:'ACTIVE'},{id:OTHER_ACTOR,auth_user_id:OTHER_USER,status:'ACTIVE'}],
   memberships:[{id:MEMBER,organization_id:ORG,status:'ACTIVE',actor_id:ACTOR},{id:id(101),organization_id:ORG,status:'ACTIVE',actor_id:OTHER_ACTOR}],
   organizations:[{id:ORG,status:'ACTIVE'},{id:OTHER,status:'ACTIVE'}],
   membership_roles:[{membership_id:MEMBER,role_id:ROLE,roles:{key:'OWNER'}},{membership_id:id(101),role_id:ROLE,roles:{key:'OWNER'}}],
   role_permissions:permissions.map(key=>({role_id:ROLE,permissions:{key}})),operating_model_profiles:[],organization_policies:[],organization_capabilities:[],communication_messages:[],
   integration_connections:seed?[makeConnection(),makeConnection(OTHER,OTHER_CONNECTION)]:[makeConnection(OTHER,OTHER_CONNECTION)]};
 return{rows,auth:{getUser:async token=> token==='bad'?({data:{user:null},error:{}}):({data:{user:{id:token==='other'?OTHER_USER:USER}},error:null})},
   from:table=>new Q(rows[table]??=[]),rpc:async()=>({data:null,error:null})};
}
const syntheticFile={id:'workbook1',name:'Stock.xlsx',size:1200,file:{},parentReference:{driveId:'drive1'},webUrl:'https://example.sharepoint.com/Stock.xlsx',lastModifiedDateTime:'2026-12-28T11:00:00Z'};
const message={id:'message1',subject:'Solar quote',from:{emailAddress:{address:'customer@example.test',name:'Fixture Customer'}},replyTo:[{emailAddress:{address:'customer@example.test'}}],toRecipients:[{emailAddress:{address:'office@example.test'}}],
 receivedDateTime:'2026-12-28T11:00:00Z',bodyPreview:'Please check stock',body:{contentType:'text',content:'Please check stock'},hasAttachments:false};
const event=(id,extra={})=>({id,subject:'Service visit',start:{dateTime:'2026-12-31T10:00:00.0000000',timeZone:'UTC'},end:{dateTime:'2026-12-31T11:00:00.0000000',timeZone:'UTC'},isOrganizer:true,type:'singleInstance',attendees:[],sensitivity:'normal',isAllDay:false,'@odata.etag':'"v1"',...extra});
const json=(status,v)=>new Response(status===202||status===204?null:JSON.stringify(v),{status});
function provider(){
 const state={scopes:SCOPES,identity:'ms-sub',principal:'office@example.test',refresh:'rotated-refresh',calls:[],cell:12,formula:12,mailOutcome:202,
   events:[event('ordinary'),event('private',{subject:'Private appointment',sensitivity:'private'}),event('guest',{attendees:[{emailAddress:{address:'guest@example.test'}}]})]};
 const fetcher=async(input,opts={})=>{
   const u=new URL(input),p=u.pathname,m=opts.method??'GET',body=opts.body?String(opts.body):'';
   state.calls.push({host:u.hostname,p,m,body,headers:new Headers(opts.headers)});
   if(u.hostname==='login.microsoftonline.com'){
     assert.equal(p,'/organizations/oauth2/v2.0/token');
     const form=new URLSearchParams(body);assert.equal(form.get('client_id'),'fixture-id');assert.equal(form.get('client_secret'),'fixture-secret');
     if(form.get('grant_type')==='authorization_code')assert.ok(form.get('code_verifier').length>=43);
     return json(200,{access_token:'test-access',refresh_token:state.refresh,expires_in:3600,scope:state.scopes.join(' '),token_type:'Bearer'});
   }
   assert.equal(u.origin,'https://graph.microsoft.com');assert.equal(new Headers(opts.headers).get('authorization'),'Bearer test-access');
   if(p==='/v1.0/me')return json(200,{id:state.identity,userPrincipalName:state.principal,mail:state.principal});
   if(p==='/v1.0/me/mailFolders/inbox/messages'||p==='/v1.0/me/mailFolders/sentitems/messages')return json(200,{value:[message]});
   if(p==='/v1.0/me/mailFolders/inbox/messages/message1')return json(200,message);
   if(p==='/v1.0/me/mailFolders/inbox/messages/message1/reply'||p==='/v1.0/me/sendMail')return json(state.mailOutcome,{});
   if(p==='/v1.0/me/drive')return json(200,{id:'drive1',driveType:'business'});
   if(p==='/v1.0/me/drive/root/children')return json(200,{value:[syntheticFile,{...syntheticFile,id:'foreign1',remoteItem:{},parentReference:{driveId:'foreign'}}]});
   if(p==='/v1.0/me/drive/items/foreign1')return json(200,{...syntheticFile,id:'foreign1',remoteItem:{},parentReference:{driveId:'foreign'}});
   if(p==='/v1.0/me/drive/items/workbook1')return json(200,syntheticFile);
   if(p==='/v1.0/me/drive/items/workbook1/workbook/worksheets')return json(200,{value:[{id:'sheet1',name:'Stock'}]});
   if(p.includes("/workbook/worksheets/sheet1/range(address=")){
     if(m==='PATCH'){state.cell=JSON.parse(body).values[0][0];state.formula=state.cell;}
     return json(200,{values:[[state.cell]],formulas:[[state.formula]]});
   }
   if(p==='/v1.0/me/calendarView')return json(200,{value:state.events});
   if(p==='/v1.0/me/calendar/events'&&m==='POST'){
     const b=JSON.parse(body);assert.equal(b.attendees,undefined);assert.match(b.transactionId,/^[a-f0-9-]{36}$/);
     const found=state.events.find(e=>e.transactionId===b.transactionId);if(found)return json(201,found);
     const made=event('created',{...b,transactionId:b.transactionId});state.events.push(made);return json(201,made);
   }
   if(p.startsWith('/v1.0/me/calendar/events/')){
     const found=state.events.find(e=>e.id===p.split('/').pop());if(!found)return json(404,{});
     if(m==='PATCH'||m==='DELETE')assert.equal(new Headers(opts.headers).get('if-match'),'"v1"');
     if(m==='PATCH'){Object.assign(found,JSON.parse(body));return json(200,found);}
     if(m==='DELETE'){state.events=state.events.filter(e=>e.id!==found.id);return json(204);}
     return json(200,found);
   }
   assert.fail('Unexpected Graph call: '+p);
 };
 return {state,fetcher};
}
async function serve(permissions,seed,execute){
 const restore=withEnv(),db=database(permissions,seed),outside=provider(),app=express();app.use(express.json());app.use('/api/microsoft',createMicrosoft365Router(db,outside.fetcher));
 const server=app.listen(0);await once(server,'listening');
 const call=async(method,path,body,org=ORG,token='test')=>{
   const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/microsoft'+path,{method,redirect:'manual',headers:{authorization:'Bearer '+token,'x-organization-id':org,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
   return {status:r.status,body:r.status===303?null:await r.json(),location:r.headers.get('location')};
 };
 try{await execute({call,db,...outside});}finally{server.close();restore();}
}
test('Microsoft preview and registry remain unavailable unless explicitly configured for this organization',()=>{
 const restore=withEnv();
 try{
  assert.equal(microsoft365Enabled(ORG),true);assert.equal(microsoft365Enabled(OTHER),false);assert.equal(getMarketplaceProvider('MICROSOFT_365',OTHER),undefined);
  const row=makeConnection();const items=discoverConnectedWorkspaceCapabilities([row,makeConnection(OTHER,OTHER_CONNECTION)],ALL);
  assert.deepEqual(items.map(x=>x.key),['microsoft.outlook','microsoft.excel','microsoft.onedrive','microsoft.calendar']);
  assert.deepEqual(discoverConnectedWorkspaceCapabilities([row],['communication.read']).map(x=>x.key),['microsoft.outlook']);
  assert.deepEqual(discoverConnectedWorkspaceCapabilities([makeConnection(ORG,CONNECTION,['User.Read','Files.Read'])],ALL).map(x=>x.key),['microsoft.onedrive']);
  delete process.env.PLATFORM_MICROSOFT365_PREVIEW_ORGANIZATION_ID;
  assert.equal(microsoft365Enabled(ORG),false);assert.deepEqual(discoverConnectedWorkspaceCapabilities([row],ALL),[]);
 }finally{restore();}
 assert.deepEqual(requestedMsScopes(['excel'],['Mail.Read','Mail.Send','Directory.Read.All']),['User.Read','Mail.Read','Mail.Send','Files.ReadWrite']);
 assert.deepEqual(msScopes('https://graph.microsoft.com/Files.ReadWrite Mail.Read Sites.ReadWrite.All'),['Mail.Read','Files.ReadWrite']);
 assert.equal(msRange('a1:z50'),'A1:Z50');assert.equal(msRange('A1:AA51'),null);assert.equal(msRange('A1:../../x'),null);assert.equal(msCellValue('=WEBSERVICE("https://bad.test")'),false);
});
test('OAuth PKCE, signed callback, existing grants, same administrator and same account are enforced',async()=>{
 await serve(ALL,false,async({call,db,state})=>{
  const begin=async(attempt,capabilities)=>{
   const s=await call('POST','/oauth/start',{attemptId:attempt,capabilities,notice:MS_NOTICE});
   assert.equal(s.status,200,JSON.stringify(s.body));const url=new URL(s.body.authorizationUrl);
   assert.equal(url.origin,'https://login.microsoftonline.com');assert.equal(url.searchParams.get('code_challenge_method'),'S256');
   assert.ok(url.searchParams.get('code_challenge'));return url;
  };
  assert.equal((await call('POST','/oauth/start',{attemptId:ATTEMPT,capabilities:['outlook']})).status,409);
  const url=await begin(ATTEMPT,['outlook','send']);assert.equal(url.searchParams.get('scope'),'User.Read Mail.Read Mail.Send offline_access');
  const bad=await call('GET','/oauth/callback?state='+encodeURIComponent(url.searchParams.get('state')+'x')+'&code=test-code');
  assert.equal(new URL(bad.location).searchParams.get('microsoft'),'retry');
  const callback=await call('GET','/oauth/callback?state='+encodeURIComponent(url.searchParams.get('state'))+'&code=test-code');
  assert.equal(new URL(callback.location).searchParams.get('microsoft'),'pending');
  assert.equal((await call('POST','/oauth/complete',{attemptId:ATTEMPT},ORG,'other')).status,409,'Different workspace administrator cannot finish');
  const row=db.rows.integration_connections.find(r=>r.organization_id===ORG);
  assert.equal(row.credential_ciphertext,null);
  assert.doesNotMatch(JSON.stringify(publicConnectionConfiguration(row.configuration)),/envelope|test-code|pending_microsoft_oauth/);
  state.scopes=['User.Read','Mail.Read','Mail.Send'];
  const result=await call('POST','/oauth/complete',{attemptId:ATTEMPT});assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(result.body.connection.account,'office@example.test');assert.doesNotMatch(JSON.stringify(result.body),/test-access|test-refresh/);
  assert.deepEqual(decryptConnectorCredentials(row.credential_ciphertext).scopes,['User.Read','Mail.Read','Mail.Send']);
  const repeat=await call('POST','/oauth/complete',{attemptId:ATTEMPT});assert.equal(repeat.status,200);
  assert.equal(state.calls.filter(x=>x.p.endsWith('/token')).length,1);
  const prior=row.credential_ciphertext;
  const more=await begin(ATTEMPT2,['excel','calendar']);const asked=new Set(more.searchParams.get('scope').split(' '));
  for(const s of SCOPES)assert.ok(asked.has(s));
  await call('GET','/oauth/callback?state='+encodeURIComponent(more.searchParams.get('state'))+'&code=test-code2');
  state.scopes=['User.Read','Files.ReadWrite','Calendars.ReadWrite'];assert.equal((await call('POST','/oauth/complete',{attemptId:ATTEMPT2})).body.code,'MICROSOFT_INCOMPLETE_CONSENT');
  assert.equal(row.credential_ciphertext,prior,'Refusal preserves existing mail access');
  const third=await begin(id(90),['excel','calendar']);await call('GET','/oauth/callback?state='+encodeURIComponent(third.searchParams.get('state'))+'&code=test-code3');
  state.scopes=SCOPES;state.identity='wrong-account';assert.equal((await call('POST','/oauth/complete',{attemptId:id(90)})).body.code,'MICROSOFT_ACCOUNT_MISMATCH');
  assert.equal(row.credential_ciphertext,prior);
  assert.equal((await call('POST','/disconnect',{})).status,200);assert.equal(row.credential_ciphertext,null);assert.deepEqual(row.configuration.connection_method,'oauth2');
 });
});
test('Outlook sends only once, does not equate 202 with delivery, verifies reply recipient and never stores message text',async()=>{
 await serve(ALL,true,async({call,db,state})=>{
  const base='/'+CONNECTION;
  const mail=await call('GET',base+'/mail');assert.equal(mail.status,200,JSON.stringify(mail.body));assert.equal(mail.body.messages[0].subject,'Solar quote');
  assert.equal((await call('GET',base+'/mail/message1')).body.message.body,'Please check stock');
  const before=state.calls.length;
  assert.equal((await call('GET','/'+OTHER_CONNECTION+'/mail')).status,409);
  assert.equal(state.calls.length,before,'No foreign account Graph call');
  const send={to:'customer@example.test',subject:'Re: Solar quote',body:'Synthetic reply',replyToId:'message1',attemptId:ATTEMPT};
  assert.equal((await call('POST',base+'/mail/send',{...send,to:'wrong@example.test'})).status,409);
  for(let i=0;i<2;i++)assert.equal((await call('POST',base+'/mail/send',send)).body.outcome,'ACCEPTED');
  assert.equal(state.calls.filter(x=>x.p.endsWith('/reply')).length,1);assert.equal(db.rows.communication_messages.length,1);
  assert.equal(db.rows.communication_messages[0].delivery_status,'QUEUED');assert.equal(db.rows.communication_messages[0].text_body,null);
  assert.equal((await call('POST',base+'/mail/send',{...send,body:'Edited'})).status,409);
  const compose={to:'customer@example.test',subject:'Test',body:'Synthetic composed message',attemptId:ATTEMPT2};
  assert.equal((await call('POST',base+'/mail/send',compose)).body.outcome,'ACCEPTED');
  assert.equal(state.calls.filter(x=>x.p.endsWith('/sendMail')).length,1);
  assert.equal((await call('GET',base+'/mail?folder=sent')).status,200);
 });
});
test('OneDrive owner selection and Excel read/write operate on selected own workbook only; formula and old-value checks block unsafe writes',async()=>{
 await serve(ALL,true,async({call,state})=>{
  const base='/'+CONNECTION, workbook=base+'/excel/workbook1';
  assert.equal((await call('GET',workbook+'/worksheets')).status,404);
  const list=await call('GET',base+'/files?browse=1');assert.deepEqual(list.body.files.map(f=>f.id),['workbook1']);
  assert.equal((await call('POST',base+'/files/select',{id:'foreign1'})).status,404);
  assert.equal((await call('POST',base+'/files/select',{id:'workbook1'})).status,200);
  assert.deepEqual((await call('GET',workbook+'/worksheets')).body.worksheets,[{id:'sheet1',name:'Stock'}]);
  assert.deepEqual((await call('GET',workbook+'/sheet1/range?range=A1:B2')).body.values,[[12]]);
  const path=workbook+'/sheet1/cell';
  assert.equal((await call('PATCH',path,{address:'A1',previous:10,value:13})).status,409);
  assert.equal((await call('PATCH',path,{address:'A1',previous:12,value:'=2+2'})).status,400);
  assert.equal((await call('PATCH',path,{address:'A1',previous:12,value:13})).body.value,13);
  assert.equal(state.cell,13);
  state.formula='=A2+1';assert.equal((await call('PATCH',path,{address:'A1',previous:13,value:14})).status,409);
  assert.equal((await call('POST',base+'/files/unselect',{id:'workbook1'})).status,200);
  assert.equal((await call('GET',workbook+'/worksheets')).status,404);
 });
});
test('Calendar owns only the default calendar, hides private data, blocks invited/delegated events and uses transaction ID + etag',async()=>{
 await serve(ALL,true,async({call,state})=>{
  const base='/'+CONNECTION+'/calendar',list=await call('GET',base+'?start=2026-12-30T00:00:00Z&end=2027-01-05T00:00:00Z');
  assert.equal(list.status,200,JSON.stringify(list.body));assert.equal(list.body.events.find(x=>x.id==='private').title,'Busy');
  assert.equal(list.body.events.find(x=>x.id==='guest').canEdit,false);
  const input={title:'Synthetic dispatch',start:'2026-12-31T09:00:00Z',end:'2026-12-31T10:00:00Z',location:'Test site',notes:'No invites',attemptId:ATTEMPT};
  for(let i=0;i<2;i++)assert.equal((await call('POST',base+'/events',input)).status,201);
  assert.equal(state.events.filter(e=>e.id==='created').length,1);
  assert.equal((await call('PATCH',base+'/events/guest',{...input,etag:'"v1"'})).body.code,'MICROSOFT_EVENT_LOCKED');
  assert.equal((await call('PATCH',base+'/events/created',{...input,etag:'"old"'})).status,409);
  assert.equal((await call('PATCH',base+'/events/created',{...input,title:'Updated',etag:'"v1"'})).status,200);
  assert.equal((await call('POST',base+'/events/created/delete',{etag:'"v1"'})).status,200);
  assert.ok(!state.events.some(x=>x.id==='created'));
 });
});
test('Scope & role gates never call Graph for denied actions; refresh rotation is persisted',async()=>{
 await serve(['organization.read','communication.read'],true,async({call,db,state})=>{
  const base='/'+CONNECTION;
  assert.equal((await call('POST','/oauth/start',{attemptId:ATTEMPT,notice:MS_NOTICE,capabilities:['outlook']})).status,403);
  assert.equal((await call('GET',base+'/files?browse=1')).status,403);
  assert.equal((await call('POST',base+'/mail/send',{to:'x@example.test',subject:'x',body:'x',attemptId:ATTEMPT})).status,403);
  assert.equal((await call('GET',base+'/calendar?start=2026-12-30&end=2027-01-05')).status,403);
  assert.equal(state.calls.length,0);
  const row=db.rows.integration_connections[0];row.credential_ciphertext=credential(SCOPES,Date.now()-1000);
  assert.equal((await call('GET',base+'/mail')).status,200);
  assert.equal(decryptConnectorCredentials(row.credential_ciphertext).refresh_token,'rotated-refresh');
  row.credential_ciphertext=credential(SCOPES,Date.now()-2000);state.scopes=['User.Read'];
  const previous=state.calls.filter(x=>x.host==='graph.microsoft.com').length;
  assert.equal((await call('GET',base+'/mail')).body.code,'MICROSOFT_SIGN_IN_AGAIN');
  assert.equal(state.calls.filter(x=>x.host==='graph.microsoft.com').length,previous);
 });
});
test('Untrusted Graph next links cannot send OAuth access tokens to another host',async()=>{
 let calls=0;
 const mock=async(input)=>{calls++;const p=new URL(input).pathname;if(p==='/v1.0/me/drive')return json(200,{id:'drive1',driveType:'business'});
  return json(200,{value:[syntheticFile],'@odata.nextLink':'https://evil.example/v1.0/me/drive/root/children'});};
 await assert.rejects(()=>microsoftGraph('fixture',mock).files(),/MICROSOFT_UNAVAILABLE/);assert.equal(calls,2);
});
