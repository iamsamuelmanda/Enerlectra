import assert from 'node:assert/strict';
import {test} from 'node:test';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {beginSheetsPickerGrant,getSheetsPickerConfig,sheetsPickerEnabled,finishSheetsPickerGrant,listAuthorizedSheetsPickerTabs,
 readAuthorizedSheetsPickerTab,readLiveSheetsPickerTab,writeSheetsPickerCells,createSheetsPickerWorkbook,normalizeNewSpreadsheet,addSheetsPickerTab,SHEETS_PICKER_SCOPE} from '../server/src/services/googleSheetsPickerProvider.ts';
import {encryptConnectorCredentials} from '../server/src/services/integrationCredentialVault.ts';

const org='7a1aa3ad-0aa2-4dde-b500-0e6af8faa70f', file='sample_sheet_1234', subject='12345', binding={org,connection:'connection',subject,version:'v1'};
const config={clientId:'1234567890-isolated.apps.googleusercontent.com',clientSecret:'unit-fixture',redirectUri:'https://enerlectra.test/api/integrations/connections/oauth/google-sheets-picker/callback'};
const payload=(key)=>encryptConnectorCredentials({type:'google-sheets-picker-v1',clientId:config.clientId,binding,refreshToken:key});
process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY=Buffer.alloc(32,9).toString('base64');
const response=value=>new Response(JSON.stringify(value),{status:200});

test('dedicated project config and default-off exact tenant preview',()=>{
 const env={GOOGLE_SHEETS_PICKER_CLIENT_ID:config.clientId,GOOGLE_SHEETS_PICKER_CLIENT_SECRET:config.clientSecret,GOOGLE_SHEETS_PICKER_REDIRECT_URI:config.redirectUri};
 assert.deepEqual(getSheetsPickerConfig(env),config);
 assert.equal(getSheetsPickerConfig({...env,GOOGLE_CLIENT_ID:config.clientId}),null);
 assert.equal(sheetsPickerEnabled(org,env),false);
 assert.equal(sheetsPickerEnabled(org,{...env,PLATFORM_GOOGLE_SHEETS_PICKER_PREVIEW_ORGANIZATION_ID:org}),true);
 assert.equal(sheetsPickerEnabled('another-tenant',{PLATFORM_GOOGLE_SHEETS_PICKER_ENABLED:'true'}),false);
});

test('PKCE code grants require exact scope, signed audience/nonce and linked subject',async()=>{
 const setup=beginSheetsPickerGrant(config,'one-use-state',subject);
 const query=new URL(setup.authorizationUrl).searchParams;
 assert.equal(query.get('include_granted_scopes'),'false');
 assert.equal(query.get('scope'),'openid '+SHEETS_PICKER_SCOPE);
 assert.equal(query.get('code_challenge'),createHash('sha256').update(setup.verifier).digest('base64url'));
 const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const head=Buffer.from(JSON.stringify({kid:'test',alg:'RS256'})).toString('base64url');
 const makeToken=sub=>{
  const now=Math.floor(Date.now()/1000);
  const claims=Buffer.from(JSON.stringify({iss:'https://accounts.google.com',aud:config.clientId,iat:now,exp:now+120,nonce:setup.nonce,sub})).toString('base64url');
  return head+'.'+claims+'.'+sign('RSA-SHA256',Buffer.from(head+'.'+claims),privateKey).toString('base64url');
 };
 const request=(sub,scope='openid '+SHEETS_PICKER_SCOPE)=>async(url,init)=>{
  if(url==='https://oauth2.googleapis.com/token'){
   const body=new URLSearchParams(init.body);
   assert.equal(body.get('code_verifier'),setup.verifier);
   assert.equal(body.get('client_id'),config.clientId);
   return response({scope,token_type:'Bearer',access_token:'fixture-token',refresh_token:'fixture-refresh',id_token:makeToken(sub)});
  }
  assert.equal(url,'https://www.googleapis.com/oauth2/v3/certs');
  return response({keys:[{...publicKey.export({format:'jwk'}),kid:'test',alg:'RS256',use:'sig'}]});
 };
 const args={...setup,code:'test-code',binding};
 assert.match(await finishSheetsPickerGrant(config,args,request(subject)),/^v1\./);
 await assert.rejects(finishSheetsPickerGrant(config,args,request('wrong-google-account')),/IDENTITY_REJECTED/);
 await assert.rejects(finishSheetsPickerGrant(config,args,request(subject,SHEETS_PICKER_SCOPE+' openid https://www.googleapis.com/auth/gmail.readonly')),/SCOPE_REJECTED/);
});

