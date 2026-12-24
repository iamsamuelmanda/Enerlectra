import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isValidSmallTeamSignoffPolicy } from '../server/src/services/smallTeamSignoff.ts';

test('small-team sign-off policy accepts only an explicit commissioning choice', () => {
  assert.equal(isValidSmallTeamSignoffPolicy({ commissioning: true }), true);
  assert.equal(isValidSmallTeamSignoffPolicy({ commissioning: false }), true);
  for (const value of [{}, { commissioning: 'true' }, { commissioning: true, supportVerification: true }, [], null, 'yes']) {
    assert.equal(isValidSmallTeamSignoffPolicy(value), false, JSON.stringify(value));
  }
});

test('the organisation settings route checks the policy and Settings offers the switch to managers', () => {
  const route = readFileSync(new URL('../server/src/routes/organizationContext.ts', import.meta.url), 'utf8');
  assert.match(route, /item\.key === 'small_team_signoff' && !isValidSmallTeamSignoffPolicy\(item\.value\)/);
  const console = readFileSync(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
  assert.match(console, /settingsSection === 'approvals' && canManage \? <SmallTeamSignoffSettings\/>/);
  const migration = readFileSync(new URL('../supabase/v2/migrations/233_commissioning_small_team_signoff_and_aftercare.sql', import.meta.url), 'utf8');
  assert.match(migration, /policy_key='small_team_signoff'/);
  assert.match(migration, /perm\.key='organization\.manage'/);
  assert.match(migration, /self_accepted/);
});
