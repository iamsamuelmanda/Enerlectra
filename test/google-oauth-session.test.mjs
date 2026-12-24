import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

test('Google OAuth does not force the account chooser on every return visit', async () => {
  const source = await fs.readFile(new URL('../client/src/features/auth/components/GoogleSignIn.tsx', import.meta.url), 'utf8');
  assert.match(source, /signInWithOAuth\(\{\s*provider: 'google'/);
  assert.match(source, /redirectTo: window\.location\.origin \+ \(visitProviderReturnPath\(visitReturnTo\) \?\? '\/workspace'\)/);
  assert.doesNotMatch(source, /prompt:\s*['"]select_account['"]/);
});
