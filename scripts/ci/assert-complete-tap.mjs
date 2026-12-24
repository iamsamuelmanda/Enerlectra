#!/usr/bin/env node
// Verify Node's complete TAP summary and actual directives, rather than
// treating a successful '# skipped 0' tally as a skip. Never print test output.
import { readFileSync } from 'node:fs';

const path = process.argv[2];
if (!path) throw new Error('TAP file required');
const tap = readFileSync(path, 'utf8');
const counts = {};
for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
  const matches = [...tap.matchAll(new RegExp('^# ' + key + ' (\\d+)\\s*$', 'gm'))];
  if (matches.length !== 1) throw new Error('TAP requires exactly one complete ' + key + ' tally');
  counts[key] = Number(matches[0][1]);
  if (!Number.isSafeInteger(counts[key])) throw new Error('Invalid TAP tally');
}
if (counts.tests < 1 || counts.pass !== counts.tests || counts.fail !== 0 || counts.cancelled !== 0 || counts.skipped !== 0 || counts.todo !== 0) {
  throw new Error('Required TAP suite was incomplete: ' + JSON.stringify(counts));
}
if (/^\s*(?:not\s+)?ok\s+\d+\b[^\r\n]*#\s*(?:SKIP|TODO)\b/im.test(tap)) {
  throw new Error('Required TAP suite has a skipped or todo test directive');
}
console.log(`Complete TAP suite verified: ${counts.pass}/${counts.tests} passed, zero skips.`);
