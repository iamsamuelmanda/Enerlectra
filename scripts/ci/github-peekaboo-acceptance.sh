#!/usr/bin/env bash
# The signed-in tests, on GitHub only, in one of two places.
#   isolated  every signed-in test, on a throwaway stack on this machine. Runs for every release, holds no
#             secrets, and refuses every hosted address (test/support/test-database.mjs).
#   hosted    a short check on the shared Peekaboo project, for releases that change the server or database:
#             does it have this release's database, does sign-in work, and are businesses kept apart?
# Only these two databases may be used; never inherit production credentials.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true ]]
[[ "${GITHUB_REPOSITORY:-}" == iamsamuelmanda/Enerlectra ]]
case "${SUPABASE_TEST_MODE:-hosted}" in
  hosted)
    [[ "${GITHUB_REF_PROTECTED:-}" == true ]]
    [[ "${GITHUB_JOB:-}" == authenticated-peekaboo ]]
    case "${GITHUB_REF:-}" in
      refs/heads/prepare/current-platform-clean-history-24dec|refs/heads/main|refs/heads/migration/gitlab-release-verification) ;;
      *) echo 'Ref is not an approved protected acceptance branch' >&2; exit 1 ;;
    esac ;;
  isolated) [[ "${GITHUB_JOB:-}" == isolated-signed-in ]] ;;
  *) echo 'SUPABASE_TEST_MODE must be hosted or isolated' >&2; exit 1 ;;
esac
[[ "$(git rev-parse HEAD)" == "${GITHUB_SHA:?Missing exact candidate SHA}" ]]
export PORT=4173 ONBOARDING_TEST_API_URL=http://127.0.0.1:4173 CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED=true
export REQUIRE_LIVE_INTEGRATION=true REQUIRE_ONBOARDING_TEST_INTEGRATION=true
set -euo pipefail
test_url="${SUPABASE_TEST_URL:?Missing protected CI variable SUPABASE_TEST_URL}"
test_anon="${SUPABASE_TEST_ANON_KEY:?Missing protected CI variable SUPABASE_TEST_ANON_KEY}"
test_service="${SUPABASE_TEST_SERVICE_ROLE_KEY:?Missing protected CI variable SUPABASE_TEST_SERVICE_ROLE_KEY}"
test_ref="${SUPABASE_TEST_PROJECT_REF:?Missing protected CI variable SUPABASE_TEST_PROJECT_REF}"
unset SUPABASE_TEST_URL SUPABASE_TEST_ANON_KEY SUPABASE_TEST_SERVICE_ROLE_KEY SUPABASE_TEST_PROJECT_REF
unset SUPABASE_URL SUPABASE_ANON_KEY SUPABASE_SERVICE_ROLE_KEY ALLOW_PRODUCTION_ONBOARDING_TESTS
if [[ "${SUPABASE_TEST_MODE:-hosted}" == isolated ]]; then
  export SUPABASE_TEST_PROJECT_REF="$test_ref"
  # These tests now run faster than one person may use the API (300 requests a minute). The real limit is
  # proven separately, on a server without this setting, by test/api-rate-limit.test.mjs.
  export API_RATE_LIMIT_PER_MINUTE=6000
fi

# Reuse the exact environment for the preflight and the required party/payment suite.
# This catches missing context before the first fixture writes rather than after a skipped test.
party_test_env=(
  "SUPABASE_TEST_URL=$test_url"
  "SUPABASE_TEST_ANON_KEY=$test_anon"
  "SUPABASE_TEST_SERVICE_ROLE_KEY=$test_service"
  "SUPABASE_TEST_PROJECT_REF=$test_ref"
  "SUPABASE_URL=$test_url"
  "SUPABASE_ANON_KEY=$test_anon"
  "SUPABASE_SERVICE_ROLE_KEY=$test_service"
  "REQUIRE_PARTY_RELATIONSHIP_TESTS=true"
  "ONBOARDING_TEST_API_URL=http://127.0.0.1:4173"
)
if [[ "${SUPABASE_TEST_MODE:-hosted}" == isolated ]]; then
  env "${party_test_env[@]}" node --input-type=module -e '
    import { canRunProtectedPaymentCandidate } from "./test/helpers/protected-payment-ci.mjs";
    if (!canRunProtectedPaymentCandidate(process.env)) throw new Error("Protected payment candidate environment is incomplete; no fixtures started.");
    console.log("Protected payment candidate context verified.");
  '
