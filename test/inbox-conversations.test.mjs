import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import {randomUUID} from 'node:crypto';
import {encryptConnectorCredentials} from '../server/src/services/integrationCredentialVault.ts';
import test from 'node:test';

const { createCommunicationHistoryRouter } = await import('../server/src/routes/communicationHistory.ts');

// Made-up people and numbers only.
const ORG = '6c0543a9-8ec4-49e5-890b-3c437ec90bba', OTHER_ORG = '11111111-2222-4333-8444-555555555555';
const MWILA = '4f7c2d0e-1b2a-4c3d-8e9f-0a1b2c3d4e5f';
const C = { sms: 'aaaaaaaa-0000-4000-8000-000000000001', smsNotice: 'aaaaaaaa-0000-4000-8000-000000000002', wa: 'aaaaaaaa-0000-4000-8000-000000000003',
  stranger: 'aaaaaaaa-0000-4000-8000-000000000004', ignored: 'aaaaaaaa-0000-4000-8000-000000000005', foreign: 'aaaaaaaa-0000-4000-8000-000000000006',
  prospect: 'aaaaaaaa-0000-4000-8000-000000000007' };

class Q {
  constructor(db, table) { this.db = db; this.table = table; this.f = []; this.op = 'select'; }
  select() { return this; } insert(v){this.op='insert';this.v=v;return this;} update(v) { this.op = 'update'; this.v = v; return this; }
  eq(c, v) { this.f.push(r => r[c] === v); return this; } in(c, vs) { this.f.push(r => vs.includes(r[c])); return this; }
  is() { return this; } not(c, _op, v) { this.f.push(r => (r[c] ?? null) !== v); return this; } limit() { return this; }
  order(c, o) { this.sort = [c, o?.ascending]; return this; }
  run() {
    if(this.op==='insert'){
      const rows=this.db[this.table];
      if(rows.some(r=>r.organization_id===this.v.organization_id&&r.idempotency_key===this.v.idempotency_key))return {data:[],error:{code:'23505'}};
      const row={id:randomUUID(),...this.v};rows.push(row);return {data:[row],error:null};
    }
    let hits = (this.db[this.table] ?? []).filter(r => this.f.every(f => f(r)));
    if (this.sort) { const [c, asc] = this.sort; hits = [...hits].sort((a, b) => (a[c] < b[c] ? -1 : 1) * (asc ? 1 : -1)); }
    if (this.op === 'update') hits.forEach(r => Object.assign(r, this.v));
    return { data: hits, error: null };
  }
  maybeSingle() { const { data,error } = this.run(); return Promise.resolve({ data: data[0] ?? null, error }); }
  single() { return this.maybeSingle(); }
  then(r, j) { return Promise.resolve(this.run()).then(r, j); }
}
function database(permissions) {
  const auth = {
    actors: { id: 'actor-1', auth_user_id: 'user-1', status: 'ACTIVE' },
    memberships: [{ id: 'm1', organization_id: ORG, role_id: 'r1', status: 'ACTIVE' }],
    organizations: { id: ORG, status: 'ACTIVE' }, membership_roles: [{ role_id: 'r1', roles: { key: 'OWNER' } }],
    role_permissions: permissions.map(key => ({ permissions: { key } })), operating_model_profiles: null,
    organization_capabilities: [], organization_policies: [],
  };
  const contact = (id, channel, external, customer_id, verification_status, org = ORG) => ({ id, organization_id: org, channel, external_contact_id: external, customer_id, verification_status, display_name: null });
  const msg = (id, contact_id, channel, direction, text_body, occurred_at, org = ORG) => ({ id, organization_id: org, contact_id, channel, direction, text_body, delivery_status: direction === 'INBOUND' ? 'RECEIVED' : 'DELIVERED', occurred_at });
  const db = {
    customers: [{ id: MWILA, organization_id: ORG, name: 'Mwila Banda', phone: '0971234567' }],
    integration_connections: [
      { id: 'phone-1', organization_id: ORG, provider_key: 'PHONE_SMS_GATEWAY', status: 'ACTIVE', sync_status: 'CONNECTED', last_event_at: '2026-01-01T00:00:00Z', configuration: { heartbeat: true } },
      { id: 'wa-1', organization_id: ORG, provider_key: 'WHATSAPP_BUSINESS', status: 'ACTIVE', sync_status: 'HEALTHY', last_event_at: null, configuration: {} },
      { id: 'phone-2', organization_id: OTHER_ORG, provider_key: 'PHONE_SMS_GATEWAY', status: 'ACTIVE', sync_status: 'CONNECTED', last_event_at: '2026-01-01T00:00:00Z', configuration: { heartbeat: true } },
    ],
    communication_contacts: [
      contact(C.sms, 'SMS', 'sms-thread:live:phone:+260971234567', MWILA, 'VERIFIED'),
      contact(C.smsNotice, 'SMS', 'sms:+260971234567', MWILA, 'VERIFIED'),
      contact(C.wa, 'WHATSAPP', 'wa:260971234567', MWILA, 'VERIFIED'),
      contact(C.stranger, 'WHATSAPP', 'wa:260955000111', null, 'UNMATCHED'),
      contact(C.ignored, 'WHATSAPP', 'wa:260955000222', null, 'REJECTED'),
      contact(C.foreign, 'SMS', 'sms:+260977777777', null, 'UNMATCHED', OTHER_ORG),
      { ...contact(C.prospect, 'WHATSAPP', 'wa:260955000333', null, 'UNMATCHED'), party_id: 'party-1', topics: ['QUOTE'] },
    ],
    parties: [{ id: 'party-1', organization_id: ORG, display_name: 'Mutale Phiri' }],
    communication_messages: [
      msg('m1', C.smsNotice, 'SMS', 'OUTBOUND', 'Your payment is due on 20 Dec.', '2026-12-15T08:00:00Z'),
      msg('m2', C.wa, 'WHATSAPP', 'INBOUND', 'I paid this morning', '2026-12-15T09:00:00Z'),
      msg('m3', C.sms, 'SMS', 'INBOUND', 'Token please', '2026-12-16T07:00:00Z'),
      msg('m4', C.stranger, 'WHATSAPP', 'INBOUND', 'Do you install in Kitwe?', '2026-12-16T06:00:00Z'),
      msg('m5', C.ignored, 'WHATSAPP', 'INBOUND', 'Personal message', '2026-12-16T08:00:00Z'),
      msg('m6', C.foreign, 'SMS', 'INBOUND', 'Another company', '2026-12-16T09:00:00Z', OTHER_ORG),
      msg('m7', C.prospect, 'WHATSAPP', 'INBOUND', 'How much is a 3 kW system?', '2026-12-16T05:00:00Z'),
    ],
  };
  const rpcCalls = [];
  return {
    rows: db, rpcCalls,
    auth: { auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) }, from: t => auth[t] !== undefined ? new AuthQ(auth[t]) : new Q(db, t),
      rpc: async (fn, args) => { rpcCalls.push({ fn, args }); return fn === 'save_conversation_prospect' ? { data: 'party-2', error: null } : { data: { id: 'cust-9' }, error: null }; } },
  };
}
class AuthQ {
  constructor(data) { this.data = data; }
  select() { return this; } eq() { return this; } in() { return this; } is() { return this; } order() { return this; } limit() { return this; }
  maybeSingle() { return Promise.resolve({ data: Array.isArray(this.data) ? this.data[0] ?? null : this.data, error: null }); }
  single() { return this.maybeSingle(); }
  then(r, j) { return Promise.resolve({ data: this.data, error: null }).then(r, j); }
}
async function serve(permissions, run) {
  const { rows, auth, rpcCalls } = database(permissions);
  const app = express(); app.use(express.json());
  app.use('/api/communications', createCommunicationHistoryRouter(auth));
  const server = app.listen(0); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/communications';
  const headers = { authorization: 'Bearer t', 'x-organization-id': ORG, 'content-type': 'application/json' };
  const call = (method, path, body) => fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined }).then(async r => ({ status: r.status, body: await r.json() }));
  const rawCall=(method,path,body,metadata)=>fetch(base+path,{method,headers:{authorization:'Bearer t','x-organization-id':ORG,...(body?{'content-type':'application/octet-stream','x-whatsapp-media':encodeURIComponent(JSON.stringify(metadata))}:{})},body}).then(async r=>({status:r.status,headers:r.headers,body:r.headers.get('content-type')?.includes('application/json')?await r.json():Buffer.from(await r.arrayBuffer())}));
  try { await run(call, rows, rpcCalls,rawCall); } finally { server.close(); }
}

