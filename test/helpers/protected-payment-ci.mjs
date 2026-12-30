import { ISOLATED_TEST_ORIGIN, ISOLATED_TEST_REF } from '../support/test-database.mjs';

// Keep live payment fixture writes restricted to explicitly selected protected CI jobs.
export function canRunProtectedPaymentCandidate(env) {
  if (env.REQUIRE_PARTY_RELATIONSHIP_TESTS !== 'true') return false;
  const gitlab = env.CI_JOB_NAME === 'authenticated-candidate-gates' &&
    env.CI_COMMIT_BRANCH === 'main' && env.CI_COMMIT_REF_PROTECTED === 'true';
  const github = env.GITHUB_ACTIONS === 'true' &&
    env.GITHUB_REPOSITORY === 'iamsamuelmanda/Enerlectra' &&
    env.GITHUB_JOB === 'authenticated-peekaboo' &&
    env.GITHUB_REF_PROTECTED === 'true' &&
    ['refs/heads/prepare/current-platform-clean-history-24dec', 'refs/heads/main', 'refs/heads/migration/gitlab-release-verification'].includes(env.GITHUB_REF) &&
    env.SUPABASE_TEST_PROJECT_REF === 'nbtsjtemfvnrnohmbzie' &&
    env.SUPABASE_TEST_URL === 'https://nbtsjtemfvnrnohmbzie.supabase.co' &&
    !env.SUPABASE_TEST_MODE &&
    env.ONBOARDING_TEST_API_URL === 'http://127.0.0.1:4173';
  // The throwaway stack holds no secrets and no shared data, so it needs no protected ref, only its own job and address.
  const isolated = env.GITHUB_ACTIONS === 'true' &&
    env.GITHUB_REPOSITORY === 'iamsamuelmanda/Enerlectra' &&
    env.GITHUB_JOB === 'isolated-signed-in' &&
    env.SUPABASE_TEST_MODE === 'isolated' &&
    env.SUPABASE_TEST_PROJECT_REF === ISOLATED_TEST_REF &&
    env.SUPABASE_TEST_URL === ISOLATED_TEST_ORIGIN &&
    env.ONBOARDING_TEST_API_URL === 'http://127.0.0.1:4173';
  return gitlab || github || isolated;
}
