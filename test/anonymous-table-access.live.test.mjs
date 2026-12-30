import test from 'node:test';
import assert from 'node:assert/strict';
import { assertTestDatabase } from './support/test-database.mjs';

const TABLES = ['customers', 'sites', 'assets', 'observations', 'events', 'situations', 'situation_event_links', 'situation_history'];

test('a visitor who is not signed in is refused by the table itself, not only by its row rules', async () => {
  const url = process.env.SUPABASE_TEST_URL, key = process.env.SUPABASE_TEST_ANON_KEY;
  assertTestDatabase(url);
  for (const table of TABLES) for (const method of ['GET', 'POST', 'DELETE']) {
    const response = await fetch(url + '/rest/v1/' + table + (method === 'DELETE' ? '?organization_id=is.null' : ''), {
      method, headers: { apikey: key, 'Content-Type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}),
    });
    const body = await response.json().catch(() => null);
    // With only row rules in the way a read answers 200 and an empty list, which would hide the open permission.
    assert.equal(response.status, 401, 'anonymous ' + method + ' on ' + table + ' was not refused');
    assert.equal(body?.code, '42501', 'anonymous ' + method + ' on ' + table);
    assert.match(body.message, /^permission denied for table /, 'anonymous ' + method + ' on ' + table);
  }
});