fi

SUPABASE_TEST_URL="$test_url" SUPABASE_TEST_ANON_KEY="$test_anon" SUPABASE_TEST_SERVICE_ROLE_KEY="$test_service" SUPABASE_TEST_PROJECT_REF="$test_ref" node --input-type=module <<'NODE'
const url = process.env.SUPABASE_TEST_URL;
const anon = process.env.SUPABASE_TEST_ANON_KEY;
const parsed = new URL(url);
if (process.env.SUPABASE_TEST_MODE === 'isolated') {
  const { assertTestDatabase } = await import(process.cwd() + '/test/support/test-database.mjs');
  assertTestDatabase(url);
  console.log('Throwaway local test database confirmed; no hosted project is in use.');
  process.exit(0);
}
const ref = parsed.hostname.split('.')[0];
if (parsed.origin !== 'https://nbtsjtemfvnrnohmbzie.supabase.co' || parsed.username || parsed.password) throw new Error('Expected the canonical Peekaboo URL.');
if (ref !== process.env.SUPABASE_TEST_PROJECT_REF || ref !== 'nbtsjtemfvnrnohmbzie') throw new Error('Live gates must use the canonical Peekaboo project.');
const parts = anon.split('.');
if (parts.length === 3) {
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (claims.ref && claims.ref !== ref) throw new Error('Test anon key belongs to another project.');
}
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;
const service = serviceKey.split('.');
if (service.length === 3) {
  const claims = JSON.parse(Buffer.from(service[1], 'base64url').toString('utf8'));
  if (claims.ref !== ref || claims.role !== 'service_role') throw new Error('Test service role key belongs to the wrong project or role.');
} else if (!/^sb_secret_[A-Za-z0-9_-]{12,}$/.test(serviceKey)) {
  throw new Error('Expected a dedicated Supabase server secret key for Peekaboo.');
}
// The modern secret is opaque: verify it against the exact test project before any fixture writes.
// Never print the key or response body, and never follow a redirect with credentials.
const response = await fetch(new URL('/auth/v1/admin/users?page=1&per_page=1', parsed.origin), {
  headers: { apikey: serviceKey }, redirect: 'error', signal: AbortSignal.timeout(10000)
});
await response.body?.cancel();
if (!response.ok) throw new Error('Peekaboo server credential preflight rejected (HTTP ' + response.status + ').');
console.log('Peekaboo server credential verified before fixture writes.');
NODE

if [[ "${SUPABASE_TEST_MODE:-hosted}" == hosted ]]; then
  SUPABASE_TEST_URL="$test_url" SUPABASE_TEST_SERVICE_ROLE_KEY="$test_service" SUPABASE_TEST_PROJECT_REF="$test_ref" \
    node scripts/ci/database-surface.mjs compare "${DATABASE_SURFACE_FILE:?Missing the list of what this release needs}"
fi

SUPABASE_URL="$test_url" SUPABASE_ANON_KEY="$test_anon" SUPABASE_SERVICE_ROLE_KEY="$test_service" ELLIE_NOTIFICATIONS_ENABLED=true PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED=true AGREEMENT_OPERATING_RELATIONSHIPS_ENABLED=true EQUIPMENT_CONNECTIONS_ENABLED=true DISABLE_AGENT_WORKER=true DISABLE_INTEGRATION_EVENT_WORKER=true DISABLE_GMAIL_SYNC_WORKER=true \
  node --import tsx -r tsconfig-paths/register ./server/src/index.ts > /tmp/enerlectra-live-test-server.log 2>&1 &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null || true' EXIT
ready=0
for attempt in $(seq 1 45); do
  if node --input-type=module -e "const r = await fetch('http://127.0.0.1:4173/api/health'); process.exit(r.ok ? 0 : 1)" >/dev/null 2>&1; then ready=1; break; fi
  sleep 2
