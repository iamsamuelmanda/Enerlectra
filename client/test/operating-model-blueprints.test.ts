import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPERATING_MODEL_BLUEPRINTS,
  defaultCapabilitiesForModels,
  firstJobsForBusinessModels,
  homeSubtitleForSetup,
  rolesForBusinessModels,
} from '../src/lib/operating-model-blueprints';
import { firstWorkJobs } from '../src/lib/first-work-intent';

const ALL_OFFERED = [
  'CUSTOMER_MANAGEMENT',
  'SITE_MANAGEMENT',
  'SALES',
  'STOCK',
  'COLLECTIONS',
  'PAYMENT_RECONCILIATION',
  'PAYGO',
  'CUSTOMER_SUPPORT',
  'INSTALLATION',
  'COMMISSIONING',
  'FIELD_SERVICE',
  'MAINTENANCE',
  'WARRANTY',
  'MONITORING',
  'CONTRACT_MANAGEMENT',
  'PORTFOLIO_REPORTING',
];

test('each operating model models a distinct workspace capability set (cause & effect)', () => {
  const shop = defaultCapabilitiesForModels(['DISTRIBUTOR'], ALL_OFFERED);
  assert.ok(shop.includes('SALES'));
  assert.ok(shop.includes('STOCK'));
  assert.ok(!shop.includes('PAYGO'), 'Shop/distributor should not turn on PAYGo by default');
  assert.ok(!shop.includes('INSTALLATION'), 'Shop/distributor should not turn on installations by default');
  assert.ok(!shop.includes('MINI_GRID'));

  const paygo = defaultCapabilitiesForModels(['PAYGO_PROVIDER'], ALL_OFFERED);
  assert.ok(paygo.includes('PAYGO'));
  assert.ok(paygo.includes('PAYMENT_RECONCILIATION'));
  assert.ok(!paygo.includes('INSTALLATION'), 'PAYGo provider should not force EPC installation checks by default');

  const eaas = defaultCapabilitiesForModels(['ENERGY_AS_A_SERVICE'], ALL_OFFERED);
  assert.ok(eaas.includes('CONTRACT_MANAGEMENT'));
  assert.ok(eaas.includes('MONITORING'));
  assert.ok(eaas.includes('PORTFOLIO_REPORTING'));
});

test('roles adapt across operating models and distinguish solo owner-operators from teams', () => {
  const soloShopRoles = rolesForBusinessModels(['DISTRIBUTOR'], 'SOLO');
  assert.equal(soloShopRoles[0].label, 'Solo shopkeeper');
  assert.equal(soloShopRoles[1].label, 'Counter sales & stock lead');
  assert.equal(soloShopRoles[2].label, 'Warranty & bench technician');
  assert.equal(soloShopRoles[3].label, 'Cashier & accounts clerk');

  const paygoTeamRoles = rolesForBusinessModels(['PAYGO_PROVIDER'], 'TEAM');
  assert.equal(paygoTeamRoles[0].label, 'Founder / PAYGo lead');
  assert.equal(paygoTeamRoles[2].label, 'Field installer & recovery agent');
  assert.equal(paygoTeamRoles[3].label, 'Credit, token & collections officer');

  assert.equal(OPERATING_MODEL_BLUEPRINTS.length, 6);
});

test('Home subtitle and tailored Day-1 jobs follow the selected operating model and role', () => {
  const paygoHome = homeSubtitleForSetup({ models: ['PAYGO_PROVIDER'], roles: ['OWNER'] });
  assert.match(paygoHome, /PAYGo plans/i);

  const shopHome = homeSubtitleForSetup({ models: ['DISTRIBUTOR'], roles: ['OWNER'] });
  assert.match(shopHome, /stock/i);

  const techOamHome = homeSubtitleForSetup({ models: ['OPERATIONS_AND_MAINTENANCE'], roles: ['TECHNICIAN'] });
  assert.match(techOamHome, /Field service engineer/i);

  assert.deepEqual(firstJobsForBusinessModels(['PAYGO_PROVIDER']).slice(0, 2), ['PAYGO', 'CUSTOMER_MANAGEMENT']);
  assert.deepEqual(firstJobsForBusinessModels(['DISTRIBUTOR']).slice(0, 2), ['STOCK', 'SALES']);
});

test('customer intake wording focuses on real-world inputs, not just CSV', () => {
  assert.doesNotMatch(firstWorkJobs.CUSTOMER_MANAGEMENT.startHint, /start from a csv/i);
  assert.match(firstWorkJobs.CUSTOMER_MANAGEMENT.description, /notebook photo|voice|phone/i);
});
