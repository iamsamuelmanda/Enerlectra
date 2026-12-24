import assert from 'node:assert/strict';
import test from 'node:test';
import { withoutRecordIds } from '../enerlectra-core/src/ai/ellie.ts';

// Replies Ellie gave in the TEST workspace on 14 December 2026.
test('Ellie replies name records instead of quoting their IDs', () => {
  assert.equal(
    withoutRecordIds('One is open and linked to the customer TEST Kabwe Solar Mini-grid (customer ID 26243aac-6eb9-4f59-8a35-d8d84a29213b) at site TEST Site A - Kabwe North.'),
    'One is open and linked to the customer TEST Kabwe Solar Mini-grid at site TEST Site A - Kabwe North.');
  assert.equal(
    withoutRecordIds('There is already an open support case (ID e982bca3-8f6e-42a3-b68a-d07917d9e9a1) linked to this customer and site.'),
    'There is already an open support case linked to this customer and site.');
  assert.equal(withoutRecordIds('Update case ID: e982bca3-8f6e-42a3-b68a-d07917d9e9a1 with the new symptoms.'), 'Update case with the new symptoms.');
  assert.equal(withoutRecordIds('See record e982bca3-8f6e-42a3-b68a-d07917d9e9a1.'), 'See record.');
});

test('text without record IDs is left as written', () => {
  for (const text of ['Mrs Phiri paid K250 by MTN but has no token yet.', 'Invoice INV-2026-0042 is overdue (due 1 December).', 'Your ID document is missing.']) {
    assert.equal(withoutRecordIds(text), text);
  }
});
