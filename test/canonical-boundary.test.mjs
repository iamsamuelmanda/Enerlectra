import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = process.cwd();
const read = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');

test('canonical server boundary uses canonical Supabase environment names only', () => {
  for (const relativePath of ['server/src/index.ts', 'server/src/platform/supabase/request-client.ts', '.env.example']) {
    const source = read(relativePath);
    assert.equal(source.includes('V2_SUPABASE_'), false);
    assert.equal(source.includes('VITE_V2_SUPABASE_'), false);
  }
  const requestClient = read('server/src/platform/supabase/request-client.ts');
  assert.ok(requestClient.includes('process.env.SUPABASE_URL'));
  assert.ok(requestClient.includes('process.env.SUPABASE_ANON_KEY'));
});

test('browser Supabase boundary contains only browser-safe credentials and no legacy domain helpers', () => {
  const source = read('client/src/lib/supabase.ts');
  assert.ok(source.includes('VITE_SUPABASE_URL'));
  assert.ok(source.includes('VITE_SUPABASE_PUBLISHABLE_KEY'));
  for (const forbidden of ['SERVICE_ROLE', 'SUPABASE_SERVICE_KEY', 'cluster_id', 'pcu', 'ledger', 'protocol', 'meter_readings']) {
    assert.equal(source.toLowerCase().includes(forbidden.toLowerCase()), false, `legacy or privileged client reference remains: ${forbidden}`);
  }
});

test('canonical action route has no direct database client or legacy environment dependency', () => {
  const source = read('server/src/routes/actions.ts');
  assert.equal(source.includes('V2_SUPABASE_'), false);
  assert.ok(source.includes('createRequestScopedSupabaseClient'));
  assert.equal(source.includes('createClient('), false);
});

test('CI live gates run only from protected main and retain isolated Peekaboo credentials', () => {
  const ci = read('.gitlab-ci.yml');
  assert.ok(ci.includes('CI_PIPELINE_SOURCE == "push" && $CI_COMMIT_BRANCH == "main"'));
  assert.ok(ci.includes('CI_PIPELINE_SOURCE == "push" && $CI_COMMIT_BRANCH == "docs/agentic-operating-model-architecture-review"'));
  assert.ok(ci.includes('CI_PIPELINE_SOURCE == "api" && $CI_COMMIT_BRANCH == "docs/agentic-operating-model-architecture-review"'));
  assert.ok(ci.includes('when: manual'));
  assert.equal(ci.includes('CI_MERGE_REQUEST_IID'), false);
  assert.equal(ci.includes('release/client-console-rewrite'), false);
  assert.ok(ci.includes('test/v2-live-authenticated.test.mjs'));
  for (const required of ['SUPABASE_TEST_URL', 'SUPABASE_TEST_ANON_KEY', 'SUPABASE_TEST_SERVICE_ROLE_KEY', 'SUPABASE_TEST_PROJECT_REF']) {
    assert.ok(ci.includes(required));
  }
  assert.ok(ci.includes('nbtsjtemfvnrnohmbzie'));
  assert.equal(ci.includes('mtyhzvkiuibigjximsix'), false);
  assert.equal(ci.includes('enerlectra-prod'), false);
});

