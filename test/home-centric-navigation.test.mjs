import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { safeReturnPath } from '../client/src/lib/return-path.ts';

const consoleSource = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
const homeSource = await readFile(new URL('../client/src/components/HomeExperience.tsx', import.meta.url), 'utf8');
const capabilitySource = await readFile(new URL('../client/src/components/NativeCapabilityWorkspace.tsx', import.meta.url), 'utf8');
const paymentScheduleSource = await readFile(new URL('../client/src/components/ContractPaymentSchedule.tsx', import.meta.url), 'utf8');
const serviceVisitSource = await readFile(new URL('../client/src/components/ServiceCaseVisits.tsx', import.meta.url), 'utf8');
const connectionsSource = await readFile(new URL('../client/src/components/ConnectionsCenter.tsx', import.meta.url), 'utf8');
const browserHarnessSource = await readFile(new URL('../scripts/ci/home-centric-navigation-check.mjs', import.meta.url), 'utf8');

test('connected tools open in Home while connection configuration has one Settings route', () => {
  assert.match(consoleSource, /screen === 'activity'\) navigate\('\/workspace\/messages'\)/);
  assert.match(consoleSource, /screen === 'connections'\) navigate\('\/workspace\/settings\/connections'\)/);
  assert.match(consoleSource, /pathname: '\/workspace\/settings\/connections', search: location.search, hash: location.hash/);
  assert.doesNotMatch(consoleSource, /\{activeScreen === 'connections' && <ConnectionsCenter/);
  assert.match(consoleSource, /activeScreen === 'messages' \|\|/);
});

test('Settings keeps its own administration navigation including connected apps', () => {
  assert.match(consoleSource, /\{activeScreen === 'settings' && <>/);
  assert.match(consoleSource, /settingsSection === 'connections' \? <ConnectionsCenter/);
  for (const section of ['organisation', 'people', 'capabilities', 'connections', 'security', 'billing']) {
    assert.ok(consoleSource.includes("['" + section + "', '"), 'Missing settings navigation for ' + section);
  }
});

test('Home opens work areas and tools in the operational environment instead of Settings', () => {
  const homeHandler = consoleSource.match(/const openWorkspaceTool = \([^)]*\) => \{([\s\S]*?)\n?\};/)?.[1] || '';
  assert.equal(consoleSource.match(/onOpenCapability=\{openWorkspaceTool\}/g)?.length, 2, 'Home and Tools open a tool the same way');
  assert.doesNotMatch(homeHandler, /openSettingsSection/);
  assert.match(homeHandler, /navigate\('\/workspace\/capabilities\/' \+ encodeURIComponent\(key\)\)/);
  assert.match(homeHandler, /isWorkspaceMessageCapability\(source\) \? 'messages\/' : 'tools\/'/);
  assert.match(homeSource, /<WorkspaceToolList[^>]+onOpenMessages=\{onOpenMessages\}/);
  assert.doesNotMatch(homeSource, /Set up in Settings/);
  assert.doesNotMatch(homeSource, /Set up this work area in Settings/);
  assert.doesNotMatch(homeSource, /onNavigate: \(screen: 'inbox' \| 'new' \| 'settings'/);
});

test('configuration opened from a task returns to that task after saving', () => {
  assert.match(consoleSource, /const returnToPath = safeReturnPath\(searchParams\.get\('returnTo'\)\)/);
  assert.match(consoleSource, /const returningToTask = Boolean\(returnToPath\) && path\.includes\('\/workspace\/settings\/capabilities'\)/);
  assert.match(consoleSource, /if \(returningToTask\) navigate\(returnToPath, \{ replace: true \}\)/);
  assert.match(capabilitySource, /\/workspace\/settings\/capabilities\?returnTo='/);
  assert.match(paymentScheduleSource, /\/workspace\/settings\/capabilities\?returnTo='/);
  assert.match(serviceVisitSource, /\/workspace\/settings\/capabilities\?returnTo='/);
});

test('a return path can only resume an operational workspace task', () => {
  assert.equal(safeReturnPath('/workspace'), '/workspace');
  assert.equal(safeReturnPath('/workspace/capabilities/COLLECTIONS'), '/workspace/capabilities/COLLECTIONS');
  assert.equal(safeReturnPath('/workspace/capabilities/CONTRACT_MANAGEMENT?recordId=42&actionId=7'), '/workspace/capabilities/CONTRACT_MANAGEMENT?recordId=42&actionId=7');
  assert.equal(safeReturnPath('/workspace/work/abc'), '/workspace/work/abc');
});

test('a return path cannot escape the workspace shell or re-enter Settings', () => {
  for (const unsafe of [
    'https://example.com/workspace',
    '//example.com/workspace',
    '/admin',
    '/workspace/../admin',
    '/workspace/..',
    '/workspace/%2e%2e/admin',
    '/workspace/%2E%2E/%2E%2E/admin',
    '/workspace/..%2Fadmin',
    '/workspace/..\\admin',
    '/workspace/settings',
    '/workspace/settings/capabilities',
    '/workspace/settings/capabilities?returnTo=/workspace',
    '/workspace//settings',
    '/workspace/foo/settings',
    '/workspace/foo/settings/bar',
    '/workspace/./settings',
    'javascript:alert(1)',
    '',
    null,
    undefined,
  ]) {
    assert.equal(safeReturnPath(unsafe), '', 'returnTo must be refused: ' + String(unsafe));
  }
});

test('initial organisation setup finishes on Home', () => {
  assert.match(consoleSource, /const createOrganization[\s\S]{0,2400}await loadOrganizations\(\);\s*navigate\('\/workspace', \{ replace: true \}\)/);
});

test('configuration opened from a record returns to that record, not the register', () => {
  assert.match(capabilitySource, /encodeURIComponent\(location\.pathname\+location\.search\)/);
  assert.doesNotMatch(capabilitySource, /returnTo='\+encodeURIComponent\('\/workspace\/capabilities\/'\+capabilityKey\)/);
});

test('the workspace header back control is preserved', () => {
  assert.match(consoleSource, /workspace-back-button/);
  assert.match(consoleSource, /navigate\(-1\)/);
});

test('responsive checks wait for each screen to finish loading before measuring', () => {
  assert.match(browserHarnessSource, /async function waitForScreen\(page, spec\)/);
  assert.match(browserHarnessSource, /await waitForScreen\(page, spec\);\s+const state = await inspectScreen\(page, spec\)/);
  assert.match(browserHarnessSource, /\.connections-center\[aria-busy="true"\]/);
  assert.match(connectionsSource, /className="connections-center" aria-busy=\{busy\}/);
  // Home follows capability data, not the retired generic Work queue.
  assert.match(browserHarnessSource, /Home does not load the generic Work queue/);
  assert.match(browserHarnessSource, /delays: \{ '\/workspace\/capabilities': delay \}/);
  assert.match(browserHarnessSource, /delays: \{ '\/integrations\/connections': delay \}/);
});

test('the record journey enables the work area and resumes the seeded contract action', () => {
  assert.match(browserHarnessSource, /contract: contractRecord/);
  assert.match(browserHarnessSource, /getByRole\('button', \{ name: \/\^Contracts\/ \}\)/);
  assert.match(browserHarnessSource, /The originating contract action is on screen after returning/);
  assert.match(browserHarnessSource, /aria-pressed/);
});
