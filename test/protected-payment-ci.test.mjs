import test from 'node:test';
import assert from 'node:assert/strict';
import { canRunProtectedPaymentCandidate } from './helpers/protected-payment-ci.mjs';

const github = {
  REQUIRE_PARTY_RELATIONSHIP_TESTS: 'true',
  GITHUB_ACTIONS: 'true',
  GITHUB_REPOSITORY: 'iamsamuelmanda/Enerlectra',
  GITHUB_JOB: 'authenticated-peekaboo',
  GITHUB_REF_PROTECTED: 'true',
  GITHUB_REF: 'refs/heads/prepare/current-platform-clean-history-24dec',
  SUPABASE_TEST_PROJECT_REF: 'nbtsjtemfvnrnohmbzie',
  SUPABASE_TEST_URL: 'https://nbtsjtemfvnrnohmbzie.supabase.co',
  ONBOARDING_TEST_API_URL: 'http://127.0.0.1:4173',
};
const gitlab = {
  REQUIRE_PARTY_RELATIONSHIP_TESTS: 'true',
  CI_JOB_NAME: 'authenticated-candidate-gates',
  CI_COMMIT_BRANCH: 'main',
  CI_COMMIT_REF_PROTECTED: 'true',
};

test('protected payment suite runs for the GitHub clean candidate and canonical main', () => {
  assert.equal(canRunProtectedPaymentCandidate(github), true);
  assert.equal(canRunProtectedPaymentCandidate({...github, GITHUB_REF: 'refs/heads/main'}), true);
  assert.equal(canRunProtectedPaymentCandidate({...github, GITHUB_REF: 'refs/heads/migration/gitlab-release-verification'}), true);
  assert.equal(canRunProtectedPaymentCandidate({...github, GITHUB_REF: 'refs/heads/migration/gitlab-release-verification', GITHUB_REF_PROTECTED: 'false'}), false);
});
test('protected payment suite rejects GitHub forks, other jobs, refs, and database endpoints', () => {
  for (const denied of [
    {GITHUB_ACTIONS: 'false'}, {GITHUB_REPOSITORY: 'fork/Enerlectra'},
    {GITHUB_JOB: 'root-tests'}, {GITHUB_REF_PROTECTED: 'false'},
    {GITHUB_REF: 'refs/heads/migration/gitlab-activation'}, {GITHUB_REF: 'refs/pull/1/merge'},
    {SUPABASE_TEST_PROJECT_REF: 'production'},
    {SUPABASE_TEST_URL: 'https://example.invalid'},
    {ONBOARDING_TEST_API_URL: 'https://api.enerlectra.com'},
    {REQUIRE_PARTY_RELATIONSHIP_TESTS: 'false'},
  ]) assert.equal(canRunProtectedPaymentCandidate({...github, ...denied}), false, JSON.stringify(denied));
  assert.equal(canRunProtectedPaymentCandidate({}), false);
});
test('existing GitLab protected candidate remains supported, other jobs remain denied', () => {
  assert.equal(canRunProtectedPaymentCandidate(gitlab), true);
  for (const denied of [
    {CI_JOB_NAME: 'authenticated-live-gates'}, {CI_COMMIT_BRANCH: 'feature'},
    {CI_COMMIT_REF_PROTECTED: 'false'}, {REQUIRE_PARTY_RELATIONSHIP_TESTS: 'false'},
  ]) assert.equal(canRunProtectedPaymentCandidate({...gitlab, ...denied}), false);
});
