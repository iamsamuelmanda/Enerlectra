import { createHash } from 'node:crypto';

const hash = value => createHash('sha256').update(value).digest('hex');
export const MAX_BYTES = 128 * 1024;

// Registry is operator-controlled; candidates cannot be fetched until reviewed.
export function validateSource(source) {
  if (!source || !/^[a-z0-9-]{1,80}$/.test(source.id) ||
      source.enabled !== true || source.accessReviewed !== true ||
      source.method !== 'https') throw new Error('SOURCE_NOT_APPROVED');
  const url = new URL(source.url);
  if (url.protocol !== 'https:' || url.username || url.password ||
      url.port || url.hash || !source.allowedHosts?.includes(url.hostname))
    throw new Error('SOURCE_URL_DENIED');
  return url.href;
}

// Transport must enforce public DNS/IP and redirect restrictions independently.
export function normalizeObservation(source, response, fetchedAt) {
  const url = validateSource(source);
  if (response.url !== url || response.status !== 200)
    throw new Error('RETRIEVAL_FAILED');
  if (typeof response.text !== 'string' || !response.text.trim() ||
      Buffer.byteLength(response.text, 'utf8') > MAX_BYTES)
    throw new Error('INVALID_CONTENT');
  if (!['text/html','text/plain','application/rss+xml','application/atom+xml'].includes(response.mediaType))
    throw new Error('UNSUPPORTED_MEDIA');
  if (typeof fetchedAt !== 'string' || !Number.isFinite(Date.parse(fetchedAt)) ||
      new Date(fetchedAt).toISOString() !== fetchedAt)
    throw new Error('INVALID_TIMESTAMP');
  const contentHash = hash(response.text);
  return Object.freeze({
    version: 1, sourceId: source.id, url, fetchedAt,
    publicationTime: null, mediaType: response.mediaType,
    contentHash, idempotencyKey: hash(JSON.stringify([source.id,url,contentHash])),
    text: response.text, trust: 'unverified-source-content',
    parserVersion: 'raw-v1'
  });
}

// Pure batch planning: durable storage must enforce unique keys atomically.
export function classifyObservation(observation, knownKeys) {
  return knownKeys.has(observation.idempotencyKey) ? 'unchanged' : 'candidate';
}
