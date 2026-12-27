import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getOrganizationCapabilityActivation, ORGANIZATION_CAPABILITY_KEYS } from '../server/src/services/organizationCapabilityRegistry.ts';

const expected = [
  'CUSTOMER_MANAGEMENT','SITE_MANAGEMENT','INSTALLATION','COMMISSIONING','WARRANTY',
  'MAINTENANCE','FIELD_SERVICE','PAYMENT_RECONCILIATION','COLLECTIONS','CUSTOMER_SUPPORT',
  'REMOTE_SERVICE','MONITORING','CONTRACT_MANAGEMENT','PORTFOLIO_REPORTING','STOCK','PAYGO','SALES',
];

test('activation registry covers exactly the 17 organisation capability keys', () => {
  assert.deepEqual(ORGANIZATION_CAPABILITY_KEYS, expected);
});

test('capability activation distinguishes runtime-backed partial workflows from unavailable workflows', () => {
  const rows = getOrganizationCapabilityActivation(['FIELD_SERVICE','INSTALLATION']);
  const field = rows.find(row => row.key === 'FIELD_SERVICE');
  const installation = rows.find(row => row.key === 'INSTALLATION');
  assert.equal(field.state, 'PARTIAL');
  assert.ok(field.supportedWorkflows.length > 0);
  assert.ok(field.missingWorkflows.length > 0);
  assert.equal(installation.state, 'AVAILABLE');
  assert.ok(installation.supportedWorkflows.length > 0);
  assert.deepEqual(installation.missingWorkflows, []);
});

test('activation status is derived per organisation and never treats selection as completion', () => {
  const enabled = getOrganizationCapabilityActivation(['FIELD_SERVICE']);
  const disabled = getOrganizationCapabilityActivation([]);
  assert.match(enabled.find(row => row.key === 'FIELD_SERVICE').explanation, /not available yet/i);
  assert.match(disabled.find(row => row.key === 'FIELD_SERVICE').explanation, /Not set up/i);
  assert.equal(enabled.find(row => row.key === 'FIELD_SERVICE').state, 'PARTIAL');
});

test('workspace Home presents grouped capabilities as operational destinations rather than a generic work form', async () => {
  const home = await readFile(new URL('../client/src/components/HomeExperience.tsx', import.meta.url), 'utf8');
  assert.match(home, /className="home-work-directory"/);
  const taxonomy = await readFile(new URL('../client/src/lib/work-area-taxonomy.ts', import.meta.url), 'utf8');
  assert.match(taxonomy, /PAYMENT_RECONCILIATION: \{\s*title: 'Payment reconciliation'/);
  assert.match(taxonomy, /COLLECTIONS: \{\s*title: 'Payment follow-ups'/);
  assert.match(home,/work-area-taxonomy/);
  assert.match(home, /item\.kind === 'NATIVE' && item\.enabled && item\.authorized && item\.readiness !== 'NOT_AVAILABLE'/);
  assert.doesNotMatch(home, /nativeQuickActions|home-facelift-area-list/);
  assert.match(home, /onOpenCapability\(item\.key, 'NATIVE'\)/);
  assert.doesNotMatch(home, /Record an issue|ellie-dialog/);
});

test('both Contract features independently contribute to supported and missing workflows', (t) => {
  const flagA = 'CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED';
  const flagB = 'CONTRACT_DELIVERABLE_LINKS_ENABLED';
  const original = [process.env[flagA],process.env[flagB]];
  t.after(() => [flagA,flagB].forEach((flag,i)=>{if(original[i]===undefined)delete process.env[flag];else process.env[flag]=original[i];}));
  for (const deadline of [false,true]) for (const links of [false,true]) {
    process.env[flagA]=String(deadline);
    process.env[flagB]=String(links);
    const row=getOrganizationCapabilityActivation(['CONTRACT_MANAGEMENT']).find(item=>item.key==='CONTRACT_MANAGEMENT');
    assert.equal(row.supportedWorkflows.includes('receive in-app deadline reminders for assigned contract actions'),deadline);
    assert.equal(row.supportedWorkflows.includes('link agreement actions to service plans as tracked deliverables'),links);
    assert.equal(row.missingWorkflows.includes('send automatic deadline notifications to action owners'),!deadline);
    assert.equal(row.missingWorkflows.includes('link agreement deliverables to project and service plans'),!links);
  }
});
