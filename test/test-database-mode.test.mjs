import test from 'node:test';
import assert from 'node:assert/strict';
import { assertTestDatabase, HOSTED_TEST_ORIGIN, HOSTED_TEST_REF, ISOLATED_TEST_ORIGIN, ISOLATED_TEST_REF } from './support/test-database.mjs';
import { resolveLiveTestTarget } from './support/live-test-target.mjs';
import { canRunProtectedPaymentCandidate } from './helpers/protected-payment-ci.mjs';

const isolated = { SUPABASE_TEST_MODE: 'isolated', SUPABASE_TEST_PROJECT_REF: ISOLATED_TEST_REF };
const PRODUCTION = 'https://abcdefghijklmnopqrst.supabase.co';
const key = claims => 'h.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.s';

test('each mode accepts only its own database', () => {
  assert.equal(assertTestDatabase(HOSTED_TEST_ORIGIN, {}), 'hosted');
  assert.equal(assertTestDatabase(HOSTED_TEST_ORIGIN, { SUPABASE_TEST_PROJECT_REF: HOSTED_TEST_REF }), 'hosted');
  assert.equal(assertTestDatabase(ISOLATED_TEST_ORIGIN, isolated), 'isolated');
});

test('isolated mode refuses every hosted project, however it is spelled', () => {
  for (const url of [HOSTED_TEST_ORIGIN, PRODUCTION, 'http://' + HOSTED_TEST_REF + '.supabase.co', 'http://127.0.0.1.supabase.co:54321',
    'http://127.0.0.1:54321@' + HOSTED_TEST_REF + '.supabase.co', 'https://127.0.0.1:54321', 'http://127.0.0.1:5432', 'http://localhost:54321',
    'http://user@127.0.0.1:54321', 'http://0.0.0.0:54321', '', undefined]) {
    assert.throws(() => assertTestDatabase(url, isolated), undefined, String(url));
  }
  for (const extra of [{ SUPABASE_URL: PRODUCTION }, { VITE_SUPABASE_URL: HOSTED_TEST_ORIGIN }, { SUPABASE_TEST_PROJECT_REF: HOSTED_TEST_REF },
    { SUPABASE_TEST_PROJECT_REF: '' }, { SUPABASE_SERVICE_ROLE_KEY: key({ ref: 'abcdefghijklmnopqrst', role: 'service_role' }) },
    { SUPABASE_TEST_ANON_KEY: key({ ref: HOSTED_TEST_REF, role: 'anon' }) }, { SUPABASE_ACCESS_TOKEN: 'x' }, { SUPABASE_TEST_ALLOW_PRODUCTION: 'true' }]) {
    assert.throws(() => assertTestDatabase(ISOLATED_TEST_ORIGIN, { ...isolated, ...extra }), undefined, JSON.stringify(extra));
  }
  assert.equal(assertTestDatabase(ISOLATED_TEST_ORIGIN, { ...isolated, SUPABASE_TEST_ANON_KEY: key({ iss: 'supabase-demo', role: 'anon' }) }), 'isolated');
});

test('hosted mode refuses a local stack and every other project, and an unknown mode is refused', () => {
  for (const url of [ISOLATED_TEST_ORIGIN, PRODUCTION, undefined]) assert.throws(() => assertTestDatabase(url, {}));
  assert.throws(() => assertTestDatabase(HOSTED_TEST_ORIGIN, { SUPABASE_TEST_PROJECT_REF: ISOLATED_TEST_REF }));
  for (const mode of ['local', 'Isolated', 'true', ' ']) assert.throws(() => assertTestDatabase(HOSTED_TEST_ORIGIN, { SUPABASE_TEST_MODE: mode }));
});

test('the live suites and the payment suite follow the same choice', () => {
  const keys = { SUPABASE_TEST_ANON_KEY: 'sb_publishable_x', SUPABASE_TEST_SERVICE_ROLE_KEY: 'sb_secret_x' };
  assert.equal(resolveLiveTestTarget({ env: { ...isolated, ...keys, SUPABASE_TEST_URL: ISOLATED_TEST_ORIGIN } }).projectKind, 'isolated-stack');
  assert.throws(() => resolveLiveTestTarget({ env: { ...isolated, ...keys, SUPABASE_TEST_URL: HOSTED_TEST_ORIGIN } }));
  assert.equal(resolveLiveTestTarget({ env: { ...keys, SUPABASE_TEST_URL: ISOLATED_TEST_ORIGIN, SUPABASE_TEST_PROJECT_REF: ISOLATED_TEST_REF } }).configured, false);

  const job = { ...isolated, REQUIRE_PARTY_RELATIONSHIP_TESTS: 'true', GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'iamsamuelmanda/Enerlectra',
    GITHUB_JOB: 'isolated-signed-in', SUPABASE_TEST_URL: ISOLATED_TEST_ORIGIN, ONBOARDING_TEST_API_URL: 'http://127.0.0.1:4173' };
  assert.equal(canRunProtectedPaymentCandidate(job), true);
  for (const denied of [{ SUPABASE_TEST_MODE: undefined }, { SUPABASE_TEST_URL: HOSTED_TEST_ORIGIN }, { SUPABASE_TEST_PROJECT_REF: HOSTED_TEST_REF },
    { GITHUB_JOB: 'root-tests' }, { GITHUB_REPOSITORY: 'fork/Enerlectra' }, { ONBOARDING_TEST_API_URL: 'https://api.enerlectra.com' }]) {
    assert.equal(canRunProtectedPaymentCandidate({ ...job, ...denied }), false, JSON.stringify(denied));
  }
});
