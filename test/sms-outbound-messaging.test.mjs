import test from 'node:test';
import assert from 'node:assert/strict';
import {
  maskPhoneNumber, normalizeMobileNumber, parseAfricasTalkingCredentials, sendAfricasTalkingSms,
  smsDeliveryStatus, zambiaMobileOperator,
} from '../server/src/services/smsOutboundMessaging.ts';

const sandbox = { username: 'sandbox', apiKey: 'atsk_test_key_0000000000', senderId: null, environment: 'sandbox' };

test('Zambian numbers normalise to E.164 and name the network by prefix', () => {
  assert.equal(normalizeMobileNumber('0971 234 567'), '+260971234567');
  assert.equal(normalizeMobileNumber('+260 96 123 4567'), '+260961234567');
  assert.equal(normalizeMobileNumber('00260761234567'), '+260761234567');
  assert.equal(normalizeMobileNumber('951234567'), '+260951234567');
  assert.equal(normalizeMobileNumber('260771234567'), '+260771234567');
  assert.equal(normalizeMobileNumber('+27821234567'), '+27821234567');
  assert.equal(normalizeMobileNumber('0211 234567'), null, 'landlines cannot receive SMS');
  assert.equal(normalizeMobileNumber('call me'), null);
  assert.equal(normalizeMobileNumber(null), null);
  assert.equal(zambiaMobileOperator('+260961234567'), 'MTN');
  assert.equal(zambiaMobileOperator('+260771234567'), 'AIRTEL');
  assert.equal(zambiaMobileOperator('+260951234567'), 'ZAMTEL');
  assert.equal(maskPhoneNumber('+260971234567'), '+26097••• 4567');
});

test("Africa's Talking credentials keep sandbox and live apart", () => {
  assert.deepEqual(parseAfricasTalkingCredentials({ username: 'sandbox', api_key: 'atsk_test_key_0000000000', environment: 'sandbox' }), sandbox);
  assert.throws(() => parseAfricasTalkingCredentials({ username: 'enerlectra', api_key: 'atsk_test_key_0000000000', environment: 'sandbox' }), /SMS_SANDBOX_USERNAME_REQUIRED/);
  assert.throws(() => parseAfricasTalkingCredentials({ username: 'sandbox', api_key: 'atsk_test_key_0000000000', environment: 'live' }), /SMS_LIVE_USERNAME_REQUIRED/);
  assert.throws(() => parseAfricasTalkingCredentials({ username: 'enerlectra', api_key: 'short', environment: 'live' }), /SMS_CREDENTIALS_INVALID/);
  assert.throws(() => parseAfricasTalkingCredentials({ username: 'enerlectra', api_key: 'atsk_test_key_0000000000', environment: 'live', sender_id: 'TOO-LONG-SENDER' }), /SMS_CREDENTIALS_INVALID/);
});

test('SMS sender posts a form to the sandbox endpoint and returns the message id', async () => {
  let request;
  const result = await sendAfricasTalkingSms({ recipientE164: '+260971234567', text: 'Test notice', credentials: sandbox }, async (url, init) => {
    request = { url: String(url), init };
    return Response.json({ SMSMessageData: { Message: 'Sent to 1/1', Recipients: [{ number: '+260971234567', statusCode: 101, status: 'Success', cost: 'ZMW 0.2400', messageId: 'ATXid_test_1' }] } }, { status: 201 });
  });
  assert.equal(result.messageId, 'ATXid_test_1');
  assert.equal(request.url, 'https://api.sandbox.africastalking.com/version1/messaging');
  assert.equal(request.init.headers.apiKey, sandbox.apiKey);
  const form = new URLSearchParams(request.init.body);
  assert.equal(form.get('username'), 'sandbox');
  assert.equal(form.get('to'), '+260971234567');
  assert.equal(form.get('message'), 'Test notice');
  assert.equal(form.get('from'), null, 'the sandbox never sends a sender id');
});

test('SMS sender separates refusals from unknown outcomes', async () => {
  const input = { recipientE164: '+260971234567', text: 'Test notice', credentials: sandbox };
  await assert.rejects(() => sendAfricasTalkingSms(input, async () => Response.json({ SMSMessageData: { Recipients: [{ statusCode: 405, status: 'InsufficientBalance', messageId: 'None' }] } }, { status: 201 })), /SMS_PROVIDER_REJECTED_405/);
  await assert.rejects(() => sendAfricasTalkingSms(input, async () => new Response('denied', { status: 401 })), /SMS_PROVIDER_AUTH_REJECTED/);
  await assert.rejects(() => sendAfricasTalkingSms(input, async () => { throw new Error('socket hang up'); }), /SMS_SEND_OUTCOME_UNKNOWN/);
  await assert.rejects(() => sendAfricasTalkingSms(input, async () => new Response('oops', { status: 502 })), /SMS_SEND_OUTCOME_UNKNOWN/);
  await assert.rejects(() => sendAfricasTalkingSms({ ...input, recipientE164: '0971234567' }, async () => { throw new Error('must not be called'); }), /SMS_OUTBOUND_PAYLOAD_INVALID/);
});

test('delivery report statuses map onto message delivery states', () => {
  assert.equal(smsDeliveryStatus('Success'), 'DELIVERED');
  assert.equal(smsDeliveryStatus('Buffered'), 'SENT');
  assert.equal(smsDeliveryStatus('AbsentSubscriber'), 'FAILED');
  assert.equal(smsDeliveryStatus('Something new'), null);
});

test('manual provider smoke uses only the sandbox, blocks redirects, and never retries', async () => {
  const { smoke } = await import('../scripts/africas-talking-sandbox-smoke.mjs');
  let calls = 0;
  const env = { AFRICAS_TALKING_SANDBOX_RECIPIENT: '+260971234567', AFRICAS_TALKING_SANDBOX_API_KEY: 'fake-sandbox-key-fixture' };
  const response = await smoke(env, async (url, init) => {
    calls++;
    assert.equal(url, 'https://api.sandbox.africastalking.com/version1/messaging');
    assert.equal(init.redirect, 'error');
    assert.equal(new URLSearchParams(init.body).get('username'), 'sandbox');
    return Response.json({ SMSMessageData: { Recipients: [{ statusCode: 101, status: 'Success', messageId: 'fixture' }] } });
  });
  assert.match(response.reference, /^AT-[0-9a-f]{8}$/);
  assert.equal(calls, 1);
  await assert.rejects(smoke({ ...env, AFRICAS_TALKING_SANDBOX_RECIPIENT: '+254712345678' }, async () => { calls++; }));
  assert.equal(calls, 1);
  await assert.rejects(smoke(env, async () => { calls++; throw new Error('lost response'); }), /OUTCOME_UNKNOWN/);
  assert.equal(calls, 2);
});
