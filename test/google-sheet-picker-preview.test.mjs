import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PICKER_SCOPE,SHEET_MIME,acceptsPickerToken,pickedSheetId} from '../client/src/lib/google-sheet-picker-core.ts';
const id='test_sheet_123456';
test('accepts the picker scope alone and rejects broader grants',()=>{
 for(const scope of ['',undefined,PICKER_SCOPE+' https://www.googleapis.com/auth/gmail.readonly',PICKER_SCOPE+' https://www.googleapis.com/auth/spreadsheets.readonly','https://www.googleapis.com/auth/drive.readonly'])
  assert.equal(acceptsPickerToken({scope,access_token:'test-only'}),false);
 assert.equal(acceptsPickerToken({scope:PICKER_SCOPE,access_token:'test-only'}),true);
 assert.equal(acceptsPickerToken({scope:PICKER_SCOPE,access_token:'test-only',error:'access_denied'}),false);
});
test('accepts Google spreadsheet files only and rejects malformed IDs',()=>{
 assert.equal(pickedSheetId({id,mimeType:SHEET_MIME}),id);
 for(const bad of [{id,mimeType:'text/csv'},{id:'untrusted/../../secret',mimeType:SHEET_MIME},undefined])assert.equal(pickedSheetId(bad),null);
});
test('cancel and rejected tokens do not read browser content; selection returns only spreadsheet file IDs, several at once',async()=>{
 const {chooseGoogleSpreadsheetFile}=await import('../client/src/lib/google-sheet-picker.ts');
 let trigger,popup,tokenConfig,visibility;
 const originalWindow=globalThis.window,originalFetch=globalThis.fetch;
 class FakeView {setMimeTypes(mime){assert.equal(mime,SHEET_MIME);return this;}setMode(){return this;}}
 class FakeBuilder {
  addView(){return this;}setOAuthToken(token){assert.equal(token,'test-only');return this;}
  setAppId(){return this;}setDeveloperKey(){return this;}setOrigin(){return this;}setTitle(){return this;}
  setCallback(cb){trigger=cb;return this;}build(){return {setVisible(open){visibility=open;}};}
 }
 globalThis.window={location:{origin:'https://preview.example'},google:{
  accounts:{oauth2:{initTokenClient(config){tokenConfig=config;return {requestAccessToken(){popup=true;}};}}},
  picker:{DocsView:FakeView,DocsViewMode:{LIST:'LIST'},ViewId:{SPREADSHEETS:'SPREADSHEETS'},PickerBuilder:FakeBuilder}
 }};
 let directRequests=0;
 globalThis.fetch=async()=>{directRequests++;throw new Error('Picker client must never call a data API');};
 const start=()=>chooseGoogleSpreadsheetFile({clientId:'test',projectNumber:'123',key:'test-only'},new AbortController().signal);
 const grant=()=>tokenConfig.callback({access_token:'test-only',scope:PICKER_SCOPE});
 try{
  const cancelled=start();assert.equal(popup,true);assert.equal(tokenConfig.include_granted_scopes,false);
  grant();assert.equal(visibility,true);trigger({action:'cancel'});assert.equal(await cancelled,null);
  const rejected=start();tokenConfig.callback({access_token:'test-only',scope:PICKER_SCOPE+' broad'});
  await assert.rejects(rejected,/picker-only/);
  const selected=start();grant();trigger({action:'loaded'});
  trigger({action:'picked',docs:[{id,mimeType:SHEET_MIME},{id:'second_sheet_7890',mimeType:SHEET_MIME},{id:'not_a_sheet_1234',mimeType:'application/pdf'},{id,mimeType:SHEET_MIME}]});
  assert.deepEqual(await selected,[id,'second_sheet_7890']);assert.equal(visibility,false);
  assert.equal(directRequests,0);
 }finally{globalThis.window=originalWindow;globalThis.fetch=originalFetch;}
});

test('the app CSP lets Google Picker load and show spreadsheets, nothing broader',async()=>{
 const {readFile}=await import('node:fs/promises');
 for(const path of ['vercel.json','client/vercel.json']){
  const config=JSON.parse(await readFile(new URL('../'+path,import.meta.url),'utf8'));
  const csp=config.headers.flatMap(rule=>rule.headers).find(header=>header.key==='Content-Security-Policy').value;
  const rule=name=>csp.split(';').map(r=>r.trim()).find(r=>r.startsWith(name+' '))??'';
  assert.match(rule('script-src'),/ https:\/\/apis\.google\.com( |$)/);
  assert.match(rule('script-src-elem'),/ https:\/\/apis\.google\.com( |$)/);
  assert.match(rule('frame-src'),/ https:\/\/docs\.google\.com( |$)/);
  const allowedMapHosts = new Set(['maps.googleapis.com','mapsresources-pa.googleapis.com','places.googleapis.com','routes.googleapis.com','places-pa.googleapis.com','khm.googleapis.com','khm0.googleapis.com','khm1.googleapis.com','khms0.googleapis.com','khms1.googleapis.com','khms2.googleapis.com','khms3.googleapis.com']);
  for(const source of rule('connect-src').split(' ').filter(s=>s.includes('googleapis.com'))) assert.ok(allowedMapHosts.has(new URL(source).hostname), 'Only Maps API hosts may be called directly; never Sheets or Drive: '+source);
  assert.match(rule('script-src-elem'),/ https:\/\/maps\.googleapis\.com( |$)/);
  assert.doesNotMatch(rule('script-src-elem'),/\*\.googleapis\.com|unsafe-eval|unsafe-inline/);
 }
});