function fixture(authorized=true,broad=false) {
 const requests=[];
 return {requests,fetch:async(url,init)=>{
  requests.push([url,init.method]);
  assert.equal(init.redirect,'error');
  if(url==='https://oauth2.googleapis.com/token'){
   assert.equal(init.method,'POST');
   const params=new URLSearchParams(init.body);
   assert.equal(params.get('refresh_token'),'fixture-refresh');
   assert.equal(params.get('client_id'),config.clientId);
   return response({scope:SHEETS_PICKER_SCOPE+(broad?' https://www.googleapis.com/auth/spreadsheets.readonly':''),token_type:'Bearer',access_token:'fixture-token'});
  }
  assert.equal(init.headers.Authorization,'Bearer fixture-token');
  const target=new URL(url);
  if(target.origin==='https://www.googleapis.com'){
   assert.equal(init.method,'GET');
   assert.equal(target.pathname,'/drive/v3/files/'+file);
   return response({isAppAuthorized:authorized,mimeType:'application/vnd.google-apps.spreadsheet',id:file,trashed:false});
  }
  assert.equal(target.origin,'https://sheets.googleapis.com');
  if(init.method==='GET'){
   assert.equal(target.pathname,'/v4/spreadsheets/'+file);
   return response({spreadsheetId:file,properties:{title:'Test'},sheets:[
    {properties:{sheetId:5,title:'Tab renamed while choosing',sheetType:'GRID',gridProperties:{rowCount:4000,columnCount:80}}},
    {properties:{sheetId:8,title:'Hidden',sheetType:'GRID',hidden:true,gridProperties:{rowCount:50,columnCount:12}}},
   ]});
  }
  assert.equal(target.pathname,'/v4/spreadsheets/'+file+'/values:batchGetByDataFilter');
  const body=JSON.parse(init.body);
  assert.deepEqual(body.dataFilters,[{gridRange:{sheetId:5,startRowIndex:0,endRowIndex:101,startColumnIndex:0,endColumnIndex:26}}]);
  return response({spreadsheetId:file,valueRanges:[{dataFilters:body.dataFilters,valueRange:{values:[['Test read']]}}]});
 }};
}
test('verified scope and file permission precede metadata; tab reads bind numeric ID',async()=>{
 const {fetch,requests}=fixture();
 const input={fileId:file,binding,sealed:payload('fixture-refresh')};
 assert.equal((await listAuthorizedSheetsPickerTabs(config,input,fetch)).tabs.length,1);
 assert.equal(requests.length,3);
 assert.deepEqual((await readAuthorizedSheetsPickerTab(config,{...input,sheetId:5},fetch)).values,[['Test read']]);
 await assert.rejects(readAuthorizedSheetsPickerTab(config,{...input,sheetId:8},fetch),/INVALID_SELECTION/);
 assert.equal(requests.filter(([url])=>url.includes(':batchGetByDataFilter')).length,1);
});
test('wrong tenant, unselected file, and broad refresh cannot read metadata or values',async()=>{
 const input={fileId:file,binding,sealed:payload('fixture-refresh')};
 const first=fixture(false);
 await assert.rejects(listAuthorizedSheetsPickerTabs(config,{...input,binding:{...binding,org:'wrong-tenant'}},first.fetch),/GRANT_REJECTED/);
 assert.equal(first.requests.length,0);
 await assert.rejects(listAuthorizedSheetsPickerTabs(config,input,first.fetch),/FILE_NOT_AUTHORIZED/);
 assert.equal(first.requests.length,2);
 const broad=fixture(true,true);
 await assert.rejects(listAuthorizedSheetsPickerTabs(config,input,broad.fetch),/SCOPE_REJECTED/);
 assert.equal(broad.requests.length,1);
});

