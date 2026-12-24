import type {ServiceCaseVisitDraft} from './operational-api';

const prefix='enerlectra.visit-recovery.v1:';
const lifetime=30*60*1000;
export type VisitForm={purpose:string;siteId:string;assignedTo:string;start:string;end:string};
export type PendingVisit={id:string;payload:ServiceCaseVisitDraft};
export type VisitRecovery={form:VisitForm;pending:PendingVisit|null};
export type VisitScope={userId:string;organizationId:string;capability:string;recordId:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const key=(scope:VisitScope)=>prefix+JSON.stringify([scope.userId,scope.organizationId,scope.capability,scope.recordId]);
function storage():Storage|null{
 try{return typeof window==='undefined'?null:window.sessionStorage;}catch{return null;}
}
function remove(cache:Storage|null,k:string){
 try{cache?.removeItem(k);}catch{/* unavailable storage must not stop case work */}
}
function valid(value:unknown):value is VisitRecovery&{expiresAt:number}{
 if(!value||typeof value!=='object')return false;
 const v=value as VisitRecovery&{expiresAt:number};
 if(!Number.isSafeInteger(v.expiresAt)||!v.form||typeof v.form.purpose!=='string'||v.form.purpose.length>2000)return false;
 if(!['siteId','assignedTo','start','end'].every(k=>typeof v.form[k as keyof VisitForm]==='string'&&v.form[k as keyof VisitForm].length<=90))return false;
 if(v.pending===null)return true;
 const p=v.pending?.payload;
 return uuid.test(v.pending?.id??'')&&!!p&&typeof p.purpose==='string'&&p.purpose.length<=2000
  &&(p.siteId===undefined||uuid.test(p.siteId))&&(p.assignedTo===undefined||uuid.test(p.assignedTo))
  &&[p.scheduledStart,p.scheduledEnd].every(d=>d===undefined||(typeof d==='string'&&d.length<=40&&Number.isFinite(Date.parse(d))));
}
export function loadVisitRecovery(scope:VisitScope,now=Date.now()):VisitRecovery|null{
 const cache=storage(),k=key(scope);
 try{
  const raw=cache?.getItem(k);
  if(!raw)return null;
  const v:unknown=JSON.parse(raw);
  if(!valid(v)||v.expiresAt<=now||v.expiresAt>now+lifetime){remove(cache,k);return null;}
  return {form:v.form,pending:v.pending};
 }catch{remove(cache,k);return null;}
}
export function saveVisitRecovery(scope:VisitScope,value:VisitRecovery,now=Date.now()):boolean{
 const cache=storage(),k=key(scope),entry={...value,expiresAt:now+lifetime};
 if(!cache||!valid(entry))return false;
 try{cache.setItem(k,JSON.stringify(entry));return true;}catch{return false;}
}
export function clearVisitRecovery(scope:VisitScope){remove(storage(),key(scope));}
export function pruneVisitRecovery(activeUserId:string|null){
 const cache=storage();
 if(!cache)return;
 try{
  for(let i=cache.length-1;i>=0;i--){
   const k=cache.key(i);
   if(!k?.startsWith(prefix))continue;
   if(!activeUserId){remove(cache,k);continue;}
   try{
    const scope=JSON.parse(k.slice(prefix.length));
    const value:unknown=JSON.parse(cache.getItem(k)??'null');
    if(!Array.isArray(scope)||scope[0]!==activeUserId||!valid(value)||value.expiresAt<=Date.now())remove(cache,k);
   }catch{remove(cache,k);}
  }
 }catch{/* storage is optional */}
}

/** The RPC checks for this request ID under the case lock before these
 * domain validations. Their rejection is authoritative even on a retry.
 * Pre-RPC validation, auth/scope errors, conflicts and transport failures
 * do not supply that evidence for a previously unconfirmed submission.
 */
export function visitRetryConfirmedNotSaved(status:number,code:string|undefined):boolean{
 return status===422&&(
  code==='SERVICE_VISIT_TECHNICIAN_INVALID'||code==='SERVICE_VISIT_EQUIPMENT_INVALID'||
  code==='SERVICE_VISIT_LOCATION_REQUIRED'||code==='SERVICE_VISIT_LOCATION_INVALID'||code==='SERVICE_VISIT_LOCATION_CONFLICT'
 );
}

function visitCasePath(path:string,search:string):string|null{
 const id=new URLSearchParams(search).get('recordId');
 if(!/^\/workspace\/capabilities\/(?:CUSTOMER_SUPPORT|WARRANTY)$/.test(path)||!id||!uuid.test(id))return null;
 return path+'?recordId='+id;
}

/** Preserve only the native case deep link, not arbitrary browser parameters. */
export function visitResumeSignInPath(path:string,search:string,reauth=false):string{
 const destination=visitCasePath(path,search);
 return destination?'/signin?'+(reauth?'reauth=1&':'')+'redirect='+encodeURIComponent(destination):'/signin';
}

/** Only the two case routes may replace a provider's normal landing page.
 * Send the identifier, never session/tab state, notes, or a raw redirect URL.
 */
export function visitProviderReturnPath(redirect:string|null):string|null{
 if(!redirect)return null;
 const separator=redirect.indexOf('?');
 if(separator<0)return null;
 return visitCasePath(redirect.slice(0,separator),redirect.slice(separator+1));
}
