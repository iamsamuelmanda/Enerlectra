import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
test('connected provider tools render inside the authenticated Console shell', async () => {
 const page = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
 const ui = await readFile(new URL('../client/src/components/ConnectedWorkspaceTools.tsx', import.meta.url), 'utf8');
 const home = await readFile(new URL('../client/src/components/HomeExperience.tsx', import.meta.url), 'utf8');
 assert.match(page, /listWorkspaceCapabilities/);
 assert.match(page, /ConnectedWorkspaceTools/);
 assert.match(page, /workspace\/tools/);
 assert.match(ui, /listIntegrationSourceRecords/);
 assert.match(ui, /resourceKeys/);
 assert.match(ui, /gmail-message-reader/);
 assert.match(ui, /textBody/);
 assert.match(ui, /runByocSync/);
 assert.match(ui, /useEffect/);
 assert.match(ui, /No Gmail messages are available yet\. Choose Sync messages to start the read-only sync\./);
 assert.match(ui, /const sync = isGmailCapability \? await runByocSync\(connectionId\) : null/);
 assert.doesNotMatch(ui, /if \(isGmailCapability && !lastSyncAt\) await runByocSync/);
 assert.match(ui, /const sync = isGmailCapability \? await runByocSync\(connectionId\) : null/);
 assert.match(ui, /Sync messages/);
 assert.doesNotMatch(ui, /Open in Google/);
 assert.doesNotMatch(ui, /https:\/\/mail\.google\.com/);
 assert.match(ui, /function recordSummary/);
 assert.match(ui, /function recordDetails/);
 const messages = await readFile(new URL('../client/src/components/WorkspaceMessages.tsx', import.meta.url), 'utf8');
 assert.match(home, /onOpenCapability\(item\.key, 'CONNECTED'/);
 assert.match(home, /onClick=\{onOpenMessages\}/);
 assert.match(page, /navigate\('\/workspace\/messages'\)/);
 assert.match(messages, /isWorkspaceMessageCapability/);
 assert.match(messages, /<CommunicationHistory[^>]+inbox=\{selected\}/);
});
test('WhatsApp SDK loader retries cleanly and does not force cross-origin script mode', async () => {
 const ui = await readFile(new URL('../client/src/components/ConnectionsCenter.tsx', import.meta.url), 'utf8');
 assert.match(ui, /function loadMetaSdk/);
 assert.match(ui, /metaSdkLoadPromise/);
 assert.match(ui, /script\.remove\(\)/);
 assert.match(ui, /connect\.facebook\.net\/en_US\/sdk\.js/);
 assert.doesNotMatch(ui, /crossOrigin = 'anonymous'/);
});


test('provider onboarding explains exact access and capability boundaries before authorisation', async () => {
 const ui = await readFile(new URL('../client/src/components/ConnectionsCenter.tsx', import.meta.url), 'utf8');
 assert.doesNotMatch(ui, /connectGoogle\(\['sheets_read'\]\)/);
 const setup=await readFile(new URL('../client/src/components/GoogleSheetConnectionSetup.tsx',import.meta.url),'utf8');
 assert.match(setup,/Google asks you to approve only the individual files/);
 assert.doesNotMatch(setup,/Spreadsheet link|Cells to sync/);
 // Connections opens the existing per-file Sheets authorization; it never starts its own OAuth flow.
 assert.match(setup,/google\/sheets-picker/);
 assert.match(setup,/'\/authorize'/);
 assert.match(setup,/Allow Google Sheets access/);
 assert.doesNotMatch(setup,/sheets_read|startGoogleOAuth|accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
 assert.match(ui,/pickerOffered=\{pickerOffered\} canManage=\{canManage\}/);
 // The connect screen states each boundary in one line before the provider's consent screen.
 assert.match(ui, /Approve read-only access in Google\./);
 assert.match(ui, /Enerlectra can’t send, change or delete Gmail messages with read-only access\./);
 assert.match(ui, /choose spreadsheets inside Enerlectra/);
 const directory = await readFile(new URL('../client/src/components/ConnectorJobs.tsx', import.meta.url), 'utf8');
 const catalogue = await readFile(new URL('../server/src/services/connectorJobs.ts', import.meta.url), 'utf8');
 assert.match(directory, /'gmail':'Gmail'/);
 assert.doesNotMatch(directory,/Verified activity/);
 assert.match(directory, /'google-sheets':'Google Sheets'/);
 assert.match(catalogue, /Choose existing spreadsheets, create new ones, edit and save rows inside Enerlectra\./);
 assert.doesNotMatch(ui, /Planned · not connectable/);
 assert.match(ui, /Sign in with Meta and choose an eligible WhatsApp Business number\. Connecting doesn’t send messages\./);
});
