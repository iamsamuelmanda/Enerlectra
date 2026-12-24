import assert from 'node:assert/strict';
import test from 'node:test';

const { isStaleScreenError } = await import('../client/src/lib/lazy-screen.ts');

test('a screen file missing after a new release is recognised in every major browser; other errors are not', () => {
  for (const message of [
    'Failed to fetch dynamically imported module: https://app.enerlectra.com/assets/Stock-abc.js', // Chrome, Edge
    'error loading dynamically imported module', // Firefox
    'Importing a module script failed.', // Safari
  ]) assert.equal(isStaleScreenError(new TypeError(message)), true, message);
  assert.equal(isStaleScreenError(new Error('Cannot read properties of undefined')), false);
  assert.equal(isStaleScreenError(null), false);
});