function workbook(cells={},{authorized=true}={}) {
 const calls=[];
 return {calls,cells,fetch:async(url,init)=>{
  calls.push([url,init.method,init.body?JSON.parse(typeof init.body==='string'&&init.body.startsWith('{')?init.body:'{}'):null]);
  assert.equal(init.redirect,'error');
  if(url==='https://oauth2.googleapis.com/token')return response({scope:SHEETS_PICKER_SCOPE,token_type:'Bearer',access_token:'fixture-token'});
  assert.equal(init.headers.Authorization,'Bearer fixture-token');
  const target=new URL(url);
  if(target.origin==='https://www.googleapis.com')return response({isAppAuthorized:authorized,mimeType:'application/vnd.google-apps.spreadsheet',id:file,trashed:false});
  if(init.method==='GET')return response({spreadsheetId:file,properties:{title:'Stock'},sheets:[
   {properties:{sheetId:5,title:'Panels',sheetType:'GRID',gridProperties:{rowCount:4000,columnCount:80}}},
   {properties:{sheetId:6,title:'Batteries',sheetType:'GRID',gridProperties:{rowCount:10,columnCount:3}}}]});
  const body=JSON.parse(init.body);
  if(target.pathname.endsWith(':batchGetByDataFilter')){
   const g=body.dataFilters[0].gridRange, values=[];
   for(let r=g.startRowIndex;r<g.endRowIndex;r++){const row=[];for(let c=g.startColumnIndex;c<g.endColumnIndex;c++){const v=cells[g.sheetId+':'+r+':'+c];if(v!==undefined)row[c-g.startColumnIndex]=v;}
    if(row.length)values[r-g.startRowIndex]=Array.from(row,v=>v??'');}
   return response({spreadsheetId:file,valueRanges:[{dataFilters:body.dataFilters,valueRange:{values:Array.from(values,v=>v??[])}}]});
  }
  assert.ok(target.pathname.endsWith(':batchUpdateByDataFilter'));
  assert.equal(body.valueInputOption,'USER_ENTERED');
  const [{dataFilter:{gridRange:g},values:[row]}]=body.data;
  row.forEach((v,i)=>{cells[g.sheetId+':'+g.startRowIndex+':'+(g.startColumnIndex+i)]=v;});
  return response({spreadsheetId:file,totalUpdatedCells:row.length});
 }};
}
test('live read opens any visible tab, first by default, with more rows on request',async()=>{
 const book=workbook({'5:0:0':'Item','5:1:0':'450W panel','6:0:0':'Battery'});
 const input={fileId:file,binding,sealed:payload('fixture-refresh')};
 const first=await readLiveSheetsPickerTab(config,input,book.fetch);
 assert.deepEqual(first.tabs.map(t=>t.title),['Panels','Batteries']);
 assert.equal(first.tab.title,'Panels');assert.deepEqual(first.values,[['Item'],['450W panel']]);
 assert.equal(first.rowEnd,200);assert.equal(first.columnEnd,52);
 assert.equal(first.more,false,'hundreds of empty rows are not more rows to show');
 const long=workbook({'5:0:0':'Item','5:450:0':'Far below'});
 assert.equal((await readLiveSheetsPickerTab(config,input,long.fetch)).more,true,'a row after a gap is never hidden');
 const second=await readLiveSheetsPickerTab(config,{...input,sheetId:6},book.fetch);
 assert.deepEqual(second.values,[['Battery']]);assert.equal(second.rowEnd,10);assert.equal(second.more,false);
 assert.equal((await readLiveSheetsPickerTab(config,{...input,rows:5000},book.fetch)).rowEnd,2000);
 await assert.rejects(readLiveSheetsPickerTab(config,{...input,sheetId:99},book.fetch),/INVALID_SELECTION/);
 await assert.rejects(readLiveSheetsPickerTab(config,input,workbook({}, {authorized:false}).fetch),/FILE_NOT_AUTHORIZED/);
});
test('cell writes only land when Google Sheets still holds what the person saw',async()=>{
 const book=workbook({'5:1:1':'12'});
 const input={fileId:file,binding,sealed:payload('fixture-refresh'),sheetId:5};
 const saved=await writeSheetsPickerCells(config,{...input,row:1,column:1,values:['14'],expected:['12']},book.fetch);
 assert.deepEqual(saved.values,['14']);assert.equal(book.cells['5:1:1'],'14');
 await assert.rejects(writeSheetsPickerCells(config,{...input,row:1,column:1,values:['20'],expected:['12']},book.fetch),/CELL_CHANGED/);
 assert.equal(book.cells['5:1:1'],'14');
 const row=await writeSheetsPickerCells(config,{...input,row:2,column:0,values:['Inverter','3'],expected:['','']},book.fetch);
 assert.deepEqual(row.values,['Inverter','3']);
 await assert.rejects(writeSheetsPickerCells(config,{...input,sheetId:6,row:10,column:0,values:['x'],expected:['']},book.fetch),/INVALID_SELECTION/);
 await assert.rejects(writeSheetsPickerCells(config,{...input,row:1,column:1,values:['x'],expected:['a','b']},book.fetch),/INVALID_SELECTION/);
 await assert.rejects(writeSheetsPickerCells(config,{...input,row:1,column:1,values:['x'],expected:['14']},workbook({}, {authorized:false}).fetch),/FILE_NOT_AUTHORIZED/);
});