test('one inbox: one chat per person per channel (a notice and later texts on SMS are one SMS chat); strangers are new contacts; ignored and other companies’ messages never show', async () => {
  await serve(['communication.read', 'communication.send', 'customer.read', 'customer.write'], async (call, rows) => {
    const { status, body } = await call('GET', '/conversations');
    assert.equal(status, 200);
    // One chat per channel: Mwila's SMS chat and her WhatsApp chat, newest first.
    const mwilaChats = body.conversations.filter(c => c.kind === 'CUSTOMER');
    assert.equal(mwilaChats.length, 2);
    const [sms, wa] = mwilaChats;
    assert.deepEqual([sms.name, sms.channels, sms.last.text, sms.needsReply], ['Mwila Banda', ['SMS'], 'Token please', true]);
    assert.deepEqual([wa.name, wa.channels, wa.last.text, wa.replyContacts.WHATSAPP], ['Mwila Banda', ['WHATSAPP'], 'I paid this morning', C.wa]);
    assert.equal(sms.customerId, MWILA);
    assert.notEqual(sms.key, wa.key);
    const prospect = body.conversations.find(c => c.kind === 'PROSPECT');
    assert.deepEqual([prospect.name, prospect.topics, prospect.last.text], ['Mutale Phiri', ['QUOTE'], 'How much is a 3 kW system?'], 'A saved prospect shows by name with their tags');
    assert.equal(body.newContacts.length, 1);
    assert.equal(body.newContacts[0].phone, '+260955000111');
    assert.equal(body.newContacts[0].last.text, 'Do you install in Kitwe?');
    assert.ok(!JSON.stringify(body).includes('Personal message'), 'Ignored contacts stay hidden');
    assert.ok(!JSON.stringify(body).includes('Another company'), 'Only this company’s messages');
    assert.deepEqual(body.syncWarnings, [{ connectionId: 'phone-1', kind: 'SMS_PHONE_SILENT', since: '2026-01-01T00:00:00.000Z' }], 'A silent phone is flagged; a healthy WhatsApp and other companies are not');
    assert.equal(body.smsMode, 'PHONE', 'A phone without its login is not a way to send: SMS goes from staff phones');
    rows.integration_connections[0].credential_ciphertext = 'sealed';
    assert.equal((await call('GET', '/conversations')).body.smsMode, 'CONNECTED', 'A connected business phone sends straight from the chat');
    delete rows.integration_connections[0].credential_ciphertext;
  });
});

