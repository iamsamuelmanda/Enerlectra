import test from 'node:test';
import assert from 'node:assert/strict';
import { bearerSubject, rateLimitKey } from '../server/src/services/rateLimitKey.ts';

const token = sub => 'Bearer h.' + Buffer.from(JSON.stringify({ sub })).toString('base64url') + '.s';

test('two people behind the same Vercel edge address have separate allowances', () => {
  const edge = '76.76.21.9';
  assert.notEqual(rateLimitKey(token('person-a'), edge), rateLimitKey(token('person-b'), edge));
  assert.equal(rateLimitKey(token('person-a'), edge), rateLimitKey(token('person-a'), '76.76.21.10'), 'one person keeps one allowance across edges');
});

test('requests without a usable sign-in are counted by address', () => {
  assert.equal(rateLimitKey(undefined, '1.2.3.4'), 'address:1.2.3.4');
  assert.equal(rateLimitKey('Bearer not-a-jwt', '1.2.3.4'), 'address:1.2.3.4');
  assert.equal(rateLimitKey('Basic abc', '1.2.3.4'), 'address:1.2.3.4');
  assert.equal(rateLimitKey(token(''), '1.2.3.4'), 'address:1.2.3.4');
  assert.equal(bearerSubject(token('x'.repeat(201))), null, 'an oversized subject is ignored');
});

test('the API and AI limiters count per person', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../server/src/index.ts', import.meta.url), 'utf8');
  assert.equal((source.match(/keyGenerator: req => rateLimitKey\(req\.header\('authorization'\), req\.ip\)/g) || []).length, 2);
});
