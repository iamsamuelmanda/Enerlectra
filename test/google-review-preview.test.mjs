import assert from 'node:assert/strict';
import test from 'node:test';
import { previewOrganizationAllowed } from '../server/src/services/googlePreviewOrganizations.ts';
import { googleCalendarEnabled, calendarAllowed, GOOGLE_CALENDAR_SCOPE } from '../server/src/services/googleCalendar.ts';
import { googleSheetsEnabled } from '../server/src/services/googleSheetsRange.ts';
import { sheetsPickerEnabled } from '../server/src/services/googleSheetsPickerProvider.ts';
import { gmailSendingEnabled, gmailSender, GMAIL_SEND_SCOPE, GMAIL_READ_SCOPE } from '../server/src/services/gmailOutbound.ts';

const qa = 'aaaaaaaa-0000-4000-8000-000000000001';
const reviewer = 'bbbbbbbb-0000-4000-8000-000000000002';
const outside = 'cccccccc-0000-4000-8000-000000000003';

test('explicit preview lists fail closed and preserve separate legacy grants', () => {
  const list = `${qa}, ${reviewer.toUpperCase()}`;
  assert.equal(previewOrganizationAllowed(qa, undefined, list), true);
  assert.equal(previewOrganizationAllowed(reviewer, undefined, list), true);
  for (const wrong of [outside, undefined, qa.slice(0, 12), 'bad', '*']) {
    assert.equal(previewOrganizationAllowed(wrong, undefined, list), false);
  }
  for (const malformed of [`${reviewer},*`, `${reviewer},`, `${reviewer},bad`, Array(11).fill(reviewer).join(',')]) {
    assert.equal(previewOrganizationAllowed(reviewer, qa, malformed), false);
    assert.equal(previewOrganizationAllowed(qa, qa, malformed), true);
  }
  assert.equal(previewOrganizationAllowed(reviewer, `${qa},${reviewer}`, undefined), false);
});

const implementations = [
  ['PLATFORM_GOOGLE_CALENDAR', googleCalendarEnabled],
  ['PLATFORM_GOOGLE_SHEETS', googleSheetsEnabled],
  ['PLATFORM_GOOGLE_SHEETS_PICKER', sheetsPickerEnabled],
  ['PLATFORM_GMAIL_SEND', gmailSendingEnabled],
];

for (const [prefix, enabled] of implementations) {
  test(`${prefix} only enables the two approved preview organizations`, t => {
    const names = [`${prefix}_ENABLED`, `${prefix}_PREVIEW_ORGANIZATION_ID`, `${prefix}_PREVIEW_ORGANIZATION_IDS`];
    const old = names.map(name => process.env[name]);
    t.after(() => names.forEach((name, i) => old[i] === undefined ? delete process.env[name] : process.env[name] = old[i]));
    names.forEach(name => delete process.env[name]);
    assert.equal(enabled(qa), false);
    assert.equal(enabled(reviewer), false);
    process.env[names[0]] = 'false';
    process.env[names[1]] = qa;
    assert.equal(enabled(qa), true);
    assert.equal(enabled(reviewer), false);
    process.env[names[2]] = reviewer;
    assert.equal(enabled(qa), true);
    assert.equal(enabled(reviewer), true);
    assert.equal(enabled(outside), false);
    process.env[names[2]] = `${reviewer},*`;
    assert.equal(enabled(reviewer), false);
    assert.equal(enabled(outside), false);
    assert.equal(enabled(qa), true);
    delete process.env[names[1]];
    process.env[names[2]] = `${reviewer},${qa}`;
    assert.equal(enabled(reviewer), true);
    assert.equal(enabled(qa), true);
    assert.equal(enabled(outside), false);
  });
}

test('preview eligibility still cannot substitute for a bound Google grant', t => {
  const names = ['PLATFORM_GOOGLE_CALENDAR_PREVIEW_ORGANIZATION_IDS', 'PLATFORM_GOOGLE_CALENDAR_ENABLED',
    'PLATFORM_GOOGLE_CALENDAR_PREVIEW_ORGANIZATION_ID', 'PLATFORM_GMAIL_SEND_PREVIEW_ORGANIZATION_IDS',
    'PLATFORM_GMAIL_SEND_ENABLED', 'PLATFORM_GMAIL_SEND_PREVIEW_ORGANIZATION_ID'];
  const old = names.map(name => process.env[name]);
  t.after(() => names.forEach((name,i) => old[i] === undefined ? delete process.env[name] : process.env[name] = old[i]));
  names.forEach(name => delete process.env[name]);
  process.env[names[0]] = reviewer;
  process.env[names[3]] = reviewer;
  const base = { provider_identity: { subject: 'synthetic', email_verified: true, email: 'review@example.test' } };
  assert.equal(calendarAllowed(base, reviewer), false);
  assert.equal(gmailSender(base, reviewer), null);
  const config = { ...base, gmail_send_authorized_subject: 'synthetic', granted_provider_scopes: [GOOGLE_CALENDAR_SCOPE, GMAIL_SEND_SCOPE, GMAIL_READ_SCOPE] };
  assert.equal(calendarAllowed(config, reviewer), true);
  assert.equal(gmailSender(config, reviewer), 'review@example.test');
  assert.equal(calendarAllowed(config, outside), false);
  assert.equal(gmailSender(config, outside), null);
  assert.equal(gmailSender({ ...config, gmail_send_authorized_subject: 'wrong' }, reviewer), null);
});
