import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

test('Google OAuth does not force the account chooser on every return visit', async () => {
  const source = await fs.readFile(new URL('../client/src/features/auth/components/GoogleSignIn.tsx', import.meta.url), 'utf8');
  assert.match(source, /signInWithOAuth\(\{\s*provider: 'google'/);
  assert.match(source, /redirectTo: window\.location\.origin \+ \(visitProviderReturnPath\(visitReturnTo\) \?\? '\/workspace'\)/);
  // Only someone accepting an invitation is asked which account to use.
  assert.match(source, /\.\.\.\(chooseAccount \? \{ queryParams: \{ prompt: 'select_account' \} \} : \{\}\)/);
  assert.match(source, /chooseAccount=false/);
});
