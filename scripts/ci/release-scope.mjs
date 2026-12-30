#!/usr/bin/env node
// Does this release touch the database or sign-in? If so, the hosted Peekaboo check must pass as well.
//
// The comparison starts from the last commit whose release checks passed, not from the last push: a database
// change in a release that failed must still be checked in the next one. Any doubt answers yes.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const RELEASE_BRANCH = 'prepare/current-platform-clean-history-24dec';
const PATHS = [
  /(^|\/)supabase\//, /\.sql$/i,
  // Who a request belongs to, and which business it may see.
  /^server\/src\/middleware\//, /^server\/src\/platform\/(supabase|tenant)\//, /^server\/src\/utils\/startup-validation\.ts$/,
  /^server\/src\/routes\/(onboarding|organizationMembers|organizationTeams)\.ts$/,
  /^client\/src\/features\/auth\//, /^client\/src\/lib\/supabase\.ts$/, /^client\/src\/hooks\/useAuth\.ts$/,
  /^client\/src\/pages\/(SignIn|PasswordReset|AcceptOrganizationInvitation)\.tsx$/,
  // The checks themselves.
  /^\.github\//, /^scripts\/ci\/(release-|github-peekaboo|isolated-stack|database-surface|assert-complete-tap)/, /^test\/support\//,
  /^test\/(migration-203|v2-ellie-generation-authorization|anonymous-table-access)[^/]*$/,
];
const SIGN_IN_CODE = /\.auth\.[a-zA-Z]|@supabase\//;

export function hostedCheckReasons(changes) {
  if (!Array.isArray(changes) || !changes.length) return ['the changes could not be listed'];
  return changes.filter(({ path, lines }) => PATHS.some(p => p.test(path)) ||
    // Documents and tests may mention sign-in code without changing it.
    (!/^(docs|test)\/|\.md$/.test(path) && SIGN_IN_CODE.test(lines))).map(({ path }) => path);
}

export function changesSince(base, head, git = args => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 })) {
  git(['merge-base', '--is-ancestor', base, head]);
  return git(['diff', '--no-renames', '--name-only', '-z', base, head]).split('\0').filter(Boolean).map(path => ({
    path, lines: git(['diff', '--no-renames', '--unified=0', base, head, '--', path]).split('\n').filter(line => /^[+-](?![+-]{2} )/.test(line)).join('\n'),
  }));
}

async function lastReleased() {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_RUN_ID } = process.env;
  const url = GITHUB_API_URL + '/repos/' + GITHUB_REPOSITORY + '/actions/workflows/candidate-ci.yml/runs?event=push&status=success&per_page=20&branch=' + encodeURIComponent(RELEASE_BRANCH);
  const response = await fetch(url, { headers: { authorization: 'Bearer ' + GITHUB_TOKEN, accept: 'application/vnd.github+json' }, redirect: 'error', signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error('the earlier releases could not be listed (HTTP ' + response.status + ')');
  const run = (await response.json()).workflow_runs.find(r => String(r.id) !== GITHUB_RUN_ID && r.head_branch === RELEASE_BRANCH && r.conclusion === 'success');
  if (!run || !/^[0-9a-f]{40}$/.test(run.head_sha)) throw new Error('no earlier release passed its checks');
  return run.head_sha;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let reasons;
  try {
    const base = await lastReleased();
    const changes = changesSince(base, process.env.GITHUB_SHA);
    console.log('Compared with the last release that passed: ' + base + ' (' + changes.length + ' files).');
    // The same commit checked again has nothing new in it.
    reasons = base === process.env.GITHUB_SHA ? [] : hostedCheckReasons(changes);
  } catch (error) {
    reasons = ['it is unclear what changed: ' + String(error.message).split('\n')[0]];
  }
  console.log(reasons.length ? 'The hosted Peekaboo check is required because of:\n  ' + reasons.join('\n  ') : 'No database or sign-in change: the hosted Peekaboo check is not needed.');
  appendFileSync(process.env.GITHUB_OUTPUT, 'hosted=' + (reasons.length ? 'required' : 'not-needed') + '\n');
}
