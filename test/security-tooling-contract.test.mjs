import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { canProvisionProtectedBrowser, waitForWorkspaceSignInForm } from './helpers/native-support-browser.mjs';

const ci = readFileSync(new URL('../.gitlab-ci.yml', import.meta.url), 'utf8');
const gitleaks = readFileSync(new URL('../.gitleaks.toml', import.meta.url), 'utf8');

test('the signed-in Support browser may install dependencies only in the two protected main jobs', () => {
  const allowed = { container: true, uid: 0, branch: 'main', protectedRef: 'true',
    distro: 'ID=debian\nVERSION_CODENAME=bookworm', job: 'authenticated-live-gates' };
  assert.equal(canProvisionProtectedBrowser(allowed), true);
  assert.equal(canProvisionProtectedBrowser({ ...allowed, job: 'authenticated-candidate-gates' }), true);
  for (const denied of [
    { container: false }, { uid: 1000 }, { branch: 'feature/support' },
    { branch: undefined }, { protectedRef: 'false' }, { job: 'client-checks' },
    { distro: 'ID=debian\nVERSION_CODENAME=trixie' }, { distro: 'ID=ubuntu\nVERSION_CODENAME=bookworm' },
  ]) {
    assert.equal(canProvisionProtectedBrowser({ ...allowed, ...denied }), false);
  }
});

test('security scanners are pinned by version and image digest', () => {
  for (const pinned of [
    'zricethezav/gitleaks:v8.30.1@sha256:',
    'semgrep/semgrep:1.188.0@sha256:',
    'aquasec/trivy:0.77.0@sha256:',
    'zaproxy/zap-stable:2.17.1@sha256:',
  ]) {
    assert.ok(ci.includes(pinned), `missing pinned scanner image: ${pinned}`);
  }
});

test('secret-history scan scans only the pipeline commits and needs no allowlist', () => {
  assert.match(ci, /secret-history-scan:/);
  assert.match(ci, /GIT_DEPTH: "0"/);
  assert.match(ci, /CI_MERGE_REQUEST_DIFF_BASE_SHA/);
  assert.match(ci, /CI_COMMIT_BEFORE_SHA/);
  assert.match(ci, /gitleaks detect --source \. --config \.gitleaks\.toml --redact/);
  assert.match(ci, /--log-opts=\$\{range\}/);
  assert.match(ci, /full reachable history/);
  assert.doesNotMatch(ci, /HEAD~1\.\.HEAD/);
  assert.match(gitleaks, /\[extend\]/);
  assert.match(gitleaks, /useDefault = true/);
  assert.match(gitleaks, /enerlectra-hardcoded-admin-key/);
  assert.doesNotMatch(gitleaks, /\[\[allowlists\]\]/);
});

