import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateCaseResolutionEvidence } from '../server/src/services/verificationOutcomeEvidence.ts';

const observationId = '11111111-1111-4111-8111-111111111111';
const eventId = '22222222-2222-4222-8222-222222222222';
const final = { status: 'VERIFIED', verificationType: 'OPERATOR_CONFIRMATION', observationId };
const dbFixture = (observationType, eventType, sourceOrg='qa') => ({
  from(table) {
    const row = table === 'observations'
      ? { id: observationId, organization_id: sourceOrg, observation_type: observationType }
      : { id: eventId, organization_id: sourceOrg, event_type: eventType };
    let visible = true;
    const q = {
      select: () => q,
      eq(key, value) { visible = visible && row[key] === value; return q; },
      maybeSingle: async () => ({ data: visible ? row : null, error: null }),
    };
    return q;
  },
});

test('confirmed payment does not close a case with service still unverified', async () => {
  const noQuery = { from() { throw Error('no evidence lookup needed'); } };
  assert.equal(await validateCaseResolutionEvidence(noQuery, 'qa', { ...final, verificationType: 'PAYMENT_CONFIRMATION' }), 'PAYMENT_IS_NOT_CASE_OUTCOME');
  assert.equal(await validateCaseResolutionEvidence(dbFixture('PAYMENT_CONFIRMATION'), 'qa', final), 'PAYMENT_IS_NOT_CASE_OUTCOME');
  assert.equal(await validateCaseResolutionEvidence(dbFixture('OUTCOME_CONFIRMATION','PAYMENT_SETTLED'), 'qa', { ...final, eventId }), 'PAYMENT_IS_NOT_CASE_OUTCOME');
});

test('incomplete verification, including a reported payment, can still be recorded without closing the case', async () => {
  const noQuery = { from() { throw Error('partial note must not require outcome lookup'); } };
  assert.equal(await validateCaseResolutionEvidence(noQuery, 'qa', { status: 'PARTIAL', verificationType: 'PAYMENT_CONFIRMATION' }), null);
});

test('valid non-payment evidence can reach canonical outcome verification; missing and wrong-tenant evidence cannot', async () => {
  assert.equal(await validateCaseResolutionEvidence(dbFixture('OUTCOME_CONFIRMATION','SERVICE_RESTORED'), 'qa', { ...final, eventId }), null);
  assert.equal(await validateCaseResolutionEvidence(dbFixture('OUTCOME_CONFIRMATION',null,'other'), 'qa', final), 'VERIFICATION_EVIDENCE_NOT_FOUND');
  assert.equal(await validateCaseResolutionEvidence(dbFixture('OUTCOME_CONFIRMATION'), 'qa', { ...final, eventId:'bad' }), 'VERIFICATION_OUTCOME_EVIDENCE_REQUIRED');
  await assert.rejects(() => validateCaseResolutionEvidence({ from() { throw Error('unavailable'); } }, 'qa', final));
});

test('generic verification endpoint checks authority and evidence before the case-resolution RPC', () => {
  const route = readFileSync(new URL('../server/src/routes/verifications.ts', import.meta.url), 'utf8');
  const gate = route.indexOf('await validateCaseResolutionEvidence');
  assert.ok(route.indexOf("tenant.permissions.includes('verification.write')") < gate);
  assert.ok(gate < route.indexOf("db.rpc('record_operational_verification'"));
  assert.match(route, /if \(evidenceBlock\) {\s*return res\.status\(422\)/);
});
