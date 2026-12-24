import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../server/src/index.ts', import.meta.url), 'utf8');

test('API does not advertise its framework', () => {
  assert.match(source, /app\.disable\('x-powered-by'\)/);
});

test('API sets baseline browser security headers before body parsing', () => {
  const headerAt = source.indexOf("res.setHeader('X-Content-Type-Options'");
  const jsonAt = source.indexOf('express.json(');
  assert.ok(headerAt > -1, 'security header middleware must exist');
  assert.ok(jsonAt > -1);
  assert.ok(headerAt < jsonAt, 'security headers must be applied before request body parsing');

  for (const [header, value] of [
    ['X-Content-Type-Options', 'nosniff'],
    ['X-Frame-Options', 'DENY'],
    ['Referrer-Policy', 'no-referrer'],
    ['Cross-Origin-Opener-Policy', 'same-origin'],
  ]) {
    assert.match(source, new RegExp("res\\.setHeader\\('" + header + "', '" + value + "'\\)"));
  }
  assert.match(source, /res\.setHeader\('Permissions-Policy'/);
});

test('HSTS is only asserted for HTTPS requests', () => {
  assert.match(
    source,
    /if \(req\.secure \|\| req\.header\('x-forwarded-proto'\) === 'https'\) \{\s*res\.setHeader\('Strict-Transport-Security'/,
  );
});

test('CORS uses an explicit origin allowlist rather than a wildcard', () => {
  assert.match(source, /const allowedOrigins = new Set\(/);
  assert.match(source, /app\.use\(cors\(corsOptions\)\);/);
  assert.doesNotMatch(source, /app\.use\(cors\(\)\);/);
  assert.match(source, /https:\/\/enerlectra\.com/);
  assert.match(source, /https:\/\/www\.enerlectra\.com/);
  assert.match(source, /ALLOWED_ORIGINS/);
  assert.match(source, /credentials: false/);
});

test('diagnostics endpoints fail closed without a configured token in production', () => {
  assert.match(source, /if \(!expected\) return !isProduction;/);
  assert.match(source, /hasDiagnosticsAccess\(req, 'METRICS_TOKEN'\)/);
  assert.match(source, /hasDiagnosticsAccess\(req, 'DOCS_TOKEN'\)/);
  assert.match(source, /res\.status\(404\)\.json\(\{ error: 'Not found' \}\)/);
});

test('API and expensive AI routes are rate limited', () => {
  assert.match(source, /const apiLimiter = rateLimit\(/);
  assert.match(source, /app\.use\('\/api', apiLimiter\)/);
  assert.match(source, /const aiLimiter = rateLimit\(/);
  assert.match(source, /app\.use\('\/api\/intelligence', aiLimiter, enforceAiDailyQuota\)/);
  assert.match(source, /AI_DAILY_QUOTA_PER_ACTOR/);
});