test('the authenticated candidate gate cannot report a skipped suite as a passing verification', () => {
  const ci = read('.gitlab-ci.yml');

  // The candidate gate is the authenticated verification gate for a merge
  // candidate, so it may not fail open.
  const candidateGate = ci.slice(ci.indexOf('authenticated-candidate-gates:'));
  assert.match(candidateGate, /allow_failure: false/);
  assert.equal(candidateGate.includes('allow_failure: true'), false);

  // Both live suites are invoked with the explicitly identified test project
  // and with no generic application credential, so a destructive suite cannot
  // be redirected to another project by an ambient variable.
  const liveGate = ci.slice(ci.indexOf('authenticated-live-gates:'), ci.indexOf('authenticated-candidate-gates:'));
  for (const job of [liveGate, candidateGate]) {
    const marker = 'REQUIRE_MIGRATION_203_TESTS=true';
    const markerAt = job.indexOf(marker);
    assert.ok(markerAt > 0, 'the migration 203 acceptance suites must be invoked');
    const start = job.lastIndexOf('env SUPABASE_TEST_URL="$test_url"', markerAt);
    assert.ok(start > 0, 'the migration 203 invocation must set its own credentials');
    const end = job.indexOf('REQUIRE_ELLIE_GENERATION_AUTHORIZATION_TESTS=true', start);
    const envBlock = job.slice(start, end);
    const verifyBlock = job.slice(end, end + 3000);

    assert.match(envBlock, /SUPABASE_TEST_PROJECT_REF="\$test_ref"/);
    assert.doesNotMatch(envBlock, /SUPABASE_URL="/);
    assert.doesNotMatch(envBlock, /SUPABASE_ANON_KEY="/);
    assert.doesNotMatch(envBlock, /SUPABASE_SERVICE_ROLE_KEY="/);

    // A skipped suite must fail the job rather than be reported as a
    // successful authenticated verification.
    assert.match(verifyBlock, /--test-reporter=tap/);
    assert.match(verifyBlock, /# SKIP/);
    assert.match(
      verifyBlock,
      /skipped \$\{skip_count\} test\(s\)\. A skipped suite is not a passing verification\./,
    );
    assert.match(verifyBlock, /exit 1/);
    // The named acceptance checks must be present as passing tests, and the
    // pattern must be anchored at the start of the TAP line: an unanchored `ok`
    // also matches the tail of `not ok`, which would let a failed check be
    // reported as a passing verification.
    assert.match(verifyBlock, /grep -qE "\^\[\[:space:\]\]\*ok \[0-9\]\+ - \.\*\$\{evidence\}"/);
    assert.doesNotMatch(verifyBlock, /grep -qE "ok \[0-9\]\+/);
  }

  // The candidate gate's evidence is bound to the exact revision it verified.
  assert.match(candidateGate, /candidate_sha=\$\{CANDIDATE_SHA\}/);
  assert.match(candidateGate, /checked_out_sha=\$\(git rev-parse HEAD\)/);
  assert.match(candidateGate, /test "\$\(git rev-parse HEAD\)" = "\$CANDIDATE_SHA"/);
  assert.match(candidateGate, /Candidate SHA is not the current head of the specified MR\./);
});

test('Core package exports only reviewed public entrypoints and no internal source wildcard', () => {
  const pkg = JSON.parse(read('enerlectra-core/package.json'));
  assert.deepEqual(Object.keys(pkg.exports).sort(), [
    '.',
    './ai/capability-registry.js',
    './ai/ellie-reasoning.js',
    './ai/ellie.js',
    './ai/inference-adapter.js',
    './domain/intelligence/ellie-context.js',
  ].sort());
  assert.equal(Object.keys(pkg.exports).some((entry) => entry.includes('*')), false);
});

test('Core event persistence is injected and cannot bypass the trusted server boundary', () => {
  const store = read('enerlectra-core/src/core/eventing/event-store.ts');
  const publisher = read('enerlectra-core/src/core/eventing/event-publisher.ts');
  assert.ok(store.includes('export interface EventStore'));
  for (const forbidden of ['createClient', 'SUPABASE_SERVICE_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) assert.equal(store.includes(forbidden), false);
  assert.ok(publisher.includes('private readonly store: EventStore'));
  assert.ok(publisher.includes('TRUSTED_EVENT_CONTEXT_REQUIRED'));
  assert.equal(publisher.includes('static async publish'), false);
});

test('startup diagnostics probe canonical organization boundary, not retired economic tables', () => {
  const source = read('server/src/utils/startup-validation.ts');
  assert.ok(source.includes('SUPABASE_SERVICE_ROLE_KEY'));
  assert.ok(source.includes("from('organizations')"));
  for (const forbidden of ['pcu_balances', 'cluster_id', 'settlement', 'staking']) assert.equal(source.toLowerCase().includes(forbidden), false);
});
