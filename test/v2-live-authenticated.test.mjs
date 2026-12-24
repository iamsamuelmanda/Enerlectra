import test from 'node:test';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_TEST_URL || process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_TEST_ANON_KEY || process.env.SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const apiUrl = process.env.ONBOARDING_TEST_API_URL || 'http://127.0.0.1:4173';

test('authenticated onboarding provisions tenants and enforces cross-tenant isolation', async () => {
  assert.ok(supabaseUrl && anonKey && serviceRoleKey, 'Supabase test credentials are required');
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const anonymous = createClient(supabaseUrl, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const users = [];
  const emails = [];
  const organizations = [];

  async function createWorkspace(label) {
    const email = 'enerlectra-ci-' + label.toLowerCase() + '-' + crypto.randomUUID() + '@example.com';
    const password = 'Enerlectra-CI-' + crypto.randomUUID() + '!Aa9';
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    assert.ifError(created.error);
    users.push(created.data.user.id);
    emails.push(email);

    const client = createClient(supabaseUrl, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    assert.ifError(signedIn.error);
    assert.ok(signedIn.data.session?.access_token, 'test identity must receive an access token');

    const response = await fetch(apiUrl + '/api/onboarding/organizations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + signedIn.data.session.access_token,
      },
      body: JSON.stringify({ name: 'CI ' + label + ' ' + Date.now(), intent: 'OWNER' }),
    });
    const body = await response.json();
    assert.equal(response.status, 201, JSON.stringify(body));
    assert.ok(body.organization?.id, 'server must return the newly provisioned organization');
    organizations.push(body.organization.id);

    const discovered = await fetch(apiUrl + '/api/onboarding/organizations', {
      headers: { Authorization: 'Bearer ' + signedIn.data.session.access_token },
    });
    const discoveredBody = await discovered.json();
    assert.equal(discovered.status, 200, JSON.stringify(discoveredBody));
    assert.ok(discoveredBody.organizations.some((item) => item.id === body.organization.id),
      'organization discovery must return the authenticated actor’s active membership');

    return { client, token: signedIn.data.session.access_token, organizationId: body.organization.id };
  }

  try {
    const unauthenticated = await fetch(apiUrl + '/api/onboarding/organizations', { method: 'POST' });
    assert.equal(unauthenticated.status, 401, 'onboarding must reject missing authentication');

    const first = await createWorkspace('Alpha');
    const second = await createWorkspace('Beta');

    const ownQueue = await fetch(apiUrl + '/api/operations/queue', {
      headers: {
        Authorization: 'Bearer ' + first.token,
        'X-Organization-ID': first.organizationId,
      },
    });
    assert.equal(ownQueue.status, 200, await ownQueue.text());

    const crossTenantQueue = await fetch(apiUrl + '/api/operations/queue', {
      headers: {
        Authorization: 'Bearer ' + first.token,
        'X-Organization-ID': second.organizationId,
      },
    });
    const crossTenantBody = await crossTenantQueue.json();
    assert.equal(crossTenantQueue.status, 403, JSON.stringify(crossTenantBody));
    assert.match(String(crossTenantBody.code || ''), /MEMBERSHIP_NOT_FOUND|ORGANIZATION_CONTEXT_REQUIRED/);

    const ownEllie = await fetch(apiUrl + '/api/intelligence/ellie/brief', {
      headers: {
        Authorization: 'Bearer ' + first.token,
        'X-Organization-ID': first.organizationId,
      },
    });
    assert.equal(ownEllie.status, 200, await ownEllie.text());
    const preferenceHeaders = {
      Authorization: 'Bearer ' + first.token,
      'X-Organization-ID': first.organizationId,
      'Content-Type': 'application/json',
    };
    const preferencesResponse = await fetch(apiUrl + '/api/intelligence/ellie/notifications/preferences', {
      headers: preferenceHeaders,
    });
    const preferencesBody = await preferencesResponse.json();
    assert.equal(preferencesResponse.status, 200, JSON.stringify(preferencesBody));
    assert.equal(preferencesBody.preferences.find((item) => item.notificationType === 'ELLIE_APPROVAL_REQUIRED')?.mandatory, true);
    assert.equal(preferencesBody.preferences.find((item) => item.notificationType === 'ELLIE_REVIEW_COMPLETED')?.enabled, true);

    const updatePreferences = await fetch(apiUrl + '/api/intelligence/ellie/notifications/preferences', {
      method: 'PUT',
      headers: preferenceHeaders,
      body: JSON.stringify({ preferences: [{ notificationType: 'ELLIE_REVIEW_COMPLETED', enabled: false }] }),
    });
    const updatedPreferencesBody = await updatePreferences.json();
    assert.equal(updatePreferences.status, 200, JSON.stringify(updatedPreferencesBody));
    assert.equal(updatedPreferencesBody.preferences.find((item) => item.notificationType === 'ELLIE_REVIEW_COMPLETED')?.enabled, false);

    const disableMandatory = await fetch(apiUrl + '/api/intelligence/ellie/notifications/preferences', {
      method: 'PUT',
      headers: preferenceHeaders,
      body: JSON.stringify({ preferences: [{ notificationType: 'ELLIE_APPROVAL_REQUIRED', enabled: false }] }),
    });
    assert.equal(disableMandatory.status, 400, await disableMandatory.text());

    const ownNotificationFeed = await fetch(apiUrl + '/api/intelligence/ellie/notifications', {
      headers: preferenceHeaders,
    });
    assert.equal(ownNotificationFeed.status, 200, await ownNotificationFeed.text());

    const crossTenantPreferences = await fetch(apiUrl + '/api/intelligence/ellie/notifications/preferences', {
      headers: { Authorization: 'Bearer ' + first.token, 'X-Organization-ID': second.organizationId },
    });
    assert.equal(crossTenantPreferences.status, 403, await crossTenantPreferences.text());

    const restorePreferences = await fetch(apiUrl + '/api/intelligence/ellie/notifications/preferences', {
      method: 'PUT',
      headers: preferenceHeaders,
      body: JSON.stringify({ preferences: [{ notificationType: 'ELLIE_REVIEW_COMPLETED', enabled: true }] }),
    });
    assert.equal(restorePreferences.status, 200, await restorePreferences.text());


    const crossTenantEllie = await fetch(apiUrl + '/api/intelligence/ellie/brief', {
      headers: {
        Authorization: 'Bearer ' + first.token,
        'X-Organization-ID': second.organizationId,
      },
    });
    assert.equal(crossTenantEllie.status, 403, await crossTenantEllie.text());
  } finally {
    for (const organizationId of organizations.reverse()) {
      const archived = await admin.from('organizations')
        .update({ onboarding_state: 'PENDING_AUTHORITY' }).eq('id', organizationId);
      if (archived.error) throw new Error('Failed to prepare test organization cleanup ' + organizationId + ': ' + archived.error.message);

      // Trigger rules retain a tenant-scoped creator membership through
      // composite foreign keys. Remove disposable rules before deleting the
      // membership they reference; organization deletion alone is not used
      // here because this test explicitly verifies membership cleanup.
      for (const table of ['agent_event_trigger_rules', 'agent_schedule_trigger_rules']) {
        const removedRules = await admin.from(table).delete().eq('organization_id', organizationId);
        if (removedRules.error) throw new Error('Failed to clean ' + table + ' for test organization ' + organizationId + ': ' + removedRules.error.message);
      }

      const memberships = await admin.from('memberships').select('id').eq('organization_id', organizationId);
      if (memberships.error) throw new Error('Failed to inspect test memberships ' + organizationId + ': ' + memberships.error.message);
      const membershipIds = (memberships.data || []).map((membership) => membership.id);
      if (membershipIds.length) {
        const roles = await admin.from('membership_roles').delete().in('membership_id', membershipIds);
        if (roles.error) throw new Error('Failed to clean test membership roles ' + organizationId + ': ' + roles.error.message);
      }
      const removedMemberships = await admin.from('memberships').delete().eq('organization_id', organizationId);
      if (removedMemberships.error) throw new Error('Failed to clean test memberships ' + organizationId + ': ' + removedMemberships.error.message);
      const removedOrganization = await admin.from('organizations').delete().eq('id', organizationId);
      if (removedOrganization.error) throw new Error('Failed to clean test organization ' + organizationId + ': ' + removedOrganization.error.message);
    }
    for (const userId of users) {
      const { error } = await admin.auth.admin.deleteUser(userId);
      if (error) throw new Error('Failed to clean test identity ' + userId + ': ' + error.message);
    }
    if (emails.length) {
      const actors = await admin.from('actors').delete().in('email', emails);
      if (actors.error) throw new Error('Failed to clean test actors: ' + actors.error.message);
    }
  }
});
