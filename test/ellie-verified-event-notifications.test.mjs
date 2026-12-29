import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/v2/migrations/115_ellie_verified_event_notifications.sql', import.meta.url), 'utf8');
const route = readFileSync(new URL('../server/src/routes/ellieNotifications.ts', import.meta.url), 'utf8');
const index = readFileSync(new URL('../server/src/index.ts', import.meta.url), 'utf8');

test('Ellie notifications are emitted transactionally only from trusted event and schedule runs', () => {
  assert.match(migration, /after insert on public\.agent_runs/i);
  assert.match(migration, /after update of status on public\.agent_runs/i);
  assert.match(migration, /new\.idempotency_key like 'integration-event:%:%'/);
  assert.match(migration, /new\.idempotency_key like 'schedule:%:%'/);
  assert.match(migration, /from public\.events/);
  assert.doesNotMatch(migration, /event_row\.payload/);
  assert.match(migration, /left\(/);
  assert.match(migration, /split_part\(new\.idempotency_key, ':', 2\) !~\*/);
  assert.match(migration, /unique \(organization_id, agent_run_id, notification_type\)/i);
  assert.match(migration, /on conflict \(organization_id, agent_run_id, notification_type\) do nothing/i);
  assert.match(migration, /ELLIE_APPROVAL_REQUIRED/);
  assert.match(migration, /ELLIE_REVIEW_COMPLETED/);
  assert.match(migration, /ELLIE_REVIEW_FAILED/);
  assert.match(migration, /ELLIE_REVIEW_RECOVERY_REQUIRED/);
  assert.match(migration, /security invoker/i);
  assert.doesNotMatch(migration, /security definer/i);
  assert.match(migration, /revoke all on function public\.create_ellie_run_notification/);
  assert.match(migration, /revoke all on function public\.create_ellie_run_state_notification/);
});

test('notification reads are isolated by authenticated tenant and actor and remain disabled before schema deployment', () => {
  assert.match(route, /createTenantContextResolver\(authDb\)/);
  assert.match(route, /recommendation\.read/);
  assert.match(route, /ELLIE_NOTIFICATIONS_ENABLED !== 'true'/);
  assert.match(route, /ELLIE_NOTIFICATIONS_DISABLED/);
  assert.match(route, /\.eq\('organization_id', context\.organizationId\)/);
  assert.match(route, /\.eq\('actor_id', context\.actorId\)/);
  assert.match(route, /NOTIFICATION_NOT_FOUND/);
  assert.match(route, /onConflict: 'organization_id,notification_id,actor_id'/);
  assert.match(route, /router\.post\('\/:notificationId\/read'/);
  assert.match(route, /router\.put\('\/preferences'/);
  // Preferences, and turning alerts on for the person's own phone.
  assert.deepEqual([...route.matchAll(/router\.put\('([^']+)'/g)].map(match => match[1]).sort(), ['/phone', '/preferences']);
  assert.doesNotMatch(route, /router\.(patch|delete)\(/);
});

test('notification API is mounted under the authenticated intelligence namespace', () => {
  assert.match(index, /createEllieNotificationsRouter/);
  assert.match(index, /app\.use\('\/api\/intelligence\/ellie\/notifications'/);
});
