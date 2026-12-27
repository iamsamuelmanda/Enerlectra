import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_PREVIEW_BUSINESS_MODELS,
  PREVIEW_ROLE_OPTIONS,
  previewBusinessModelSummary,
  previewRoleLabel,
} from '../src/lib/preview-presentation';

test('PREVIEW_ROLE_OPTIONS covers all workspace roles equally without owner/tech bias', () => {
  assert.deepEqual(
    PREVIEW_ROLE_OPTIONS.map(option => option.role),
    ['OWNER', 'OPERATOR', 'TECHNICIAN', 'FINANCE', 'VIEWER'],
  );
  assert.equal(previewRoleLabel('FINANCE', true), 'Finance');
  assert.equal(previewRoleLabel('TECHNICIAN', false), 'Field technician');
});

test('ALL_PREVIEW_BUSINESS_MODELS covers all 6 operating models and formats summary cleanly', () => {
  assert.equal(ALL_PREVIEW_BUSINESS_MODELS.length, 6);
  assert.equal(previewBusinessModelSummary(ALL_PREVIEW_BUSINESS_MODELS), 'All solar models');
  assert.equal(previewBusinessModelSummary(['MINI_GRID']), 'Mini-grid operator');
  assert.equal(previewBusinessModelSummary(['SOLAR_INSTALLER', 'PAYGO_PROVIDER']), '2 business models');
  assert.equal(previewBusinessModelSummary([]), 'Custom setup');
});