test('new workbook uses only the selected project grant, creates human-named columns, and reads them back',async()=>{
 const requests=[];
 const createInput={binding,sealed:payload('fixture-refresh'),title:'Stock ledger',columns:['Equipment','Available','Status']};
 const fetch=async(url,init)=>{
  requests.push([url,init.method]);
  assert.equal(init.redirect,'error');
  if(url==='https://oauth2.googleapis.com/token')return response({scope:SHEETS_PICKER_SCOPE,token_type:'Bearer',access_token:'fixture-token'});
  assert.equal(init.headers.Authorization,'Bearer fixture-token');
  const target=new URL(url);
  if(target.pathname==='/v4/spreadsheets'){
   assert.equal(init.method,'POST');assert.equal(target.searchParams.get('fields'),'spreadsheetId');
   const body=JSON.parse(init.body);assert.equal(body.properties.title,createInput.title);
   assert.deepEqual(body.sheets[0].data[0].rowData[0].values,createInput.columns.map(c=>({userEnteredValue:{stringValue:c}})));
   return response({spreadsheetId:file});
  }
  if(target.origin==='https://www.googleapis.com')return response({id:file,trashed:false,isAppAuthorized:true,mimeType:'application/vnd.google-apps.spreadsheet'});
  if(init.method==='GET')return response({spreadsheetId:file,properties:{title:createInput.title},sheets:[{properties:{sheetId:5,title:'Sheet 1',sheetType:'GRID',gridProperties:{rowCount:1000,columnCount:26}}}]});
  assert.equal(target.pathname,'/v4/spreadsheets/'+file+'/values:batchGetByDataFilter');
  const grid=JSON.parse(init.body).dataFilters[0].gridRange;
  assert.deepEqual(grid,{sheetId:5,startRowIndex:0,endRowIndex:1,startColumnIndex:0,endColumnIndex:3});
  return response({spreadsheetId:file,valueRanges:[{valueRange:{values:[createInput.columns]}}]});
 };
 assert.deepEqual(await createSheetsPickerWorkbook(config,createInput,fetch),{id:file,title:'Stock ledger',sheetId:5});
 assert.equal(requests.filter(([url,method])=>new URL(url).pathname==='/v4/spreadsheets'&&method==='POST').length,1);
 await assert.rejects(createSheetsPickerWorkbook(config,{...createInput,binding:{...binding,org:'wrong-tenant'}},fetch),/GRANT_REJECTED/);
 assert.throws(()=>normalizeNewSpreadsheet({title:'Stock',columns:['Name','name']}),/INVALID_SELECTION/);
 assert.throws(()=>normalizeNewSpreadsheet({title:'Stock',columns:['']}),/INVALID_SELECTION/);
 const count=requests.length;
 await assert.rejects(createSheetsPickerWorkbook(config,{...createInput,columns:['']},fetch),/INVALID_SELECTION/);
 assert.equal(requests.length,count,'Invalid input never reaches Google');
});

