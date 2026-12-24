import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import worker, {SOURCE, collect} from './worker.mjs';

const schema = readFileSync(new URL('./migrations/0001_staging.sql', import.meta.url), 'utf8');
function database(t) {
  const sql = new DatabaseSync(':memory:');
  sql.exec(schema);
  t.after(() => sql.close());
  const db = {
    prepare(query) {
      return {bind(...values) {
        return {
          first: () => sql.prepare(query).get(...values),
          run: () => ({success: true, meta: sql.prepare(query).run(...values)}),
        };
      }};
    },
    batch(statements) {
      sql.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.run());
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return {sql, env: {ELLIE_PUBLIC_COLLECTOR_ENABLED: 'true', OBSERVATIONS: db}};
}
const payload = (value = null) => JSON.stringify([{page: 1, sourceid: '2'}, [
  {countryiso3code: 'ZMB', indicator: {id: 'EG.ELC.ACCS.ZS'}, date: '2025', value},
  {countryiso3code: 'ZMB', indicator: {id: 'EG.ELC.ACCS.ZS'}, date: '2024', value: 53.6},
]]);
function response(body = payload(), {url = SOURCE.url, status = 200, headers = {'content-type': 'application/json'}} = {}) {
  const res = new Response(body, {status, headers});
  Object.defineProperty(res, 'url', {value: url});
  return res;
}
const digest = text => createHash('sha256').update(text).digest('hex');
const clock = () => new Date('2026-12-12T16:00:00.000Z');
const stored = sql => sql.prepare('SELECT * FROM public_observations ORDER BY fetched_at, idempotency_key').all();

test('disabled and misconfigured launch fail closed before any network call', async () => {
  const noFetch = () => assert.fail('must not fetch');
  assert.equal(await collect({}, {fetchSource: noFetch}), 'disabled');
  await assert.rejects(collect({ELLIE_PUBLIC_COLLECTOR_ENABLED: 'true'}, {fetchSource: noFetch}),
    /OBSERVATION_STORE_UNAVAILABLE/);
  for (const method of ['GET', 'POST']) {
    const result = await worker.fetch(new Request('https://example.test/collect?url=foreign', {method}));
    assert.equal(result.status, 404);
  }
});

test('records exact public source evidence, follows validators, dedupes replay and keeps revisions', async t => {
  const {env, sql} = database(t);
  const dated = 'Thu, 10 Dec 2026 10:00:00 GMT';
  assert.equal(await collect(env, {now: clock, fetchSource: (url, request) => {
    assert.equal(url, SOURCE.url);
    assert.equal(request.method, 'GET');
    assert.equal(request.redirect, 'manual');
    assert.equal(request.headers.has('Authorization'), false);
    return response(payload(), {headers: {'content-type': 'application/json;charset=utf-8', etag: '"v1"', 'last-modified': dated}});
  }}), 'recorded');
  const [first] = stored(sql);
  assert.equal(first.text, payload());
  assert.equal(first.fetched_at, clock().toISOString());
  assert.equal(first.content_hash, digest(payload()));
  assert.equal(first.idempotency_key, digest(JSON.stringify([SOURCE.id, SOURCE.url, first.content_hash])));
  assert.equal(await collect(env, {fetchSource: (_url, {headers}) => {
    assert.equal(headers.get('if-none-match'), '"v1"');
    assert.equal(headers.get('if-modified-since'), dated);
    return response(null, {status: 304});
  }}), 'not-modified');
  assert.equal(await collect(env, {fetchSource: () => response()}), 'unchanged');
  assert.equal(await collect(env, {fetchSource: () => response(payload(56))}), 'recorded');
  assert.equal(stored(sql).length, 2);
});

test('rejects changed source, redirects, unrequested 304, HTTP errors, oversized and wrong shapes without writes', async t => {
  const {env, sql} = database(t);
  for (const [bad, error] of [
    [response(payload(), {status: 301}), /SOURCE_HTTP_DENIED/],
    [response(payload(), {url: 'https://example.test/'}), /SOURCE_HTTP_DENIED/],
    [response(null, {status: 304}), /SOURCE_UNSOLICITED_304/],
    [response(null, {status: 429}), /SOURCE_HTTP_DENIED/],
    [response('content', {headers: {'content-type': 'text/html'}}), /SOURCE_MEDIA_DENIED/],
    [response('a'.repeat(16_385)), /SOURCE_SIZE_DENIED/],
    [response(payload(), {headers: {'content-type': 'application/json', 'content-length': '16385'}}), /SOURCE_SIZE_DENIED/],
    [response('{}'), /SOURCE_SHAPE_DENIED/],
    [response(payload().replace('ZMB', 'KEN')), /SOURCE_SHAPE_DENIED/],
    [response(payload(133)), /SOURCE_SHAPE_DENIED/],
    [response('<bad json>'), /SOURCE_INVALID_JSON/],
    [response(new Uint8Array([255])), /encoded data/],
  ]) {
    await assert.rejects(collect(env, {fetchSource: () => bad}), error);
  }
  assert.deepEqual(stored(sql), []);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM source_cursor').get().n, 0);
});

test('conditional cursor cannot move if its transaction fails', async t => {
  const {env, sql} = database(t);
  await collect(env, {now: clock, fetchSource: () => response(payload(), {headers: {'content-type': 'application/json', etag: '"v1"'}})});
  sql.exec("CREATE TRIGGER fail_cursor BEFORE UPDATE ON source_cursor BEGIN SELECT RAISE(ABORT, 'cursor failure'); END;");
  await assert.rejects(collect(env, {now: clock, fetchSource: () => response(payload(56))}), /cursor failure/);
  assert.equal(stored(sql).length, 1);
  assert.equal(sql.prepare('SELECT etag FROM source_cursor').get().etag, '"v1"');
});

test('scheduled entry point runs same path; logs only its outcome and throws sanitized failure', async t => {
  const {env, sql} = database(t);
  t.mock.method(globalThis, 'fetch', () => response());
  const info = t.mock.method(console, 'log', () => {});
  await worker.scheduled({}, env);
  assert.equal(stored(sql).length, 1);
  assert.deepEqual(info.mock.calls.map(call => call.arguments), [['ellie-public-collector', 'recorded']]);
  await assert.rejects(worker.scheduled({}, {ELLIE_PUBLIC_COLLECTOR_ENABLED: 'true'}), /^Error: ELLIE_PUBLIC_COLLECTION_FAILED$/);
});

test('staged bytes become attributed Ellie review evidence without inventing a missing observation', async t => {
  const {env, sql} = database(t);
  const {readStagedElectricityAccess} = await import('../../enerlectra-core/src/domain/intelligence/external/world-bank-staged-evidence.mjs');
  await collect(env, {fetchSource: () => response(), now: clock});
  const [row] = stored(sql);
  const review = readStagedElectricityAccess(row);
  assert.equal(review.reviewRequired, true);
  assert.equal(review.sourceId, SOURCE.id);
  assert.equal(review.url, SOURCE.url);
  assert.equal(review.retrievedAt, clock().toISOString());
  assert.equal(review.revision, row.idempotency_key);
  assert.deepEqual(review.evidence.map(({referenceYear, value, unit, locator}) => [referenceYear, value, unit, locator]), [
    ['2025', null, 'percent_of_population', '/1/0/value'],
    ['2024', 53.6, 'percent_of_population', '/1/1/value'],
  ]);
  assert.throws(() => readStagedElectricityAccess({...row, text: row.text.replace('53.6', '99')}), /DIGEST_INVALID/);
});
