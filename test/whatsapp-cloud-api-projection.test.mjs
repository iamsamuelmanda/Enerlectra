import test from 'node:test';
import assert from 'node:assert/strict';
import { persistWhatsAppCloudApiMessageProjection } from '../server/src/services/whatsappCloudApiProjection.ts';

function fakeDb(known=null){
 const calls=[];
 return {calls,from(table){
  return {select(){const q={eq(){return q;},maybeSingle:async()=>({data:known,error:null})};return q;},upsert(row,options){
   calls.push({table,row,options});
   return {select(){return {single:async()=>({data:{id:table==='communication_contacts'?'contact-1':'message-1'},error:null})};}};
  }};
 }};
}
test('signed WhatsApp Cloud API inbound messages enter the shared contact and conversation projections',async()=>{
 const db=fakeDb();
 const result=await persistWhatsAppCloudApiMessageProjection(db,{
  organizationId:'11111111-1111-4111-8111-111111111111',
  connectionId:'22222222-2222-4222-8222-222222222222',
  sourceRecordId:'source-1',occurredAt:'2026-11-21T09:00:00.000Z',
  message:{id:'wamid.inbound-1',from:'260971234567',timestamp:'1795251600',type:'text',text:{body:'Please send a quotation'}},
  contacts:[{wa_id:'260971234567',profile:{name:'Amina'}}],
 });
 assert.deepEqual(result,{contactId:'contact-1',messageId:'message-1'});
 const contact=db.calls.find(x=>x.table==='communication_contacts');
 assert.equal(contact.row.external_contact_id,'wa:260971234567');
 assert.equal(contact.row.display_name,'Amina');
 const message=db.calls.find(x=>x.table==='communication_messages');
 assert.equal(message.row.direction,'INBOUND');
 assert.equal(message.row.channel,'WHATSAPP');
 assert.equal(message.row.text_body,'Please send a quotation');
 assert.equal(message.row.delivery_status,'RECEIVED');
 assert.equal(message.row.provenance.source_record_id,'source-1');
});
test('a new inbound message keeps what staff recorded on the chat',async()=>{
 const db=fakeDb({display_name:'Amina B',metadata:{prospect_saved_by:'actor-1',phoneE164:'+260971234567'}});
 await persistWhatsAppCloudApiMessageProjection(db,{
  organizationId:'11111111-1111-4111-8111-111111111111',
  connectionId:'22222222-2222-4222-8222-222222222222',
  sourceRecordId:'source-2',occurredAt:'2026-11-21T10:00:00.000Z',
  message:{id:'wamid.inbound-2',from:'260971234567',type:'text',text:{body:'Still waiting'}},contacts:[],
 });
 const contact=db.calls.find(x=>x.table==='communication_contacts');
 assert.equal(contact.row.metadata.prospect_saved_by,'actor-1');
 assert.equal(contact.row.metadata.identitySource,'SIGNED_META_INBOUND_MESSAGE');
 assert.equal(contact.row.display_name,'Amina B','A message without a profile name keeps the saved name');
});

test('WhatsApp Cloud API projection rejects malformed sender identities',async()=>{
 const db=fakeDb();
 await assert.rejects(()=>persistWhatsAppCloudApiMessageProjection(db,{
  organizationId:'11111111-1111-4111-8111-111111111111',
  connectionId:'22222222-2222-4222-8222-222222222222',
  sourceRecordId:'source-1',occurredAt:'2026-11-21T09:00:00.000Z',
  message:{id:'wamid.invalid',from:'not-a-phone',type:'text',text:{body:'hello'}},contacts:[],
 }),/WHATSAPP_CLOUD_MESSAGE_INVALID/);
 assert.equal(db.calls.length,0);
});