test('new workbook route reserves before provider write, replays completed selection, fences conflicts and denies other tenants',async t=>{
 const {createGoogleSheetsPickerRouter}=await import('../server/src/routes/googleSheetsPicker.ts');
 const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
 const [tenant,connection,actor,membership,role,user,revision]=Array.from({length:7},(_,i)=>id(i+20));
 const localBinding={org:tenant,connection,subject,version:revision};
 const env={GOOGLE_SHEETS_PICKER_CLIENT_ID:config.clientId,GOOGLE_SHEETS_PICKER_CLIENT_SECRET:config.clientSecret,
  GOOGLE_SHEETS_PICKER_REDIRECT_URI:config.redirectUri,GOOGLE_SHEETS_PICKER_PUBLIC_KEY:'AIza'+'A'.repeat(32),
  GOOGLE_SHEETS_PICKER_PROJECT_NUMBER:'1234567890',PLATFORM_GOOGLE_SHEETS_PICKER_PREVIEW_ORGANIZATION_ID:tenant};
 const savedEnv=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
 for(const [k,v] of Object.entries(env))process.env[k]=v;
 t.after(()=>{for(const [k,v] of Object.entries(savedEnv))if(v===undefined)delete process.env[k];else process.env[k]=v;});
 let manage=true;
 const auth={auth:{getUser:async()=>({data:{user:{id:user}},error:null})},from(table){
  const data={actors:{id:actor,status:'ACTIVE'},memberships:[{id:membership,organization_id:tenant,status:'ACTIVE'}],organizations:{id:tenant,status:'ACTIVE'},
    membership_roles:[{role_id:role,roles:{key:'ADMIN'}}],role_permissions:[{permissions:{key:manage?'organization.manage':'organization.read'}}],
    operating_model_profiles:null,organization_capabilities:[],organization_policies:[]}[table];
  const response={data,error:null};const q={select:()=>q,eq:(key,value)=>{if(table==='memberships'&&key==='organization_id'&&value!==tenant)response.data=[];return q;},is:()=>q,in:async()=>response,maybeSingle:async()=>response,then:(a,b)=>Promise.resolve(response).then(a,b)};return q;
 }};
 const records={integration_connections:[{id:connection,organization_id:tenant,provider_key:'GOOGLE_WORKSPACE',status:'ACTIVE',access_scopes:{read:true},configuration:{provider_identity:{subject}}}],
  google_sheets_picker_grants:[{organization_id:tenant,connection_id:connection,google_subject:subject,revision,sealed_grant:encryptConnectorCredentials({type:'google-sheets-picker-v1',clientId:config.clientId,binding:localBinding,refreshToken:'fixture-refresh'})}],
  google_sheets_picker_requests:[],google_sheets_picker_files:[]};
 const db={from(table){let matching=()=>records[table].filter(r=>filters.every(([k,v])=>r[k]===v)),filters=[],mutation=null;
  const q={select(){return q},eq(k,v){filters.push([k,v]);return q},contains(){return q},
   async insert(value){if(records[table].some(r=>r.id===value.id))return{error:{code:'23505'}};records[table].push({...value});return{error:null}},
   async upsert(value){records[table].push({...value});return{error:null}},
   update(value){mutation=value;return q},async maybeSingle(){const row=matching()[0];if(row&&mutation)Object.assign(row,mutation);return{data:row??null,error:null}}};return q}};
 let creates=0,uncertain=false;
 const titles=['Customer','Status'];
 t.mock.method(globalThis,'fetch',async(url,init)=>{
  if(url==='https://oauth2.googleapis.com/token')return response({scope:SHEETS_PICKER_SCOPE,token_type:'Bearer',access_token:'fixture-token'});
  const target=new URL(url);
  if(target.pathname==='/v4/spreadsheets'){
   assert.equal(records.google_sheets_picker_requests.at(-1).status,'CLAIMED','Reservation must precede external call');
   creates++;if(uncertain)throw Error('lost response');
   return response({spreadsheetId:file});
  }
  if(target.origin==='https://www.googleapis.com')return response({id:file,trashed:false,isAppAuthorized:true,mimeType:'application/vnd.google-apps.spreadsheet'});
  if(init.method==='GET')return response({spreadsheetId:file,properties:{title:'Daily operations'},sheets:[{properties:{sheetId:5,title:'Sheet 1',sheetType:'GRID',gridProperties:{rowCount:1000,columnCount:26}}}]});
  return response({spreadsheetId:file,valueRanges:[{valueRange:{values:[titles]}}]});
 });
 const handler=createGoogleSheetsPickerRouter(auth,db).stack.find(x=>x.route?.path==='/:connectionId/google/sheets-picker/new').route.stack[0].handle;
 const call=async(body,orgId=tenant)=>{const res={statusCode:200,body:null,set(){return this},status(n){this.statusCode=n;return this},json(v){this.body=v;return this}};
  await handler({body,params:{connectionId:connection},header:k=>k==='x-organization-id'?orgId:k==='authorization'?'Bearer fixture-session':undefined},res);
  return res;
 };
 const input={requestId:id(40),title:'Daily operations',columns:titles};
 const first=await call(input);assert.equal(first.statusCode,201);assert.equal(first.body.fileId,file);assert.equal(creates,1);
 const replay=await call(input);assert.equal(replay.body.replayed,true);assert.equal(creates,1);
 assert.equal((await call({...input,title:'Another'})).body.code,'SHEETS_PICKER_CREATE_REQUEST_CONFLICT');assert.equal(creates,1);
 const denied=await call({...input,requestId:id(50)},id(99));assert.equal(denied.statusCode,403);assert.equal(creates,1);
 manage=false;assert.equal((await call({...input,requestId:id(51)})).statusCode,403);assert.equal(creates,1);
 manage=true;uncertain=true;
 const attempt={...input,requestId:id(41)};
 assert.equal((await call(attempt)).body.code,'SHEETS_PICKER_CREATE_UNCONFIRMED');assert.equal(creates,2);
 uncertain=false;assert.equal((await call(attempt)).body.code,'SHEETS_PICKER_CREATE_UNCONFIRMED');assert.equal(creates,2,'Ambiguous provider result never retries');
});

