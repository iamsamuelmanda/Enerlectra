// Migration 203 — authenticated tenant-access hardening acceptance suite.
//
// This suite verifies the eight acceptance checks documented in
// docs/security/sql/203_post_deploy_verify.sql against a real Supabase project
// using real authenticated sessions.
//
// The control path matters. Migration 203 exists because a caller holding a
// Supabase access token could call PostgREST directly and bypass the API tenant
// resolver. Every denial below is therefore driven through PostgREST with the
// user's own bearer token, not through the application API. A denial observed
// only through the application API would not prove the boundary that 203 closes.
//
// Structure.
//
//   * Eight numbered acceptance tests, one per documented check. They are the
//     release gate: all eight must pass before traffic is restored.
//   * A separate negative-control group. Each control pairs a permitted
//     operation with a denied one on the same row through the same PostgREST
//     path, so a denial can only be attributed to the security condition under
//     test and never to an empty fixture, a broken grant or a blanket refusal.
//     Reverting any one of the four conditions hardened by migration 203 flips
//     exactly one control and fails exactly one check.
//
// Identities and organisations are synthetic and created for this suite only.
// No real customer data is read or written.
//
// Fixture safety.
//
//   * The suite fails closed unless the target project is positively
//     identified. There is no generic environment-variable fallback, so the
//     suite can never be redirected to a project the operator did not name.
//   * Every synthetic resource is registered for cleanup the moment it is
//     created, so an interrupted setup cannot leave an account behind.
//   * Cleanup runs after a partial setup failure, after an assertion failure
//     and after ordinary completion. It deletes dependents before the
//     resources they reference, inspects the error returned by every
//     operation, and reports anything it could not remove.
//
// The schema-level conditions that cannot be observed through PostgREST — the
// function bodies and the trigger-function ACL — are covered by
// docs/security/sql/203_post_deploy_verify.sql, which runs in the same release
// window, and by test/migration-203-detection-control.test.mjs, which proves
// the detector distinguishes the secure migration from its insecure baseline.
// This suite covers the behavioural half.

import test, { describe, before, after } from 'node:test';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { resolveLiveTestTarget } from './support/live-test-target.mjs';
import {
  createFixtureLedger,
  describeCleanupReport,
  FIXTURE_KIND,
} from './support/synthetic-fixture-ledger.mjs';
import { createSyntheticTenant, signInSyntheticIdentity } from './support/synthetic-tenant-fixture.mjs';

const target = resolveLiveTestTarget({
  env: process.env,
  requireVariable: 'REQUIRE_MIGRATION_203_TESTS',
});
const configured = target.configured;
const supabaseUrl = target.url;
const anonKey = target.anonKey;
const serviceRoleKey = target.serviceRoleKey;

// PostgREST reports a refused privilege as SQLSTATE 42501 and a rejected row
// through a policy as an empty result set. Both are authorisation outcomes.
const AUTHORISATION_REFUSAL = /permission denied|not authorized|unauthorized|42501|PGRST/i;

