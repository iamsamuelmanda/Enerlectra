import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createClient } from '@supabase/supabase-js';
import { createBoundedFetch } from '../server/src/platform/supabase/bounded-fetch.ts';
import { createTenantContextResolver, TenantContextError } from '../server/src/platform/tenant/resolver.ts';

const limits = { firstRead: 80, secondRead: 160, write: 120, body: 1000 };

async function withServer(handle, run) {
  const seen = [];
  const server = createServer((req, res) => { seen.push(req.method); handle(seen.length, res); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { return await run('http://127.0.0.1:' + server.address().port, seen); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
const answer = res => { res.setHeader('Content-Type', 'application/json'); res.end('[{"id":"a"}]'); };

test('a read whose reply is lost is asked again and succeeds', () => withServer((n, res) => { if (n > 1) answer(res); }, async (url, seen) => {
  const db = createClient(url, 'key', { global: { fetch: createBoundedFetch(fetch, limits) } });
  const { data, error } = await db.from('organizations').select('id');
  assert.equal(error, null);
  assert.deepEqual(data, [{ id: 'a' }]);
  assert.deepEqual(seen, ['GET', 'GET']);
}));

test('a change whose reply is lost fails and is never sent twice', () => withServer(() => {}, async (url, seen) => {
  const db = createClient(url, 'key', { global: { fetch: createBoundedFetch(fetch, limits) } });
  const { error } = await db.from('organizations').insert({ id: 'a' });
  assert.ok(error);
  assert.deepEqual(seen, ['POST']);
}));

test('a read that is never answered stops after two tries', () => withServer(() => {}, async (url, seen) => {
  const db = createClient(url, 'key', { global: { fetch: createBoundedFetch(fetch, limits) } });
  assert.ok((await db.from('organizations').select('id')).error);
  assert.deepEqual(seen, ['GET', 'GET']);
}));

test('a caller that cancels is not asked again', () => withServer(() => {}, async (url, seen) => {
  const control = new AbortController();
  setTimeout(() => control.abort(), 30);
  await assert.rejects(createBoundedFetch(fetch, limits)(url, { signal: control.signal }), { name: 'AbortError' });
  assert.deepEqual(seen, ['GET']);
}));

test('an unanswered sign-in check is not reported as signed out', () => withServer(() => {}, async url => {
  const db = createClient(url, 'key', { auth: { persistSession: false }, global: { fetch: createBoundedFetch(fetch, limits) } });
  const resolver = createTenantContextResolver(db);
  await assert.rejects(resolver.resolve({ accessToken: 'token', correlationId: 'c', requestId: 'r', source: 'HTTP' }), error => {
    assert.ok(!(error instanceof TenantContextError));
    assert.match(error.message, /Sign-in check unavailable/);
    return true;
  });
}));

test('Ellie calls a read that ran out of time temporary, and does not start it all over again', () => withServer(() => {}, async (url, seen) => {
  const { readOrganizationData } = await import('../server/src/platform/intelligence/organization-read-recovery.ts');
  const db = createClient(url, 'key', { global: { fetch: createBoundedFetch(fetch, limits) } });
  await assert.rejects(readOrganizationData('snapshot', async () => {
    const { data, error } = await db.from('customers').select('id');
    if (error) throw error;
    return data;
  }, async () => { assert.fail('the read was already asked twice'); }), { diagnosticCode: 'READ_TIMED_OUT', retryable: true });
  assert.deepEqual(seen, ['GET', 'GET']);
}));