test('the secret scans cannot be weakened into failing open', () => {
  const baseline = ci.slice(ci.indexOf('secret-history-scan:'), ci.indexOf('secret-candidate-scan:'));
  const candidate = ci.slice(ci.indexOf('secret-candidate-scan:'), ci.indexOf('sast-semgrep:'));

  // Both scans run the same pinned scanner and the same configuration.
  for (const job of [baseline, candidate]) {
    assert.match(job, /zricethezav\/gitleaks:v8\.30\.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f/);
    assert.match(job, /--config \.gitleaks\.toml --redact/);
    assert.doesNotMatch(job, /allow_failure: true/);
    assert.doesNotMatch(job, /\|\| true/);
    assert.doesNotMatch(job, /--exit-code 0/);
    assert.doesNotMatch(job, /gitleaks:allow/);
    assert.doesNotMatch(job, /--exclude-path/);
    assert.doesNotMatch(job, /\.gitleaksignore/);
  }

  // The candidate scan is additive: it always scans the commits the candidate
  // introduces, including on a newly created branch where no before-SHA exists.
  assert.match(candidate, /git merge-base/);
  assert.match(candidate, /--log-opts="\$\{range\}"/);

  // The rules themselves must not be relaxed.
  assert.match(gitleaks, /useDefault = true/);
  assert.match(gitleaks, /id = "enerlectra-hardcoded-admin-key"/);
  assert.doesNotMatch(gitleaks, /\[\[allowlists\]\]/);
  assert.doesNotMatch(gitleaks, /gitleaks:allow/);
  assert.doesNotMatch(gitleaks, /path\s*=\s*"/);
});

test('SAST fails on ERROR findings without excluding retired prototype files', () => {
  assert.match(ci, /sast-semgrep:/);
  assert.match(ci, /--severity ERROR --error/);
  assert.doesNotMatch(ci, /--exclude test-production\.js/);
  assert.doesNotMatch(ci, /--exclude test-database-security-simple\.js/);
});

test('dependency scan reports high or critical fixed vulnerabilities without weakening npm audit', () => {
  assert.match(ci, /dependency-vulnerability-scan:/);
  const trivy = ci.slice(ci.indexOf('dependency-vulnerability-scan:'), ci.indexOf('dast-zap-baseline:'));
  assert.match(trivy, /allow_failure: true/);
  assert.match(trivy, /resource_group: enerlectra-trivy-db/);
  assert.match(trivy, /- sh scripts\/ci\/trivy-dependency-scan\.sh/);
  const command = readFileSync(new URL('../scripts/ci/trivy-dependency-scan.sh', import.meta.url), 'utf8');
  assert.match(command, /trivy fs --scanners vuln --severity HIGH,CRITICAL --exit-code 1 --ignore-unfixed/);
  assert.match(command, /set -eu/);
  assert.match(command, /trap 'rm -rf -- "\$scan_tmp"' EXIT/);
  assert.doesNotMatch(command, /--skip-db-update|trivy[^\\\n]*\|\| true/);
  const audit = ci.slice(ci.indexOf('security-audit:'), ci.indexOf('secret-history-scan:'));
  assert.doesNotMatch(audit, /allow_failure: true/);
});

test('DAST is manual, main-only, allowlisted and cannot weaken the required live gate', () => {
  assert.match(ci, /dast-zap-baseline:/);
  assert.match(ci, /DAST_TARGET_URL/);
  assert.match(ci, /DAST_ALLOWED_HOST/);
  const zap = ci.slice(ci.indexOf('dast-zap-baseline:'), ci.indexOf('authenticated-live-gates:'));
  assert.match(zap, /Refusing to scan a production host/);
  assert.match(zap, /app\.enerlectra\.com/);
  assert.match(zap, /DAST_ALLOWED_HOST must name the single approved non-production host/);
  const liveGate = ci.slice(ci.indexOf('authenticated-live-gates:'), ci.indexOf('authenticated-candidate-gates:'));
  assert.match(liveGate, /allow_failure: false/);
});

test('CSP removes unsafe-eval and locks down object, base, form and framing', () => {
  for (const file of ['vercel.json', 'client/vercel.json', 'website/vercel.json']) {
    const config = JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
    const policy = config.headers
      .flatMap((entry) => entry.headers)
      .find((header) => header.key === 'Content-Security-Policy')?.value;
    assert.ok(policy, `${file} has no CSP`);
    assert.doesNotMatch(policy, /'unsafe-eval'/, `${file} still allows unsafe-eval`);
    assert.match(policy, /object-src 'none'/);
    assert.match(policy, /base-uri 'self'/);
    assert.match(policy, /form-action 'self'/);
    assert.match(policy, /frame-ancestors 'none'/);
  }
});

test('retired blockchain and Anthropic architecture is absent', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const retired of ['ethers', 'web3', 'hardhat', '@anthropic-ai/sdk', '@nomicfoundation/hardhat-toolbox']) {
    assert.equal(deps[retired], undefined, `${retired} is still a dependency`);
  }
  for (const retiredPath of [
    '../server/src/controllers/simulation.controller.ts',
    '../server/src/routes/simulation.ts',
    '../contracts/EnergyToken.sol',
    '../contracts/EnergyTrading.sol',
    '../hardhat.config.cjs',
    '../artifacts',
    '../cache/solidity-files-cache.json',
  ]) {
    assert.equal(existsSync(new URL(retiredPath, import.meta.url)), false, `${retiredPath} still exists`);
  }
  const compose = readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(compose, /ANTHROPIC_API_KEY/);
});


