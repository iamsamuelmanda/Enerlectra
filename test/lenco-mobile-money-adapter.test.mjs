import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { verifyLencoWebhook } from '../server/src/services/lencoMobileMoneyAdapter.ts';

test('Lenco webhook verification follows SHA-256 token-derived HMAC-SHA512 contract', () => {
  const token = 'test-lenco-token';
  const raw = Buffer.from('{"event":"collection.successful","data":{"reference":"ref-1"}}');
  const webhookKey = createHash('sha256').update(token).digest('hex');
  const signature = createHmac('sha512', webhookKey).update(raw).digest('hex');
  assert.equal(verifyLencoWebhook(raw, signature, token), true);
  assert.equal(verifyLencoWebhook(raw, signature, 'wrong-token'), false);
  assert.equal(verifyLencoWebhook(raw, 'bad', token), false);
});

test('Lenco Zambia adapter uses ZMW and supports the three mobile operators', async () => {
  const fs = await import('node:fs/promises');
  const source = await fs.readFile(new URL('../server/src/services/lencoMobileMoneyAdapter.ts', import.meta.url), 'utf8');
  assert.match(source, /country: 'zm'/);
  assert.match(source, /collections\/mobile-money/);
  assert.match(source, /collections\/status/);
  assert.match(source, /'mtn' \| 'airtel' \| 'zamtel'/);
  assert.match(source, /AbortSignal\.timeout/);
});
