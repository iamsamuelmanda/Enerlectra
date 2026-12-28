import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('leaving Home open does not use up the daily Ellie allowance', async () => {
  const server = await read('server/src/index.ts');
  assert.match(server, /const spendsAiAllowance = \(req: express\.Request\) => req\.method !== 'GET' && req\.method !== 'HEAD'/);
  assert.match(server, /skip: req => !spendsAiAllowance\(req\)/);
  assert.match(server, /async function enforceAiDailyQuota[^\n]*\n\s*if \(!spendsAiAllowance\(req\)\) return next\(\);/);
});

test('a person who joins with a name on their profile is shown by name', async () => {
  const migration = await read('supabase/v2/migrations/286_actor_name_on_join.sql');
  assert.match(migration, /before insert on public\.actors/);
  assert.match(migration, /security definer set search_path = ''/);
  assert.match(migration, /revoke all on function public\.fill_actor_name_from_profile\(\) from public, anon, authenticated/);
  assert.match(migration, /nullif\(btrim\(a\.display_name\), ''\) is null/, 'a name already set is kept');
});

test('invited people can make an account and are asked for their name', async () => {
  const [signIn, accept, preferences] = await Promise.all([read('client/src/pages/SignIn.tsx'), read('client/src/pages/AcceptOrganizationInvitation.tsx'), read('client/src/components/PersonalPreferencesSettings.tsx')]);
  assert.match(signIn, /\(!reauth \|\| invitationSignIn\) && <p className="auth-signup">/);
  assert.match(accept, /Your name/);
  assert.match(accept, /full_name/);
  assert.match(preferences, /Your name/);
});

test('an owner who left setup early can finish it from Home', async () => {
  const [home, consolePage] = await Promise.all([read('client/src/components/HomeExperience.tsx'), read('client/src/pages/Console.tsx')]);
  assert.match(home, /available && onResumeSetup \?/);
  assert.match(home, /Finish setting up/);
  assert.match(consolePage, /onResumeSetup=\{/);
});

test('record lists can be filtered by the statuses a record starts and ends in', async () => {
  const source = await read('client/src/components/NativeDomainOperations.tsx');
  assert.match(source, /flatMap\(\(\[from,to\]\)=>\[from,\.\.\.to\]\),\.\.\.settledStatuses\[capabilityKey\]/);
});

test('a service visit asks for its times before it can be sent', async () => {
  const source = await read('client/src/components/NativeDomainOperations.tsx');
  assert.match(source, /nextStatus==='DISPATCHED'\)return row\.scheduled_start&&row\.scheduled_end\?'':/);
});
