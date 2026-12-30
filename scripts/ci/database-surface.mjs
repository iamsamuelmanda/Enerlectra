#!/usr/bin/env node
// Compare what two databases offer: every table, column and function the app can reach.
//   database-surface.mjs save <file>      write the list for the database in SUPABASE_TEST_URL
//   database-surface.mjs compare <file>   fail if that database lacks anything in the list
// It reads the list of names only, never a record. It cannot see a changed rule or function body with the same
// name; the signed-in tests that follow it check how those behave.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { assertTestDatabase } from '../../test/support/test-database.mjs';

export function surfaceOf(spec) {
  const names = [];
  for (const [table, definition] of Object.entries(spec.definitions ?? {})) {
    names.push('table ' + table);
    for (const column of Object.keys(definition.properties ?? {})) names.push('column ' + table + '.' + column);
  }
  for (const [path, methods] of Object.entries(spec.paths ?? {})) {
    if (!path.startsWith('/rpc/')) continue;
    const body = methods.post?.parameters?.find(p => p.in === 'body');
    names.push('function ' + path.slice(5) + '(' + Object.keys(body?.schema?.properties ?? {}).sort().join(', ') + ')');
  }
  return names.sort();
}

export function compareSurfaces(expected, actual) {
  const has = new Set(actual), wanted = new Set(expected);
  return { missing: expected.filter(n => !has.has(n)), extra: actual.filter(n => !wanted.has(n)) };
}

async function read() {
  const url = process.env.SUPABASE_TEST_URL, key = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;
  assertTestDatabase(url);
  const response = await fetch(url + '/rest/v1/', { headers: { apikey: key, accept: 'application/openapi+json', ...(key.startsWith('sb_') ? {} : { authorization: 'Bearer ' + key }) }, redirect: 'error', signal: AbortSignal.timeout(60_000) });
  if (!response.ok) { await response.body?.cancel(); throw new Error('The database would not list its tables (HTTP ' + response.status + ').'); }
  const names = surfaceOf(await response.json());
  // An empty or partial list must not pass for a matching one.
  if (names.filter(n => n.startsWith('table ')).length < 100 || !names.some(n => n.startsWith('function '))) throw new Error('The list of tables is incomplete.');
  return names;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, file] = process.argv;
  if (mode === 'save') {
    const names = await read(); writeFileSync(file, JSON.stringify(names)); console.log(names.length + ' tables, columns and functions listed.');
  } else if (mode === 'compare') {
    const { missing, extra } = compareSurfaces(JSON.parse(readFileSync(file, 'utf8')), await read());
    if (extra.length) console.log('Also present there, not in this release: ' + extra.length + '\n  ' + extra.slice(0, 40).join('\n  '));
    if (missing.length) { console.error('Peekaboo is missing database changes in this release: ' + missing.length + '\n  ' + missing.slice(0, 60).join('\n  ')); process.exit(1); }
    console.log('Peekaboo has every table, column and function in this release.');
  } else throw new Error('Use save or compare.');
}
