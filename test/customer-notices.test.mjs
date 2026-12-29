import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeCollectionReminder, composeWarrantyClaimUpdate, composeWarrantyCoverageExpiry,
  isWithinCustomerMessagingHours, whatsappTemplateFor,
} from '../server/src/services/customerNotices.ts';
import { sendWhatsAppTemplateMessage } from '../server/src/services/whatsappOutboundMessaging.ts';

const now = new Date('2026-12-15T08:00:00Z');

test('payment reminders state the outstanding amount and never chase settled obligations', () => {
  const notice = composeCollectionReminder({
    customerName: 'Mwila Banda', organizationName: 'Sunrise Solar', description: 'December instalment',
    amountDue: 1500, amountAllocated: 250, currency: 'ZMW', dueAt: '2026-12-20T00:00:00Z', status: 'PARTIALLY_PAID',
  }, now);
  assert.equal(notice.text, 'Hello Mwila Banda, this is Sunrise Solar. Your payment of ZMW 1,250.00 for December instalment is due on 20 Dec 2026. If you have already paid, thank you and please ignore this message.');
  assert.deepEqual(notice.templateParameters, ['Mwila Banda', 'Sunrise Solar', 'ZMW 1,250.00', 'December instalment', '20 Dec 2026']);
  const overdue = composeCollectionReminder({
    customerName: 'Mwila Banda', organizationName: 'Sunrise Solar', description: 'November instalment',
    amountDue: 500, amountAllocated: 0, currency: 'ZMW', dueAt: '2026-11-30T00:00:00Z', status: 'OPEN',
  }, now);
  assert.match(overdue.text, /was due on 30 Nov 2026/);
  for (const status of ['PAID', 'DISPUTED', 'WRITTEN_OFF', 'CANCELLED']) {
    assert.throws(() => composeCollectionReminder({ customerName: 'A', organizationName: 'B', description: 'C', amountDue: 10, amountAllocated: 0, currency: 'ZMW', dueAt: null, status }, now), /CUSTOMER_NOTICE_OBLIGATION_NOT_DUE/);
  }
  assert.throws(() => composeCollectionReminder({ customerName: 'A', organizationName: 'B', description: 'C', amountDue: 10, amountAllocated: 10, currency: 'ZMW', dueAt: null, status: 'OPEN' }, now), /CUSTOMER_NOTICE_OBLIGATION_NOT_DUE/);
});

test('warranty notices describe the claim status and the coverage end date', () => {
  const claim = composeWarrantyClaimUpdate({ customerName: 'Chanda', organizationName: 'Sunrise Solar', title: 'Inverter fault', status: 'APPROVED' });
  assert.match(claim.text, /Your warranty claim "Inverter fault" has been approved\./);
  assert.throws(() => composeWarrantyClaimUpdate({ customerName: 'Chanda', organizationName: 'X', title: 'Y', status: 'DRAFT' }), /CUSTOMER_NOTICE_CLAIM_STATUS_UNKNOWN/);
  const coverage = composeWarrantyCoverageExpiry({ customerName: 'Chanda', organizationName: 'Sunrise Solar', coverageType: 'Manufacturer', equipment: 'Growatt SPF 5000', endsOn: '2027-01-10', status: 'ACTIVE' }, now);
  assert.match(coverage.text, /The Manufacturer warranty on your Growatt SPF 5000 ends on 10 Jan 2027\./);
  assert.throws(() => composeWarrantyCoverageExpiry({ customerName: 'C', organizationName: 'X', coverageType: 'Y', equipment: 'Z', endsOn: '2027-01-10', status: 'VOID' }, now), /CUSTOMER_NOTICE_COVERAGE_VOID/);
});

test('customer messages are limited to 07:00 to 20:00 in Lusaka', () => {
  assert.equal(isWithinCustomerMessagingHours(new Date('2026-12-15T05:00:00Z')), true, '07:00 Lusaka');
  assert.equal(isWithinCustomerMessagingHours(new Date('2026-12-15T04:59:00Z')), false, '06:59 Lusaka');
  assert.equal(isWithinCustomerMessagingHours(new Date('2026-12-15T18:00:00Z')), false, '20:00 Lusaka');
});