test('inside one customer’s job, only that customer’s chats are read, and only by staff who may see customers', async () => {
  await serve(['communication.read', 'customer.read'], async (call, rows) => {
    const { body } = await call('GET', '/conversations?customerId=' + MWILA);
    assert.deepEqual(body.conversations.map(c => [c.customerId, c.channels[0]]), [[MWILA, 'SMS'], [MWILA, 'WHATSAPP']]);
    assert.deepEqual(body.newContacts, []);
    rows.communication_contacts.find(c => c.id === C.wa).verification_status = 'UNMATCHED';
    assert.equal((await call('GET', '/conversations?customerId=' + MWILA)).body.conversations.length, 1, 'A chat nobody confirmed as theirs isn’t shown as theirs');
    assert.deepEqual((await call('GET', '/conversations?customerId=' + OTHER_ORG)).body.conversations, []);
    assert.equal((await call('GET', '/conversations?customerId=nonsense')).status, 403);
  });
  await serve(['communication.read'], async call => assert.equal((await call('GET', '/conversations?customerId=' + MWILA)).status, 403));
});

test('ignoring a new contact hides it; only staff who can edit customers may decide; a linked customer cannot be ignored', async () => {
  await serve(['communication.read'], async (call) => {
    assert.equal((await call('POST', '/contacts/' + C.stranger + '/ignore', {})).status, 403);
  });
  await serve(['communication.read', 'customer.read', 'customer.write'], async (call, rows) => {
    assert.equal((await call('POST', '/contacts/' + C.wa + '/ignore', {})).status, 409, 'A linked customer is not ignorable');
    assert.equal((await call('POST', '/contacts/' + C.stranger + '/ignore', {})).status, 200);
    assert.equal(rows.communication_contacts.find(c => c.id === C.stranger).verification_status, 'REJECTED');
    assert.equal((await call('GET', '/conversations')).body.newContacts.length, 0);
  });
});

