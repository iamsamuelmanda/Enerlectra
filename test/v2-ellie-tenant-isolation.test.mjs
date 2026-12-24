import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import { createEllieRouter } from '../server/src/routes/ellie.ts';

const url = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey = process.env.SUPABASE_ANON_KEY;
const onboardingBase = (process.env.ONBOARDING_TEST_API_URL || 'http://127.0.0.1:4173').replace(/\/+$/, '');
const enabled = Boolean(url && serviceRoleKey && anonKey);

if (!enabled && process.env.REQUIRE_LIVE_INTEGRATION === 'true') {
  throw new Error('REQUIRE_LIVE_INTEGRATION=true but SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are not all configured');
}

test('Ellie tenant-isolation live integration gate is configured', { skip: !enabled }, () => {
  assert.ok(enabled, 'SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are required.');
});

if (enabled) {
  const admin = createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const runId = Date.now().toString(36);
  const password = `Ellie_Tenant_Isolation_${runId}_Secure!123`;
  const tenants = {};
  let server;
  let baseUrl;

  async function createTenant(label) {
    const email = `ellie-tenant-${label}-${runId}@example.invalid`;
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email, password, email_confirm: true,
    });
    assert.ifError(createError);

    const anon = createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: signedIn, error: signInError } = await anon.auth.signInWithPassword({ email, password });
    assert.ifError(signInError);
    assert.ok(signedIn.session?.access_token);

    const onboarding = await fetch(`${onboardingBase}/api/onboarding/organizations`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${signedIn.session.access_token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: `Ellie Isolation ${label} ${runId}`, intent: 'OWNER' }),
    });
    const payload = await onboarding.json().catch(() => ({}));
    assert.equal(onboarding.status, 201, JSON.stringify(payload));
    const organizationId = payload.organization?.id;
    assert.ok(organizationId, 'onboarding must return organization.id');

    const { data: actor, error: actorError } = await admin
      .from('actors').select('id').eq('auth_user_id', created.user.id).single();
    assert.ifError(actorError);
    const { data: membership, error: membershipError } = await admin
      .from('memberships').select('id,role_id').eq('actor_id', actor.id)
      .eq('organization_id', organizationId).eq('status', 'ACTIVE').single();
    assert.ifError(membershipError);

    const marker = `ELLIE_TENANT_${label}_${runId}`;
    const { data: situation, error: situationError } = await admin.from('situations').insert({
      organization_id: organizationId,
      situation_type: 'tenant_isolation_probe',
      status: 'OPEN',
      severity: 'HIGH',
      title: marker,
      summary: 'Synthetic record used only to prove Ellie tenant isolation.',
    }).select('id').single();
    assert.ifError(situationError);

    return {
      userId: created.user.id,
      actorId: actor.id,
      membershipId: membership.id,
      email,
      accessToken: signedIn.session.access_token,
      organizationId,
      situationId: situation.id,
      marker,
    };
  }

  before(async () => {
    tenants.a = await createTenant('A');
    tenants.b = await createTenant('B');

    // Keep a second active owner so revoking Tenant A's test actor exercises
    // membership authorization without violating the organization's owner invariant.
    const { data: backupOwner, error: backupOwnerError } = await admin.from('actors')
      .insert({ actor_type: 'HUMAN', display_name: `Ellie Isolation Backup Owner ${runId}`, email: `ellie-backup-owner-${runId}@example.invalid` })
      .select('id').single();
    assert.ifError(backupOwnerError);
    tenants.a.backupOwnerActorId = backupOwner.id;
    const { data: ownerRole, error: ownerRoleError } = await admin.from('roles')
      .select('id').eq('key', 'OWNER').single();
    assert.ifError(ownerRoleError);
    const { data: backupMembership, error: backupMembershipError } = await admin.from('memberships')
      .insert({ organization_id: tenants.a.organizationId, actor_id: backupOwner.id, role_id: ownerRole.id, status: 'ACTIVE' })
      .select('id').single();
    assert.ifError(backupMembershipError);
    tenants.a.backupOwnerMembershipId = backupMembership.id;

    // Cross-tenant targets are created by the isolated test project's service role;
    // all attack requests below use Tenant A's ordinary authenticated bearer token.
    const { data: foreignRecommendation, error: recommendationError } = await admin.from('recommendations').insert({
      organization_id: tenants.b.organizationId,
      situation_id: tenants.b.situationId,
      generated_by: 'ELLIE',
      status: 'PROPOSED',
      recommendation_type: 'FIELD_CHECK',
      summary: 'Tenant B private recommendation',
      rationale: 'Synthetic cross-tenant authorization fixture.',
      confidence: 0.8,
      context_snapshot: {},
    }).select('id').single();
    assert.ifError(recommendationError);
    tenants.b.recommendationId = foreignRecommendation.id;

    const { data: foreignMemory, error: memoryError } = await admin.from('intelligence_memories').insert({
      organization_id: tenants.b.organizationId,
      memory_type: 'OUTCOME_PATTERN',
      knowledge_type: 'OUTCOME',
      scope_key: `tenant-isolation-${runId}`,
      statement: 'Synthetic private outcome memory for Tenant B.',
      evidence_refs: [],
      resource_refs: [],
      confidence: 0.8,
      evidence_strength: 0.9,
      occurrence_count: 1,
      contradiction_count: 0,
      status: 'ACTIVE',
      valid_from: new Date().toISOString(),
      valid_until: new Date(Date.now() + 86400000).toISOString(),
    }).select('id').single();
    assert.ifError(memoryError);
    tenants.b.memoryId = foreignMemory.id;

    const app = express();
    app.use(express.json());
    app.use('/api/intelligence', createEllieRouter(admin));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()));

    for (const tenant of Object.values(tenants)) {
      if (!tenant) continue;
      if (tenant.recommendationId) {
        const learningDelete = await admin.from('intelligence_learning_events').delete().eq('recommendation_id', tenant.recommendationId);
        assert.ifError(learningDelete.error);
        const recommendationDelete = await admin.from('recommendations').delete().eq('id', tenant.recommendationId);
        assert.ifError(recommendationDelete.error);
      }
      if (tenant.memoryId) {
        const memoryDelete = await admin.from('intelligence_memories').delete().eq('id', tenant.memoryId);
        assert.ifError(memoryDelete.error);
      }
      // situation_history is trigger-owned and references situations; remove
      // this synthetic fixture's dependent history before deleting its parent.
      const historyDelete = await admin.from('situation_history').delete().eq('situation_id', tenant.situationId);
      assert.ifError(historyDelete.error);
      const situationDelete = await admin.from('situations').delete().eq('id', tenant.situationId);
      assert.ifError(situationDelete.error);

      const pending = await admin.from('organizations')
        .update({ onboarding_state: 'PENDING_AUTHORITY' })
        .eq('id', tenant.organizationId);
      assert.ifError(pending.error);

      const invitations = await admin.from('organization_invitations')
        .delete().eq('organization_id', tenant.organizationId);
      assert.ifError(invitations.error);

      // Organization onboarding provisions default Ellie event-trigger rules
      // owned by the creator membership. Remove those tenant-owned dependants
      // before deleting the synthetic membership fixture.
      const eventTriggerRules = await admin.from('agent_event_trigger_rules')
        .delete().eq('organization_id', tenant.organizationId);
      assert.ifError(eventTriggerRules.error);

      const { data: memberships, error: membershipLookupError } = await admin
        .from('memberships').select('id').eq('organization_id', tenant.organizationId);
      assert.ifError(membershipLookupError);
      const membershipIds = (memberships ?? []).map((row) => row.id);
      if (membershipIds.length) {
        const roleDelete = await admin.from('membership_roles').delete().in('membership_id', membershipIds);
        assert.ifError(roleDelete.error);
      }
      const membershipDelete = await admin.from('memberships')
        .delete().eq('organization_id', tenant.organizationId);
      assert.ifError(membershipDelete.error);
      const organizationDelete = await admin.from('organizations')
        .delete().eq('id', tenant.organizationId);
      assert.ifError(organizationDelete.error);
      if (tenant.backupOwnerMembershipId) {
        const backupRoleDelete = await admin.from('membership_roles').delete().eq('membership_id', tenant.backupOwnerMembershipId);
        assert.ifError(backupRoleDelete.error);
        const backupMembershipDelete = await admin.from('memberships').delete().eq('id', tenant.backupOwnerMembershipId);
        assert.ifError(backupMembershipDelete.error);
      }
      if (tenant.backupOwnerActorId) {
        const backupActorDelete = await admin.from('actors').delete().eq('id', tenant.backupOwnerActorId);
        assert.ifError(backupActorDelete.error);
      }
      const actorDelete = await admin.from('actors').delete().eq('id', tenant.actorId);
      assert.ifError(actorDelete.error);
      const userDelete = await admin.auth.admin.deleteUser(tenant.userId);
      assert.ifError(userDelete.error);
    }
  });

  test('Ellie brief returns only the authenticated actor organization context', async () => {
    const response = await fetch(`${baseUrl}/api/intelligence/ellie/brief`, {
      headers: {
        authorization: `Bearer ${tenants.a.accessToken}`,
        'x-organization-id': tenants.a.organizationId,
      },
    });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.organizationId, tenants.a.organizationId);
    const serialized = JSON.stringify(body);
    assert.ok(serialized.includes(tenants.a.marker), 'own organization situation must be visible');
    assert.ok(!serialized.includes(tenants.b.marker), 'another organization situation must never enter Ellie brief');
    assert.ok(!serialized.includes(tenants.b.organizationId), 'another organization identifier must never enter Ellie brief');
  });

  test('Ellie rejects a forged organization header before reading another tenant context', async () => {
    const response = await fetch(`${baseUrl}/api/intelligence/ellie/brief`, {
      headers: {
        authorization: `Bearer ${tenants.a.accessToken}`,
        'x-organization-id': tenants.b.organizationId,
      },
    });
    const body = await response.json();
    assert.equal(response.status, 403, JSON.stringify(body));
    assert.equal(body.code, 'MEMBERSHIP_NOT_FOUND');
  });


  test('Ellie feedback cannot read or mutate another organization recommendation', async () => {
    const response = await fetch(`${baseUrl}/api/intelligence/ellie/${tenants.b.recommendationId}/feedback`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${tenants.a.accessToken}`,
        'content-type': 'application/json',
        'x-organization-id': tenants.a.organizationId,
      },
      body: JSON.stringify({ outcome: 'ACCEPTED' }),
    });
    const body = await response.json();
    assert.equal(response.status, 404, JSON.stringify(body));
    assert.equal(body.code, 'ELLIE_RECOMMENDATION_NOT_FOUND');

    const { data: persisted, error: persistedError } = await admin
      .from('recommendations').select('organization_id,status').eq('id', tenants.b.recommendationId).single();
    assert.ifError(persistedError);
    assert.equal(persisted.organization_id, tenants.b.organizationId);
    assert.equal(persisted.status, 'PROPOSED');

    const { data: events, error: eventsError } = await admin
      .from('intelligence_learning_events').select('id').eq('recommendation_id', tenants.b.recommendationId);
    assert.ifError(eventsError);
    assert.equal(events.length, 0, 'cross-tenant feedback must not create a learning event');
  });

  test('Ellie cannot promote another organization memory into a pattern', async () => {
    const response = await fetch(`${baseUrl}/api/intelligence/ellie/memories/${tenants.b.memoryId}/promote-pattern`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${tenants.a.accessToken}`,
        'x-organization-id': tenants.a.organizationId,
      },
    });
    const body = await response.json();
    assert.equal(response.status, 409, JSON.stringify(body));
    assert.equal(body.code, 'ELLIE_MEMORY_NOT_FOUND');

    const { data: persisted, error } = await admin
      .from('intelligence_memories')
      .select('organization_id,knowledge_type,memory_type,status')
      .eq('id', tenants.b.memoryId).single();
    assert.ifError(error);
    assert.equal(persisted.organization_id, tenants.b.organizationId);
    assert.equal(persisted.knowledge_type, 'OUTCOME');
    assert.equal(persisted.memory_type, 'OUTCOME_PATTERN');
    assert.equal(persisted.status, 'ACTIVE');
  });

  test('Ellie rejects a revoked membership immediately', async () => {
    const { error: revokeError } = await admin.from('memberships')
      .update({ status: 'REVOKED' }).eq('id', tenants.a.membershipId);
    assert.ifError(revokeError);

    try {
      const response = await fetch(`${baseUrl}/api/intelligence/ellie/brief`, {
        headers: {
          authorization: `Bearer ${tenants.a.accessToken}`,
          'x-organization-id': tenants.a.organizationId,
        },
      });
      const body = await response.json();
      assert.equal(response.status, 403, JSON.stringify(body));
      assert.equal(body.code, 'MEMBERSHIP_NOT_FOUND');
    } finally {
      const { error: restoreError } = await admin.from('memberships')
        .update({ status: 'ACTIVE' }).eq('id', tenants.a.membershipId);
      assert.ifError(restoreError);
    }
  });

  test('Ellie rejects an inactive actor immediately', async () => {
    const { error: disableError } = await admin.from('actors')
      .update({ status: 'DISABLED' }).eq('id', tenants.a.actorId);
    assert.ifError(disableError);

    try {
      const response = await fetch(`${baseUrl}/api/intelligence/ellie/brief`, {
        headers: {
          authorization: `Bearer ${tenants.a.accessToken}`,
          'x-organization-id': tenants.a.organizationId,
        },
      });
      const body = await response.json();
      assert.equal(response.status, 403, JSON.stringify(body));
      assert.equal(body.code, 'ACTOR_INACTIVE');
    } finally {
      const { error: restoreError } = await admin.from('actors')
        .update({ status: 'ACTIVE' }).eq('id', tenants.a.actorId);
      assert.ifError(restoreError);
    }
  });

  test('each organization receives its own independent Ellie brief', async () => {
    for (const label of ['a', 'b']) {
      const tenant = tenants[label];
      const response = await fetch(`${baseUrl}/api/intelligence/ellie/brief`, {
        headers: {
          authorization: `Bearer ${tenant.accessToken}`,
          'x-organization-id': tenant.organizationId,
        },
      });
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      assert.equal(body.organizationId, tenant.organizationId);
      const serialized = JSON.stringify(body);
      const other = tenants[label === 'a' ? 'b' : 'a'];
      assert.ok(serialized.includes(tenant.marker));
      assert.ok(!serialized.includes(other.marker));
      assert.ok(!serialized.includes(other.organizationId));
    }
  });
}