done
if [ "$ready" -ne 1 ]; then echo "Peekaboo verification server failed readiness; inspect non-sensitive diagnostics in the test environment." >&2; exit 1; fi

# Probe immediately before fixtures. Never retry onboarding writes or test assertions.
AUTH_PROBE_URL="$test_url" AUTH_PROBE_ANON="$test_anon" node --input-type=module <<'NODE'
const url = new URL('/auth/v1/settings', process.env.AUTH_PROBE_URL);
const waits = [1000, 2000];
for (let i = 0; ; i++) {
  let response;
  let reason = 'connection or timeout';
  try {
    response = await fetch(url, {
      headers: { apikey: process.env.AUTH_PROBE_ANON }, redirect: 'manual', signal: AbortSignal.timeout(8000)
    });
  } catch (error) {
    if (!(error instanceof TypeError || error.name === 'TimeoutError')) throw error;
  }
  if (response) {
    await response.body?.cancel().catch(() => {});
    if (response.ok) { console.log('Peekaboo Auth reachable; starting signed-in tests.'); break; }
    reason = 'HTTP ' + response.status;
    if (response.status !== 429 && response.status < 500) {
      throw new Error('Peekaboo Auth configuration failure (' + reason + '); no fixtures started.');
    }
  }
  if (i >= waits.length) {
    throw new Error('Peekaboo Auth unavailable (' + reason + '); no fixtures started.');
  }
  console.warn('Peekaboo Auth probe ' + (i + 1) + ' failed (' + reason + '); retrying the read-only probe.');
  await new Promise(resolve => setTimeout(resolve, waits[i]));
}
NODE

# A visitor who is not signed in holds no table permissions at all (migration 292).
env SUPABASE_TEST_URL="$test_url" SUPABASE_TEST_ANON_KEY="$test_anon" SUPABASE_TEST_PROJECT_REF="$test_ref" \
  node --test-reporter=tap --test test/anonymous-table-access.live.test.mjs | tee /tmp/anonymous-access.tap
node scripts/ci/assert-complete-tap.mjs /tmp/anonymous-access.tap

if [[ "${SUPABASE_TEST_MODE:-hosted}" == isolated ]]; then
env SUPABASE_TEST_URL="$test_url" SUPABASE_TEST_ANON_KEY="$test_anon" \
  SUPABASE_TEST_SERVICE_ROLE_KEY="$test_service" SUPABASE_URL="$test_url" \
  SUPABASE_ANON_KEY="$test_anon" SUPABASE_SERVICE_ROLE_KEY="$test_service" \
  REQUIRE_LIVE_INTEGRATION=true REQUIRE_ONBOARDING_TEST_INTEGRATION=true \
  ONBOARDING_TEST_API_URL=http://127.0.0.1:4173 \
  REQUIRE_AGENT_TENANT_TESTS=true node --test-concurrency=1 --import tsx --test-reporter=tap --test test/v2-live-authenticated.test.mjs \
  test/agent-automation-tenant-isolation.live.test.mjs \
  test/onboarding-server-boundary.test.mjs test/tenant-context-client-contract.test.mjs \
  test/v2-tenant-context.test.mjs test/v2-runtime-boundary.test.mjs \
  test/v2-ellie-context-builder.test.mjs test/ellie-inference-boundary.test.mjs \
  test/ellie-learning-retrieval.test.mjs test/customer-operational-issue.test.mjs test/v2-ellie-tenant-isolation.test.mjs | tee /tmp/peekaboo-main.tap
node scripts/ci/assert-complete-tap.mjs /tmp/peekaboo-main.tap
fi