test('create a native tab with a stable ID, verify provider result and replay without another write',async()=>{
 const input={fileId:file,binding,sealed:payload('fixture-refresh'),sheetId:123,title:'Repairs'};
 let tabs=[{properties:{sheetId:5,title:'Sheet 1',sheetType:'GRID',gridProperties:{rowCount:1000,columnCount:26}}}],writes=0;
 const fetcher=async(url,init)=>{
  if(url==='https://oauth2.googleapis.com/token')return response({scope:SHEETS_PICKER_SCOPE,token_type:'Bearer',access_token:'fixture-token'});
  const u=new URL(url);
  if(u.origin==='https://www.googleapis.com')return response({isAppAuthorized:true,mimeType:'application/vnd.google-apps.spreadsheet',id:file,trashed:false});
  if(init.method==='GET')return response({spreadsheetId:file,properties:{title:'Test'},sheets:tabs});
  assert.equal(u.pathname,'/v4/spreadsheets/'+file+':batchUpdate');
  const props=JSON.parse(init.body).requests[0].addSheet.properties;
  assert.deepEqual(props,{sheetId:123,title:'Repairs',gridProperties:{rowCount:1000,columnCount:26}});
  writes++;tabs.push({properties:{...props,sheetType:'GRID'}});
  throw new Error('provider response lost');
 };
 const result=await addSheetsPickerTab(config,input,fetcher);
 assert.deepEqual(result,{id:file,tab:{id:123,title:'Repairs'}});
 assert.deepEqual(await addSheetsPickerTab(config,input,fetcher),result);
 assert.equal(writes,1);
 await assert.rejects(addSheetsPickerTab(config,{...input,title:'Other'},fetcher),/CREATE_REQUEST_CONFLICT/);
 assert.equal(writes,1);
});
