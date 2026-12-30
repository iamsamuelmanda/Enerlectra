import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('Review Google access asks Google again for everything the account already allowed', async () => {
  const settings = await read('client/src/components/ConnectionsCenter.tsx');
  assert.match(settings, /onClick=\{\(\)=>void signInAgain\(item\)\}>Review Google access<\/button>/);
  assert.doesNotMatch(settings, /google\(item,\['gmail_read'\]\)\}>Review Google access/);
  // signInAgain only re-asks for access already granted, so no new permission is requested.
  assert.match(settings, /allows\(item,'gmail\.send'\)\?\['gmail_send' as const\]/);
  assert.match(settings, /allows\(item,'calendar\.events\.owned'\)\?\['calendar' as const\]/);
});

test('email search also narrows the unmatched senders, which stay folded away until opened', async () => {
  const inbox = await read('client/src/components/CommunicationHistory.tsx');
  assert.match(inbox, /const visibleContacts=isEmail&&term \? contacts\.filter\(contact=>\[contact\.display_name,contact\.external_contact_id\]/);
  assert.match(inbox, /\{isEmail&&contacts\.length>0 \? <details>/);
  assert.doesNotMatch(inbox, /\{contacts\.map\(contact=><article/, 'every unmatched list goes through the search filter');
  assert.match(inbox, /No unmatched sender matches your search\./);
});

test('the Google notice explains Google\'s unverified page until verification is approved', async () => {
  const notice = await read('client/src/components/GoogleDataUseConsent.tsx');
  assert.match(notice, /const googleReviewPending = import\.meta\.env\.VITE_GOOGLE_APP_VERIFIED !== 'true';/);
  assert.match(notice, /\{googleReviewPending&&<p className="muted">Until Google approves its review of Enerlectra/);
});

test('a Sheets save reports the value Google read back, with the time it was checked', async () => {
  const route = await read('server/src/routes/googleSheetsPicker.ts');
  assert.match(route, /return res\.json\(\{organizationId:scope\.org,connectionId:scope\.connection,saved,checkedAt:now\(\)\}\);/);
  const provider = await read('server/src/services/googleSheetsPickerProvider.ts');
  assert.match(provider, /const saved=\(await readGrid\(fetcher,bearer,metadata\.id,gridRange\)\)\[0\]\?\?\[\];/, 'values come from a read after the write');
  const sheets = await read('client/src/components/GoogleSheetPickerWorkspace.tsx');
  assert.match(sheets, /setNotice\('Saved\. Google Sheets confirms '\+shown\+' in '\+\(result\.saved\.tab\.title\?/);
  assert.match(sheets, /setReadAt\(checked\);/);
});
