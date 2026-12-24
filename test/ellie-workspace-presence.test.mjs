import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const component = readFileSync(new URL('../client/src/components/EllieWorkspacePresence.tsx', import.meta.url), 'utf8');
const consolePage = readFileSync(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');

test('Home and Ellie do not mount the legacy Work and Situation pane', () => {
  const home = readFileSync(new URL('../client/src/components/HomeExperience.tsx', import.meta.url), 'utf8');
  const ellie = readFileSync(new URL('../client/src/components/EllieConversationPage.tsx', import.meta.url), 'utf8');
  for (const source of [home, ellie, consolePage]) assert.doesNotMatch(source, /<EllieWorkspacePresence/);
  assert.match(ellie, /aria-label="Message Ellie"/);
});

test('workspace briefing is tenant-checked and stale requests are discarded on organization changes', () => {
  assert.match(component, /apiGet<Brief>\('\/intelligence\/ellie\/brief'\)/);
  assert.match(component, /next\.organizationId !== organizationId/);
  assert.match(component, /requestVersion\.current/);
  assert.match(component, /setNotifications\(\[\]\)/);
});

test('verified-source notification receipts are shown and read state is persisted', () => {
  assert.match(component, /apiGet<\{ organizationId: string; notifications: EllieNotification\[\] \}>\('\/intelligence\/ellie\/notifications'\)/);
  assert.match(component, /apiPost<\{ success: boolean; readAt: string \}>/);
  assert.match(component, /Mark read/);
  assert.match(component, /unreadCount/);
  assert.match(component, /notificationFeedInitialized\.current/);
  assert.match(component, /toast\(item\.title/);
});

test('workspace briefing refresh is bounded and never performs an operational mutation', () => {
  assert.match(component, /window\.setInterval\(\(\) => \{ void refresh\(\); void refreshNotifications\(\); \}, 60000\)/);
  assert.doesNotMatch(component, /apiPost\([^\n]*(assign|execute|message|approve)/i);
});
