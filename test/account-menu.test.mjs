import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('profile menu shows who is signed in and opens the business profile; sign out lives in More', async () => {
  const source = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
  assert.match(source, /aria-label="Open profile and account options"/);
  assert.match(source, /aria-expanded=\{accountMenuOpen\}/);
  const menu = source.match(/<div className="account-menu" role="menu" aria-label="Your profile">([\s\S]*?)<\/div>\}/)?.[1] || '';
  assert.match(menu, /user_metadata\?\.full_name/, 'the name given at setup is shown');
  assert.match(menu, /Business profile/);
  assert.doesNotMatch(menu, /Sign out/, 'sign out is in More, not the profile menu');
  assert.match(source, /withSignOut && [\s\S]{0,200}onClick=\{signOut\}[\s\S]{0,120}Sign out/);
  assert.match(source, /clearActiveOrganizationId\(\);\s*await supabase\.auth\.signOut\(\)/);
});

test('Gmail reader is reachable before the first healthy sync and sync remains explicit', async () => {
  const consolePage = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
  const connections = await readFile(new URL('../client/src/components/ConnectionsCenter.tsx', import.meta.url), 'utf8');
  const reader = await readFile(new URL('../client/src/components/ConnectedWorkspaceTools.tsx', import.meta.url), 'utf8');
  assert.match(connections, /Open Gmail<\/button>/);
  assert.match(consolePage, /onOpenGoogleReader=\{id=>navigate\('\/workspace\/messages\/google\.gmail\?connection='\+encodeURIComponent\(id\)\)\}/);
  assert.match(reader, /connections\.find\(item => item\.providerKey === 'GOOGLE_WORKSPACE' && item\.status === 'ACTIVE' && item\.grantedRead\)/);
  assert.match(reader, /No Gmail messages are available yet\. Choose Sync messages to start the read-only sync\./);
  assert.match(reader, /const sync = isGmailCapability \? await runByocSync\(connectionId\) : null/);
  assert.doesNotMatch(reader, /if \(isGmailCapability && !lastSyncAt\) await runByocSync/);
});
