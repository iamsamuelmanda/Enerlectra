import assert from 'node:assert/strict';
import test from 'node:test';
import { connectionReturnScreen, saveConnectionAttempt } from '../client/src/lib/connection-return.ts';
import { dayKey, monthDays, onDay } from '../client/src/lib/calendar-days.ts';

const attemptId = '00000000-0000-4000-8000-000000000014', connectionId = '00000000-0000-4000-8000-000000000013';
const scope = { userId: '00000000-0000-4000-8000-000000000001', organizationId: '00000000-0000-4000-8000-000000000002' };
const store = () => { const data = new Map(); return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) }; };
const from = returnTo => { const storage = store(); saveConnectionAttempt(storage, scope, 'GOOGLE_WORKSPACE', connectionId, attemptId, Date.now() + 60000, returnTo); return storage; };
const back = (storage, id = attemptId) => connectionReturnScreen(new URL('https://app.example/workspace/settings/connections?connect_result=pending&connect_attempt=' + id), storage);

test('signing in with Google returns to the screen where the person started', () => {
  const target = new URL(back(from('/workspace/capabilities/FIELD_SERVICE?recordId=7')), 'https://app.example');
  assert.equal(target.pathname, '/workspace/capabilities/FIELD_SERVICE');
  assert.deepEqual(Object.fromEntries(target.searchParams), { recordId: '7', connect_result: 'pending', connect_attempt: attemptId });
});
test('started in Settings, somewhere outside the workspace, or in another attempt: stays in Settings', () => {
  for (const place of [undefined, '/workspace/settings/connections', 'https://elsewhere.example', '//elsewhere.example', '/workspace/../admin']) assert.equal(back(from(place)), null);
  assert.equal(back(from('/workspace'), connectionId), null);
  assert.equal(connectionReturnScreen(new URL('https://app.example/workspace/settings/connections'), from('/workspace')), null, 'Just opening Settings never moves anyone');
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
