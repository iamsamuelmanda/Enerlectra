import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const {validateNotificationPreferenceUpdates,REQUIRED_NOTIFICATION_PREFERENCE_TYPES}=await import('../server/src/routes/ellieNotifications.ts');
test('notification preferences validate known categories and reject duplicates',()=>{
 assert.equal(validateNotificationPreferenceUpdates([{notificationType:'ELLIE_REVIEW_COMPLETED',enabled:false}]).valid,true);
 assert.equal(validateNotificationPreferenceUpdates([{notificationType:'UNKNOWN',enabled:false}]).valid,false);
 assert.equal(validateNotificationPreferenceUpdates([{notificationType:'ELLIE_REVIEW_COMPLETED',enabled:false},{notificationType:'ELLIE_REVIEW_COMPLETED',enabled:true}]).valid,false);
});
test('approval, failure and recovery notifications cannot be disabled',()=>{
 for(const notificationType of REQUIRED_NOTIFICATION_PREFERENCE_TYPES){
  assert.equal(validateNotificationPreferenceUpdates([{notificationType,enabled:false}]).valid,false);
  assert.equal(validateNotificationPreferenceUpdates([{notificationType,enabled:true}]).valid,true);
 }
});
test('notification preferences are tenant and actor scoped and filter only the current actor feed',()=>{
 const route=readFileSync(new URL('../server/src/routes/ellieNotifications.ts',import.meta.url),'utf8');
 assert.match(route,/router\.get\('\/preferences'/);assert.match(route,/router\.put\('\/preferences'/);
 assert.match(route,/eq\('organization_id', context\.organizationId\)/);assert.match(route,/eq\('actor_id', context\.actorId\)/);
 assert.match(route,/notificationVisible\(item\.notification_type, disabledTypes\)/);
});
test('notification preferences use forced RLS and service-role-only grants',()=>{
 const migration=readFileSync(new URL('../supabase/v2/migrations/183_actor_notification_preferences.sql',import.meta.url),'utf8');
 assert.match(migration,/enable row level security/i);assert.match(migration,/force row level security/i);
 assert.match(migration,/revoke all .* from public,anon,authenticated/i);assert.match(migration,/grant select,insert,update,delete .* to service_role/i);
 assert.match(migration,/references public\.memberships\(organization_id,actor_id\)/i);
});
test('Settings renders personal notification controls alongside history',()=>{
 const source=readFileSync(new URL('../client/src/pages/Console.tsx',import.meta.url),'utf8');
 assert.match(source,/OrganizationNotificationSettings/);assert.match(source,/OrganizationNotificationHistory/);
});
