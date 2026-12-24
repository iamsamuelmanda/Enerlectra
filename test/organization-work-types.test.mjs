import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLATFORM_WORK_TYPES,
  resolveOrganizationWorkTypes,
  isOrganizationWorkTypeAllowed,
} from '../server/src/services/organizationWorkTypes.ts';

test('platform work types remain available for every organisation', () => {
  const resolved = resolveOrganizationWorkTypes({});
  assert.deepEqual(resolved.map(item => item.key).sort(), PLATFORM_WORK_TYPES.map(item => item.key).sort());
});

test('organisations can add their own work types without selecting an industry template', () => {
  const profile = {
    work_types: [
      { key: 'TOKEN_EXCEPTION', label: 'Token exception', description: 'Investigate token delivery failures', enabled: true },
      { key: 'STOCK_COUNT', label: 'Stock count', enabled: true },
      { key: 'OLD_PROCESS', label: 'Old process', enabled: false },
    ],
  };
  const resolved = resolveOrganizationWorkTypes(profile);
  assert.equal(resolved.some(item => item.key === 'TOKEN_EXCEPTION' && item.source === 'ORGANIZATION'), true);
  assert.equal(resolved.some(item => item.key === 'STOCK_COUNT'), true);
  assert.equal(resolved.some(item => item.key === 'OLD_PROCESS'), false);
  assert.equal(isOrganizationWorkTypeAllowed('TOKEN_EXCEPTION', profile), true);
  assert.equal(isOrganizationWorkTypeAllowed('TOKEN_EXCEPTION', {}), false);
});

test('organisation-defined work types cannot override reserved platform types', () => {
  assert.throws(() => resolveOrganizationWorkTypes({
    work_types: [{ key: 'INVESTIGATE', label: 'My investigate', enabled: true }],
  }), /DUPLICATE_OR_RESERVED_WORK_TYPE/);
});

test('invalid, ambiguous and excessive work type configuration fails closed', () => {
  for (const work_types of [
    [{ key: 'lowercase', label: 'Invalid', enabled: true }],
    [{ key: 'VALID', label: '', enabled: true }],
    [{ key: 'VALID', label: 'Missing enabled flag' }],
    Array.from({ length: 101 }, (_, index) => ({ key: 'TYPE_' + index, label: 'Type ' + index, enabled: true })),
  ]) {
    assert.throws(() => resolveOrganizationWorkTypes({ work_types }));
  }
  assert.equal(isOrganizationWorkTypeAllowed('VALID', { work_types: 'not-an-array' }), false);
});

test('work type identifiers are stable semantic keys and labels remain organisation-owned', () => {
  const resolved = resolveOrganizationWorkTypes({
    work_types: [{ key: 'CUSTOMER_ONBOARDING', label: 'New customer activation', enabled: true }],
  });
  const custom = resolved.find(item => item.key === 'CUSTOMER_ONBOARDING');
  assert.equal(custom?.label, 'New customer activation');
  assert.equal(custom?.source, 'ORGANIZATION');
});