test('without customer access, staff still see conversations but no customer ids', async () => {
  await serve(['communication.read'], async (call) => {
    const { body } = await call('GET', '/conversations');
    assert.ok(body.conversations.length >= 1);
    assert.ok(body.conversations.every(c => c.customerId === null));
    assert.ok(!JSON.stringify(body).includes(MWILA));
  });
});

test('who is this: save a new person as a prospect, make a prospect a customer, and tag what the chat is about', async () => {
  await serve(['communication.read'], async (call) => {
    assert.equal((await call('POST', '/contacts/' + C.stranger + '/prospect', { name: 'Mutale' })).status, 403, 'Needs contact access');
    assert.equal((await call('POST', '/contacts/' + C.stranger + '/topics', { topics: ['QUOTE'] })).status, 403, 'Needs send access to tag');
  });
  await serve(['communication.read', 'communication.send', 'relationship.write', 'customer.write'], async (call, rows, rpcCalls) => {
    assert.equal((await call('POST', '/contacts/' + C.stranger + '/prospect', { name: '' })).status, 400);
    const saved = await call('POST', '/contacts/' + C.stranger + '/prospect', { name: 'Chilufya Banda' });
    assert.equal(saved.status, 201);
    assert.equal(rpcCalls[0].fn, 'save_conversation_prospect');
    assert.deepEqual([rpcCalls[0].args.p_contact, rpcCalls[0].args.p_name], [C.stranger, 'Chilufya Banda']);
    assert.equal((await call('POST', '/contacts/' + C.stranger + '/make-customer', {})).body.code, 'PROSPECT_REQUIRED', 'Only a saved prospect can become a customer here');
    const made = await call('POST', '/contacts/' + C.prospect + '/make-customer', {});
    assert.equal(made.status, 201);
    assert.deepEqual([rpcCalls[1].fn, rpcCalls[1].args.p_party_id], ['make_party_customer', 'party-1'], 'Uses the existing make-customer step');
    const moved = rows.communication_contacts.find(c => c.id === C.prospect);
    assert.deepEqual([moved.customer_id, moved.verification_status, moved.verified_by_actor_id], ['cust-9', 'VERIFIED', 'actor-1'],
      'Their chat moves to the new customer even when the chat no longer says who saved the prospect');
    assert.equal((await call('POST', '/contacts/' + C.prospect + '/topics', { topics: ['GOSSIP'] })).status, 400);
    const tagged = await call('POST', '/contacts/' + C.prospect + '/topics', { topics: ['quote', 'PAYMENT', 'QUOTE'] });
    assert.deepEqual(tagged.body.topics, ['QUOTE', 'PAYMENT']);
    assert.deepEqual(rows.communication_contacts.find(c => c.id === C.prospect).topics, ['QUOTE', 'PAYMENT']);
  });
});

