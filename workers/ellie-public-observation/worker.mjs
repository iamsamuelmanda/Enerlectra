export const SOURCE = Object.freeze({
  id: 'world-bank-wdi-zmb-electricity-access',
  url: 'https://api.worldbank.org/v2/country/ZMB/indicator/EG.ELC.ACCS.ZS?format=json&per_page=5',
  mediaType: 'application/json',
});
const MAX_BYTES = 16 * 1024;
const encode = new TextEncoder();
const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  byte => byte.toString(16).padStart(2, '0')).join('');
const validETag = value => typeof value === 'string' && /^(?:W\/)?"[!#-~]{0,120}"$/.test(value);
const validModified = value => typeof value === 'string' && value.length < 64 &&
  Number.isFinite(Date.parse(value)) && new Date(value).toUTCString() === value;

async function evidenceBytes(response) {
  const size = response.headers.get('content-length');
  if (size !== null && (!/^\d+$/.test(size) || Number(size) > MAX_BYTES)) {
    await response.body?.cancel();
    throw new Error('SOURCE_SIZE_DENIED');
  }
  if (!response.body) throw new Error('SOURCE_BODY_MISSING');
  const reader = response.body.getReader();
  const bytes = new Uint8Array(MAX_BYTES);
  let cursor = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (cursor + value.byteLength > MAX_BYTES) {
        await reader.cancel();
        throw new Error('SOURCE_SIZE_DENIED');
      }
      bytes.set(value, cursor);
      cursor += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (cursor === 0) throw new Error('SOURCE_BODY_MISSING');
  return bytes.subarray(0, cursor);
}

function validateEvidence(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('SOURCE_INVALID_JSON'); }
  if (!Array.isArray(data) || data.length !== 2 || String(data[0]?.sourceid) !== '2' ||
      data[0]?.page !== 1 || !Array.isArray(data[1]) || data[1].length < 1 || data[1].length > 5 ||
      data[1].some(row => row?.countryiso3code !== 'ZMB' ||
        row.indicator?.id !== 'EG.ELC.ACCS.ZS' || typeof row.date !== 'string' || !/^\d{4}$/.test(row.date) ||
        !(row.value === null || (Number.isFinite(row.value) && row.value >= 0 && row.value <= 100))))
    throw new Error('SOURCE_SHAPE_DENIED');
}

export async function collect(env, {fetchSource = fetch, now = () => new Date()} = {}) {
  if (env.ELLIE_PUBLIC_COLLECTOR_ENABLED !== 'true') return 'disabled';
  const db = env.OBSERVATIONS;
  if (!db?.prepare || !db?.batch) throw new Error('OBSERVATION_STORE_UNAVAILABLE');
  const checkStartedAt = now().toISOString();
  const latest = await db.prepare('SELECT etag, last_modified FROM source_cursor WHERE source_id = ? AND url = ?')
    .bind(SOURCE.id, SOURCE.url).first();
  const headers = new Headers({accept: SOURCE.mediaType});
  if (validETag(latest?.etag)) headers.set('If-None-Match', latest.etag);
  if (validModified(latest?.last_modified)) headers.set('If-Modified-Since', latest.last_modified);

  const response = await fetchSource(SOURCE.url, {
    method: 'GET', redirect: 'manual', headers, signal: AbortSignal.timeout(8_000),
  });
  if (response.url !== SOURCE.url || response.redirected ||
      (response.status !== 200 && response.status !== 304)) {
    await response.body?.cancel();
    throw new Error('SOURCE_HTTP_DENIED');
  }
  if (response.status === 304) {
    if (!headers.has('if-none-match') && !headers.has('if-modified-since'))
      throw new Error('SOURCE_UNSOLICITED_304');
    return 'not-modified';
  }
  if (response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== SOURCE.mediaType) {
    await response.body?.cancel();
    throw new Error('SOURCE_MEDIA_DENIED');
  }
  const bytes = await evidenceBytes(response);
  // Do not normalize bytes before hashing; retain valid UTF-8 text including BOM (invalid JSON is rejected).
  const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
  validateEvidence(text);
  const contentHash = await hash(bytes);
  const key = await hash(encode.encode(JSON.stringify([SOURCE.id, SOURCE.url, contentHash])));
  const fetchedAt = now().toISOString();
  const etag = response.headers.get('etag');
  const modified = response.headers.get('last-modified');
  const result = await db.batch([
    db.prepare(`INSERT INTO public_observations
      (idempotency_key, source_id, url, fetched_at, media_type, content_hash, text)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING`)
      .bind(key, SOURCE.id, SOURCE.url, fetchedAt, SOURCE.mediaType, contentHash, text),
    db.prepare(`INSERT INTO source_cursor (source_id, url, check_started_at, etag, last_modified, idempotency_key)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(source_id, url) DO UPDATE SET
      check_started_at = excluded.check_started_at, etag = excluded.etag,
      last_modified = excluded.last_modified, idempotency_key = excluded.idempotency_key
      WHERE excluded.check_started_at >= source_cursor.check_started_at`)
      .bind(SOURCE.id, SOURCE.url, checkStartedAt, validETag(etag) ? etag : null,
        validModified(modified) ? modified : null, key),
  ]);
  if (result?.length !== 2 || result.some(entry => entry.success !== true))
    throw new Error('OBSERVATION_STORE_FAILED');
  return result[0].meta.changes === 1 ? 'recorded' : 'unchanged';
}

export default {
  fetch() { return new Response(null, {status: 404}); },
  async scheduled(_controller, env) {
    try {
      const outcome = await collect(env);
      console.log('ellie-public-collector', outcome);
    } catch {
      // Provider content, headers and tenant data must never enter logs.
      throw new Error('ELLIE_PUBLIC_COLLECTION_FAILED');
    }
  },
};
