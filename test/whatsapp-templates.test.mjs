import assert from 'node:assert/strict';
import test from 'node:test';

const { validateTemplateInput, createWhatsAppTemplate, listWhatsAppTemplates } = await import('../server/src/services/whatsappTemplates.ts');
const account = { wabaId: '1234567890', accessToken: 'test-token-only', graphApiVersion: 'v24.0' };

test('a new template is checked before Meta sees it: name, type, numbered blanks and an example for each', () => {
  const ok = validateTemplateInput({ name: 'payment_reminder', language: 'en', category: 'UTILITY', body: 'Hello {{1}}, your payment of {{2}} is due.', examples: ['Mwila', 'K350'] });
  assert.deepEqual(ok.value, { name: 'payment_reminder', language: 'en', category: 'UTILITY', body: 'Hello {{1}}, your payment of {{2}} is due.', examples: ['Mwila', 'K350'] });
  assert.match(validateTemplateInput({ name: 'Payment Reminder', language: 'en', category: 'UTILITY', body: 'x', examples: [] }).error, /lowercase/);
  assert.match(validateTemplateInput({ name: 'a', language: 'en', category: 'OTHER', body: 'x', examples: [] }).error, /Utility/);
  assert.match(validateTemplateInput({ name: 'a', language: 'en', category: 'UTILITY', body: 'Hi {{2}} friend', examples: ['x'] }).error, /in order/);
  assert.match(validateTemplateInput({ name: 'a', language: 'en', category: 'UTILITY', body: 'Hi {{1}} friend', examples: [] }).error, /example/);
  assert.match(validateTemplateInput({ name: 'a', language: 'en', category: 'UTILITY', body: '{{1}} is due', examples: ['x'] }).error, /start or end/);
});

test('templates are submitted to the company’s own WhatsApp account and listed with Meta’s status; Meta’s reason is passed on', async () => {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', auth: init.headers?.authorization, body: init.body ? JSON.parse(init.body) : null });
    if ((init.method ?? 'GET') === 'GET') return Response.json({ data: [{ id: '1', name: 'payment_reminder', language: 'en', category: 'UTILITY', status: 'APPROVED', rejected_reason: 'NONE' },
      { id: '2', name: 'promo', language: 'en', category: 'MARKETING', status: 'REJECTED', rejected_reason: 'INVALID_FORMAT' }] });
    if (calls.filter(c => c.method === 'POST').length > 1) return Response.json({ error: { message: 'x', error_user_msg: 'A template with this name already exists.' } }, { status: 400 });
    return Response.json({ id: '99', status: 'PENDING', category: 'UTILITY' });
  };
  const listed = await listWhatsAppTemplates(account, fetcher);
  assert.deepEqual(listed.map(t => [t.name, t.status, t.rejectedReason]), [['payment_reminder', 'APPROVED', null], ['promo', 'REJECTED', 'INVALID_FORMAT']]);
  assert.match(calls[0].url, /^https:\/\/graph\.facebook\.com\/v24\.0\/1234567890\/message_templates\?/);
  assert.equal(calls[0].auth, 'Bearer test-token-only');
  const made = await createWhatsAppTemplate(account, { name: 'payment_reminder', language: 'en', category: 'UTILITY', body: 'Hello {{1}}', examples: ['Mwila'] }, fetcher);
  assert.deepEqual(made, { id: '99', status: 'PENDING', category: 'UTILITY' });
  assert.deepEqual(calls[1].body, { name: 'payment_reminder', language: 'en', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hello {{1}}', example: { body_text: [['Mwila']] } }] });
  await assert.rejects(createWhatsAppTemplate(account, { name: 'payment_reminder', language: 'en', category: 'UTILITY', body: 'Hello {{1}}', examples: ['Mwila'] }, fetcher),
    (error) => error.message === 'WHATSAPP_TEMPLATE_REJECTED' && error.detail === 'A template with this name already exists.');
  await assert.rejects(listWhatsAppTemplates({ ...account, wabaId: 'abc' }, fetcher), /ACCOUNT_INVALID/);
});

test('connecting WhatsApp sets up Enerlectra’s standard messages: only missing ones are created, each notice gets its template', async () => {
  const { provisionStandardTemplates, STANDARD_TEMPLATES } = await import('../server/src/services/whatsappTemplates.ts');
  const posted = [];
  const fetcher = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET') return Response.json({ data: [{ id: '1', name: 'enerlectra_payment_reminder', language: 'en', category: 'UTILITY', status: 'APPROVED' }] });
    const body = JSON.parse(init.body); posted.push(body);
    if (body.name === 'enerlectra_warranty_end_date') return Response.json({ error: { message: 'x' } }, { status: 400 });
    return Response.json({ id: 'new', status: 'PENDING', category: 'UTILITY' });
  };
  const result = await provisionStandardTemplates(account, fetcher);
  assert.deepEqual(posted.map(p => p.name), ['enerlectra_warranty_claim_update', 'enerlectra_warranty_end_date', 'enerlectra_payment_recorded_v2'], 'The existing one is not created again');
  assert.deepEqual(Object.keys(result.mapping).sort(), ['COLLECTION_PAYMENT_REMINDER', 'PAYGO_PAYMENT_RECEIVED', 'WARRANTY_CLAIM_UPDATE']);
  assert.equal(result.statuses.enerlectra_warranty_end_date, 'NOT_CREATED', 'One failure is recorded and the others still go ahead');
  for (const template of STANDARD_TEMPLATES) {
    const blanks = new Set([...template.body.matchAll(/\{\{(\d+)\}\}/g)].map(m => m[1])).size;
    assert.equal(template.examples.length, blanks, template.name + ' has an example for each blank');
    assert.ok(!('error' in validateTemplateInput({ ...template, language: 'en', examples: [...template.examples] })), template.name + ' passes the checks');
  }
});

test('a standard template Meta moved to Marketing is not used, and service notices make no sales offer', async () => {
  const { provisionStandardTemplates, STANDARD_TEMPLATES } = await import('../server/src/services/whatsappTemplates.ts');
  const fetcher = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET') return Response.json({ data: [
      { id: '1', name: 'enerlectra_payment_reminder', language: 'en', category: 'MARKETING', status: 'APPROVED' },
    ] });
    return Response.json({ id: 'new', status: 'PENDING', category: 'UTILITY' });
  };
  const result = await provisionStandardTemplates(account, fetcher);
  assert.equal(result.statuses.enerlectra_payment_reminder, 'CATEGORY_CHANGED');
  assert.equal(result.mapping.COLLECTION_PAYMENT_REMINDER, undefined, 'A marketing-category template is never sent as a service notice');
  assert.equal(result.mapping.WARRANTY_COVERAGE_EXPIRY.name, 'enerlectra_warranty_end_date');
  for (const template of STANDARD_TEMPLATES) {
    assert.equal(template.category, 'UTILITY');
    assert.doesNotMatch(template.body, /extend|offer|discount|upgrade|buy|promo/i, template.name + ' reads as a service notice, not a sales offer');
  }
});
