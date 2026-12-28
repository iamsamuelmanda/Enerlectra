import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('primary workspace navigation contains Home, Ellie and More, with Ellie in the middle', async () => {
  const source = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
  const nav = source.match(/<nav className="side-nav"[^>]*>([\s\S]*?)<\/nav>/)?.[1] || '';
  assert.match(nav, /nav\('overview'\)/);
  assert.match(nav, /<span>Home<\/span>/);
  assert.match(nav, /nav\('ellie'\)/);
  assert.doesNotMatch(nav, /nav\('tools'\)/, 'Tools open from Home');
  assert.deepEqual([...nav.matchAll(/<span>(\w+)<\/span>/g)].map(match => match[1]), ['Home', 'Ellie', 'More']);
  assert.match(nav, /nav\('more'\)/);
  assert.match(nav, /<span>More<\/span>/);
  assert.doesNotMatch(nav, /nav\('settings'\)/);
  assert.match(source, /activeScreen === 'more'[\s\S]{0,200}settingsMenu\(true\)/, 'More shows the same settings menu, with Sign out');
  assert.doesNotMatch(nav, />\s*Work\s*</);
  assert.doesNotMatch(nav, />\s*Activity\s*</);
  assert.doesNotMatch(nav, />\s*Customers\s*</);
  assert.doesNotMatch(nav, /Connected tools/);
});

test('Settings exposes progressive organisation configuration sections', async () => {
  const source = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
  for (const section of ['All settings', 'Business profile', 'Work areas', 'Team', 'Connections']) {
    assert.ok(source.includes(section), 'Missing settings section: ' + section);
  }
  assert.match(source, /\['connections', 'Connections'/);
  assert.match(source, /onOpenWhatsApp=\{id=>navigate\('\/workspace\/messages\/whatsapp\.inbox\?connection='\+encodeURIComponent\(id\)\)\}/);
  assert.match(source, /onOpenGoogleReader=\{id=>navigate\('\/workspace\/messages\/google\.gmail\?connection='\+encodeURIComponent\(id\)\)\}/);
  assert.match(source, /<PeopleTeamsSettings\s+[^>]*key=\{permissionScope\}[^>]*organizationId=\{organizationId\}[^>]*userId=\{session\.user\.id\}[^>]*\/>/);
});

test('Ellie has a separate conversation route and Home has no global creation entry', async () => {
  const consolePage = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
  const home = await readFile(new URL('../client/src/components/HomeExperience.tsx', import.meta.url), 'utf8');
  const ellie = await readFile(new URL('../client/src/components/EllieConversationPage.tsx', import.meta.url), 'utf8');
  assert.ok(consolePage.includes("screen === 'ellie') navigate('/workspace/ellie')"));
  assert.match(consolePage, /<EllieConversationPage/);
  assert.doesNotMatch(home, /EllieWorkspacePresence|ellie-dialog|Record an issue|onNavigate\('inbox'\)/);
  assert.doesNotMatch(consolePage, /createOperationalIssue|createWorkItem|Record an operational situation/);
  assert.doesNotMatch(ellie, /EllieWorkspacePresence|aria-modal|ellie-output-voice/);
  assert.doesNotMatch(ellie, /workspace\/settings/);
  assert.match(ellie, /<EllieFlowmark/);
  assert.match(consolePage, /<EllieVoiceSettings\/>/);
});

test('opening Enerlectra is one screen with the real logo and one message, from sign-in check to workspace lookup', async () => {
  const source = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
  const signIn = await readFile(new URL('../client/src/pages/SignIn.tsx', import.meta.url), 'utf8');
  const loading = await readFile(new URL('../client/src/components/AppLoading.tsx', import.meta.url), 'utf8');
  assert.match(source, /if \(!sessionReady\) return <AppLoading message=\{[^}]*OPENING_MESSAGE\}/);
  assert.match(source, /if \(!organizationsReady\) return <AppLoading message=\{[^}]*OPENING_MESSAGE\}/);
  assert.match(signIn, /if \(isLoading\) return <AppLoading\/>/);
  assert.match(loading, /enerlectra-mark\.svg/);
  assert.match(loading, /ENERLECTRA/);
  assert.doesNotMatch(source + signIn, /Signing you in…|Finding your workspace…<|Preparing your workspace/);
});

test('global queue-only refresh is gone; intentional reporting refresh remains', async () => {
  const consolePage = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
  const reports = await readFile(new URL('../client/src/components/PortfolioReportWorkspace.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(consolePage, /Refresh workspace|queueBusy/);
  assert.match(reports, /onClick=\{\(\) => void load\(\)\} disabled=\{busy\}><RefreshCw[^>]*\/> Refresh figures/);
});

test('returning to a workspace tab refreshes only the relevant read models', async () => {
  const { refreshWorkspaceWhenVisible } = await import('../client/src/lib/workspace-refresh.ts');
  const document = new EventTarget();
  const calls = [];
  let currentOrganization = true;
  const refreshFor = path => refreshWorkspaceWhenVisible({
    path, visibility: document,
    isCurrentOrganization: () => currentOrganization,
    refreshSituations: () => calls.push('situations'),
    refreshWork: () => calls.push('work'),
    refreshCapabilities: () => calls.push('capabilities'),
  });
  const changeVisibility = state => {
    document.visibilityState = state;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  const stopHome = refreshFor('/workspace');
  changeVisibility('hidden');
  assert.deepEqual(calls, []);
  currentOrganization = false;
  changeVisibility('visible');
  assert.deepEqual(calls, []);
  currentOrganization = true;
  changeVisibility('visible');
  assert.deepEqual(calls.splice(0), ['capabilities']);
  stopHome();

  assert.equal(refreshFor('/workspace/inbox'), undefined);
  assert.equal(refreshFor('/workspace/ellie'), undefined);
  const stopWork = refreshFor('/workspace/work/123');
  changeVisibility('visible');
  assert.deepEqual(calls.splice(0), ['situations', 'work']);
  stopWork();
  const stopSituation = refreshFor('/workspace/situation/123');
  changeVisibility('visible');
  assert.deepEqual(calls.splice(0), ['situations']);
  stopSituation();

  assert.equal(refreshFor('/workspace/settings/capabilities'), undefined);
  assert.equal(refreshFor('/workspace/capabilities/PORTFOLIO_REPORTING'), undefined);
  changeVisibility('visible');
  assert.deepEqual(calls, []);
});

test('startup and Home provide targeted recovery rather than sending users to global refresh', async () => {
  const consolePage = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
  const home = await readFile(new URL('../client/src/components/HomeExperience.tsx', import.meta.url), 'utf8');
  for (const phrase of ['Retry sign-in check', 'Retry organisation check', 'Retry situations']) assert.ok(consolePage.includes(phrase));
  assert.match(consolePage, /if \(requestId !== organizationDiscoveryRequest\.current\) return;/);
  assert.match(consolePage, /onRetryCapabilities=\{\(\) => void loadWorkspaceCapabilities\(\)\}/);
  assert.match(home, /Work and tools could not be loaded/);
  assert.match(home, /onClick=\{\(\) => void reloadAccess\(\)\}>\s*Try again/);
  assert.doesNotMatch(home, /Refresh the (?:workspace|page)/);
});
