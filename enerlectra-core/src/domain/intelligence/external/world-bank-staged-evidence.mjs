import {createHash} from 'node:crypto';

const SOURCE_ID = 'world-bank-wdi-zmb-electricity-access';
const SOURCE_URL = 'https://api.worldbank.org/v2/country/ZMB/indicator/EG.ELC.ACCS.ZS?format=json&per_page=5';
const hash = value => createHash('sha256').update(value).digest('hex');

// Accept only from the private staging reader, never an HTTP request body.
// This turns bytes into attributed review evidence, not a fact about market size.
export function readStagedElectricityAccess(row) {
  if (row?.source_id !== SOURCE_ID || row.url !== SOURCE_URL || row.media_type !== 'application/json' ||
      typeof row.text !== 'string' || !row.text.length || Buffer.byteLength(row.text) > 16 * 1024)
    throw new Error('MARKET_STAGED_SOURCE_INVALID');
  const checked = Date.parse(row.fetched_at);
  if (!Number.isFinite(checked) || new Date(checked).toISOString() !== row.fetched_at)
    throw new Error('MARKET_STAGED_TIME_INVALID');
  const digest = hash(row.text);
  if (digest !== row.content_hash || row.idempotency_key !== hash(JSON.stringify([SOURCE_ID, SOURCE_URL, digest])))
    throw new Error('MARKET_STAGED_DIGEST_INVALID');

  let payload;
  try { payload = JSON.parse(row.text); } catch { throw new Error('MARKET_STAGED_DATA_INVALID'); }
  const series = payload?.[1];
  if (!Array.isArray(payload) || payload.length !== 2 ||
      String(payload[0]?.sourceid) !== '2' || payload[0]?.page !== 1 ||
      !Array.isArray(series) || series.length < 1 || series.length > 5)
    throw new Error('MARKET_STAGED_DATA_INVALID');
  const years = new Set();
  const evidence = series.map((value, index) => {
    if (value?.countryiso3code !== 'ZMB' || value.indicator?.id !== 'EG.ELC.ACCS.ZS' ||
        typeof value.date !== 'string' || !/^\d{4}$/u.test(value.date) || years.has(value.date) ||
        !(value.value === null || (Number.isFinite(value.value) && value.value >= 0 && value.value <= 100)))
      throw new Error('MARKET_STAGED_DATA_INVALID');
    years.add(value.date);
    return Object.freeze({
      referenceYear: value.date, value: value.value, unit: 'percent_of_population',
      coverage: 'national', metric: 'access_to_electricity',
      locator: `/1/${index}/value`,
    });
  });

  return Object.freeze({sourceId: SOURCE_ID, url: SOURCE_URL, retrievedAt: row.fetched_at,
    revision: row.idempotency_key, reviewRequired: true, evidence: Object.freeze(evidence)});
}
