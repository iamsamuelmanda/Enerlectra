import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
const migration=await readFile(new URL('../supabase/v2/migrations/173_user_session_administration.sql',import.meta.url),'utf8');
const component=await readFile(new URL('../client/src/components/SecuritySessionsSettings.tsx',import.meta.url),'utf8');
const consoleSource=await readFile(new URL('../client/src/pages/Console.tsx',import.meta.url),'utf8');
test('session inventory is restricted to the authenticated user and current JWT session',()=>{assert.match(migration,/where s\.user_id=\(select auth\.uid\(\)\)/);assert.match(migration,/auth\.jwt\(\)->>'session_id'/);assert.match(migration,/'is_current'/);assert.doesNotMatch(migration,/'ip'/);});
test('individual revocation cannot target the current or another user session',()=>{assert.match(migration,/p_session_id=v_current_session_id/);assert.match(migration,/where id=p_session_id and user_id=v_user_id/);assert.match(migration,/SESSION_NOT_FOUND/);assert.match(migration,/security_session_events_immutable/);});
assert.match(consoleSource,/\['sessions', 'Signed-in devices'/);
