import test from 'node:test';
import assert from 'node:assert/strict';
import { hasActiveOrganizationMembership } from '../server/src/services/agentRuntimeAuthorization.ts';

test('active membership accepts PostgREST singular organization relation', () => {
  assert.equal(hasActiveOrganizationMembership({status:'ACTIVE',organizations:{status:'ACTIVE'}}), true);
});
test('active membership accepts array organization relation', () => {
  assert.equal(hasActiveOrganizationMembership({status:'ACTIVE',organizations:[{status:'ACTIVE'}]}), true);
});
test('inactive membership or organization is rejected', () => {
  assert.equal(hasActiveOrganizationMembership({status:'SUSPENDED',organizations:{status:'ACTIVE'}}), false);
  assert.equal(hasActiveOrganizationMembership({status:'ACTIVE',organizations:{status:'SUSPENDED'}}), false);
  assert.equal(hasActiveOrganizationMembership({status:'ACTIVE',organizations:null}), false);
  assert.equal(hasActiveOrganizationMembership(null), false);
});
