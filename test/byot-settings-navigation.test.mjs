import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('BYOT connection management is reachable from Settings, not the workspace navigation', async () => {
  const consoleSource = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
  assert.match(consoleSource, /\['connections', 'Connections'/);
  assert.match(consoleSource, /settings-rail/);
  assert.match(consoleSource, /Back to all settings/);
  assert.match(consoleSource, /settings-back-row/);
  const connections = await readFile(new URL('../client/src/components/ConnectionsCenter.tsx', import.meta.url), 'utf8');
  assert.match(connections, /New Lenco connections are no longer offered/);
  assert.match(connections, /Manage connection/);
  assert.match(connections, /All tools/);
  assert.doesNotMatch(connections, /Tools currently connected/);
  assert.match(connections, /provider_key===activeProvider/);
  assert.match(connections, /pendingGoogleItems\.slice\(0,1\)/);
  assert.match(connections, /earlier incomplete Google setup attempts/);
  assert.match(consoleSource, /title: 'Your team'/);
  assert.match(consoleSource, /title: 'Security'/);
  assert.match(consoleSource, /navigate\('\/workspace\/settings\/connections'\)/);
  assert.match(consoleSource, /<Navigate to=\{\{ pathname: '\/workspace\/settings\/connections', search: location\.search, hash: location\.hash \}\} replace/);
  assert.equal(consoleSource.match(/<ConnectionsCenter\b/g)?.length, 1, 'configuration must mount only within Settings');
  const more = consoleSource.split('aria-labelledby="workspace-more-title"')[1]?.split('</section>')[0] || '';
  assert.match(more, /settingsMenu\(true\)/);
  assert.doesNotMatch(more, /\/workspace\/(?:settings\/)?connections|>Connected tools</);
  const sidebar = consoleSource.split('<nav className="side-nav"')[1]?.split('</nav>')[0] || '';
  assert.doesNotMatch(sidebar, /Connected tools/);
});
