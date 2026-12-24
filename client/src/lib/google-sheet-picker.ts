import {acceptsPickerToken,pickedSheetId,PICKER_SCOPE,SHEET_MIME,type PickerConfig} from './google-sheet-picker-core';

type Token = {access_token?:string;scope?:string;error?:string};
type View = {setMimeTypes(value:string):View;setMode(mode:string):View};
type Builder = {
 addView(view:View):Builder; setOAuthToken(token:string):Builder;setAppId(id:string):Builder;
 setDeveloperKey(key:string):Builder;enableFeature(feature:string):Builder;setOrigin(origin:string):Builder;setTitle(title:string):Builder;
 setCallback(callback:(event:{action:string;docs?:Array<{id?:unknown;mimeType?:unknown}>})=>void):Builder;
 build():{setVisible(open:boolean):void};
};
type GIS = {accounts:{oauth2:{initTokenClient(config:{
 client_id:string;scope:string;include_granted_scopes:false;login_hint?:string;
 callback:(response:Token)=>void;error_callback:()=>void
}):{requestAccessToken(request:{prompt:string}):void}}}};
type APIs = Window & {
 google?:Partial<GIS> & {picker?:{Feature?:{MULTISELECT_ENABLED:string};DocsView:new(id:string)=>View;DocsViewMode:{LIST:string};ViewId:{SPREADSHEETS:string};PickerBuilder:new()=>Builder}};
 gapi?:{load(name:string,options:{callback:()=>void;onerror:()=>void;ontimeout:()=>void;timeout:number}):void};
};
const onWindow=()=>window as APIs;
let prepared:Promise<void>|undefined;
function script(url:string,ready:()=>boolean) {
 if(ready())return Promise.resolve();
 return new Promise<void>((resolve,reject)=>{
  const existing=document.querySelector<HTMLScriptElement>('script[src="'+url+'"]');
  const element=existing??document.createElement('script');
  const fail=()=>{if(!existing)element.remove();finish(new Error('Could not load Google Picker.'));};
  function finish(error?:Error) {
   clearTimeout(timer); element.removeEventListener('load',loaded);element.removeEventListener('error',fail);
   if(error)reject(error);else resolve();
  }
  const loaded=()=>{if(ready())finish();else fail();};
  const timer=window.setTimeout(fail,12_000);
  element.addEventListener('load',loaded,{once:true});element.addEventListener('error',fail,{once:true});
  if(!existing){element.src=url;element.async=true;document.head.append(element);}
 });
}
export function prepareSheetPicker() {
 return prepared??=Promise.all([
  script('https://accounts.google.com/gsi/client',()=>Boolean(onWindow().google?.accounts?.oauth2)),
  script('https://apis.google.com/js/api.js',()=>Boolean(onWindow().gapi)),
 ]).then(()=>new Promise<void>((resolve,reject)=>{
  const fail=()=>reject(new Error('Could not load Google Picker.'));
  onWindow().gapi?.load('picker',{callback:()=>onWindow().google?.picker?resolve():fail(),onerror:fail,ontimeout:fail,timeout:12_000});
 })).catch(error=>{prepared=undefined;throw error;});
}

/** Invoke directly in the button's click handler after preparing the SDK; no server bearer comes here. */
export function chooseGoogleSpreadsheetFile(config:PickerConfig, signal:AbortSignal, loginHint?:string) {
 return new Promise<string[]|null>((resolve,reject)=>{
  const google=onWindow().google, sdk=google?.picker, oauth=google?.accounts?.oauth2;
  if(signal.aborted || !sdk || !oauth){reject(new Error('Google Picker is unavailable.'));return;}
  let picker:ReturnType<Builder['build']>|undefined;
  let settled=false;
  function finish(workbook:string[]|null,error?:Error){
   if(settled)return;
   settled=true;
   try {picker?.setVisible(false);} catch {/* cleanup must not hide the result */}
   picker=undefined;
   signal.removeEventListener('abort',cancel);
   if(error)reject(error);else resolve(workbook);
  }
  const cancel=()=>finish(null);
  signal.addEventListener('abort',cancel,{once:true});
  try {
   oauth.initTokenClient({client_id:config.clientId,scope:PICKER_SCOPE,include_granted_scopes:false,login_hint:loginHint,
    error_callback:()=>finish(null,new Error('Google Picker could not open. Allow pop-ups or try again.')),
    callback:response=>{
     if(settled)return;
     if(!acceptsPickerToken(response)){finish(null,new Error('Google did not grant the picker-only access requested.'));return;}
     const bearer=response.access_token!;
     delete response.access_token;
     try {
      const view=new sdk.DocsView(sdk.ViewId.SPREADSHEETS).setMimeTypes(SHEET_MIME).setMode(sdk.DocsViewMode.LIST);
      let builder=new sdk.PickerBuilder();
      if(sdk.Feature?.MULTISELECT_ENABLED)builder=builder.enableFeature(sdk.Feature.MULTISELECT_ENABLED);
      picker=builder.setDeveloperKey(config.key).setAppId(config.projectNumber).setOAuthToken(bearer)
       .setOrigin(window.location.origin).setTitle('Choose spreadsheets').addView(view).setCallback(event=>{
        if(settled)return;
        if(event.action==='cancel'){cancel();return;}
        if(event.action!=='picked')return;
        const ids=(event.docs??[]).slice(0,25).map(doc=>pickedSheetId(doc)).filter((id):id is string=>Boolean(id));
        if(!ids.length){finish(null,new Error('Choose a Google spreadsheet.'));return;}
        finish(Array.from(new Set(ids)));
       }).build();
      picker.setVisible(true);
     } catch { finish(null,new Error('Google Picker could not open. Try again.')); }
    }
   }).requestAccessToken({prompt:''});
  } catch { finish(null,new Error('Google Picker is unavailable. Try again.')); }
 });
}

