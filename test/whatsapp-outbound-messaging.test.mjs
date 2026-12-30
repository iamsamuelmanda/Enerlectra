import test from 'node:test';
import assert from 'node:assert/strict';
import { sendWhatsAppTextMessage } from '../server/src/services/whatsappOutboundMessaging.ts';

test('WhatsApp text sender calls the tenant phone-number messages endpoint with bearer auth', async () => {
  let request;
  const result = await sendWhatsAppTextMessage({
    phoneNumberId:'12345678901',recipient:'260971234567',text:'Your solar inspection is confirmed.',
    accessToken:'test-token',graphApiVersion:'v24.0',
  }, async (url,init) => {
    request={url:String(url),init};
    return new Response(JSON.stringify({messages:[{id:'wamid.test-123'}]}),{status:200});
  });
  assert.equal(result.messageId,'wamid.test-123');
  assert.match(request.url,/\/v24\.0\/12345678901\/messages$/);
  assert.equal(request.init.method,'POST');
  assert.equal(request.init.headers.authorization,'Bearer test-token');
  const body=JSON.parse(request.init.body);
  assert.equal(body.messaging_product,'whatsapp');
  assert.equal(body.to,'260971234567');
  assert.equal(body.type,'text');
  assert.equal(body.text.body,'Your solar inspection is confirmed.');
});

test('WhatsApp sender refuses malformed recipient and never calls Meta', async () => {
  let called=false;
  await assert.rejects(()=>sendWhatsAppTextMessage({
    phoneNumberId:'12345678901',recipient:'+260971234567',text:'Hello',
    accessToken:'test-token',graphApiVersion:'v24.0',
  },async()=>{called=true;return new Response('{}');}),/WHATSAPP_OUTBOUND_PAYLOAD_INVALID/);
  assert.equal(called,false);
});

test('WhatsApp sender marks transport ambiguity rather than encouraging a blind retry', async () => {
  await assert.rejects(()=>sendWhatsAppTextMessage({
    phoneNumberId:'12345678901',recipient:'260971234567',text:'Hello',
    accessToken:'test-token',graphApiVersion:'v24.0',
  },async()=>{throw new Error('timeout');}),/WHATSAPP_META_SEND_OUTCOME_UNKNOWN/);
});

test('WhatsApp free-form service window is open only for a valid inbound message less than 24 hours old', async () => {
  const { isWhatsAppCustomerServiceWindowOpen } = await import('../server/src/services/whatsappOutboundMessaging.ts');
  const now = Date.parse('2026-11-21T12:00:00.000Z');
  assert.equal(isWhatsAppCustomerServiceWindowOpen('2026-11-21T11:59:00.000Z', now), true);
  assert.equal(isWhatsAppCustomerServiceWindowOpen('2026-11-20T11:59:59.000Z', now), false);
  assert.equal(isWhatsAppCustomerServiceWindowOpen(null, now), false);
  assert.equal(isWhatsAppCustomerServiceWindowOpen('not-a-date', now), false);
  assert.equal(isWhatsAppCustomerServiceWindowOpen('2026-11-21T12:01:00.000Z', now), false);
});

test('only a structured Meta client error proves rejection; 5xx and missing receipts remain ambiguous', async () => {
  const input={phoneNumberId:'12345678901',recipient:'260971234567',text:'Hello',
    accessToken:'test-token',graphApiVersion:'v24.0'};
  for(const [status,payload] of [[200,{}],[503,{error:{code:1}}],[400,{}]]) {
    await assert.rejects(()=>sendWhatsAppTextMessage(input, async()=>Response.json(payload,{status})),
      /WHATSAPP_META_SEND_OUTCOME_UNKNOWN/);
  }
  await assert.rejects(()=>sendWhatsAppTextMessage(input,
    async()=>Response.json({error:{code:131047}},{status:400})),/WHATSAPP_META_SEND_REJECTED_131047/);
});

test('Meta native voice message includes uploaded ID and voice flag, never an arbitrary URL',async()=>{
 const {sendWhatsAppMediaMessage}=await import('../server/src/services/whatsappOutboundMessaging.ts');
 let request;
 const result=await sendWhatsAppMediaMessage({phoneNumberId:'1234567890',recipient:'260971234567',accessToken:'fixture',graphApiVersion:'v24.0',kind:'audio',mediaId:'8765432101',caption:null,filename:'voice.ogg',voice:true},
 async(url,init)=>{request=init;return Response.json({messages:[{id:'wamid.voice'}]});});
 assert.equal(result.messageId,'wamid.voice');assert.deepEqual(JSON.parse(request.body).audio,{id:'8765432101',voice:true});
});

test('media retrieval rejects an untrusted download host, mismatched kind and oversized files without forwarding the token',async()=>{
 const {downloadWhatsAppMedia}=await import('../server/src/services/whatsappMedia.ts');
 const credentials={phoneNumberId:'1234567890',accessToken:'test-token',graphApiVersion:'v24.0'};
 for(const info of [
   {url:'https://attacker.invalid/whatsapp_business/attachments/',mime_type:'image/png',file_size:8},
   {url:'https://lookaside.fbsbx.com/whatsapp_business/attachments/',mime_type:'text/html',file_size:8},
   {url:'https://lookaside.fbsbx.com/whatsapp_business/attachments/',mime_type:'image/png',file_size:7*1024*1024},
 ]){
   let requests=0;
   await assert.rejects(()=>downloadWhatsAppMedia(credentials,'1234567890','image',null,async()=>{requests++;return Response.json(info);}),/WHATSAPP_MEDIA_/);
   assert.equal(requests,1);
 }
});