test('only well-formed template mappings are used', () => {
  assert.equal(whatsappTemplateFor('WARRANTY_CLAIM_UPDATE', {}), null);
  assert.deepEqual(whatsappTemplateFor('WARRANTY_CLAIM_UPDATE', { message_templates: { WARRANTY_CLAIM_UPDATE: { name: 'claim_update', language: 'en_GB' } } }), { name: 'claim_update', language: 'en_GB' });
  assert.equal(whatsappTemplateFor('WARRANTY_CLAIM_UPDATE', { message_templates: { WARRANTY_CLAIM_UPDATE: { name: 'Bad Name' } } }), null);
});

test('WhatsApp template sender posts body parameters and refuses unsafe parameters', async () => {
  let body;
  const result = await sendWhatsAppTemplateMessage({
    phoneNumberId: '12345678901', recipient: '260971234567', templateName: 'enerlectra_payment_reminder', languageCode: 'en',
    bodyParameters: ['Mwila', 'Sunrise Solar'], accessToken: 'test-token', graphApiVersion: 'v24.0',
  }, async (_url, init) => { body = JSON.parse(init.body); return Response.json({ messages: [{ id: 'wamid.template-1' }] }); });
  assert.equal(result.messageId, 'wamid.template-1');
  assert.equal(body.type, 'template');
  assert.equal(body.template.name, 'enerlectra_payment_reminder');
  assert.deepEqual(body.template.components[0].parameters, [{ type: 'text', text: 'Mwila' }, { type: 'text', text: 'Sunrise Solar' }]);
  await assert.rejects(() => sendWhatsAppTemplateMessage({
    phoneNumberId: '12345678901', recipient: '260971234567', templateName: 'enerlectra_payment_reminder', languageCode: 'en',
    bodyParameters: ['line one\nline two'], accessToken: 'test-token', graphApiVersion: 'v24.0',
  }, async () => { throw new Error('must not be called'); }), /WHATSAPP_OUTBOUND_PAYLOAD_INVALID/);
});

test('lifecycle updates distinguish installation, commissioning acceptance and completed visit without claiming repair or service restoration',async()=>{
 const {composeLifecycleUpdate}=await import('../server/src/services/customerNotices.ts');
 const base={customerName:'Mwila',organizationName:'Sunrise Solar'};
 assert.match(composeLifecycleUpdate({...base,purpose:'INSTALLATION_STATUS_UPDATE',status:'INSTALLED'}).text,/Testing and handover are separate/);
 assert.match(composeLifecycleUpdate({...base,purpose:'INSTALLATION_STATUS_UPDATE',status:'OPEN',equipmentRecorded:true}).text,/handover is not yet recorded/);
 assert.match(composeLifecycleUpdate({...base,purpose:'COMMISSIONING_STATUS_UPDATE',status:'PASSED'}).text,/Acceptance is still pending/);
 assert.match(composeLifecycleUpdate({...base,purpose:'COMMISSIONING_STATUS_UPDATE',status:'FAILED'}).text,/Further checks are needed/);
 assert.match(composeLifecycleUpdate({...base,purpose:'SERVICE_VISIT_STATUS_UPDATE',status:'COMPLETED'}).text,/problem remains/);
 assert.throws(()=>composeLifecycleUpdate({...base,purpose:'SERVICE_VISIT_STATUS_UPDATE',status:'UNKNOWN'}),/STATUS_UNKNOWN/);
 assert.equal(whatsappTemplateFor('PAYGO_PAYMENT_RECEIVED',{message_templates:{PAYGO_PAYMENT_RECEIVED:{name:'enerlectra_payment_received',language:'en'}}}),null);
});

test('customers are greeted by the name on their record, never by a title or half a business name', () => {
  const greeting = customerName => composeWarrantyClaimUpdate({ customerName, organizationName: 'Sunrise Solar', title: 'Battery', status: 'OPEN' }).text.split(',')[0];
  assert.equal(greeting('Mrs Banda'), 'Hello Mrs Banda');
  assert.equal(greeting('Kabwe  Clinic '), 'Hello Kabwe Clinic');
  assert.equal(greeting(''), 'Hello there');
});
