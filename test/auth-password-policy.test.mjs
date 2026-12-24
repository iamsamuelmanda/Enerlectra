import test from 'node:test';
import assert from 'node:assert/strict';
import { getPasswordPolicyError, MIN_PASSWORD_LENGTH } from '../client/src/lib/password-policy.ts';

test('new password policy requires at least 12 characters', () => {
  assert.equal(MIN_PASSWORD_LENGTH, 12);
  assert.match(getPasswordPolicyError('Aa1!short'), /at least 12 characters/);
});

test('new password policy requires lowercase, uppercase, digit and allowed symbol', () => {
  assert.match(getPasswordPolicyError('abcdefghijkl1!'), /uppercase/);
  assert.match(getPasswordPolicyError('ABCDEFGHIJKL1!'), /lowercase/);
  assert.match(getPasswordPolicyError('Abcdefghijkl!'), /number/);
  assert.match(getPasswordPolicyError('Abcdefghijkl1'), /symbol/);
  assert.equal(getPasswordPolicyError('Enerlectra-Strong9!'), null);
});

test('password policy does not alter sign-in validation', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../client/src/pages/SignIn.tsx', import.meta.url), 'utf8');
  assert.match(source, /const signingUp = mode === 'signup'/);
  const submit = source.slice(source.indexOf('const submit ='), source.indexOf('const resetPassword ='));
  const signupBlock = submit.match(/if \(signingUp\) \{([\s\S]+?)\n      \} else \{([\s\S]+?)\n      \}/);
  assert.ok(signupBlock, 'credential submit must handle registration and sign-in separately');
  assert.match(signupBlock[1], /getPasswordPolicyError\(password\)[\s\S]*if \(passwordPolicyError\) throw[\s\S]*auth\.signUp\(/);
  assert.match(signupBlock[2], /auth\.signInWithPassword\(\{ email, password \}\)/);
  assert.doesNotMatch(signupBlock[2], /getPasswordPolicyError/);
});

test('first-work preference is scoped to auth subject and created workspace, expires, and keeps no secrets', async () => {
  const { firstWorkIntent, firstWorkHref, firstWorkSettingsHref, isFirstWorkJob } = await import('../client/src/lib/first-work-intent.ts');
  const values = new Map();
  const fake = {getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem:key => values.delete(key)};
  let now = 1000;
  const pref = firstWorkIntent(fake, () => now);
  assert.equal(isFirstWorkJob('OWNER'),false);
  assert.equal(isFirstWorkJob('/workspace/work'),false);
  pref.rememberSignup('user-one','CUSTOMER_SUPPORT');
  assert.equal(pref.signupFor('user-one'),'CUSTOMER_SUPPORT');
  assert.equal(pref.signupFor('another-user'),'');
  assert.equal(pref.workspaceFor('user-one','existing-org'),'');
  assert.deepEqual(Object.keys(JSON.parse([...values.values()][0])).sort(),['expiresAt','job','userId']);
  pref.startWorkspace('user-one','new-org','FIELD_SERVICE');
  assert.equal(pref.signupFor('user-one'),'');
  assert.equal(pref.workspaceFor('user-one','new-org'),'FIELD_SERVICE');
  assert.equal(pref.workspaceFor('user-one','existing-org'),'');
  assert.equal(pref.workspaceFor('another-user','new-org'),'');
  pref.finishWorkspace('another-user','new-org');
  assert.equal(pref.workspaceFor('user-one','new-org'),'FIELD_SERVICE');
  assert.equal(firstWorkHref('FIELD_SERVICE'),'/workspace/capabilities/FIELD_SERVICE');
  assert.match(firstWorkSettingsHref('CUSTOMER_SUPPORT'),/focus=CUSTOMER_SUPPORT&returnTo=/);
  now += 3*3600_000;
  assert.equal(pref.workspaceFor('user-one','new-org'),'');
  pref.rememberSignup('user-two','FIELD_SERVICE');
  pref.clearSignup('user-two');
  assert.equal(pref.signupFor('user-two'),'');
});

test('tab storage being unavailable never prevents account setup', async () => {
  const { firstWorkIntent } = await import('../client/src/lib/first-work-intent.ts');
  const fail = () => {throw new Error('Storage is unavailable');};
  const pref = firstWorkIntent({getItem:fail,setItem:fail,removeItem:fail});
  assert.doesNotThrow(() => pref.rememberSignup('user','CUSTOMER_SUPPORT'));
  assert.doesNotThrow(() => pref.startWorkspace('user','org','CUSTOMER_SUPPORT'));
  assert.doesNotThrow(() => pref.clearAll());
  assert.equal(pref.workspaceFor('user','org'),'');
});

test('deferring a first job supports scoped continuation without choosing or enabling it', async () => {
  const { firstWorkIntent } = await import('../client/src/lib/first-work-intent.ts');
  const rows = new Map();
  const backing = { getItem:k=>rows.get(k)??null, setItem:(k,v)=>rows.set(k,v), removeItem:k=>rows.delete(k) };
  let now = 100;
  const prefs = () => firstWorkIntent(backing, () => now);
  prefs().startWorkspace('owner','new-org','');
  assert.equal(prefs().workspaceFor('owner','new-org'),'CHOOSE');
  assert.equal(prefs().workspaceFor('owner','other-org'),'');
  assert.equal(prefs().workspaceFor('viewer','new-org'),'');
  prefs().updateWorkspace('viewer','new-org','FIELD_SERVICE');
  assert.equal(prefs().workspaceFor('owner','new-org'),'CHOOSE');
  prefs().updateWorkspace('owner','new-org','FIELD_SERVICE');
  assert.equal(prefs().workspaceFor('owner','new-org'),'FIELD_SERVICE');
  prefs().updateWorkspace('owner','new-org','CHOOSE');
  assert.equal(prefs().workspaceFor('owner','new-org'),'CHOOSE');
  now += 2 * 60 * 60 * 1000;
  assert.equal(prefs().workspaceFor('owner','new-org'),'');
});

test('first-work customer import preserves native authority instead of requiring general work execution', async () => {
  const { firstWorkHref, isFirstWorkJob, mayStartFirstWork } = await import('../client/src/lib/first-work-intent.ts');
  assert.equal(firstWorkHref('CUSTOMER_MANAGEMENT'), '/workspace/capabilities/CUSTOMER_MANAGEMENT?view=import');
  assert.equal(isFirstWorkJob('__proto__'), false);
  assert.equal(isFirstWorkJob('CUSTOMER_MANAGEMENT'), true);
  assert.equal(mayStartFirstWork('CUSTOMER_MANAGEMENT',['customer.read','customer.write']),true);
  assert.equal(mayStartFirstWork('CUSTOMER_MANAGEMENT',['customer.read','work.execute']),false);
  assert.equal(mayStartFirstWork('CUSTOMER_MANAGEMENT',['customer.write']),false);
  assert.equal(mayStartFirstWork('CUSTOMER_SUPPORT',['customer.read','customer.write']),false);
});
