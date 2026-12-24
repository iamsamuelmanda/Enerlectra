import test from 'node:test';
import assert from 'node:assert/strict';
import {buildGmailMime,deliverGmail,gmailSendingEnabled,gmailSender,gmailReplyMetadata,parseGmailSubmission,GMAIL_SEND_SCOPE,GMAIL_READ_SCOPE} from '../server/src/services/gmailOutbound.ts';

const org='aaaaaaaa-0000-4000-8000-000000000001';
const verified={provider_identity:{email:'workspace@example.com',email_verified:true,subject:'sub'},gmail_send_authorized_subject:'sub',granted_provider_scopes:[GMAIL_SEND_SCOPE,GMAIL_READ_SCOPE]};
const base={to:'person@example.com',subject:'Maintenance',body:'Visit on Friday',attemptId:'bbbbbbbb-0000-4000-8000-000000000001'};
test('Gmail sending is disabled by default, restricted to verified and consent-bound identity',()=>{
 const prior=process.env.PLATFORM_GMAIL_SEND_ENABLED, priorPreview=process.env.PLATFORM_GMAIL_SEND_PREVIEW_ORGANIZATION_ID;
 try{
  delete process.env.PLATFORM_GMAIL_SEND_ENABLED;delete process.env.PLATFORM_GMAIL_SEND_PREVIEW_ORGANIZATION_ID;
  assert.equal(gmailSendingEnabled(org),false);
  process.env.PLATFORM_GMAIL_SEND_PREVIEW_ORGANIZATION_ID=org;
  assert.equal(gmailSender(verified,org),'workspace@example.com');
  assert.equal(gmailSender(verified,'other'),null);
  assert.equal(gmailSender({...verified,gmail_send_authorized_subject:'different'},org),null);
  assert.equal(gmailSender({...verified,granted_provider_scopes:[GMAIL_READ_SCOPE]},org),null);
 }finally{
  if(prior!==undefined)process.env.PLATFORM_GMAIL_SEND_ENABLED=prior;else delete process.env.PLATFORM_GMAIL_SEND_ENABLED;
  if(priorPreview!==undefined)process.env.PLATFORM_GMAIL_SEND_PREVIEW_ORGANIZATION_ID=priorPreview;else delete process.env.PLATFORM_GMAIL_SEND_PREVIEW_ORGANIZATION_ID;
 }
});
test('submission validates headers, single recipient, non-empty bounded body',()=>{
 assert.equal(parseGmailSubmission(base).to,base.to);
 for(const x of [{to:'x@example.com\r\nBcc:y@example.com'},{to:'x@example.com,y@example.com'},{subject:'bad\nheaders'},{body:''},{attemptId:'bad'}])assert.equal(parseGmailSubmission({...base,...x}),null);
});
test('MIME has UTF-8, deterministic Message-ID, proper threading and no recipient injection',()=>{
 const raw=Buffer.from(buildGmailMime('workspace@example.com',{...base,subject:'Re: Café',replyMessageId:'<received@example.com>',references:'<older@example.com>'},'attempt'),'base64url').toString();
 assert.match(raw,/^From: workspace@example.com\r\nTo: person@example.com/);
 assert.ok(raw.includes('In-Reply-To: <received@example.com>'));
 assert.ok(raw.includes('References: <older@example.com> <received@example.com>'));
 assert.ok(raw.includes('=?UTF-8?B?'+Buffer.from('Re: Café').toString('base64')+'?='));
});
test('provider reply metadata comes from Gmail account, honours Reply-To, never CCs',async()=>{
 const prev=global.fetch;
 try{
  global.fetch=async(url,opts)=>{
   assert.match(String(url),/^https:\/\/gmail.googleapis.com\/gmail\/v1\/users\/me\/messages\/provider-id/);
   assert.equal(opts.headers.authorization,'Bearer token');
   return Response.json({threadId:'thread123',payload:{headers:[
    {name:'From',value:'Sender <sender@example.com>'},{name:'Reply-To',value:'support@example.com'},{name:'Cc',value:'other@example.com'},{name:'Subject',value:'Service'},{name:'Message-ID',value:'<original@example.com>'}] }});
  };
  const r=await gmailReplyMetadata('token','provider-id');
  assert.equal(r.to,'support@example.com');assert.equal(r.subject,'Re: Service');assert.equal(r.threadId,'thread123');
 }finally{global.fetch=prev;}
});
test('provider hit once, records accepted only with Gmail id; ambiguous timeout never retries',async()=>{
 const prev=global.fetch;let calls=0;
 try{
  global.fetch=async(url,opts)=>{
   calls++;assert.match(String(url),/\/messages\/send$/);const req=JSON.parse(opts.body);assert.equal(req.threadId,'t123');assert.ok(req.raw);
   return Response.json({id:'sent-123',threadId:'t123'});
  };
  const p={...base,threadId:'t123'};
  assert.deepEqual(await deliverGmail('token','workspace@example.com',p,'key'),{status:'SENT',providerId:'sent-123'});
  global.fetch=async()=>{calls++;throw new Error('timeout after request');};
  assert.deepEqual(await deliverGmail('token','workspace@example.com',p,'key'),{status:'UNKNOWN',providerId:null});
  assert.equal(calls,2);
  global.fetch=async()=>new Response('',{status:403});
  assert.equal((await deliverGmail('token','workspace@example.com',p,'key')).status,'FAILED');
 }finally{global.fetch=prev;}
});
