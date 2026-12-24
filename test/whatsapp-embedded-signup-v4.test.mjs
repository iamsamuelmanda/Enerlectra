import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('WhatsApp launch selects Business App Coexistence while retaining the v4 configuration contract', async () => {
  const source = await readFile(new URL('../client/src/components/ConnectionsCenter.tsx', import.meta.url), 'utf8');
  assert.match(source, /config_id:\s*config\.configurationId/);
  assert.match(source, /response_type:\s*'code'/);
  assert.match(source, /override_default_response_type:\s*true/);
  assert.match(source, /extras:\s*\{\s*setup:\s*\{\s*\},\s*featureType:\s*'whatsapp_business_app_onboarding'/);
  // sessionInfoVersion must not be sent as a parameter (retired v2/v3 override); it may appear in comments
  assert.doesNotMatch(source, /sessionInfoVersion:\s*/);
});

test('WhatsApp signup completion consumes Coexistence and standard WABA identifiers', async () => {
  const source = await readFile(new URL('../client/src/components/ConnectionsCenter.tsx', import.meta.url), 'utf8');
  assert.match(source, /data\.waba_id/);
  assert.match(source, /FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING/);
  assert.match(source, /data\.phone_number_id/);
  assert.match(source, /messageOrigin\.hostname\.endsWith\('\.facebook\.com'\)/);
  assert.match(source, /completeWhatsAppEmbeddedSignup\(\{ state: config\.state, code: session\.code, wabaId: session\.wabaId, phoneNumberId: session\.phoneNumberId \}\)/);
});
