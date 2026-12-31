import assert from 'node:assert/strict';
import test from 'node:test';
import { connectionSettingsPath, settingsTool } from '../client/src/lib/connection-return.ts';
import { dayKey, monthDays, onDay } from '../client/src/lib/calendar-days.ts';

test('setting up a tool always happens in Settings, already open on that tool', () => {
  assert.equal(connectionSettingsPath(), '/workspace/settings/connections');
  assert.equal(connectionSettingsPath('GOOGLE_WORKSPACE', true), '/workspace/settings/connections?tool=google&signIn=1');
  for (const provider of ['GOOGLE_WORKSPACE', 'WHATSAPP_BUSINESS', 'MICROSOFT_365', 'PAWAPAY_MOBILE_MONEY', 'AFRICAS_TALKING_SMS', 'PHONE_SMS_GATEWAY', 'MCP_APP', 'VICTRON_VRM', 'DEYE_CLOUD', 'SOLARMAN'])
    assert.equal(settingsTool(new URL(connectionSettingsPath(provider), 'https://app.example')), provider);
  assert.equal(settingsTool(new URL('https://app.example/workspace/settings/connections?tool=unknown')), null);
  assert.equal(connectionSettingsPath('SOMETHING_ELSE'), '/workspace/settings/connections');
});
test('the month always starts on a Monday and covers every day; events sit on the right days', () => {
  for (const [y, m, weeks] of [[2027, 1, 4], [2026, 11, 5], [2027, 7, 6]]) {
    const days = monthDays(new Date(y, m, 1));
    assert.equal(days[0].getDay(), 1); assert.equal(days.length, weeks * 7);
    assert.equal(days.filter(day => day.getMonth() === m).length, new Date(y, m + 1, 0).getDate());
  }
  const late = { allDay: false, start: new Date(2027, 0, 5, 22).toISOString(), end: new Date(2027, 0, 6).toISOString() };
  assert.equal(onDay(late, dayKey(new Date(2027, 0, 5))), true);
  assert.equal(onDay(late, dayKey(new Date(2027, 0, 6))), false, 'Ending at midnight isn’t the next day');
});
