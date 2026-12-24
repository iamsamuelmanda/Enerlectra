import { createReadStream } from 'node:fs';
import { MAX_BYTES } from '../../enerlectra-core/src/domain/intelligence/external/observation.mjs';
import { readZppaTender } from '../../enerlectra-core/src/domain/intelligence/external/zppa-tender.mjs';

// Offline, operator-supplied document. This intentionally never fetches the URL.
try {
  const [url, filename, observedAt] = process.argv.slice(2);
  if (!url || !filename || !observedAt || process.argv.length !== 5)
    throw new Error('Usage: node scripts/ellie/review-zppa-tender.mjs <source-url> <local-html> <retrieved-at-utc>');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of createReadStream(filename, { highWaterMark: 8192 })) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) throw new Error('INVALID_CONTENT');
    chunks.push(chunk);
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  const candidate = readZppaTender({
    id: 'zppa-egp-manual', url, allowedHosts: ['eprocure.zppa.org.zm'],
    method: 'https', enabled: true, accessReviewed: true,
  }, {url, status: 200, text, mediaType: 'text/html'}, observedAt);
  process.stdout.write(JSON.stringify({ ...candidate, acquisition: 'operator_supplied_file' }, null, 2) + '\n');
} catch (error) {
  process.stderr.write((error.code ?? error.message) + '\n');
  process.exitCode = 1;
}