test('GitHub protected acceptance only releases isolated test secrets after exact normal checks', () => {
  const workflow = readFileSync(new URL('../.github/workflows/candidate-ci.yml', import.meta.url), 'utf8');
  const gate = workflow.slice(workflow.indexOf('  authenticated-peekaboo:'));
  const script = readFileSync(new URL('../scripts/ci/github-peekaboo-acceptance.sh', import.meta.url), 'utf8');
  assert.match(gate, /github\.ref_protected == true/);
  assert.match(gate, /refs\/heads\/prepare\/current-platform-clean-history-24dec/);
  assert.match(gate, /vars\.PEEKABOO_GATES_ENABLED == 'true'/);
  assert.match(gate, /environment: peekaboo-verification/);
  assert.match(gate, /needs\.release-scope\.outputs\.hosted == 'required'/);
  for (const job of ['root-tests','core-checks','client-checks','security-audit','secret-candidate-scan','secret-history-scan','sast-semgrep','snapshot-secret-scan','isolated-signed-in','release-scope']) assert.match(gate, new RegExp('needs:.*' + job));
  assert.doesNotMatch(workflow.slice(0, workflow.indexOf('  authenticated-peekaboo:')), /secrets\.PEEKABOO/);
  assert.match(script, /nbtsjtemfvnrnohmbzie\.supabase\.co/);
  assert.match(script, /GITHUB_REF_PROTECTED/);
  assert.match(script, /GITHUB_SHA/);
  assert.match(script, /claims\.role !== 'service_role'/);
  assert.match(script, /sb_secret_/);
  assert.match(script, /\/auth\/v1\/admin\/users/);
  assert.match(script, /redirect: 'error'/);
  assert.doesNotMatch(gate, /VITE_[A-Z_]*SERVICE_ROLE/);
  assert.doesNotMatch(gate.split('      - name: Verify the exact candidate')[0], /secrets\.PEEKABOO/);
  for (const suite of ['peekaboo-main', 'm203-authenticated', 'peekaboo-party']) {
    assert.ok(script.includes('node scripts/ci/assert-complete-tap.mjs /tmp/' + suite + '.tap'));
  }
  assert.doesNotMatch(script, /grep -qi? ["']# skip/i);
  assert.match(script, /m203-authenticated\.tap/);
});


test('frontend gate blocks an opaque Supabase server secret but allows the publishable key', () => {
  const root=mkdtempSync(join(tmpdir(), 'frontend-secret-fixture-'));
  try {
    const src=join(root,'src'),dist=join(root,'dist');
    mkdirSync(src);mkdirSync(dist);
    writeFileSync(join(src,'app.ts'),'export const visible = true;');
    const asset=join(dist,'app.js');
    const gate=new URL('../scripts/ci/frontend-security-gate.mjs', import.meta.url);
    const run=()=>spawnSync(process.execPath,[gate.pathname,dist,src],{encoding:'utf8'});
    writeFileSync(asset,'const key = "' + 'sb_' + 'publishable_' + 'fixture'.repeat(4) + '";');
    assert.equal(run().status,0);
    writeFileSync(asset,'const key = "' + 'sb_' + 'secret_' + 'fixture'.repeat(4) + '";');
    const result=run();
    assert.equal(result.status,1);
    assert.match(result.stderr,/Supabase server secret key pattern/);
    assert.doesNotMatch(result.stderr,/fixturefixture/);
  } finally { rmSync(root,{recursive:true,force:true}); }
});


test('protected TAP verifier rejects real skips and incomplete output, but accepts zero skips', () => {
  const root=mkdtempSync(join(tmpdir(), 'tap-gate-fixture-'));
  try {
    const path=join(root,'fixture.test.mjs'), tapPath=join(root,'result.tap');
    const check=new URL('../scripts/ci/assert-complete-tap.mjs', import.meta.url).pathname;
    const verify=tap=>{ writeFileSync(tapPath,tap); return spawnSync(process.execPath,[check,tapPath],{encoding:'utf8'}); };
    const run=source=>{
      writeFileSync(path,source);
      const env={...process.env}; delete env.NODE_TEST_CONTEXT;
      const result=spawnSync(process.execPath,['--test','--test-reporter=tap',path],{encoding:'utf8',env});
      assert.ok(result.stdout, result.stderr || 'missing TAP output');
      return result.stdout;
    };
    const passing=run(`import test from 'node:test'; test('runs',()=>{});`);
    assert.match(passing, /^# skipped 0$/m);
    assert.equal(verify(passing).status,0);
    const skipped=run(`import test from 'node:test'; test('runs',()=>{}); test('skips',{skip:true},()=>{});`);
    assert.match(skipped, /^# skipped 1$/m);
    assert.equal(verify(skipped).status,1);
    assert.equal(verify(passing.replace(/^# skipped 0$/m,'')).status,1);
    assert.equal(verify(passing.replace(/^ok 1.*$/m,'ok 1 - runs # SKIP actual directive')).status,1);
    assert.equal(verify(passing.replace(/^# pass 1$/m,'# pass 0')).status,1);
    const todo=run(`import test from 'node:test'; test('not complete',{todo:true},()=>{});`);
    assert.equal(verify(todo).status,1);
  } finally { rmSync(root,{recursive:true,force:true}); }
});


test('protected workspace browser waits for actual sign-in controls rather than window load', async () => {
  const waits=[], events=[];
  const control=name=>({waitFor:async options=>waits.push([name,options])});
  const page={
    on:(name)=>events.push('on:'+name),off:(name)=>events.push('off:'+name),
    goto:async (url,options)=>{assert.equal(url,'http://127.0.0.1:1111/signin');assert.equal(options.waitUntil,'commit');return {ok:()=>true};},
    getByLabel:(name,options)=>{assert.equal(options.exact,true);return control(name);},
    getByRole:(role,options)=>{assert.equal(role,'button');assert.equal(options.exact,true);return control(options.name);},
  };
  const result=await waitForWorkspaceSignInForm(page,'http://127.0.0.1:1111');
  assert.deepEqual(Object.keys(result),['email','password','submit']);
  assert.deepEqual(waits.map(x=>x[0]),['Email','Password','Sign in']);
  assert.ok(waits.every(x=>x[1].state==='visible'));
  assert.deepEqual(events,['on:requestfailed','off:requestfailed']);
  await assert.rejects(()=>waitForWorkspaceSignInForm({...page,goto:async()=>({ok:()=>false})},'http://127.0.0.1:1111'),/Sign-in form was not usable/);
  await assert.rejects(()=>waitForWorkspaceSignInForm({...page,getByLabel:()=>({waitFor:async()=>{throw new Error('not visible');}})},'http://127.0.0.1:1111'),/Sign-in form was not usable/);
});