test('native Gmail route reserves the send before provider call; repeated/changed attempts and tenant/role isolation',async()=>{
 const previous=global.fetch,previousFlag=process.env.PLATFORM_GMAIL_SEND_ENABLED,previousKey=process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY;
 process.env.PLATFORM_GMAIL_SEND_ENABLED='true';process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY=Buffer.alloc(32,3).toString('base64');
 const connectionId='aaaaaaaa-0000-4000-8000-000000000099';
 const foreignId='aaaaaaaa-0000-4000-8000-000000000098';
 const scopes=['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/gmail.send'];
 const connection={id:connectionId,organization_id:ORG,provider_key:'GOOGLE_WORKSPACE',status:'ACTIVE',access_scopes:{read:true},configuration:{provider_identity:{subject:'sub',email:'fixture@example.test',email_verified:true},gmail_send_authorized_subject:'sub',granted_provider_scopes:scopes},credential_ciphertext:encryptConnectorCredentials({access_token:'fixture-token',scope:scopes.join(' '),expires_at:Date.now()+600000})};
 const request={attemptId:randomUUID(),to:'customer@example.test',subject:'Service',body:'We can visit Friday'};
 let providerCalls=0,mode='sent',currentRows;
 global.fetch=async(url,options)=>{
   if(!String(url).startsWith('https://gmail.googleapis.com/'))return previous(url,options);
   providerCalls++;assert.equal(currentRows.communication_messages.filter(r=>r.delivery_status==='UNKNOWN').length,1);
   if(mode==='unknown')throw new Error('timeout');
   return Response.json({id:'gmail-provider-id-'+providerCalls});
 };
 try{
   await serve(['communication.read','communication.send'],async(call,rows)=>{
     currentRows=rows;rows.integration_connections.push(connection,{...connection,id:foreignId,organization_id:OTHER_ORG});
     const path='/gmail/'+connectionId+'/send';
     const first=await call('POST',path,request);assert.equal(first.status,200);assert.equal(first.body.message.delivery_status,'SENT');
     const replay=await call('POST',path,request);assert.deepEqual(replay.body,first.body);
     assert.equal((await call('POST',path,{...request,body:'changed'})).status,409);
     assert.equal((await call('POST','/gmail/'+foreignId+'/send',request)).status,403);
     mode='unknown';
     const uncertain={...request,attemptId:randomUUID()};
     const missed=await call('POST',path,uncertain);assert.equal(missed.body.message.delivery_status,'UNKNOWN');
     assert.deepEqual((await call('POST',path,uncertain)).body,missed.body);
     assert.equal(providerCalls,2);
     assert.equal(rows.communication_messages.filter(r=>r.provenance?.source==='GMAIL_NATIVE_SEND').length,2);
     const {googleSubjectEvidence}=await import('../server/src/services/googleActionEvidence.ts');
     assert.ok(rows.communication_messages.filter(r=>r.provenance?.source==='GMAIL_NATIVE_SEND').every(r=>r.provenance.gmail_sender_subject_hash===googleSubjectEvidence(connection.configuration)));
   });
   await serve(['communication.read'],async(call,rows)=>{
     rows.integration_connections.push(connection);
     assert.equal((await call('POST','/gmail/'+connectionId+'/send',request)).status,403);
     assert.equal(providerCalls,2);
   });
 }finally{
   global.fetch=previous;
   if(previousFlag===undefined)delete process.env.PLATFORM_GMAIL_SEND_ENABLED;else process.env.PLATFORM_GMAIL_SEND_ENABLED=previousFlag;
   if(previousKey===undefined)delete process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY;else process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY=previousKey;
 }
});