# Migration 203 tenant-access hardening acceptance and the Ellie generation
# authorisation boundary. Both suites are credential-gated, create only
# synthetic identities and organisations inside the isolated Peekaboo
# project, and remove every fixture afterwards. The migration 203 suite
# drives PostgREST directly with real user tokens, because the bypass that
# migration closes was reachable only through PostgREST.
#
# The suites identify their target project explicitly and read only the
# SUPABASE_TEST_* variables, so a generic application credential can never
# redirect a destructive test to another project. The TAP output is
# captured and inspected afterwards: a skipped suite is never reported as
# a successful authenticated verification.
env SUPABASE_TEST_URL="$test_url" SUPABASE_TEST_ANON_KEY="$test_anon" \
  SUPABASE_TEST_SERVICE_ROLE_KEY="$test_service" SUPABASE_TEST_PROJECT_REF="$test_ref" \
  REQUIRE_MIGRATION_203_TESTS=true \
  REQUIRE_ELLIE_GENERATION_AUTHORIZATION_TESTS=true \
  node --test-concurrency=1 --import tsx --test-reporter=tap --test \
  test/migration-203-tenant-access-hardening.live.test.mjs \
  test/v2-ellie-generation-authorization.live.test.mjs | tee /tmp/m203-authenticated.tap
node scripts/ci/assert-complete-tap.mjs /tmp/m203-authenticated.tap
for evidence in \
  'check 1' \
  'check 8' \
  'an authorised generation saves both conversation turns without shared writes' \
  'a VIEWER actor holds recommendation.read but cannot generate' \
  'the denial occurs before inference, recommendation persistence and conversation writes'
do
  grep -qE "^[[:space:]]*ok [0-9]+ - .*${evidence}" /tmp/m203-authenticated.tap || {
    echo "Authenticated verification did not report a passing test matching '${evidence}'." >&2
    exit 1
  }
done

# The customer, equipment, quote and payment journeys, through a real browser.
if [[ "${SUPABASE_TEST_MODE:-hosted}" == isolated ]]; then
  env "${party_test_env[@]}" \
    node --import tsx --test-reporter=tap --test test/party-relationship-api.live.test.mjs | tee /tmp/peekaboo-party.tap
  node scripts/ci/assert-complete-tap.mjs /tmp/peekaboo-party.tap
  # The whole payment journey with a simulated provider: pending, failed, duplicate, reversed, fees and separation.
  env "${party_test_env[@]}" \
    node --import tsx --test-reporter=tap --test test/payment-journey.live.test.mjs | tee /tmp/payment-journey.tap
  node scripts/ci/assert-complete-tap.mjs /tmp/payment-journey.tap
  # One repair followed to the end: Ellie notices, prepares, waits for approval and checks what became of it.
  env "${party_test_env[@]}" REQUIRE_LIVE_INTEGRATION=true \
    node --import tsx --test-reporter=tap --test test/ellie-closes-the-loop.live.test.mjs | tee /tmp/ellie-loop.tap
  node scripts/ci/assert-complete-tap.mjs /tmp/ellie-loop.tap
  # An approved visit: asked for, approved by a colleague, sent, and followed until the job and its alert are closed.
  env "${party_test_env[@]}" REQUIRE_LIVE_INTEGRATION=true \
    node --import tsx --test-reporter=tap --test test/ellie-books-a-visit.live.test.mjs | tee /tmp/ellie-visit.tap
  node scripts/ci/assert-complete-tap.mjs /tmp/ellie-visit.tap
  # The whole loop with a visit that fails: nothing counts as solved until the repair, the money and the equipment agree.
  env "${party_test_env[@]}" REQUIRE_LIVE_INTEGRATION=true \
    node --import tsx --test-reporter=tap --test test/ellie-sees-a-job-through.live.test.mjs | tee /tmp/ellie-job.tap
  node scripts/ci/assert-complete-tap.mjs /tmp/ellie-job.tap
  # A solar installer, a distributor and a business using all six models, from the first enquiry to the warranty swap.
  env "${party_test_env[@]}" REQUIRE_LIVE_INTEGRATION=true \
    node --import tsx --test-reporter=tap --test test/business-journeys.live.test.mjs | tee /tmp/business-journeys.tap
  node scripts/ci/assert-complete-tap.mjs /tmp/business-journeys.tap
fi

[[ "$(git rev-parse HEAD)" == "$GITHUB_SHA" ]]
printf 'Signed-in acceptance (%s) completed for exact commit %s\n' "${SUPABASE_TEST_MODE:-hosted}" "$GITHUB_SHA"
