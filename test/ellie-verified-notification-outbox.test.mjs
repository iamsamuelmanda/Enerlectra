import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const route = readFileSync(new URL('../server/src/routes/ellieNotifications.ts', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/v2/migrations/117_ellie_verified_notification_outbox.sql', import.meta.url), 'utf8');
const composition = readFileSync(new URL('../server/src/index.ts', import.meta.url), 'utf8');

test('Ellie notifications are derived from independently verified successful receipts only', () => {
  assert.ok(migration.includes('after insert on public.agent_execution_receipt_verifications'));
  assert.ok(migration.includes("receipt.receipt_type <> 'SYSTEM_ACTION_SUCCEEDED'"));
  assert.ok(migration.includes("verification.status <> 'VERIFIED'"));
  assert.ok(migration.includes("run_agent_key <> 'ellie'"));
  assert.ok(migration.includes('verified-receipt:'));
  assert.ok(migration.includes('unique (organization_id, verification_id)'));
});

test('the existing notification feed is preserved and extended with independently verified outcomes', () => {
  assert.ok(route.includes("from('organization_notifications')"));
  assert.ok(route.includes("from('ellie_notification_outbox')"));
  assert.ok(route.includes("notificationSource: 'legacy'"));
  assert.ok(route.includes("notificationSource: 'verified_outcome'"));
  assert.ok(route.includes("ELLIE_VERIFIED_OUTCOME_NOTIFICATIONS_ENABLED === 'true'"));
});

test('notification reads remain tenant- and actor-scoped across both notification stores', () => {
  assert.ok(route.includes(".eq('organization_id', context.organizationId)"));
  assert.ok(route.includes(".eq('actor_id', context.actorId)"));
  assert.ok(route.includes('organization_notification_reads'));
  assert.ok(route.includes('ellie_notification_receipts'));
  assert.ok(route.includes("ELLIE_NOTIFICATIONS_ENABLED !== 'true'"));
});

test('notification endpoints are mounted at the existing workspace API path', () => {
  assert.ok(composition.includes("app.use('/api/intelligence/ellie/notifications', createEllieNotificationsRouter(supabase, supabase))"));
});
