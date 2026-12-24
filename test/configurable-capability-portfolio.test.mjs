import test from 'node:test';
import assert from 'node:assert/strict';
import { getOrganizationCapabilityActivation, ORGANIZATION_CAPABILITY_KEYS } from '../server/src/services/organizationCapabilityRegistry.ts';

const excluded = [
  'PCU', 'BLOCKCHAIN', 'P2P', 'PCO', 'TELEGRAM', 'CLUSTER_SETTLEMENT', 'STAKING',
];

test('the native capability portfolio is a stable set of seventeen independent capabilities (Stock 238, PAYGo 239, Quotes & invoices 240)', () => {
  assert.equal(ORGANIZATION_CAPABILITY_KEYS.length, 17);
  assert.deepEqual(new Set(ORGANIZATION_CAPABILITY_KEYS).size, 17);
});

test('each capability can be selected without selecting another capability', () => {
  for (const key of ORGANIZATION_CAPABILITY_KEYS) {
    const rows = getOrganizationCapabilityActivation([key]);
    const selected = rows.filter(row => row.key === key);
    const unselected = rows.filter(row => row.key !== key);
    assert.equal(selected.length, 1);
    assert.ok(unselected.length === ORGANIZATION_CAPABILITY_KEYS.length - 1);
    assert.match(selected[0].explanation, /^(?!Not enabled)/);
    assert.ok(unselected.every(row => /Not enabled for this organisation/.test(row.explanation)));
  }
});

test('selection does not change product implementation readiness', () => {
  const none = getOrganizationCapabilityActivation([]);
  for (const key of ORGANIZATION_CAPABILITY_KEYS) {
    const onlyOne = getOrganizationCapabilityActivation([key]);
    for (const row of none) {
      assert.equal(
        onlyOne.find(candidate => candidate.key === row.key).state,
        row.state,
        key + ' selection must not change ' + row.key + ' product readiness',
      );
    }
  }
});

test('capability readiness is not inferred from a company-specific business identity', async () => {
  const fs = await import('node:fs/promises');
  const source = await fs.readFile(new URL('../server/src/services/organizationCapabilityRegistry.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /Renwasol|DS Solar|Solar Move Africa|MK Energy|business_model|businessType/i);
});

test('the capability portfolio keeps explicitly retired product domains outside the native registry', async () => {
  const source = await import('node:fs/promises').then(fs => fs.readFile(new URL('../server/src/services/organizationCapabilityRegistry.ts', import.meta.url), 'utf8'));
  for (const term of excluded) assert.equal(source.includes(term), false, 'retired product term must not enter native registry: ' + term);
});
