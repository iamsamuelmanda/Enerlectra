import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changesSince, hostedCheckReasons } from '../scripts/ci/release-scope.mjs';
import { compareSurfaces, surfaceOf } from '../scripts/ci/database-surface.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const file = (path, text = 'const x = 1;') => ({ path, text, lines: '+' + text });

test('a change to sign-in, tenant access or approval permissions asks for the hosted check', () => {
  // The three routes a review found missing from an earlier list of files, and others like them.
  for (const path of ['server/src/routes/organizationContext.ts', 'server/src/routes/organizationSecurity.ts', 'server/src/routes/agentApprovals.ts',
    'server/src/middleware/auth.ts', 'server/src/platform/tenant/resolver.ts', 'server/src/routes/onboarding.ts', 'server/src/routes/organizationMembers.ts',
    'server/src/services/agentRuntimeAuthorization.ts', 'server/src/services/agentApprovalAvailability.ts', 'server/src/services/smallTeamSignoff.ts', 'server/src/index.ts',
    'client/src/pages/SignIn.tsx', 'client/src/lib/supabase.ts', 'client/src/components/ProtectedRoute.tsx', 'client/src/components/OrganizationApprovalsSettings.tsx',
    'supabase/v2/migrations/293_x.sql', 'docs/security/sql/fix.sql', 'package-lock.json', 'render.yaml',
    '.github/workflows/candidate-ci.yml', 'scripts/ci/release-scope.mjs', 'scripts/ci/release-verdict.sh', 'test/support/test-database.mjs',
    'test/migration-203-tenant-access-hardening.live.test.mjs']) {
    assert.ok(existsSync(join(root, path)) || path.includes('293_x') || path.includes('fix.sql'), path + ' has moved: check the rule still covers it');
    assert.deepEqual(hostedCheckReasons([file('client/src/index.css'), file(path)]), [path]);
  }
});

test('every server file asks for it, and so does anything unfamiliar', () => {
  const tracked = execFileSync('git', ['ls-files', 'server', 'supabase', 'enerlectra-core', 'workers', 'database'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  assert.ok(tracked.length > 400);
  assert.deepEqual(tracked.filter(path => !hostedCheckReasons([file(path)]).length), []);
  for (const path of ['server/src/routes/written-tomorrow.ts', 'new-folder/anything.ts', 'Dockerfile', 'client/vite.config.ts', 'client/package.json']) assert.equal(hostedCheckReasons([file(path)]).length, 1, path);
  assert.equal(hostedCheckReasons([]).length, 1, 'nothing listed is a doubt, and a doubt means yes');
});

test('screens, documents and tests do not, unless they hold sign-in code', () => {
  const harmless = [file('client/src/components/ProviderIcon.tsx'), file('client/src/components/connection-catalogue.css'), file('docs/a.md', 'client.auth.getUser()'), file('test/lazy-screen.test.mjs')];
  assert.deepEqual(hostedCheckReasons(harmless), []);
  // The sign-in code is elsewhere in the file, not in the changed lines.
  assert.equal(hostedCheckReasons([{ path: 'client/src/components/StockOperations.tsx', text: 'await supabase.auth.getSession()', lines: '+<p>Hi</p>' }]).length, 1);
  assert.deepEqual(hostedCheckReasons([{ path: 'package.json', text: '', lines: '-    "test": "a",\n+    "test": "a b",' }]), []);
  assert.deepEqual(hostedCheckReasons([{ path: 'package.json', text: '', lines: '+    "test": "a",\n+    "express": "9.0.0",' }]), ['package.json']);
});

test('changes are read from the last passed release, including deletions and moves', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-scope-'));
  const git = args => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const commit = (name, files) => { for (const [p, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), body); } git(['add', '-A']); git(['commit', '-qm', name]); return git(['rev-parse', 'HEAD']).trim(); };
  git(['init', '-q']);
  const released = commit('released', { 'server/src/middleware/auth.ts': 'a\n', 'client/src/a.css': 'a' });
  const failed = commit('a release that failed', { 'supabase/v2/migrations/1.sql': 'select 1;' });
  git(['mv', 'server/src/middleware/auth.ts', 'server/src/other.ts']); git(['commit', '-qm', 'move']);
  const head = commit('styles only', { 'client/src/a.css': 'b' });
  assert.deepEqual(hostedCheckReasons(changesSince(released, head, git)), ['server/src/middleware/auth.ts', 'server/src/other.ts', 'supabase/v2/migrations/1.sql'], 'the failed release is still covered');
  assert.deepEqual(hostedCheckReasons(changesSince(failed, head, git)), ['server/src/middleware/auth.ts', 'server/src/other.ts'], 'moving a file away counts');
  git(['checkout', '-q', '--orphan', 'other']); const stranger = commit('unrelated', { 'b.css': 'b' });
  assert.throws(() => changesSince(stranger, head, git), undefined, 'a release that is not an ancestor is a doubt');
});

test('a doubt about what changed asks for the hosted check', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'release-scope-')), 'out');
  const run = spawnSync(process.execPath, ['scripts/ci/release-scope.mjs'], { cwd: root, encoding: 'utf8',
    env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, GITHUB_API_URL: 'http://127.0.0.1:1', GITHUB_REPOSITORY: 'a/b', GITHUB_TOKEN: 'x', GITHUB_SHA: 'x' } });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(out, 'utf8'), 'hosted=required\n');
});

test('a release passes only with every check it needs', () => {
  const verdict = (...args) => spawnSync('bash', ['scripts/ci/release-verdict.sh', ...args], { cwd: root }).status === 0;
  assert.equal(verdict('success', 'success', 'required', 'success'), true);
  assert.equal(verdict('success', 'success', 'not-needed', 'skipped'), true);
  for (const args of [['failure', 'success', 'not-needed', 'skipped'], ['skipped', 'success', 'not-needed', 'skipped'], ['cancelled', 'success', 'required', 'success'],
    ['success', 'failure', '', 'skipped'], ['success', 'success', '', 'skipped'], ['success', 'success', 'required', 'skipped'],
    ['success', 'success', 'required', 'failure'], ['success', 'success', 'required', 'cancelled'], ['success', 'success', 'not-needed', 'failure']]) assert.equal(verdict(...args), false, args.join(' '));
});

test('a missing table, column or function is noticed', () => {
  const spec = { definitions: { sites: { properties: { id: {}, name: {} } } }, paths: { '/sites': {}, '/rpc/move_site': { post: { parameters: [{ in: 'body', schema: { properties: { p_to: {}, p_id: {} } } }] } } } };
  const full = surfaceOf(spec);
  assert.deepEqual(full, ['column sites.id', 'column sites.name', 'function move_site(p_id, p_to)', 'table sites']);
  assert.deepEqual(compareSurfaces(full, ['column sites.id', 'table sites', 'table later']), { missing: ['column sites.name', 'function move_site(p_id, p_to)'], extra: ['table later'] });
});

test('every release runs the signed-in tests and each deliberate fault, without secrets', () => {
  const workflow = readFileSync(join(root, '.github/workflows/candidate-ci.yml'), 'utf8');
  const job = workflow.slice(workflow.indexOf('  isolated-signed-in:'), workflow.indexOf('  release-scope:'));
  assert.match(job, /fault: \[none, tenant-isolation, action-integrity, anonymous-access\]/);
  assert.doesNotMatch(job, /secrets\.|environment:|continue-on-error|^    if:/m);
  assert.match(workflow.slice(workflow.indexOf('  release-verdict:')), /always\(\)[\s\S]*needs: \[isolated-signed-in, release-scope, authenticated-peekaboo\]/);
});