test('a prospect reference can prepare a quote only with relationship reading access',async()=>{
 await serve(['communication.read','relationship.read','sales.write'],async(call)=>{
  const {body}=await call('GET','/conversations');const prospect=body.conversations.find(c=>c.kind==='PROSPECT');
  assert.equal(prospect.prospectPartyId,'party-1');assert.equal(prospect.customerId,null);
 });
 await serve(['communication.read'],async(call)=>{
  const {body}=await call('GET','/conversations');const prospect=body.conversations.find(c=>c.kind==='PROSPECT');
  assert.equal(prospect.prospectPartyId,null);
 });
});

test('WhatsApp media upload + send + retrieval uses one tenant-owned connection, one durable attempt and a private authorized download',async()=>{
 const original=global.fetch,priorKey=process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY;
 process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY=Buffer.alloc(32,11).toString('base64');
 const encrypted=encryptConnectorCredentials({access_token:'fixture-provider-token'});
 const cid=randomUUID(),foreign=randomUUID(),messageId=randomUUID(),foreignMessageId=randomUUID();
 const jpeg=Buffer.from([255,216,255,224,1,2,3,255,217]);
 const photo={contactId:C.wa,idempotencyKey:'synthetic-media',kind:'image',mimeType:'image/jpeg',filename:'example.jpg',caption:'Synthetic fixture',voice:false};
 let uploads=0,sends=0,downloads=0,mode='ok';
 global.fetch=async(url,opts)=>{
   const href=String(url);
   if(href.startsWith('http://127.0.0.1'))return original(url,opts);
   assert.equal(opts.headers.authorization,'Bearer fixture-provider-token');
   if(href.endsWith('/1234567890/media')){
     uploads++;
     assert.equal(opts.body.get('messaging_product'),'whatsapp');assert.equal(opts.body.get('type'),'image/jpeg');
     assert.deepEqual(Buffer.from(await opts.body.get('file').arrayBuffer()),jpeg);
     return Response.json({id:'8765432101'});
   }
   if(href.endsWith('/1234567890/messages')){
     sends++;const body=JSON.parse(opts.body);
     assert.equal(body.to,'260971234567');assert.equal(body.type,'image');assert.equal(body.image.id,'8765432101');
     if(mode==='unknown')throw Error('simulated network interruption');
     return Response.json({messages:[{id:'wamid.fixture-'+sends}]});
   }
   if(href==='https://graph.facebook.com/v24.0/8765432101?phone_number_id=1234567890'){
     return Response.json({url:'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=8765432101&hash=fixture',mime_type:'image/jpeg',file_size:jpeg.length});
   }
   if(href==='https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=8765432101&hash=fixture'){
     downloads++;return new Response(jpeg,{headers:{'content-type':'image/jpeg'}});
   }
   throw Error('Unexpected provider or external request');
 };
 function populate(rows){
   rows.integration_connections.push({id:cid,organization_id:ORG,provider_key:'WHATSAPP_BUSINESS',status:'ACTIVE',credential_ciphertext:encrypted,access_scopes:{read:true},configuration:{phone_number_id:'1234567890',granted_provider_scopes:['whatsapp_business_messaging']}},
    {id:foreign,organization_id:OTHER_ORG,provider_key:'WHATSAPP_BUSINESS',status:'ACTIVE',credential_ciphertext:encrypted,access_scopes:{read:true},configuration:{phone_number_id:'9876543210',granted_provider_scopes:['whatsapp_business_messaging']}});
   rows.communication_contacts.find(r=>r.id===C.wa).connection_id=cid;
   rows.communication_contacts.find(r=>r.id===C.foreign).connection_id=foreign;
   rows.communication_contacts.find(r=>r.id===C.foreign).channel='WHATSAPP';
   rows.communication_messages.push({id:messageId,organization_id:ORG,connection_id:cid,contact_id:C.wa,channel:'WHATSAPP',message_type:'image',direction:'INBOUND',delivery_status:'RECEIVED',occurred_at:new Date().toISOString(),content:{mediaId:'8765432101',mimeType:'image/jpeg'}},
    {id:foreignMessageId,organization_id:OTHER_ORG,connection_id:foreign,contact_id:C.foreign,channel:'WHATSAPP',message_type:'image',direction:'INBOUND',delivery_status:'RECEIVED',occurred_at:new Date().toISOString(),content:{mediaId:'8765432101'}});
 }
 try{
  await serve(['communication.read','communication.send'],async(_call,rows,_rpc,rawCall)=>{
   populate(rows);
   const result=await rawCall('POST','/whatsapp/media/send',jpeg,photo);assert.equal(result.status,201,JSON.stringify(result.body));assert.equal(result.body.message.delivery_status,'SENT');
   const repeated=await rawCall('POST','/whatsapp/media/send',jpeg,photo);assert.equal(repeated.body.alreadySubmitted,true);
   assert.equal((await rawCall('POST','/whatsapp/media/send',jpeg,{...photo,caption:'other'})).status,409);
   assert.equal(uploads,1);assert.equal(sends,1);
   const file=await rawCall('GET','/whatsapp/media/'+messageId);
   assert.equal(file.status,200);assert.deepEqual(file.body,jpeg);assert.equal(file.headers.get('cache-control'),'private, no-store');
   assert.match(file.headers.get('content-disposition'),/^attachment;/);assert.equal(downloads,1);
   assert.equal((await rawCall('GET','/whatsapp/media/'+foreignMessageId)).status,404);
   assert.equal((await rawCall('POST','/whatsapp/media/send',jpeg,{...photo,idempotencyKey:'foreign',contactId:C.foreign})).status,404);
   assert.equal((await rawCall('POST','/whatsapp/media/send',Buffer.from('<html>bad</html>'),{...photo,idempotencyKey:'wrong-type'})).status,400);
   assert.equal(uploads,1);
   mode='unknown';
   const unknown={...photo,idempotencyKey:'unknown-fixture'};
   const failure=await rawCall('POST','/whatsapp/media/send',jpeg,unknown);
   assert.equal(failure.status,502);assert.equal(failure.body.confirmedNotSent,false);
   assert.equal((await rawCall('POST','/whatsapp/media/send',jpeg,unknown)).body.message.delivery_status,'UNKNOWN');
   assert.equal(uploads,2);assert.equal(sends,2);assert.equal(downloads,1);
   const outbound=rows.communication_messages.filter(r=>r.direction==='OUTBOUND'&&r.message_type==='image');
   assert.equal(outbound.length,2);assert.ok(outbound.every(row=>row.content.mediaId==='8765432101'&&!JSON.stringify(row).includes('fixture-provider-token')));
   rows.communication_messages.find(r=>r.id===messageId).occurred_at=new Date(Date.now()-25*3600000).toISOString();
   assert.equal((await rawCall('POST','/whatsapp/media/send',jpeg,{...photo,idempotencyKey:'old-window'})).status,409);
   rows.integration_connections.find(r=>r.id===cid).status='DISABLED';
   assert.equal((await rawCall('GET','/whatsapp/media/'+messageId)).status,409);
  });
  await serve(['communication.read'],async(_call,rows,_rpc,rawCall)=>{
    populate(rows);assert.equal((await rawCall('POST','/whatsapp/media/send',jpeg,photo)).status,403);
  });
  await serve([],async(_call,rows,_rpc,rawCall)=>{
    populate(rows);assert.equal((await rawCall('GET','/whatsapp/media/'+messageId)).status,403);
  });
  assert.equal(uploads,2);assert.equal(sends,2);assert.equal(downloads,1);
 }finally{global.fetch=original;if(priorKey===undefined)delete process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY;else process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY=priorKey;}
});
