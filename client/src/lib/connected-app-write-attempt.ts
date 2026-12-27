import {getActiveOrganizationId,type ApiWriteScope} from './api';
import {supabase} from './supabase';

// Only a digest and opaque retry ID survive navigation, not the tool inputs.
const memory=new Map<string,string>();
const prefix='enerlectra.connected-app-attempt.v1.';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const normalize=(value:unknown):unknown=>Array.isArray(value)?value.map(normalize):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,normalize(item)])):value;
export type ConnectedWriteAttempt={id:string;storageKey:string;scope:ApiWriteScope};
export async function resumeConnectedAppWrite(appId:string,toolName:string,input:Record<string,unknown>):Promise<ConnectedWriteAttempt> {
 const organizationId=getActiveOrganizationId();const {data}=await supabase.auth.getSession();const userId=data.session?.user.id;
 if(!organizationId||!userId||organizationId!==getActiveOrganizationId())throw new Error('Choose your business and sign in before confirming this change.');
 const bytes=new TextEncoder().encode(JSON.stringify([organizationId,userId,appId,toolName,normalize(input)]));
 const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
 const storageKey=prefix+Array.from(digest,v=>v.toString(16).padStart(2,'0')).join('');
 let saved=memory.get(storageKey);
 try{saved??=sessionStorage.getItem(storageKey)??undefined;}catch{/* Tab memory still works. */}
 const id=saved&&uuid.test(saved)?saved:crypto.randomUUID();memory.set(storageKey,id);
 try{sessionStorage.setItem(storageKey,id);}catch{/* Keep the attempt ID in memory. */}
 return {id,storageKey,scope:{organizationId,userId}};
}
// Only an explicitly requested new attempt after a terminal result clears the ID.
export function prepareAnotherConnectedAppWrite(attempt:ConnectedWriteAttempt){
 if(memory.get(attempt.storageKey)===attempt.id)memory.delete(attempt.storageKey);
 try{if(sessionStorage.getItem(attempt.storageKey)===attempt.id)sessionStorage.removeItem(attempt.storageKey);}catch{/* No stored attempt. */}
}
