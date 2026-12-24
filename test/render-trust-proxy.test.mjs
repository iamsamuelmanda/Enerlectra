import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Express trusts exactly one Render proxy hop before middleware is registered', () => {
  const source = readFileSync(new URL('../server/src/index.ts', import.meta.url), 'utf8');
  const appCreation = source.indexOf('const app = express();');
  const proxyTrust = source.indexOf("app.set('trust proxy', 1);");
  const firstMiddleware = source.indexOf('app.use(');

  assert.notEqual(appCreation, -1, 'Express app creation must be present');
  assert.notEqual(proxyTrust, -1, 'Render proxy trust must be explicitly configured');
  assert.notEqual(firstMiddleware, -1, 'Middleware registration must be present');
  assert.ok(appCreation < proxyTrust, 'proxy trust must follow app creation');
  assert.ok(proxyTrust < firstMiddleware, 'proxy trust must be configured before middleware');
});