describe('migration 203 tenant access hardening acceptance', { skip: !configured }, () => {
  let admin;
  let anonClient;
  const sessions = [];
  const tenants = [];
  const ledger = createFixtureLedger({ label: 'migration 203 acceptance fixtures', purgeSyntheticOrganizations: true });

  async function cleanupFixtures() {
    if (!admin) return null;
    return ledger.cleanup(admin, {
      onReport: (report) => console.log(describeCleanupReport(report)),
    });
  }

  async function createTenantFixture(label, roleKey = 'OWNER') {
    const created = await createSyntheticTenant({
      admin,
      ledger,
      label,
      roleKey,
      emailSlug: label,
    });
    const { client, accessToken } = await signInSyntheticIdentity({
      url: supabaseUrl,
      anonKey,
      identity: created,
    });
    sessions.push(client);
    const tenant = { ...created, client, token: accessToken };
    tenants.push(tenant);
    return tenant;
  }

  async function insertTenantCustomer(tenant) {
    const { data, error } = await admin
      .from('customers')
      .insert({
        organization_id: tenant.organizationId,
        external_ref: `m203-${crypto.randomUUID()}`,
        name: 'M203 Synthetic Customer',
        email: 'm203-customer@example.invalid',
        status: 'ACTIVE',
      })
      .select('id')
      .single();
    assert.ifError(error);
    ledger.register(FIXTURE_KIND.CUSTOMER, data.id, { organizationId: tenant.organizationId });
    return data.id;
  }

  async function insertTenantAction(tenant, values) {
    // The action is created through the signed-in tenant, not through the
    // service role. `private.enforce_action_integrity` requires a current
    // actor for every insert, and a service-role request has no current
    // actor, so a service-role insert is refused with
    // `ACTIVE_ACTOR_REQUIRED` before it reaches any assertion. Creating the
    // action as the tenant also exercises the same path the application
    // uses.
    const { data, error } = await tenant.client
      .from('actions')
      .insert({
        organization_id: tenant.organizationId,
        requested_by_actor_id: tenant.actorId,
        consequence_class: 'OBSERVATIONAL',
        ...values,
      })
      .select('id,status,metadata,target,consequence_class')
      .single();
    assert.ifError(error);
    ledger.register(FIXTURE_KIND.ACTION, data.id, { organizationId: tenant.organizationId });
    return data;
  }

  before(async () => {
    admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    anonClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    try {
      const owner = await createTenantFixture('M203 Synthetic Owner');
      owner.customerId = await insertTenantCustomer(owner);
    } catch (error) {
      // A setup that fails half-way must not leave a synthetic account in the
      // project. The cleanup is idempotent, so the `after` hook can run it
      // again without consequence.
      const report = await cleanupFixtures();
      if (report?.residual?.length || report?.errors?.length) {
        console.error(describeCleanupReport(report));
      }
      throw error;
    }
  });

  after(async () => {
    for (const client of sessions) {
      try {
        await client.auth.signOut();
      } catch {
        // A session that cannot be signed out is not a fixture residue: the
        // auth identity is removed by the cleanup pass below.
      }
    }
    if (!admin) return;
    const report = await cleanupFixtures();
    assert.deepEqual(
      report.errors,
      [],
      `fixture cleanup reported errors: ${JSON.stringify(report.errors)}`,
    );
    assert.deepEqual(
      report.residual,
      [],
      `fixture cleanup left residual resources: ${JSON.stringify(report.residual)}`,
    );
  });

  // ---------------------------------------------------------------------------
  // The eight documented acceptance checks.
  // ---------------------------------------------------------------------------

  test('check 1 — profile display_name/email/phone update succeeds', async () => {
    const tenant = tenants[0];
    const displayName = `M203 Profile ${crypto.randomUUID()}`;
    const email = `enerlectra-m203-profile-${crypto.randomUUID()}@example.invalid`;
    const phone = '+26097' + String(Math.floor(Math.random() * 10000000)).padStart(7, '0');

    const updated = await tenant.client
      .from('actors')
      .update({ display_name: displayName, email, phone })
      .eq('id', tenant.actorId)
      .select('id,display_name,email,phone,status,actor_type')
      .single();
    assert.ifError(updated.error);
    assert.equal(updated.data.display_name, displayName, 'display_name must remain writable');
    assert.equal(updated.data.email, email, 'email must remain writable');
    assert.equal(updated.data.phone, phone, 'phone must remain writable');
    assert.equal(updated.data.status, 'ACTIVE', 'a profile update must not alter the lifecycle column');
    assert.equal(updated.data.actor_type, 'HUMAN', 'a profile update must not alter the actor type');

    // The same row must still be readable through the same session, so the
    // update above is proven to have been persisted and not merely accepted.
    const persisted = await tenant.client
      .from('actors')
      .select('display_name,email,phone')
      .eq('id', tenant.actorId)
      .single();
    assert.ifError(persisted.error);
    assert.equal(persisted.data.display_name, displayName);
    assert.equal(persisted.data.email, email);
    assert.equal(persisted.data.phone, phone);
  });

  test('check 2 — a suspended actor cannot update status/actor_type', async () => {
    const tenant = tenants[0];

    // CONTROL: before suspension the identity is fully operational, so a
    // refusal below cannot be explained by an inert session.
    const beforeSuspension = await tenant.client
      .from('memberships')
      .select('id')
      .eq('organization_id', tenant.organizationId);
    assert.ifError(beforeSuspension.error);
    assert.ok(
      beforeSuspension.data.length >= 1,
      'CONTROL: the active actor must observe its own membership before suspension',
    );

    const suspended = await admin
      .from('actors')
      .update({ status: 'SUSPENDED' })
      .eq('id', tenant.actorId)
      .select('id,status')
      .single();
    assert.ifError(suspended.error);
    assert.equal(suspended.data.status, 'SUSPENDED');

    try {
      // DETECTOR for migration 203 finding 2. With a table-level UPDATE grant
      // in place — the state this migration reasserts is absent — both writes
      // below would succeed and a suspended actor could reactivate itself.
      const selfReactivation = await tenant.client
        .from('actors')
        .update({ status: 'ACTIVE' })
        .eq('id', tenant.actorId)
        .select('id,status');
      assert.ok(selfReactivation.error, 'DETECTOR: a suspended actor must not reactivate itself');
      assert.match(selfReactivation.error.message, AUTHORISATION_REFUSAL);

      const typeWrite = await tenant.client
        .from('actors')
        .update({ actor_type: 'SYSTEM' })
        .eq('id', tenant.actorId)
        .select('id,actor_type');
      assert.ok(typeWrite.error, 'DETECTOR: a suspended actor must not change its own actor_type');
      assert.match(typeWrite.error.message, AUTHORISATION_REFUSAL);

      const unchanged = await admin
        .from('actors')
        .select('status,actor_type')
        .eq('id', tenant.actorId)
        .single();
      assert.ifError(unchanged.error);
      assert.equal(unchanged.data.status, 'SUSPENDED', 'the actor lifecycle must be unchanged');
      assert.equal(unchanged.data.actor_type, 'HUMAN', 'the actor type must be unchanged');

      // DETECTOR for migration 203 finding 1: a suspended actor must also lose
      // access to protected tenant operations, not only to its own columns.
      const memberships = await tenant.client
        .from('memberships')
        .select('id')
        .eq('organization_id', tenant.organizationId);
      assert.ifError(memberships.error);
      assert.equal(
        memberships.data.length,
        0,
        'DETECTOR: a suspended actor must not observe tenant memberships',
      );

      const customers = await tenant.client
        .from('customers')
        .select('id')
        .eq('organization_id', tenant.organizationId);
      assert.ifError(customers.error);
      assert.equal(
        customers.data.length,
        0,
        'DETECTOR: a suspended actor must not observe tenant customer records',
      );

      // The actor's own profile row carries no tenant data and remains
      // readable. The suite asserts that distinction so the refusals above are
      // not mistaken for a blanket lockout.
      const ownProfile = await tenant.client
        .from('actors')
        .select('id,status')
        .eq('id', tenant.actorId);
      assert.ifError(ownProfile.error);
      assert.equal(ownProfile.data.length, 1, 'the actor may still read its own profile row');
      assert.equal(ownProfile.data[0].status, 'SUSPENDED');
    } finally {
      const restored = await admin.from('actors').update({ status: 'ACTIVE' }).eq('id', tenant.actorId);
      assert.ifError(restored.error);
    }
  });

  test('check 3 — a suspended organisation returns zero rows and cannot self-reactivate', async () => {
    const tenant = tenants[0];

    // CONTROL: the active organisation exposes its own records to its owner.
    const memberships = await tenant.client
      .from('memberships')
      .select('id')
      .eq('organization_id', tenant.organizationId);
    assert.ifError(memberships.error);
    assert.ok(
      memberships.data.length >= 1,
      'CONTROL: the active organisation must expose its memberships to its owner',
    );

    const customers = await tenant.client
      .from('customers')
      .select('id')
      .eq('organization_id', tenant.organizationId);
    assert.ifError(customers.error);
    assert.ok(
      customers.data.length >= 1,
      'CONTROL: the active organisation must expose its customer records to its owner',
    );

    const suspended = await admin
      .from('organizations')
      .update({ status: 'SUSPENDED' })
      .eq('id', tenant.organizationId)
      .select('id,status')
      .single();
    assert.ifError(suspended.error);
    assert.equal(suspended.data.status, 'SUSPENDED');

    try {
      const hiddenCustomers = await tenant.client
        .from('customers')
        .select('id')
        .eq('organization_id', tenant.organizationId);
      assert.ifError(hiddenCustomers.error);
      assert.equal(
        hiddenCustomers.data.length,
        0,
        'DETECTOR: a suspended organisation must not expose customer records',
      );

      const hiddenMemberships = await tenant.client
        .from('memberships')
        .select('id')
        .eq('organization_id', tenant.organizationId);
      assert.ifError(hiddenMemberships.error);
      assert.equal(
        hiddenMemberships.data.length,
        0,
        'DETECTOR: a suspended organisation must not expose membership records',
      );

      const hiddenOrganization = await tenant.client
        .from('organizations')
        .select('id,status')
        .eq('id', tenant.organizationId);
      assert.ifError(hiddenOrganization.error);
      assert.equal(
        hiddenOrganization.data.length,
        0,
        'DETECTOR: a suspended organisation must not expose its own organisation row',
      );

      // The suspended tenant must not be able to lift its own suspension.
      const reactivation = await tenant.client
        .from('organizations')
        .update({ status: 'ACTIVE' })
        .eq('id', tenant.organizationId)
        .select('id,status');
      assert.ok(
        reactivation.error || (reactivation.data ?? []).length === 0,
        'DETECTOR: a suspended organisation must not be able to reactivate itself',
      );

      const stillSuspended = await admin
        .from('organizations')
        .select('status')
        .eq('id', tenant.organizationId)
        .single();
      assert.ifError(stillSuspended.error);
      assert.equal(
        stillSuspended.data.status,
        'SUSPENDED',
        'the organisation status must be unchanged by the self-reactivation attempt',
      );
    } finally {
      const restored = await admin
        .from('organizations')
        .update({ status: 'ACTIVE' })
        .eq('id', tenant.organizationId);
      assert.ifError(restored.error);
    }
  });

  test('check 4 — service-role recovery of a suspended organisation succeeds', async () => {
    const tenant = tenants[0];

    const suspended = await admin
      .from('organizations')
      .update({ status: 'SUSPENDED' })
      .eq('id', tenant.organizationId)
      .select('id,status')
      .single();
    assert.ifError(suspended.error);
    assert.equal(suspended.data.status, 'SUSPENDED');

    const denied = await tenant.client
      .from('customers')
      .select('id')
      .eq('organization_id', tenant.organizationId);
    assert.ifError(denied.error);
    assert.equal(denied.data.length, 0, 'the suspended tenant must be denied before recovery');

    // CONTROL: the privileged path still observes the very records the tenant
    // cannot. This proves the refusal above is an authorisation decision and
    // not missing or deleted data.
    const privileged = await admin
      .from('customers')
      .select('id')
      .eq('organization_id', tenant.organizationId);
    assert.ifError(privileged.error);
    assert.ok(
      privileged.data.length >= 1,
      'CONTROL: the service role must still observe the tenant records the actor cannot',
    );

    const recovered = await admin
      .from('organizations')
      .update({ status: 'ACTIVE' })
      .eq('id', tenant.organizationId)
      .select('id,status')
      .single();
    assert.ifError(recovered.error);
    assert.equal(recovered.data.status, 'ACTIVE', 'the service role must be able to restore the tenant');

    const restored = await tenant.client
      .from('customers')
      .select('id')
      .eq('organization_id', tenant.organizationId);
    assert.ifError(restored.error);
    assert.ok(
      restored.data.length >= 1,
      'DETECTOR: the actor must regain access immediately after authorised recovery',
    );
  });

  test('check 5 — action metadata/target/consequence_class rewrite is rejected after approval', async () => {
    const tenant = tenants[0];
    const originalMetadata = { binding: 'm203-acceptance', nonce: crypto.randomUUID() };

    const created = await insertTenantAction(tenant, {
      action_type: 'M203_ACCEPTANCE_PROBE',
      scope_type: 'ORGANIZATION',
      scope_key: `m203-acceptance-${crypto.randomUUID()}`,
      target: { reference: 'm203-acceptance' },
      metadata: originalMetadata,
      idempotency_key: `m203-${crypto.randomUUID()}`,
    });
    assert.equal(created.status, 'PROPOSED');

    // CONTROL: the same actor, through the same PostgREST path, may perform the
    // legitimate approval transition on the same row. The rejections below are
    // therefore field-specific and not a blanket refusal on the action ledger.
    const authorized = await tenant.client
      .from('actions')
      .update({ status: 'AUTHORIZED', authorized_by_actor_id: tenant.actorId })
      .eq('id', created.id)
      .select('id,status,authorized_by_actor_id,authorized_at');
    assert.ifError(authorized.error);
    assert.equal(authorized.data.length, 1, 'CONTROL: the creator must be able to authorise the action');
    assert.equal(authorized.data[0].status, 'AUTHORIZED');

    for (const [field, value] of [
      ['metadata', { binding: 'rewritten', nonce: crypto.randomUUID() }],
      ['target', { reference: 'rewritten' }],
      ['consequence_class', 'FINANCIAL'],
    ]) {
      const rewrite = await tenant.client
        .from('actions')
        .update({ [field]: value })
        .eq('id', created.id)
        .select('id');
      assert.ok(
        rewrite.error,
        `DETECTOR: rewriting action ${field} after approval must be rejected`,
      );
      assert.match(rewrite.error.message, /AUTHORIZED_ACTION_FIELDS_IMMUTABLE/);
    }

    const persisted = await admin
      .from('actions')
      .select('metadata,target,consequence_class')
      .eq('id', created.id)
      .single();
    assert.ifError(persisted.error);
    assert.deepEqual(persisted.data.metadata, originalMetadata, 'the metadata binding must be unchanged');
    assert.deepEqual(persisted.data.target, { reference: 'm203-acceptance' }, 'the target must be unchanged');
    assert.equal(persisted.data.consequence_class, 'OBSERVATIONAL', 'the consequence class must be unchanged');
  });

  test('check 6 — PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED still succeeds', async () => {
    const tenant = tenants[0];

    const created = await insertTenantAction(tenant, {
      action_type: 'M203_LIFECYCLE_PROBE',
      scope_type: 'ORGANIZATION',
      scope_key: `m203-lifecycle-${crypto.randomUUID()}`,
      target: { reference: 'm203-lifecycle' },
      metadata: { binding: 'm203-lifecycle' },
      idempotency_key: `m203-${crypto.randomUUID()}`,
    });
    const actionId = created.id;
    assert.equal(created.status, 'PROPOSED');

    const authorized = await tenant.client
      .from('actions')
      .update({ status: 'AUTHORIZED', authorized_by_actor_id: tenant.actorId })
      .eq('id', actionId)
      .select('id,status,authorized_at,authorized_by_actor_id');
    assert.ifError(authorized.error);
    assert.equal(authorized.data.length, 1);
    assert.equal(authorized.data[0].status, 'AUTHORIZED');
    assert.ok(authorized.data[0].authorized_at, 'the approval timestamp must be attributed');
    assert.equal(authorized.data[0].authorized_by_actor_id, tenant.actorId);

    const executing = await tenant.client
      .from('actions')
      .update({ status: 'EXECUTING' })
      .eq('id', actionId)
      .select('id,status,started_at');
    assert.ifError(executing.error);
    assert.equal(executing.data.length, 1);
    assert.equal(executing.data[0].status, 'EXECUTING');
    assert.ok(executing.data[0].started_at, 'the execution timestamp must be attributed');

    const succeeded = await tenant.client
      .from('actions')
      .update({ status: 'SUCCEEDED' })
      .eq('id', actionId)
      .select('id,status,completed_at');
    assert.ifError(succeeded.error);
    assert.equal(succeeded.data.length, 1);
    assert.equal(succeeded.data[0].status, 'SUCCEEDED');
    assert.ok(succeeded.data[0].completed_at, 'the completion timestamp must be attributed');

    const persisted = await admin
      .from('actions')
      .select('status,authorized_by_actor_id,authorized_at,started_at,completed_at')
      .eq('id', actionId)
      .single();
    assert.ifError(persisted.error);
    assert.equal(persisted.data.status, 'SUCCEEDED');
    assert.ok(persisted.data.authorized_at);
    assert.ok(persisted.data.started_at);
    assert.ok(persisted.data.completed_at);
  });

  test('check 7 — terminal action mutation is rejected', async () => {
    const tenant = tenants[0];

    const created = await insertTenantAction(tenant, {
      action_type: 'M203_TERMINAL_PROBE',
      scope_type: 'ORGANIZATION',
      scope_key: `m203-terminal-${crypto.randomUUID()}`,
      target: { reference: 'm203-terminal' },
      metadata: { binding: 'm203-terminal' },
      idempotency_key: `m203-${crypto.randomUUID()}`,
    });
    const actionId = created.id;

    const authorized = await tenant.client
      .from('actions')
      .update({ status: 'AUTHORIZED', authorized_by_actor_id: tenant.actorId })
      .eq('id', actionId)
      .select('id,status');
    assert.ifError(authorized.error);
    assert.equal(authorized.data.length, 1);

    const executing = await tenant.client
      .from('actions')
      .update({ status: 'EXECUTING' })
      .eq('id', actionId)
      .select('id,status');
    assert.ifError(executing.error);
    assert.equal(executing.data.length, 1);

    const succeeded = await tenant.client
      .from('actions')
      .update({ status: 'SUCCEEDED' })
      .eq('id', actionId)
      .select('id,status,completed_at');
    assert.ifError(succeeded.error);
    assert.equal(succeeded.data.length, 1);
    assert.equal(succeeded.data[0].status, 'SUCCEEDED');

    // DETECTOR: the terminal guard fires before the field immutability guard, so
    // a terminal row refuses both a lifecycle change and a payload rewrite.
    const statusRewrite = await tenant.client
      .from('actions')
      .update({ status: 'EXECUTING' })
      .eq('id', actionId)
      .select('id,status');
    assert.ok(statusRewrite.error, 'DETECTOR: a terminal action must not be moved back to EXECUTING');
    assert.match(statusRewrite.error.message, /ACTION_TERMINAL_IMMUTABLE/);

    const payloadRewrite = await tenant.client
      .from('actions')
      .update({ metadata: { binding: 'rewritten-after-terminal' } })
      .eq('id', actionId)
      .select('id');
    assert.ok(payloadRewrite.error, 'DETECTOR: a terminal action payload must not be rewritten');
    assert.match(payloadRewrite.error.message, /ACTION_TERMINAL_IMMUTABLE/);

    const persisted = await admin
      .from('actions')
      .select('status,metadata')
      .eq('id', actionId)
      .single();
    assert.ifError(persisted.error);
    assert.equal(persisted.data.status, 'SUCCEEDED', 'the terminal status must be unchanged');
    assert.deepEqual(persisted.data.metadata, { binding: 'm203-terminal' }, 'the terminal payload must be unchanged');
  });

  test('check 8 — anon has no table access', async () => {
    // CONTROL: the anonymous credential is valid for this project, so every
    // refusal below is a table or row policy decision and not a bad credential.
    const health = await fetch(`${supabaseUrl}/auth/v1/health`, { headers: { apikey: anonKey } });
    assert.equal(health.status, 200, 'CONTROL: the anonymous credential must be valid for this project');

    for (const table of ['actors', 'organizations', 'memberships', 'customers']) {
      const result = await anonClient.from(table).select('*').limit(1);
      assert.equal(
        (result.data ?? []).length,
        0,
        `DETECTOR: anonymous access to ${table} must not expose any protected row`,
      );
      if (result.error) {
        assert.match(
          result.error.message,
          AUTHORISATION_REFUSAL,
          `the refusal for ${table} must be an authorisation refusal`,
        );
      }
    }

    // CONTROL: the same tables are populated and reachable for the authorised
    // member, so the anonymous result above cannot be explained by empty data.
    const tenant = tenants[0];
    const authorized = await tenant.client
      .from('organizations')
      .select('id,status')
      .eq('id', tenant.organizationId);
    assert.ifError(authorized.error);
    assert.equal(authorized.data.length, 1, 'CONTROL: the authorised member must observe its organisation');
  });

  // ---------------------------------------------------------------------------
  // Negative controls.
  //
  // Each control proves that a denial in the acceptance checks is caused by the
  // security condition under test and by nothing else. Reverting a single
  // condition hardened by migration 203 turns the matching control from a
  // denial into a success and fails the corresponding acceptance check.
  // ---------------------------------------------------------------------------

  describe('negative controls', () => {
    test('the organisation-status gate and the actor-status gate are independently detectable', async () => {
      const tenant = tenants[0];

      // CONTROL: both states are healthy, so the tenant is visible.
      const visible = await tenant.client
        .from('customers')
        .select('id')
        .eq('organization_id', tenant.organizationId);
      assert.ifError(visible.error);
      assert.ok(visible.data.length >= 1, 'CONTROL: the healthy tenant must be visible');

      // DETECTOR A: the organisation status alone removes visibility. The two
      // conditions are enforced by two different predicates inside the same
      // helper, so removing either one alone is detectable.
      await admin.from('organizations').update({ status: 'SUSPENDED' }).eq('id', tenant.organizationId);
      try {
        const hidden = await tenant.client
          .from('customers')
          .select('id')
          .eq('organization_id', tenant.organizationId);
        assert.ifError(hidden.error);
        assert.equal(hidden.data.length, 0, 'DETECTOR A: the organisation status must gate tenant visibility');
      } finally {
        await admin.from('organizations').update({ status: 'ACTIVE' }).eq('id', tenant.organizationId);
      }

      // DETECTOR B: the actor status alone removes visibility.
      await admin.from('actors').update({ status: 'SUSPENDED' }).eq('id', tenant.actorId);
      try {
        const hidden = await tenant.client
          .from('customers')
          .select('id')
          .eq('organization_id', tenant.organizationId);
        assert.ifError(hidden.error);
        assert.equal(hidden.data.length, 0, 'DETECTOR B: the actor status must gate tenant visibility');
      } finally {
        await admin.from('actors').update({ status: 'ACTIVE' }).eq('id', tenant.actorId);
      }

      // CONTROL: restoring both states restores visibility. The refusals above
      // are therefore conditional, not a permanently locked fixture.
      const restored = await tenant.client
        .from('customers')
        .select('id')
        .eq('organization_id', tenant.organizationId);
      assert.ifError(restored.error);
      assert.ok(restored.data.length >= 1, 'CONTROL: the tenant must be visible again once both states are restored');
    });

    test('the actor column grant is the only reason a lifecycle write is refused', async () => {
      const tenant = tenants[0];

      // CONTROL: a permitted profile column is writable on the same row, in the
      // same session, through the same PostgREST path.
      const permitted = await tenant.client
        .from('actors')
        .update({ display_name: `M203 Negative Control ${crypto.randomUUID()}` })
        .eq('id', tenant.actorId)
        .select('id,display_name');
      assert.ifError(permitted.error);
      assert.equal(permitted.data.length, 1, 'CONTROL: a profile column must remain writable');

      // DETECTOR: the lifecycle column on the same row is refused.
      const refused = await tenant.client
        .from('actors')
        .update({ status: 'SUSPENDED' })
        .eq('id', tenant.actorId)
        .select('id,status');
      assert.ok(refused.error, 'DETECTOR: a lifecycle column must be refused');
      assert.match(refused.error.message, AUTHORISATION_REFUSAL);

      const unchanged = await admin
        .from('actors')
        .select('status')
        .eq('id', tenant.actorId)
        .single();
      assert.ifError(unchanged.error);
      assert.equal(unchanged.data.status, 'ACTIVE', 'the actor lifecycle must be unchanged');
    });

    test('the action ledger accepts the legal transition and refuses the frozen-field rewrite on the same row', async () => {
      const tenant = tenants[0];

      const created = await insertTenantAction(tenant, {
        action_type: 'M203_CONTROL_PROBE',
        scope_type: 'ORGANIZATION',
        scope_key: `m203-control-${crypto.randomUUID()}`,
        target: { reference: 'm203-control' },
        metadata: { binding: 'm203-control' },
        idempotency_key: `m203-${crypto.randomUUID()}`,
      });

      // CONTROL: the legal transition on this very row succeeds.
      const authorized = await tenant.client
        .from('actions')
        .update({ status: 'AUTHORIZED', authorized_by_actor_id: tenant.actorId })
        .eq('id', created.id)
        .select('id,status');
      assert.ifError(authorized.error);
      assert.equal(authorized.data.length, 1, 'CONTROL: the legal transition must succeed on this row');

      // DETECTOR: the frozen-field rewrite on this very row fails.
      const rewrite = await tenant.client
        .from('actions')
        .update({ metadata: { binding: 'rewritten' } })
        .eq('id', created.id)
        .select('id');
      assert.ok(rewrite.error, 'DETECTOR: the frozen-field rewrite must fail on this row');
      assert.match(rewrite.error.message, /AUTHORIZED_ACTION_FIELDS_IMMUTABLE/);
    });
  });
});
