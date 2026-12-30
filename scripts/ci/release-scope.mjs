#!/usr/bin/env node
// Could this release change the database, sign-in, who may see which business, or who may approve what?
// If so, the hosted Peekaboo check must pass as well.
//
// The answer is yes unless every changed file is on the short list below of things that cannot. There is no list
// of permission files to keep up to date: permission checks live all over the server, so all of it counts, and so
// does any file or folder nobody has thought about yet.
//
// The comparison starts from the last commit whose release checks passed, not from the last push: a database
// change in a release that failed must still be checked in the next one. Any doubt answers yes.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const RELEASE_BRANCH = 'prepare/current-platform-clean-history-24dec';
const HARMLESS = [
  // Words and pictures. SQL kept beside the documents is not on this list.
  /^docs\/.+\.(md|png|svg|jpe?g|pdf|html)$/, /^[^/]+\.md$/, /^client\/.+\.md$/, /^website\/.+\.(html|css|svg|png|mp4|md|txt|xml)$/,
  // Tests and browser checks that no signed-in check relies on.
  /^(test|client\/test)\/[^/]+\.test\.(mjs|ts)$/, /^scripts\/ci\/[a-z-]+-browser-check\.mjs$/, /^scripts\/ci\/home-centric-navigation-check\.mjs$/,
  // Screens. The server decides what a person may do; a screen only shows it. Sign-in screens are taken back below.
  /^client\/src\/.+\.(tsx?|css|svg|png|jpe?g|webp)$/, /^client\/public\/.+\.(svg|png|jpe?g|webp|ico)$/,
];
const NEVER_HARMLESS = [
  /\.live\.test\.mjs$/, /^test\/(security|protected-payment|test-database|release-checks|api-rate-limit|rate-limit|tenant|v2-tenant|agent-runtime-authorization|agent-approval)[^/]*$/,
  /^client\/src\/(features\/auth|contexts?|hooks|lib|utils|services)\//,
  /^client\/src\/.*(auth|sign-?in|sign-?up|sign-?out|log-?in|password|session|security|invit|permission|approv|member|role|tenant|protected|onboard|organi[sz]ation|App\.tsx|main\.tsx)/i,
];
const SIGN_IN_CODE = /\.auth\.[a-zA-Z]|@supabase\/|supabaseClient|accessToken|access_token|x-organization-id/i;

// `text` is the whole file, before and after the change.
export function hostedCheckReasons(changes) {
  if (!Array.isArray(changes) || !changes.length) return ['the changes could not be listed'];
  return changes.filter(({ path, text, lines }) => {
    // Adding a test to the project's list of tests changes nothing that runs in production.
    if (path === 'package.json') return !lines || lines.split('\n').some(line => !/^[+-]\s*"test": "/.test(line));
    if (!HARMLESS.some(p => p.test(path)) || NEVER_HARMLESS.some(p => p.test(path))) return true;
    return path.startsWith('client/src/') && SIGN_IN_CODE.test(text ?? '');
  }).map(({ path }) => path);
}

export function changesSince(base, head, git = args => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] })) {
  git(['merge-base', '--is-ancestor', base, head]);
  // ACDMRTUXB in full: an added file has no "before", a deleted one no "after".
  const fields = git(['diff', '--no-renames', '--name-status', '-z', base, head]).split('\0').filter(Boolean);
  const changes = [];
  for (let i = 0; i < fields.length; i += 2) {
    const [status, path] = [fields[i], fields[i + 1]];
    changes.push({ path,
      text: (status === 'A' ? '' : git(['show', base + ':' + path])) + (status === 'D' ? '' : git(['show', head + ':' + path])),
      lines: git(['diff', '--no-renames', '--unified=0', base, head, '--', path]).split('\n').filter(line => /^[+-](?![+-]{2} )/.test(line)).join('\n') });
  }
  return changes;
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
  console.log(reasons.length ? 'The hosted Peekaboo check is required because of:\n  ' + reasons.join('\n  ') : 'Only screens, documents or tests changed: the hosted Peekaboo check is not needed.');
  appendFileSync(process.env.GITHUB_OUTPUT, 'hosted=' + (reasons.length ? 'required' : 'not-needed') + '\n');
}
