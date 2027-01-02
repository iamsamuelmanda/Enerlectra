import { previewOrganizationAllowed } from './googlePreviewOrganizations.js';
import { GOOGLE_SIGN_IN_AGAIN_CODES } from './googleSignIn.js';
import { createHash } from 'node:crypto';
import { googleWorkspaceAdapter } from './googleWorkspaceAdapter.js';

export const GMAIL_SEND_SCOPE='https://www.googleapis.com/auth/gmail.send';
export const GMAIL_READ_SCOPE='https://www.googleapis.com/auth/gmail.readonly';
export function gmailSendingEnabled(org?:string) {
  return process.env.PLATFORM_GMAIL_SEND_ENABLED === 'true' ||
    previewOrganizationAllowed(org, process.env.PLATFORM_GMAIL_SEND_PREVIEW_ORGANIZATION_ID,
      process.env.PLATFORM_GMAIL_SEND_PREVIEW_ORGANIZATION_IDS);
}
export function gmailSender(configuration:any,org:string) {
  const identity=configuration?.provider_identity;
  const scopes=configuration?.granted_provider_scopes;
  return gmailSendingEnabled(org) && identity?.email_verified===true && typeof identity.subject==='string' &&
    identity.subject===configuration?.gmail_send_authorized_subject &&
    Array.isArray(scopes) && scopes.includes(GMAIL_READ_SCOPE) && scopes.includes(GMAIL_SEND_SCOPE) ? mailbox(identity.email) : null;
}
// Deliberately accept a single plain mailbox only. No header injection, groups or implicit reply-all.
export function mailbox(value:unknown):string|null {
  if(typeof value!=='string'||/[\r\n\x00-\x1f\x7f]/.test(value)) return null;
  const address=(value.match(/^[^<>]*<([^<>]+)>$/)?.[1]??value).trim();
  return address.length<=254 && /^[a-zA-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,63}$/.test(address) ? address.toLowerCase():null;
}
export type GmailPayload={to:string;subject:string;body:string;replyMessageId?:string;threadId?:string;references?:string};
export function gmailFingerprint(value:unknown){return createHash('sha256').update(JSON.stringify(value)).digest('hex');}
export function parseGmailSubmission(input:any) {
  if(!input || typeof input!=='object' || !mailbox(input.to) || typeof input.subject!=='string'|| input.subject.length>200 || /[\x00-\x1f\x7f]/.test(input.subject) ||
    typeof input.body!=='string'||!input.body.trim()||input.body.length>20000||input.body.includes('\0') ||
    typeof input.attemptId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.attemptId) ||
    (input.replyToId!==undefined && (typeof input.replyToId!=='string'||!/^[0-9a-f-]{36}$/i.test(input.replyToId)))) return null;
  return {to:mailbox(input.to)!, subject:input.subject, body:input.body.trim(), attemptId:input.attemptId, replyToId:input.replyToId as string|undefined};
}
const API='https://gmail.googleapis.com/gmail/v1/users/me';
export async function gmailAccessToken(ref:string){
  const c=JSON.parse(ref);
  if(!String(c.scope??'').split(/\s+/).includes(GMAIL_SEND_SCOPE)) throw new Error('GMAIL_SEND_SCOPE_REQUIRED');
  if(c.expires_at && c.expires_at<=Date.now()+30000){
    const next=await googleWorkspaceAdapter.refreshCredentials(ref);
    if(next.status!=='CONNECTED')throw new Error(GOOGLE_SIGN_IN_AGAIN_CODES.has(next.reasonCode)?'GMAIL_SEND_AUTH_EXPIRED':'GMAIL_UNAVAILABLE');
    return String(JSON.parse(next.credentialRef).access_token);
  }
  if(typeof c.access_token!=='string'||!c.access_token)throw new Error('GMAIL_SEND_AUTH_EXPIRED');
  return c.access_token as string;
}
export async function gmailReplyMetadata(token:string, providerId:string){
  const query=new URLSearchParams({format:'metadata'});
  for(const name of ['From','Reply-To','Subject','Message-ID','References'])query.append('metadataHeaders',name);
  const res=await fetch(API+'/messages/'+encodeURIComponent(providerId)+'?'+query,{headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(15000)});
  if(!res.ok)throw new Error('GMAIL_REPLY_NOT_VERIFIED');
  const data=await res.json() as any;
  const field=(name:string)=>String(data.payload?.headers?.find((h:any)=>String(h.name).toLowerCase()===name.toLowerCase())?.value??'');
  const messageId=field('Message-ID');
  const references=(field('References').match(/<[^<>\s\x00-\x1f]+>/g)??[]).slice(-15).join(' ');
  const to=mailbox(field('Reply-To')||field('From'));
  const subject=field('Subject');
  if(!to||!/^[^\x00-\x1f\x7f]{0,200}$/.test(subject)||!/^<[^<>\s\x00-\x1f]+>$/.test(messageId)||typeof data.threadId!=='string'||!data.threadId)throw new Error('GMAIL_REPLY_NOT_VERIFIED');
  return {to,subject:/^re:/i.test(subject)?subject:'Re: '+subject,threadId:data.threadId as string,replyMessageId:messageId,references};
}
export function buildGmailMime(sender:string,payload:GmailPayload,key:string){
  const subject='=?UTF-8?B?'+Buffer.from(payload.subject).toString('base64')+'?=';
  const body=Buffer.from(payload.body).toString('base64').match(/.{1,76}/g)?.join('\r\n')??'';
  return Buffer.from(['From: '+sender,'To: '+payload.to,'Subject: '+subject,'Date: '+new Date().toUTCString(),
    'Message-ID: <enerlectra-'+gmailFingerprint(key)+'@'+sender.split('@')[1]+'>',
    'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64',
    ...(payload.replyMessageId?['In-Reply-To: '+payload.replyMessageId,'References: '+[payload.references,payload.replyMessageId].filter(Boolean).join(' ')]:[]),'',body].join('\r\n')).toString('base64url');
}
export async function deliverGmail(token:string,sender:string,payload:GmailPayload,key:string){
  try {
    const response=await fetch(API+'/messages/send',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({raw:buildGmailMime(sender,payload,key),...(payload.threadId?{threadId:payload.threadId}:{})}),signal:AbortSignal.timeout(20000)});
    if(!response.ok) return {status:[400,401,403,404,429].includes(response.status)?'FAILED':'UNKNOWN',providerId:null} as const;
    const result=await response.json() as any;
    return typeof result.id==='string'&&result.id?{status:'SENT',providerId:result.id} as const:{status:'UNKNOWN',providerId:null} as const;
  }catch{return {status:'UNKNOWN',providerId:null} as const;}
}
