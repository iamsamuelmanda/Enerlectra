import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeIdentityEmail, normalizeIdentityPhone, scoreCustomerIdentityCandidates, classifyCustomerIdentityMatches,
} from '../server/src/services/integrationIdentityResolution.ts';

test('identity normalisation is conservative and country-aware', () => {
  assert.equal(normalizeIdentityEmail('  AMINA@Example.COM '), 'amina@example.com');
  assert.equal(normalizeIdentityEmail('not-an-email'), null);
  assert.equal(normalizeIdentityPhone('+260 97 123 4567'), '+260971234567');
  assert.equal(normalizeIdentityPhone('0971234567'), null);
});

test('verified exact email and E.164 phone produce a proposed candidate, never a merge', () => {
  const matches = scoreCustomerIdentityCandidates(
    { email: 'amina@example.com', phoneE164: '+260971234567' },
    [{ id: 'customer-1', email: 'AMINA@example.com', phone: '+260 97 123 4567' }],
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].confidence, 0.995);
  assert.equal(matches[0].method, 'COMPOSITE');
  assert.equal(classifyCustomerIdentityMatches(matches).outcome, 'PROPOSED');
});

test('multiple exact matches remain ambiguous', () => {
  const matches = scoreCustomerIdentityCandidates({ email: 'shared@example.com' }, [
    { id: 'customer-1', email: 'shared@example.com' }, { id: 'customer-2', email: 'shared@example.com' },
  ]);
  assert.equal(classifyCustomerIdentityMatches(matches).outcome, 'AMBIGUOUS');
  assert.equal(classifyCustomerIdentityMatches(matches).match, null);
});

test('national phone numbers are not guessed without country context', () => {
  const matches = scoreCustomerIdentityCandidates(
    { phoneE164: '0971234567' }, [{ id: 'customer-1', phone: '+260971234567' }],
  );
  assert.equal(matches.length, 0);
  assert.equal(classifyCustomerIdentityMatches(matches).outcome, 'UNMATCHED');
});
