import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changesSince, hostedCheckReasons } from '../scripts/ci/release-scope.mjs';
import { compareSurfaces, surfaceOf } from '../scripts/ci/database-surface.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const file = (path, lines = '+const x = 1;') => ({ path, lines });

test('a database or sign-in change asks for the hosted check', () => {
  for (const path of ['supabase/v2/migrations/293_x.sql', 'docs/security/sql/fix.sql', 'server/src/middleware/auth.ts', 'server/src/platform/tenant/resolver.ts',
    'server/src/routes/onboarding.ts', 'client/src/pages/SignIn.tsx', '.github/workflows/candidate-ci.yml', 'scripts/ci/release-verdict.sh', 'test/support/test-database.mjs']) {
    assert.deepEqual(hostedCheckReasons([file('client/src/index.css'), file(path)]), [path]);
  }
  assert.deepEqual(hostedCheckReasons([file('server/src/routes/new.ts', '+  await admin.auth.admin.createUser({})')]), ['server/src/routes/new.ts']);
  assert.deepEqual(hostedCheckReasons([file('package.json', '-    "@supabase/supabase-js": "2.0.0",')]), ['package.json']);
  assert.equal(hostedCheckReasons([]).length, 1, 'nothing listed is a doubt, and a doubt means yes');
  assert.deepEqual(hostedCheckReasons([file('client/src/components/ProviderIcon.tsx'), file('server/src/routes/ellie.ts'), file('docs/a.md', '+client.auth.getUser()')]), []);
});

test('changes are read from the last passed release, including deletions and moves', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-scope-'));
  const git = args => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const commit = (name, files) => { for (const [p, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), body); } git(['add', '-A']); git(['commit', '-qm', name]); return git(['rev-parse', 'HEAD']).trim(); };
  git(['init', '-q']);
  const released = commit('released', { 'server/src/middleware/auth.ts': 'a\n', 'a.css': 'a' });
  const failed = commit('a release that failed', { 'supabase/v2/migrations/1.sql': 'select 1;' });
  git(['mv', 'server/src/middleware/auth.ts', 'server/src/other.ts']); git(['commit', '-qm', 'move']);
  const head = commit('styles only', { 'a.css': 'b' });
  assert.deepEqual(hostedCheckReasons(changesSince(released, head, git)), ['server/src/middleware/auth.ts', 'supabase/v2/migrations/1.sql'], 'the failed release is still covered');
  assert.deepEqual(hostedCheckReasons(changesSince(failed, head, git)), ['server/src/middleware/auth.ts'], 'moving a file away counts');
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
