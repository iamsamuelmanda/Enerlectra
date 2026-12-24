import test from 'node:test';
import { loadTenantEllieMemories } from '../server/src/platform/intelligence/ellie-learning.ts';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import { createAgentStepHandlers, processAgentRunWithLease } from '../server/src/services/agentRuntimeWorker.ts';
import { hasActiveOrganizationMembership } from '../server/src/services/agentRuntimeAuthorization.ts';
import { createEllieActionAdapters } from '../server/src/services/agentActionAdapters.ts';

const supabaseUrl = process.env.SUPABASE_TEST_URL || process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_TEST_ANON_KEY || process.env.SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const apiUrl = process.env.ONBOARDING_TEST_API_URL || 'http://127.0.0.1:4173';
const required = process.env.REQUIRE_AGENT_TENANT_TESTS === 'true';

test('authenticated agent automation APIs enforce organization isolation', { skip: !required && !(supabaseUrl && anonKey && serviceRoleKey) }, async () => {
  assert.ok(supabaseUrl && anonKey && serviceRoleKey, 'Peekaboo test Supabase credentials are required');
  assert.equal(new URL(supabaseUrl).hostname, 'nbtsjtemfvnrnohmbzie.supabase.co', 'disposable Peekaboo only');
  assert.equal(new URL(apiUrl).hostname, '127.0.0.1', 'loopback candidate API only');
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const liveHandlers = createAgentStepHandlers(createEllieActionAdapters(admin));
  const users = [];
  const emails = [];
  const organizations = [];
  const clients = [];

  async function createWorkspace(label, withOrganization = true) {
    const email = 'enerlectra-agent-ci-' + label.toLowerCase() + '-' + crypto.randomUUID() + '@example.com';
    const password = 'Enerlectra-Agent-CI-' + crypto.randomUUID() + '!Aa9';
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    assert.ifError(created.error);
    users.push(created.data.user.id);
    emails.push(email);
    const client = createClient(supabaseUrl, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
    clients.push(client);
    const signedIn = await client.auth.signInWithPassword({ email, password });
    assert.ifError(signedIn.error);
    assert.ok(signedIn.data.session?.access_token);
    if (!withOrganization) return { token: signedIn.data.session.access_token, organizationId: null, client, userId: created.data.user.id, email };
    const response = await fetch(apiUrl + '/api/onboarding/organizations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + signedIn.data.session.access_token },
      body: JSON.stringify({ name: 'CI Agent ' + label + ' ' + Date.now(), intent: 'OWNER' }),
    });
    const body = await response.json();
    assert.equal(response.status, 201, JSON.stringify(body));
    organizations.push(body.organization.id);
    return { token: signedIn.data.session.access_token, organizationId: body.organization.id, client, userId: created.data.user.id, email };
  }

  const headers = identity => ({
    Authorization: 'Bearer ' + identity.token,
    'X-Organization-ID': identity.organizationId,
    'Content-Type': 'application/json',
  });
  const approvalPlan = [
    { stepKey: 'observe', sequenceNumber: 0, stepType: 'OBSERVE_OPERATIONAL_STATE', input: { limit: 10 }, maxAttempts: 4 },
    { stepKey: 'analyze', sequenceNumber: 1, stepType: 'ANALYZE_OPERATIONAL_STATE', input: {}, maxAttempts: 4 },
    { stepKey: 'plan', sequenceNumber: 2, stepType: 'PLAN_OPERATIONAL_RESPONSE', input: {}, maxAttempts: 4 },
    {
      stepKey: 'review',
      sequenceNumber: 3,
      stepType: 'REQUEST_APPROVAL',
      input: { consequenceClass: 'OBSERVATIONAL', reason: 'CI tenant-isolation verification' },
      maxAttempts: 4,
    },
  ];

  try {
    const [alpha, beta, unassigned] = await Promise.all([
      createWorkspace('Alpha'),
      createWorkspace('Beta'),
      createWorkspace('Unassigned', false),
    ]);
    const alphaApprover = await createWorkspace('AlphaApprover', false);
    const alphaVerifier = await createWorkspace('AlphaVerifier', false);

    // Configure a trusted energy value-chain profile for the alpha tenant.
    // Work-type ownership is explicit profile configuration, never inferred
    // from caller-supplied event payloads or arbitrary work-item descriptions.
    const alphaProfile = await admin.from('operating_model_profiles')
      .select('id').eq('organization_id', alpha.organizationId).single();
    assert.ifError(alphaProfile.error);
    const alphaCapabilities = await admin.from('organization_capabilities').upsert([
      { organization_id: alpha.organizationId, capability_key: 'FIELD_SERVICE', status: 'ENABLED' },
      { organization_id: alpha.organizationId, capability_key: 'PAYMENT_RECONCILIATION', status: 'ENABLED' },
      { organization_id: alpha.organizationId, capability_key: 'CUSTOMER_SUPPORT', status: 'ENABLED' },
    ], { onConflict: 'organization_id,capability_key' });
    assert.ifError(alphaCapabilities.error);

    // Organization-context authorization acceptance: an inactive membership
    // must not resolve, and an active restricted role must not mutate context.
    const restricted = await createWorkspace('Restricted', false);
    const restrictedAuth = await admin.auth.admin.getUserById(users[users.length - 1]);
    assert.ifError(restrictedAuth.error);
    // This identity has not completed onboarding, so bootstrap its actor
    // explicitly before attaching the restricted membership fixture.
    const restrictedActor = await admin.from('actors').insert({
      auth_user_id: restrictedAuth.data.user.id,
      actor_type: 'HUMAN',
      email: restrictedAuth.data.user.email,
      status: 'ACTIVE',
    }).select('id').single();
    assert.ifError(restrictedActor.error);
    const technicianRole = await admin.from('roles').select('id').eq('key', 'TECHNICIAN').single();
    assert.ifError(technicianRole.error);
    const restrictedMembership = await admin.from('memberships').insert({
      organization_id: alpha.organizationId,
      actor_id: restrictedActor.data.id,
      role_id: technicianRole.data.id,
      status: 'SUSPENDED',
    }).select('id').single();
    assert.ifError(restrictedMembership.error);
    const restrictedIdentity = { ...restricted, organizationId: alpha.organizationId };

    async function contextSnapshot(organizationId) {
      const tables = [
        ['operating_model_profiles', 'organization_id'],
        ['organization_capabilities', 'organization_id'],
        ['organization_policies', 'organization_id'],
        ['audit_records', 'organization_id'],
      ];
      const snapshot = {};
      for (const [table, column] of tables) {
        const result = await admin.from(table).select('*').eq(column, organizationId);
        assert.ifError(result.error);
        snapshot[table] = result.data;
      }
      return snapshot;
    }
    const attemptedContext = {
      profileName: 'Unauthorized CI mutation',
      profileConfiguration: { authorizationTest: crypto.randomUUID() },
      capabilities: [{ key: 'unauthorized.test', status: 'ENABLED', configuration: { injected: true } }],
      policies: [{ key: 'unauthorized.test', value: { injected: true } }],
    };

    const suspendedBefore = await contextSnapshot(alpha.organizationId);
    const suspendedPut = await fetch(apiUrl + '/api/organization/context', {
      method: 'PUT',
      headers: headers(restrictedIdentity),
      body: JSON.stringify(attemptedContext),
    });
    const suspendedBody = await suspendedPut.json();
    assert.equal(suspendedPut.status, 403, JSON.stringify(suspendedBody));
    assert.equal(suspendedBody.code, 'MEMBERSHIP_NOT_FOUND');
    assert.deepEqual(await contextSnapshot(alpha.organizationId), suspendedBefore,
      'suspended membership must not change profile, capabilities, policies, or audit records');

    const revoked = await admin.from('memberships').update({ status: 'REVOKED' })
      .eq('id', restrictedMembership.data.id).select('id').single();
    assert.ifError(revoked.error);
    const revokedPut = await fetch(apiUrl + '/api/organization/context', {
      method: 'PUT',
      headers: headers(restrictedIdentity),
      body: JSON.stringify(attemptedContext),
    });
    const revokedBody = await revokedPut.json();
    assert.equal(revokedPut.status, 403, JSON.stringify(revokedBody));
    assert.equal(revokedBody.code, 'MEMBERSHIP_NOT_FOUND');
    assert.deepEqual(await contextSnapshot(alpha.organizationId), suspendedBefore,
      'revoked membership must not change profile, capabilities, policies, or audit records');

    const activated = await admin.from('memberships').update({ status: 'ACTIVE' })
      .eq('id', restrictedMembership.data.id).select('id').single();
    assert.ifError(activated.error);
    const restrictedContext = await request(restrictedIdentity, '/api/organization/context');
    const restrictedContextBody = await restrictedContext.json();
    assert.equal(restrictedContext.status, 200, JSON.stringify(restrictedContextBody));
    assert.ok(!restrictedContextBody.permissions.includes('organization.manage'),
      'TECHNICIAN must not inherit organization.manage');
    const restrictedBefore = await contextSnapshot(alpha.organizationId);
    const restrictedPut = await fetch(apiUrl + '/api/organization/context', {
      method: 'PUT',
      headers: headers(restrictedIdentity),
      body: JSON.stringify(attemptedContext),
    });
    const restrictedBody = await restrictedPut.json();
    assert.equal(restrictedPut.status, 403, JSON.stringify(restrictedBody));
    assert.equal(restrictedBody.code, 'MISSING_PERMISSION');
    assert.equal(restrictedBody.permission, 'organization.manage');
    assert.deepEqual(await contextSnapshot(alpha.organizationId), restrictedBefore,
      'restricted active role must not change profile, capabilities, policies, or audit records');

    const ownerBefore = await request(alpha, '/api/organization/context');
    const ownerBeforeBody = await ownerBefore.json();
    assert.equal(ownerBefore.status, 200, JSON.stringify(ownerBeforeBody));
    assert.ok(ownerBeforeBody.permissions.includes('organization.manage'));

    // Positive control: an owner with organization.manage can update context.
    const ownerWrite = await request(alpha, '/api/organization/context', 'PUT', {
      profileName: 'Authorized CI context update',
      profileConfiguration: { authorizationTest: 'owner-authorized' },
      capabilities: [],
      policies: [],
    });
    const ownerWriteBody = await ownerWrite.json();
    assert.equal(ownerWrite.status, 200, JSON.stringify(ownerWriteBody));
    assert.equal(ownerWriteBody.success, true);
    assert.equal(ownerWriteBody.operatingContext.profileName, 'Authorized CI context update');
    assert.deepEqual(ownerWriteBody.operatingContext.profileConfiguration, { authorizationTest: 'owner-authorized' });

    // Configure a deliberately multi-model energy operator so the trigger-created
    // planner receives a real, server-resolved capability snapshot.
    const crossModelWrite = await request(alpha, '/api/organization/context', 'PUT', {
      profileName: 'Energy operations capability-routing acceptance',
      profileConfiguration: { acceptanceScenario: 'capability-evidence-routing' },
      capabilities: [
        { key: 'FIELD_SERVICE', status: 'ENABLED', configuration: {} },
        { key: 'MAINTENANCE', status: 'ENABLED', configuration: {} },
        { key: 'PAYMENT_RECONCILIATION', status: 'ENABLED', configuration: {} },
        { key: 'CUSTOMER_SUPPORT', status: 'ENABLED', configuration: {} },
      ],
      policies: [{ key: 'operational_approval', value: { required: true } }],
    });
    const crossModelBody = await crossModelWrite.json();
    assert.equal(crossModelWrite.status, 200, JSON.stringify(crossModelBody));
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    async function request(identity, path, method = 'GET', body) {
      return fetch(apiUrl + path, {
        method,
        headers: headers(identity),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    }

    const unauthenticated = await fetch(apiUrl + '/api/agent-schedules');
    assert.equal(unauthenticated.status, 401);

    for (const path of ['/api/agent-schedules', '/api/agent-event-triggers', '/api/agent-runs']) {
      const denied = await request(unassigned, path);
      assert.equal(denied.status, 403, path + ': ' + await denied.text());
    }

    const scheduleAResponse = await request(alpha, '/api/agent-schedules', 'POST', {
      objective: 'Alpha schedule tenant isolation test',
      intervalSeconds: 3600,
      startsAt: future,
      maxOccurrences: 1,
      plan: approvalPlan,
      enabled: true,
    });
    const scheduleABody = await scheduleAResponse.json();
    assert.equal(scheduleAResponse.status, 201, JSON.stringify(scheduleABody));
    const scheduleA = scheduleABody.schedule;

    const scheduleBResponse = await request(beta, '/api/agent-schedules', 'POST', {
      objective: 'Beta schedule tenant isolation test',
      intervalSeconds: 3600,
      startsAt: future,
      maxOccurrences: 1,
      plan: approvalPlan,
      enabled: true,
    });
    const scheduleBBody = await scheduleBResponse.json();
    assert.equal(scheduleBResponse.status, 201, JSON.stringify(scheduleBBody));
    const scheduleB = scheduleBBody.schedule;

    // Force one isolated schedule due, then race two independent PostgREST
    // requests against the SKIP LOCKED materializer. The RPC is global, so a
    // shared test project may also materialize unrelated due schedules. Verify
    // this schedule's occurrence below instead of asserting a global count.
    const dueAt = new Date(Date.now() - 5_000).toISOString();
    const dueSchedule = await admin.from('agent_schedule_trigger_rules')
      .update({ starts_at: dueAt, next_run_at: dueAt })
      .eq('organization_id', alpha.organizationId)
      .eq('id', scheduleA.id)
      .select('id')
      .single();
    assert.ifError(dueSchedule.error);
    const materialized = await Promise.all([
      admin.rpc('materialize_due_agent_schedules', { p_limit: 10 }),
      admin.rpc('materialize_due_agent_schedules', { p_limit: 10 }),
    ]);
    for (const result of materialized) assert.ifError(result.error);
    assert.ok(materialized.reduce((sum, result) => sum + Number(result.data || 0), 0) >= 1,
      'the due schedule should be materialized');
    const occurrences = await admin.from('agent_schedule_occurrences')
      .select('id,agent_run_id,occurrence_number')
      .eq('organization_id', alpha.organizationId)
      .eq('schedule_rule_id', scheduleA.id);
    assert.ifError(occurrences.error);
    assert.equal(occurrences.data.length, 1, 'concurrent materializers must create one occurrence for this schedule');
    assert.equal(occurrences.data[0].occurrence_number, 1);
    const generatedRun = await admin.from('agent_runs')
      .select('id,organization_id')
      .eq('organization_id', alpha.organizationId)
      .eq('id', occurrences.data[0].agent_run_id)
      .single();
    assert.ifError(generatedRun.error);
    assert.equal(generatedRun.data.organization_id, alpha.organizationId);

    const alphaOrganization = await admin.from('organizations')
      .select('created_by_actor_id').eq('id', alpha.organizationId).single();
    assert.ifError(alphaOrganization.error);
    assert.ok(alphaOrganization.data.created_by_actor_id, 'onboarding must retain the trusted organization creator');
    const creatorRole = await admin.from('membership_roles')
      .select('role_id,is_primary,roles!inner(key)')
      .eq('membership_id', (await admin.from('memberships').select('id')
        .eq('organization_id', alpha.organizationId)
        .eq('actor_id', alphaOrganization.data.created_by_actor_id).single()).data.id)
      .eq('roles.key', 'OWNER')
      .single();
    assert.ifError(creatorRole.error);
    assert.equal(creatorRole.data.is_primary, true,
      'onboarding must create the canonical OWNER membership-role assignment');

    // Add two distinct human OWNERs: one to authorize the proposal and one
    // to independently verify the execution receipt.
    const ownerRole = await admin.from('roles').select('id').eq('key','OWNER').single();
    assert.ifError(ownerRole.error);
    async function attachOwner(identity, displayName) {
      const actor = await admin.from('actors').insert({
        auth_user_id: identity.userId, actor_type: 'HUMAN', email: identity.email,
        display_name: displayName, status: 'ACTIVE',
      }).select('id').single();
      assert.ifError(actor.error);
      const membership = await admin.from('memberships').insert({
        organization_id: alpha.organizationId, actor_id: actor.data.id,
        role_id: ownerRole.data.id, status: 'ACTIVE',
      }).select('id').single();
      assert.ifError(membership.error);
      return { ...identity, organizationId: alpha.organizationId, actorId: actor.data.id };
    }
    const alphaApproverIdentity = await attachOwner(alphaApprover, 'CI Alpha Independent Approver');
    const alphaVerifierIdentity = await attachOwner(alphaVerifier, 'CI Alpha Independent Verifier');
    const scheduleRuleSnapshot = await admin.from('agent_schedule_trigger_rules')
      .select('created_by_actor_id,operating_context').eq('id', scheduleA.id).single();
    assert.ifError(scheduleRuleSnapshot.error);
    const scheduleRunIdentity = await admin.from('agent_runs')
      .select('requested_by_actor_id,idempotency_key')
      .eq('id', generatedRun.data.id).single();
    assert.ifError(scheduleRunIdentity.error);
    assert.equal(scheduleRunIdentity.data.requested_by_actor_id, alphaOrganization.data.created_by_actor_id);
    assert.equal(scheduleRuleSnapshot.data.created_by_actor_id, alphaOrganization.data.created_by_actor_id);
    assert.equal(scheduleRunIdentity.data.idempotency_key, 'schedule:' + scheduleA.id + ':1');
    const scheduleSteps = await admin.from('agent_steps')
      .select('sequence_number,step_type,input').eq('agent_run_id', generatedRun.data.id)
      .order('sequence_number', { ascending: true });
    assert.ifError(scheduleSteps.error);
    assert.deepEqual(scheduleSteps.data.map(step => step.step_type), [
      'OBSERVE_OPERATIONAL_STATE',
      'ANALYZE_OPERATIONAL_STATE',
      'PLAN_OPERATIONAL_RESPONSE',
      'REQUEST_APPROVAL',
    ]);
    const scheduledPlannerStep = scheduleSteps.data.find(step => step.step_type === 'PLAN_OPERATIONAL_RESPONSE');
    assert.deepEqual(scheduledPlannerStep.input.operatingContext, scheduleRuleSnapshot.data.operating_context,
      'schedule planner context must come from the persisted trusted rule, not caller input');

    // Keep the durable approval-handoff recovery scenario focused on an
    // actual approval step. The schedule-generated run above now correctly has
    // four ordered operational steps, so use a separate tenant-bound run here.
    const approvalRunInsert = await admin.from('agent_runs').insert({
      organization_id: alpha.organizationId,
      requested_by_actor_id: alphaOrganization.data.created_by_actor_id,
      agent_key: 'ellie',
      objective: 'CI approval hand-off recovery fixture',
      input: { source: 'ci', verification: 'approval-handoff-recovery' },
      idempotency_key: 'ci-approval-handoff:' + crypto.randomUUID(),
      max_attempts: 8,
    }).select('id').single();
    assert.ifError(approvalRunInsert.error);
    const approvalStepInsert = await admin.from('agent_steps').insert({
      organization_id: alpha.organizationId,
      agent_run_id: approvalRunInsert.data.id,
      step_key: 'review',
      sequence_number: 0,
      step_type: 'REQUEST_APPROVAL',
      input: { consequenceClass: 'OBSERVATIONAL', reason: 'CI approval hand-off recovery fixture' },
      max_attempts: 4,
    }).select('id').single();
    assert.ifError(approvalStepInsert.error);

    // claim_agent_runs is intentionally a global queue. Make this fixture the
    // oldest eligible planned run so unrelated Peekaboo backlog cannot consume
    // the bounded claim window before either independent worker sees it.
    const prioritizeApprovalRun = await admin.from('agent_runs')
      .update({ available_at: '2000-01-01T00:00:00.000Z' })
      .eq('organization_id', alpha.organizationId)
      .eq('id', approvalRunInsert.data.id)
      .eq('status', 'QUEUED')
      .select('id')
      .single();
    assert.ifError(prioritizeApprovalRun.error);
    assert.equal(prioritizeApprovalRun.data.id, approvalRunInsert.data.id);

    // Race independent worker claims against the same queued approval run and
    // its single approval step. Each resource must be leased to at most one claimant.
    // Use two independent Node.js processes (not two promises in this test
    // process) to model separate worker instances contending for the same run.
    const claimScript = `
      import { createClient } from '@supabase/supabase-js';
      const db = createClient(process.env.SUPABASE_TEST_URL || process.env.SUPABASE_URL,
        process.env.SUPABASE_TEST_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY,
        { auth: { autoRefreshToken: false, persistSession: false } });
      const { data, error } = await db.rpc('claim_agent_runs', {
        p_limit: 100, p_lease_seconds: 120
      });
      if (error) { console.error(error.message); process.exit(1); }
      const claims = (data || []).filter(run => run.id === process.env.AGENT_CLAIM_TARGET);
      process.stdout.write(JSON.stringify(claims) + '\\n');
      // Stay alive after acquiring the lease. The parent forcibly terminates
      // this worker to model process death before step execution/finalization.
      setInterval(() => {}, 1000);
    `;
    const workerEnv = {
      ...process.env,
      SUPABASE_TEST_URL: supabaseUrl,
      SUPABASE_TEST_SERVICE_ROLE_KEY: serviceRoleKey,
      AGENT_CLAIM_TARGET: approvalRunInsert.data.id,
    };
    async function crashWorkerAfterClaim() {
      return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', claimScript], {
          env: workerEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        let outputReady = false;
        let closed = false;
        let failure = null;
        const finish = () => {
          if (!closed || !outputReady) return;
          if (failure) reject(new Error(failure));
          else resolve({ stdout, stderr, signal: 'SIGKILL' });
        };
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', chunk => {
          stdout += chunk;
          if (!outputReady && stdout.includes('\n')) {
            outputReady = true;
            child.kill('SIGKILL');
            finish();
          }
        });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.once('error', error => { failure = error.message; outputReady = true; finish(); });
        child.once('close', (code, signal) => {
          closed = true;
          if (!outputReady && code !== 0) {
            failure = stderr || `worker exited before reporting its claim (code=${code}, signal=${signal})`;
            outputReady = true;
          }
          finish();
        });
        const timeout = setTimeout(() => {
          failure = stderr || 'worker did not report its claim within 15 seconds';
          outputReady = true;
          child.kill('SIGKILL');
          finish();
        }, 15000);
        child.once('close', () => clearTimeout(timeout));
      });
    }
    const workerClaims = await Promise.all([
      crashWorkerAfterClaim(),
      crashWorkerAfterClaim(),
    ]);
    const claimedRuns = workerClaims.flatMap(result => JSON.parse(result.stdout));
    assert.equal(claimedRuns.length, 1, 'independent worker processes must produce exactly one run claim');
    const claimedRun = claimedRuns[0];
    assert.ok(claimedRun.lease_token);

    const stepClaims = await Promise.all([
      admin.rpc('claim_agent_steps', {
        p_run_id: claimedRun.id,
        p_run_lease_token: claimedRun.lease_token,
        p_limit: 10,
        p_lease_seconds: 120,
      }),
      admin.rpc('claim_agent_steps', {
        p_run_id: claimedRun.id,
        p_run_lease_token: claimedRun.lease_token,
        p_limit: 10,
        p_lease_seconds: 120,
      }),
    ]);
    for (const result of stepClaims) assert.ifError(result.error);
    const claimedSteps = stepClaims.flatMap(result => result.data || []);
    assert.equal(claimedSteps.length, 1, 'one worker may claim the first observation step');
    assert.ok(claimedSteps[0].lease_token);

    // The claim RPC is intentionally global and orders all eligible wakeups.
    // Peekaboo may contain unrelated pending wakeups from other test runs, so
    // make this fixture the oldest eligible row before racing two claimants.
    // This isolates the concurrency assertion without claiming or mutating
    // another tenant's work.
    const targetWakeup = await admin.from('agent_wakeups')
      .select('id,status')
      .eq('organization_id', alpha.organizationId)
      .eq('deduplication_key', 'schedule:' + scheduleA.id + ':1')
      .single();
    assert.ifError(targetWakeup.error);
    assert.equal(targetWakeup.data.status, 'PENDING');
    const prioritizeWakeup = await admin.from('agent_wakeups')
      .update({ available_at: '2000-01-01T00:00:00.000Z' })
      .eq('organization_id', alpha.organizationId)
      .eq('id', targetWakeup.data.id)
      .eq('status', 'PENDING')
      .select('id')
      .single();
    assert.ifError(prioritizeWakeup.error);

    const wakeupClaims = await Promise.all([
      admin.rpc('claim_agent_wakeups', { p_limit: 10, p_lease_seconds: 120, p_max_attempts: 5 }),
      admin.rpc('claim_agent_wakeups', { p_limit: 10, p_lease_seconds: 120, p_max_attempts: 5 }),
    ]);
    for (const result of wakeupClaims) assert.ifError(result.error);
    const claimedWakeups = wakeupClaims.flatMap(result => result.data || [])
      .filter(wakeup => wakeup.agent_run_id === generatedRun.data.id);
    assert.equal(claimedWakeups.length, 1, 'one worker may claim the schedule wakeup');

    // Advance the first durable observation step to RUNNING, then terminate an
    // independent worker process before handler completion/finalization.
    // This isolates the recovery boundary from process startup and RPC transport.
    const startedStep = await admin.rpc('start_agent_step', {
      p_run_id: claimedRun.id,
      p_run_lease_token: claimedRun.lease_token,
      p_step_id: claimedSteps[0].id,
      p_step_lease_token: claimedSteps[0].lease_token,
    });
    assert.ifError(startedStep.error);
    assert.equal(startedStep.data, true, 'step must durably enter RUNNING before simulated handler execution');

    const handlerScript = `
      import { createClient } from '@supabase/supabase-js';
      const db = createClient(process.env.SUPABASE_TEST_URL, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,
        { auth: { autoRefreshToken: false, persistSession: false } });
      // This is an independent worker-process read, so retain the assertion
      // while retrying transient transport failures from the hosted test database.
      let data;
      let error;
      for (let attempt = 1; attempt <= 6; attempt += 1) {
        const result = await db.from('agent_steps')
          .select('id,status,lease_token,lease_expires_at')
          .eq('id', process.env.AGENT_HANDLER_STEP_ID)
          .eq('agent_run_id', process.env.AGENT_CLAIM_TARGET)
          .maybeSingle();
        data = result.data;
        error = result.error;
        if (!error) break;
        const transportFailure = !error.status &&
          /fetch failed|network|timeout|ECONNRESET|EAI_AGAIN|ETIMEDOUT/i.test(error.message || '');
        if (!transportFailure || attempt === 6) break;
        await new Promise(resolve => setTimeout(resolve, attempt * 500));
      }
      if (error || !data || data.status !== 'RUNNING' ||
          data.lease_token !== process.env.AGENT_HANDLER_STEP_TOKEN ||
          !data.lease_expires_at || Date.parse(data.lease_expires_at) <= Date.now()) {
        console.error(error?.message || 'handler process did not own a live RUNNING step lease');
        process.exit(1);
      }
      process.stdout.write('HANDLER_ACTIVE_READY');
      // Hold the independently owned handler process until the parent kills it.
      setInterval(() => {}, 1000);
    `;
    const handlerWorker = spawn(process.execPath, ['--input-type=module', '-e', handlerScript], {
      env: {
        ...workerEnv,
        AGENT_HANDLER_STEP_ID: claimedSteps[0].id,
        AGENT_HANDLER_STEP_TOKEN: claimedSteps[0].lease_token,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let handlerStdout = '';
    let handlerStderr = '';
    handlerWorker.stdout.setEncoding('utf8');
    handlerWorker.stderr.setEncoding('utf8');
    handlerWorker.stderr.on('data', chunk => { handlerStderr += chunk; });
    const handlerClosed = new Promise((resolve, reject) => {
      handlerWorker.once('error', reject);
      handlerWorker.once('close', (code, signal) => {
        if (signal === 'SIGKILL') resolve(signal);
        else reject(new Error(handlerStderr || `handler process exited before crash injection (code=${code}, signal=${signal})`));
      });
    });
    await new Promise((resolve, reject) => {
      let ready = false;
      const timeout = setTimeout(() => {
        handlerWorker.kill('SIGKILL');
        reject(new Error(handlerStderr || 'worker did not enter simulated handler within 15 seconds'));
      }, 15000);
      handlerWorker.stdout.on('data', chunk => {
        handlerStdout += chunk;
        if (!ready && handlerStdout.includes('HANDLER_ACTIVE_READY')) {
          ready = true;
          clearTimeout(timeout);
          resolve(true);
          handlerWorker.kill('SIGKILL');
        }
      });
      handlerWorker.once('close', (code, signal) => {
        if (ready || signal === 'SIGKILL') return;
        clearTimeout(timeout);
        reject(new Error(handlerStderr || `handler process exited before readiness (code=${code}, signal=${signal})`));
      });
    });
    assert.equal(await handlerClosed, 'SIGKILL');

    // Simulate a crashed worker by expiring both leases in the isolated test
    // database. The next claimant must receive fresh fencing tokens, and the
    // previous worker must be unable to renew or finalize with stale tokens.
    const expiredRun = await admin.from('agent_runs')
      .update({ lease_expires_at: new Date(Date.now() - 1_000).toISOString() })
      .eq('organization_id', alpha.organizationId)
      .eq('id', claimedRun.id)
      .eq('lease_token', claimedRun.lease_token)
      .select('id')
      .single();
    assert.ifError(expiredRun.error);

    const reclaimedRuns = await admin.rpc('claim_agent_runs', { p_limit: 10, p_lease_seconds: 120 });
    assert.ifError(reclaimedRuns.error);
    const reclaimedRun = (reclaimedRuns.data || []).find(run => run.id === claimedRun.id);
    assert.ok(reclaimedRun, 'expired run lease must be reclaimable');
    assert.notEqual(reclaimedRun.lease_token, claimedRun.lease_token, 'reclaim must rotate the run fencing token');

    const staleRunRenewal = await admin.rpc('renew_agent_run_lease', {
      p_run_id: claimedRun.id,
      p_lease_token: claimedRun.lease_token,
      p_extend_seconds: 120,
    });
    assert.ifError(staleRunRenewal.error);
    assert.equal(staleRunRenewal.data, null, 'stale run token must not renew a reclaimed run');

    const expiredStep = await admin.from('agent_steps')
      .update({ lease_expires_at: new Date(Date.now() - 1_000).toISOString() })
      .eq('organization_id', alpha.organizationId)
      .eq('agent_run_id', claimedRun.id)
      .eq('id', claimedSteps[0].id)
      .eq('lease_token', claimedSteps[0].lease_token)
      .select('id')
      .single();
    assert.ifError(expiredStep.error);
    assert.ok(expiredStep.data?.id, 'the claimed step lease must be expired before recovery is tested');

    const reclaimedSteps = await admin.rpc('claim_agent_steps', {
      p_run_id: reclaimedRun.id,
      p_run_lease_token: reclaimedRun.lease_token,
      p_limit: 10,
      p_lease_seconds: 120,
    });
    assert.ifError(reclaimedSteps.error);
    assert.equal(reclaimedSteps.data.length, 1, 'expired step lease must be reclaimable');
    assert.notEqual(reclaimedSteps.data[0].lease_token, claimedSteps[0].lease_token,
      'reclaim must rotate the step fencing token');
    assert.equal(reclaimedSteps.data[0].attempt_count, claimedSteps[0].attempt_count + 1,
      'reclaim must consume exactly one additional permitted attempt');

    const staleStepRenewal = await admin.rpc('renew_agent_step_lease', {
      p_run_id: claimedRun.id,
      p_run_lease_token: claimedRun.lease_token,
      p_step_id: claimedSteps[0].id,
      p_step_lease_token: claimedSteps[0].lease_token,
      p_extend_seconds: 120,
    });
    assert.ifError(staleStepRenewal.error);
    assert.equal(staleStepRenewal.data, null, 'stale run and step tokens must not renew a reclaimed step');

    const staleStepFinalization = await admin.rpc('finish_agent_step', {
      p_run_id: claimedRun.id,
      p_run_lease_token: claimedRun.lease_token,
      p_step_id: claimedSteps[0].id,
      p_step_lease_token: claimedSteps[0].lease_token,
      p_status: 'SUCCEEDED',
      p_output: { staleWorker: true },
    });
    assert.ifError(staleStepFinalization.error);
    assert.equal(staleStepFinalization.data, null, 'stale worker must not finalize a reclaimed step');

 
    // Approval hand-off crash boundary: persist a pending approval from an
    // independent process, kill it before it can finalize the step/run, then
    // reclaim and retry. The pending-step uniqueness contract must reuse the
    // original approval rather than create a duplicate.
    const handoffStarted = await admin.rpc('start_agent_step', {
      p_run_id: reclaimedRun.id,
      p_run_lease_token: reclaimedRun.lease_token,
      p_step_id: reclaimedSteps.data[0].id,
      p_step_lease_token: reclaimedSteps.data[0].lease_token,
    });
    assert.ifError(handoffStarted.error);
    assert.equal(handoffStarted.data, true);

    const approvalWorkerScript = `
      import { createClient } from '@supabase/supabase-js';
      const db = createClient(process.env.SUPABASE_TEST_URL, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,
        { auth: { autoRefreshToken: false, persistSession: false } });
      const { data: step, error: stepError } = await db.from('agent_steps')
        .select('id,status,lease_token,lease_expires_at')
        .eq('id', process.env.AGENT_HANDLER_STEP_ID)
        .eq('agent_run_id', process.env.AGENT_CLAIM_TARGET)
        .maybeSingle();
      if (stepError || !step || step.status !== 'RUNNING' ||
          step.lease_token !== process.env.AGENT_HANDLER_STEP_TOKEN ||
          !step.lease_expires_at || Date.parse(step.lease_expires_at) <= Date.now()) {
        console.error(stepError?.message || 'approval worker did not own a live RUNNING step');
        process.exit(1);
      }
      const { data: approval, error } = await db.from('agent_approval_requests').insert({
        organization_id: process.env.AGENT_ORGANIZATION_ID,
        agent_run_id: process.env.AGENT_CLAIM_TARGET,
        agent_step_id: process.env.AGENT_HANDLER_STEP_ID,
        consequence_class: 'OBSERVATIONAL',
        reason: 'CI approval hand-off interruption verification',
      }).select('id,status').single();
      if (error || !approval) {
        console.error(error?.message || 'approval request was not persisted');
        process.exit(1);
      }
      process.stdout.write(JSON.stringify(approval) + '\\n');
      process.stdout.write('APPROVAL_PERSISTED_READY');
      setInterval(() => {}, 1000);
    `;
    const approvalWorker = spawn(process.execPath, ['--input-type=module', '-e', approvalWorkerScript], {
      env: {
        ...workerEnv,
        AGENT_ORGANIZATION_ID: alpha.organizationId,
        AGENT_HANDLER_STEP_ID: reclaimedSteps.data[0].id,
        AGENT_HANDLER_STEP_TOKEN: reclaimedSteps.data[0].lease_token,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let approvalStdout = '';
    let approvalStderr = '';
    approvalWorker.stdout.setEncoding('utf8');
    approvalWorker.stderr.setEncoding('utf8');
    approvalWorker.stderr.on('data', chunk => { approvalStderr += chunk; });
    const approvalWorkerClosed = new Promise((resolve, reject) => {
      approvalWorker.once('error', reject);
      approvalWorker.once('close', (code, signal) => {
        if (signal === 'SIGKILL') resolve(signal);
        else reject(new Error(approvalStderr || 'approval worker exited before crash injection (code=' + code + ', signal=' + signal + ')'));
      });
    });
    await new Promise((resolve, reject) => {
      let ready = false;
      const timeout = setTimeout(() => {
        approvalWorker.kill('SIGKILL');
        reject(new Error(approvalStderr || 'approval worker did not persist its request within 15 seconds'));
      }, 15000);
      approvalWorker.stdout.on('data', chunk => {
        approvalStdout += chunk;
        if (!ready && approvalStdout.includes('APPROVAL_PERSISTED_READY')) {
          ready = true;
          clearTimeout(timeout);
          resolve(true);
          approvalWorker.kill('SIGKILL');
        }
      });
      approvalWorker.once('close', (code, signal) => {
        if (ready || signal === 'SIGKILL') return;
        clearTimeout(timeout);
        reject(new Error(approvalStderr || 'approval worker exited before readiness (code=' + code + ', signal=' + signal + ')'));
      });
    });
    assert.equal(await approvalWorkerClosed, 'SIGKILL');
    const approvalJsonStart = approvalStdout.indexOf('{');
    const approvalJsonEnd = approvalStdout.indexOf('}', approvalJsonStart);
    assert.ok(approvalJsonStart >= 0 && approvalJsonEnd > approvalJsonStart,
      'approval worker must emit its persisted approval record: ' + JSON.stringify(approvalStdout));
    const originalApproval = JSON.parse(approvalStdout.slice(approvalJsonStart, approvalJsonEnd + 1));
    assert.ok(originalApproval.id);
    assert.equal(originalApproval.status, 'PENDING');

    const handoffExpiredRun = await admin.from('agent_runs')
      .update({ lease_expires_at: new Date(Date.now() - 1_000).toISOString() })
      .eq('organization_id', alpha.organizationId)
      .eq('id', reclaimedRun.id)
      .eq('lease_token', reclaimedRun.lease_token)
      .select('id').single();
    assert.ifError(handoffExpiredRun.error);
    const handoffReclaimedRuns = await admin.rpc('claim_agent_runs', { p_limit: 10, p_lease_seconds: 120 });
    assert.ifError(handoffReclaimedRuns.error);
    const handoffReclaimedRun = (handoffReclaimedRuns.data || []).find(run => run.id === reclaimedRun.id);
    assert.ok(handoffReclaimedRun, 'run must be reclaimable after approval persistence crash');
    assert.notEqual(handoffReclaimedRun.lease_token, reclaimedRun.lease_token);

    const handoffExpiredStep = await admin.from('agent_steps')
      .update({ lease_expires_at: new Date(Date.now() - 1_000).toISOString() })
      .eq('organization_id', alpha.organizationId)
      .eq('agent_run_id', reclaimedRun.id)
      .eq('id', reclaimedSteps.data[0].id)
      .eq('lease_token', reclaimedSteps.data[0].lease_token)
      .select('id').single();
    assert.ifError(handoffExpiredStep.error);
    const handoffReclaimedSteps = await admin.rpc('claim_agent_steps', {
      p_run_id: handoffReclaimedRun.id,
      p_run_lease_token: handoffReclaimedRun.lease_token,
      p_limit: 10,
      p_lease_seconds: 120,
    });
    assert.ifError(handoffReclaimedSteps.error);
    assert.equal(handoffReclaimedSteps.data.length, 1);
    assert.notEqual(handoffReclaimedSteps.data[0].lease_token, reclaimedSteps.data[0].lease_token);
    const handoffStepStarted = await admin.rpc('start_agent_step', {
      p_run_id: handoffReclaimedRun.id,
      p_run_lease_token: handoffReclaimedRun.lease_token,
      p_step_id: handoffReclaimedSteps.data[0].id,
      p_step_lease_token: handoffReclaimedSteps.data[0].lease_token,
    });
    assert.ifError(handoffStepStarted.error);
    assert.equal(handoffStepStarted.data, true);

    const duplicateApproval = await admin.from('agent_approval_requests').insert({
      organization_id: alpha.organizationId,
      agent_run_id: handoffReclaimedRun.id,
      agent_step_id: handoffReclaimedSteps.data[0].id,
      consequence_class: 'OBSERVATIONAL',
      reason: 'CI approval hand-off interruption verification',
    }).select('id,status').maybeSingle();
    assert.equal(duplicateApproval.error?.code, '23505',
      'retry after process death must be fenced by unique pending approval per step');
    const recoveredApproval = await admin.from('agent_approval_requests')
      .select('id,status,agent_run_id,agent_step_id')
      .eq('organization_id', alpha.organizationId)
      .eq('agent_run_id', handoffReclaimedRun.id)
      .eq('agent_step_id', handoffReclaimedSteps.data[0].id)
      .eq('status', 'PENDING').single();
    assert.ifError(recoveredApproval.error);
    assert.equal(recoveredApproval.data.id, originalApproval.id,
      'recovery must reuse the durable approval created before process death');

    const approvalStepFinished = await admin.rpc('finish_agent_step', {
      p_run_id: handoffReclaimedRun.id,
      p_run_lease_token: handoffReclaimedRun.lease_token,
      p_step_id: handoffReclaimedSteps.data[0].id,
      p_step_lease_token: handoffReclaimedSteps.data[0].lease_token,
      p_status: 'WAITING_APPROVAL',
      p_output: { approvalRequestId: recoveredApproval.data.id, consequenceClass: 'OBSERVATIONAL' },
    });
    assert.ifError(approvalStepFinished.error);
    assert.equal(approvalStepFinished.data, 'WAITING_APPROVAL');
    const approvalRunReleased = await admin.rpc('release_agent_run', {
      p_run_id: handoffReclaimedRun.id,
      p_lease_token: handoffReclaimedRun.lease_token,
      p_status: 'WAITING_APPROVAL',
      p_available_at: null,
      p_result: null,
      p_error_code: null,
    });
    assert.ifError(approvalRunReleased.error);
    assert.equal(approvalRunReleased.data, true);
    const [finalApproval, finalApprovalStep, finalApprovalRun] = await Promise.all([
      admin.from('agent_approval_requests').select('id,status').eq('id', originalApproval.id).single(),
      admin.from('agent_steps').select('id,status,output').eq('id', handoffReclaimedSteps.data[0].id).single(),
      admin.from('agent_runs').select('id,status,lease_token').eq('id', handoffReclaimedRun.id).single(),
    ]);
    assert.ifError(finalApproval.error);
    assert.ifError(finalApprovalStep.error);
    assert.ifError(finalApprovalRun.error);
    assert.equal(finalApproval.data.status, 'PENDING');
    assert.equal(finalApprovalStep.data.status, 'WAITING_APPROVAL');
    assert.equal(finalApprovalStep.data.output.approvalRequestId, originalApproval.id);
    assert.equal(finalApprovalRun.data.status, 'WAITING_APPROVAL');
    assert.equal(finalApprovalRun.data.lease_token, null);


    // Finalization interruption boundary: a worker durably completes its last
    // step, then dies before releasing the parent run. Recovery must reclaim
    // only the run, preserve the successful step, reject the stale lease, and
    // finalize the run without replaying the completed step.
    const finalizationRunInsert = await admin.from('agent_runs').insert({
      organization_id: alpha.organizationId,
      agent_key: 'ellie',
      objective: 'CI finalization interruption recovery',
      // The shared claim queue is bounded; prioritize this test-owned run
      // without changing unrelated tenants or the production claim contract.
      available_at: '2000-01-01T00:00:00.000Z',
      input: { verification: 'step-complete-before-run-finalization' },
      max_attempts: 4,
    }).select('id').single();
    assert.ifError(finalizationRunInsert.error);
    const finalizationStepInsert = await admin.from('agent_steps').insert({
      organization_id: alpha.organizationId,
      agent_run_id: finalizationRunInsert.data.id,
      step_key: 'finalize-boundary',
      sequence_number: 0,
      step_type: 'VERIFY_COMPLETION',
      input: { durableResult: true },
      max_attempts: 4,
    }).select('id').single();
    assert.ifError(finalizationStepInsert.error);

    const finalizationClaimResult = await admin.rpc('claim_agent_runs', {
      p_limit: 100, p_lease_seconds: 120,
    });
    assert.ifError(finalizationClaimResult.error);
    const finalizationClaim = (finalizationClaimResult.data || [])
      .find(run => run.id === finalizationRunInsert.data.id);
    assert.ok(finalizationClaim, 'finalization test run must be claimable');

    const finalizationStepClaimResult = await admin.rpc('claim_agent_steps', {
      p_run_id: finalizationClaim.id,
      p_run_lease_token: finalizationClaim.lease_token,
      p_limit: 1,
      p_lease_seconds: 120,
    });
    assert.ifError(finalizationStepClaimResult.error);
    assert.equal(finalizationStepClaimResult.data.length, 1);
    const finalizationStepClaim = finalizationStepClaimResult.data[0];
    const finalizationStarted = await admin.rpc('start_agent_step', {
      p_run_id: finalizationClaim.id,
      p_run_lease_token: finalizationClaim.lease_token,
      p_step_id: finalizationStepClaim.id,
      p_step_lease_token: finalizationStepClaim.lease_token,
    });
    assert.ifError(finalizationStarted.error);
    assert.equal(finalizationStarted.data, true);

    const finalizerScript = `
      import { createClient } from '@supabase/supabase-js';
      const db = createClient(process.env.SUPABASE_TEST_URL, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,
        { auth: { autoRefreshToken: false, persistSession: false } });
      const { data, error } = await db.rpc('finish_agent_step', {
        p_run_id: process.env.AGENT_FINALIZE_RUN_ID,
        p_run_lease_token: process.env.AGENT_FINALIZE_RUN_TOKEN,
        p_step_id: process.env.AGENT_FINALIZE_STEP_ID,
        p_step_lease_token: process.env.AGENT_FINALIZE_STEP_TOKEN,
        p_status: 'SUCCEEDED',
        p_output: { durableResult: true, completionMarker: 'FINALIZATION_INTERRUPTION_CI' },
      });
      if (error || data !== 'SUCCEEDED') {
        console.error(error?.message || 'step completion was not persisted');
        process.exit(1);
      }
      process.stdout.write('STEP_FINALIZED_BEFORE_RUN');
      setInterval(() => {}, 1000);
    `;
    const finalizerWorker = spawn(process.execPath, ['--input-type=module', '-e', finalizerScript], {
      env: {
        ...workerEnv,
        AGENT_FINALIZE_RUN_ID: finalizationClaim.id,
        AGENT_FINALIZE_RUN_TOKEN: finalizationClaim.lease_token,
        AGENT_FINALIZE_STEP_ID: finalizationStepClaim.id,
        AGENT_FINALIZE_STEP_TOKEN: finalizationStepClaim.lease_token,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let finalizerStdout = '';
    let finalizerStderr = '';
    finalizerWorker.stdout.setEncoding('utf8');
    finalizerWorker.stderr.setEncoding('utf8');
    finalizerWorker.stderr.on('data', chunk => { finalizerStderr += chunk; });
    const finalizerClosed = new Promise((resolve, reject) => {
      finalizerWorker.once('error', reject);
      finalizerWorker.once('close', (code, signal) => {
        if (signal === 'SIGKILL') resolve(signal);
        else reject(new Error(finalizerStderr || 'finalizer exited before crash injection (code=' + code + ', signal=' + signal + ')'));
      });
    });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        finalizerWorker.kill('SIGKILL');
        reject(new Error(finalizerStderr || 'finalizer did not persist step completion within 15 seconds'));
      }, 15000);
      finalizerWorker.stdout.on('data', chunk => {
        finalizerStdout += chunk;
        if (finalizerStdout.includes('STEP_FINALIZED_BEFORE_RUN')) {
          clearTimeout(timeout);
          resolve(true);
          finalizerWorker.kill('SIGKILL');
        }
      });
      finalizerWorker.once('close', (code, signal) => {
        if (signal === 'SIGKILL') return;
        clearTimeout(timeout);
        reject(new Error(finalizerStderr || 'finalizer exited before step completion (code=' + code + ', signal=' + signal + ')'));
      });
    });
    assert.equal(await finalizerClosed, 'SIGKILL');

    const persistedFinalStep = await admin.from('agent_steps')
      .select('id,status,attempt_count,output')
      .eq('id', finalizationStepClaim.id).single();
    assert.ifError(persistedFinalStep.error);
    assert.equal(persistedFinalStep.data.status, 'SUCCEEDED');
    assert.equal(persistedFinalStep.data.attempt_count, 1);
    assert.equal(persistedFinalStep.data.output.completionMarker, 'FINALIZATION_INTERRUPTION_CI');

    const expiredFinalizationRun = await admin.from('agent_runs')
      .update({ lease_expires_at: new Date(Date.now() - 1000).toISOString() })
      .eq('id', finalizationClaim.id)
      .eq('lease_token', finalizationClaim.lease_token)
      .select('id').single();
    assert.ifError(expiredFinalizationRun.error);
    const recoveredFinalizationClaims = await admin.rpc('claim_agent_runs', {
      p_limit: 100, p_lease_seconds: 120,
    });
    assert.ifError(recoveredFinalizationClaims.error);
    const recoveredFinalizationRun = (recoveredFinalizationClaims.data || [])
      .find(run => run.id === finalizationClaim.id);
    assert.ok(recoveredFinalizationRun, 'parent run must be reclaimable after finalization interruption');
    assert.notEqual(recoveredFinalizationRun.lease_token, finalizationClaim.lease_token);

    const staleFinalization = await admin.rpc('release_agent_run', {
      p_run_id: finalizationClaim.id,
      p_lease_token: finalizationClaim.lease_token,
      p_status: 'SUCCEEDED',
      p_available_at: null,
      p_result: { staleWorker: true },
      p_error_code: null,
    });
    assert.ifError(staleFinalization.error);
    assert.equal(staleFinalization.data, false, 'stale worker must not finalize a reclaimed run');

    const stillCompletedStep = await admin.from('agent_steps')
      .select('id,status,attempt_count,output')
      .eq('id', finalizationStepClaim.id).single();
    assert.ifError(stillCompletedStep.error);
    assert.equal(stillCompletedStep.data.status, 'SUCCEEDED',
      'recovery must preserve the completed step instead of replaying it');
    assert.equal(stillCompletedStep.data.attempt_count, 1,
      'recovery must not increment the completed step attempt count');

    const recoveredRunFinalized = await admin.rpc('release_agent_run', {
      p_run_id: recoveredFinalizationRun.id,
      p_lease_token: recoveredFinalizationRun.lease_token,
      p_status: 'SUCCEEDED',
      p_available_at: null,
      p_result: { recoveredAfterInterruption: true, completedStepId: finalizationStepClaim.id },
      p_error_code: null,
    });
    assert.ifError(recoveredRunFinalized.error);
    assert.equal(recoveredRunFinalized.data, true);
    const finalizationRunState = await admin.from('agent_runs')
      .select('id,status,result,lease_token,finished_at')
      .eq('id', finalizationClaim.id).single();
    assert.ifError(finalizationRunState.error);
    assert.equal(finalizationRunState.data.status, 'SUCCEEDED');
    assert.equal(finalizationRunState.data.result.recoveredAfterInterruption, true);
    assert.equal(finalizationRunState.data.lease_token, null);
    assert.ok(finalizationRunState.data.finished_at);

    // Retry ceiling and terminal cleanup: the final permitted step attempt
    // expires, the database marks it FAILED, and terminal run release closes
    // every remaining step, approval and wakeup without leaving live work.
    const exhaustionRunInsert = await admin.from('agent_runs').insert({
      organization_id: alpha.organizationId,
      agent_key: 'ellie',
      objective: 'CI retry ceiling and terminal cleanup',
      // The shared claim queue is bounded; prioritize this test-owned run
      // without changing unrelated tenants or the production claim contract.
      available_at: '2000-01-01T00:00:00.000Z',
      input: { verification: 'retry-ceiling-terminal-cleanup' },
      max_attempts: 1,
    }).select('id').single();
    assert.ifError(exhaustionRunInsert.error);
    const exhaustionStepsInsert = await admin.from('agent_steps').insert([
      {
        organization_id: alpha.organizationId,
        agent_run_id: exhaustionRunInsert.data.id,
        step_key: 'exhausted-step',
        sequence_number: 0,
        step_type: 'VERIFY_RETRY_CEILING',
        input: {},
        max_attempts: 1,
      },
      {
        organization_id: alpha.organizationId,
        agent_run_id: exhaustionRunInsert.data.id,
        step_key: 'pending-cleanup-step',
        sequence_number: 1,
        step_type: 'VERIFY_TERMINAL_CLEANUP',
        input: {},
        max_attempts: 3,
      },
    ]).select('id,step_key');
    assert.ifError(exhaustionStepsInsert.error);
    const exhaustedStepId = exhaustionStepsInsert.data.find(step => step.step_key === 'exhausted-step').id;
    const pendingCleanupStepId = exhaustionStepsInsert.data.find(step => step.step_key === 'pending-cleanup-step').id;
    const cleanupApprovalInsert = await admin.from('agent_approval_requests').insert({
      organization_id: alpha.organizationId,
      agent_run_id: exhaustionRunInsert.data.id,
      agent_step_id: pendingCleanupStepId,
      consequence_class: 'OPERATIONAL',
      reason: 'CI terminal cleanup must cancel this pending approval',
    }).select('id').single();
    assert.ifError(cleanupApprovalInsert.error);
    const cleanupWakeupInsert = await admin.from('agent_wakeups').insert({
      organization_id: alpha.organizationId,
      agent_run_id: exhaustionRunInsert.data.id,
      wakeup_type: 'RUN_READY',
      deduplication_key: 'retry-ceiling-cleanup-' + exhaustionRunInsert.data.id,
      payload: { verification: 'terminal-cleanup' },
    }).select('id').single();
    assert.ifError(cleanupWakeupInsert.error);

    const exhaustionRunClaims = await admin.rpc('claim_agent_runs', {
      p_limit: 100, p_lease_seconds: 120,
    });
    assert.ifError(exhaustionRunClaims.error);
    const exhaustionRun = (exhaustionRunClaims.data || [])
      .find(run => run.id === exhaustionRunInsert.data.id);
    assert.ok(exhaustionRun, 'retry-ceiling run must be claimable');
    const firstAttempt = await admin.rpc('claim_agent_steps', {
      p_run_id: exhaustionRun.id,
      p_run_lease_token: exhaustionRun.lease_token,
      p_limit: 1,
      p_lease_seconds: 120,
    });
    assert.ifError(firstAttempt.error);
    assert.equal(firstAttempt.data.length, 1);
    assert.equal(firstAttempt.data[0].id, exhaustedStepId);
    const firstAttemptStarted = await admin.rpc('start_agent_step', {
      p_run_id: exhaustionRun.id,
      p_run_lease_token: exhaustionRun.lease_token,
      p_step_id: exhaustedStepId,
      p_step_lease_token: firstAttempt.data[0].lease_token,
    });
    assert.ifError(firstAttemptStarted.error);
    assert.equal(firstAttemptStarted.data, true);

    const expireFinalAttempt = await admin.from('agent_steps')
      .update({ lease_expires_at: new Date(Date.now() - 1000).toISOString() })
      .eq('id', exhaustedStepId)
      .eq('lease_token', firstAttempt.data[0].lease_token)
      .select('id').single();
    assert.ifError(expireFinalAttempt.error);
    const exhaustedReclaim = await admin.rpc('claim_agent_steps', {
      p_run_id: exhaustionRun.id,
      p_run_lease_token: exhaustionRun.lease_token,
      p_limit: 1,
      p_lease_seconds: 120,
    });
    assert.ifError(exhaustedReclaim.error);
    assert.deepEqual(exhaustedReclaim.data, [],
      'an expired step at max_attempts must become terminal, not be reclaimed');
    const exhaustedStepState = await admin.from('agent_steps')
      .select('id,status,attempt_count,error_code')
      .eq('id', exhaustedStepId).single();
    assert.ifError(exhaustedStepState.error);
    assert.equal(exhaustedStepState.data.status, 'FAILED');
    assert.equal(exhaustedStepState.data.attempt_count, 1);
    assert.equal(exhaustedStepState.data.error_code, 'AGENT_STEP_ATTEMPTS_EXHAUSTED');

    const terminalRelease = await admin.rpc('release_agent_run', {
      p_run_id: exhaustionRun.id,
      p_lease_token: exhaustionRun.lease_token,
      p_status: 'FAILED',
      p_available_at: null,
      p_result: null,
      p_error_code: 'AGENT_STEP_TERMINAL_FAILURE',
    });
    assert.ifError(terminalRelease.error);
    assert.equal(terminalRelease.data, true);
    const [terminalRunState, pendingStepState, terminalApprovalState, terminalWakeupState] = await Promise.all([
      admin.from('agent_runs').select('status,lease_token,finished_at').eq('id', exhaustionRun.id).single(),
      admin.from('agent_steps').select('status,lease_token,finished_at').eq('id', pendingCleanupStepId).single(),
      admin.from('agent_approval_requests').select('status,decided_at').eq('id', cleanupApprovalInsert.data.id).single(),
      admin.from('agent_wakeups').select('status,lease_token,lease_expires_at').eq('id', cleanupWakeupInsert.data.id).single(),
    ]);
    assert.ifError(terminalRunState.error);
    assert.ifError(pendingStepState.error);
    assert.ifError(terminalApprovalState.error);
    assert.ifError(terminalWakeupState.error);
    assert.equal(terminalRunState.data.status, 'FAILED');
    assert.equal(terminalRunState.data.lease_token, null);
    assert.ok(terminalRunState.data.finished_at);
    assert.equal(pendingStepState.data.status, 'CANCELLED');
    assert.equal(pendingStepState.data.lease_token, null);
    assert.ok(pendingStepState.data.finished_at);
    assert.equal(terminalApprovalState.data.status, 'CANCELLED');
    assert.ok(terminalApprovalState.data.decided_at);
    assert.equal(terminalWakeupState.data.status, 'DEAD_LETTER');
    assert.equal(terminalWakeupState.data.lease_token, null);
    assert.equal(terminalWakeupState.data.lease_expires_at, null);

    const eventAResponse = await request(alpha, '/api/agent-event-triggers', 'POST', {
      connectorKey: null,
      eventType: 'asset.status.changed',
      agentKey: 'ellie',
      objective: 'Alpha event trigger tenant isolation test',
      enabled: true,
      plan: approvalPlan,
    });
    const eventABody = await eventAResponse.json();
    assert.equal(eventAResponse.status, 201, JSON.stringify(eventABody));
    const eventA = eventABody.trigger;

    const eventBResponse = await request(beta, '/api/agent-event-triggers', 'POST', {
      connectorKey: null,
      eventType: 'asset.status.changed',
      agentKey: 'ellie',
      objective: 'Beta event trigger tenant isolation test',
      enabled: true,
      plan: approvalPlan,
    });
    const eventBBody = await eventBResponse.json();
    assert.equal(eventBResponse.status, 201, JSON.stringify(eventBBody));
    const eventB = eventBBody.trigger;

    const pendingInbox = await admin.from('integration_event_inbox')
      .select('id').in('status', ['RECEIVED', 'RETRY']).limit(1);
    assert.ifError(pendingInbox.error);
    assert.equal(pendingInbox.data.length, 0,
      'Peekaboo must have no pre-existing pending inbox work before the isolated claim test');

    const inbox = await admin.from('integration_event_inbox').insert({
      organization_id: alpha.organizationId,
      connector_key: 'ci-trigger-verification',
      source_event_id: 'event-' + crypto.randomUUID(),
      event_type: 'asset.status.changed',
      occurred_at: new Date().toISOString(),
      payload: { assetId: crypto.randomUUID(), status: 'AVAILABLE' },
      provenance: { test: 'trusted-trigger-projection' },
      status: 'RECEIVED',
    }).select('id').single();
    assert.ifError(inbox.error);

    // Exercise the same service-role claim RPC used by the production poller.
    // The queue guard above ensures this batch cannot lease unrelated work.
    const eventClaims = await admin.rpc('claim_integration_events', {
      p_limit: 10, p_lease_seconds: 60, p_max_attempts: 8,
    });
    assert.ifError(eventClaims.error);
    const claimedEvent = (eventClaims.data || []).find(event => event.id === inbox.data.id);
    assert.ok(claimedEvent, 'the durable integration event must be claimable');
    assert.equal(claimedEvent.status, 'PROCESSING');
    assert.ok(claimedEvent.lease_token, 'the claim must issue a fencing token');

    const projected = await admin.rpc('project_integration_event', {
      p_event_id: inbox.data.id,
      p_lease_token: claimedEvent.lease_token,
    });
    assert.ifError(projected.error);
    assert.equal(projected.data.length, 1, 'matching event rule must materialize one run');
    const processedInbox = await admin.from('integration_event_inbox')
      .select('status,processed_at,lease_token').eq('id', inbox.data.id).single();
    assert.ifError(processedInbox.error);
    assert.equal(processedInbox.data.status, 'PROCESSED');
    assert.ok(processedInbox.data.processed_at);
    assert.equal(processedInbox.data.lease_token, null);
    const eventRun = await admin.from('agent_runs')
      .select('id,requested_by_actor_id,idempotency_key')
      .eq('idempotency_key', 'integration-event:' + inbox.data.id + ':' + eventA.id)
      .single();
    assert.ifError(eventRun.error);
    assert.equal(eventRun.data.requested_by_actor_id, alphaOrganization.data.created_by_actor_id);
    const eventRequesterActor = await admin.from('actors')
      .select('id,status').eq('id', eventRun.data.requested_by_actor_id).single();
    assert.ifError(eventRequesterActor.error);
    assert.equal(eventRequesterActor.data.status, 'ACTIVE', 'trigger creator account must be active');
    const eventRequesterMembership = await admin.from('memberships')
      .select('id,status,organizations!memberships_organization_id_fkey!inner(status)')
      .eq('organization_id', alpha.organizationId)
      .eq('actor_id', eventRun.data.requested_by_actor_id)
      .single();
    assert.ifError(eventRequesterMembership.error);
    assert.equal(
      hasActiveOrganizationMembership(eventRequesterMembership.data),
      true,
      'trigger creator must have an active membership in an active organization',
    );
    const eventRequesterRoles = await admin.from('membership_roles')
      .select('role_id')
      .eq('membership_id', eventRequesterMembership.data.id);
    assert.ifError(eventRequesterRoles.error);
    assert.ok(eventRequesterRoles.data.length, 'trigger creator must have an active role assignment');
    const eventRequesterPermissions = await admin.from('role_permissions')
      .select('permissions!inner(key)')
      .in('role_id', eventRequesterRoles.data.map(role => role.role_id));
    assert.ifError(eventRequesterPermissions.error);
    const eventRequesterPermissionKeys = new Set(eventRequesterPermissions.data.flatMap(row =>
      (Array.isArray(row.permissions) ? row.permissions : [row.permissions])
        .filter(permission => typeof permission?.key === 'string')
        .map(permission => permission.key),
    ));
    assert.ok(
      ['situation.read', 'work.read', 'event.read'].some(permission => eventRequesterPermissionKeys.has(permission)),
      'trigger creator must retain at least one permission needed to observe their organisation',
    );
    const eventRuleSnapshot = await admin.from('agent_event_trigger_rules')
      .select('created_by_actor_id,operating_context').eq('id', eventA.id).single();
    assert.ifError(eventRuleSnapshot.error);
    assert.equal(eventRuleSnapshot.data.created_by_actor_id, alphaOrganization.data.created_by_actor_id);
    const eventSteps = await admin.from('agent_steps')
      .select('sequence_number,step_type,input').eq('agent_run_id', eventRun.data.id)
      .order('sequence_number', { ascending: true });
    assert.ifError(eventSteps.error);
    assert.deepEqual(eventSteps.data.map(step => step.step_type), [
      'OBSERVE_OPERATIONAL_STATE',
      'ANALYZE_OPERATIONAL_STATE',
      'PLAN_OPERATIONAL_RESPONSE',
      'REQUEST_APPROVAL',
    ]);
    const eventPlannerStep = eventSteps.data.find(step => step.step_type === 'PLAN_OPERATIONAL_RESPONSE');
    assert.deepEqual(eventPlannerStep.input.operatingContext, eventRuleSnapshot.data.operating_context,
      'event planner context must come from the persisted trusted rule, not event payload');

    // Seed one cross-functional energy-service incident with work spanning
    // field operations, finance and customer operations.
    const scenarioSituation = await admin.from('situations').insert({
      organization_id: alpha.organizationId,
      situation_type: 'ENERGY_SERVICE_INTERRUPTION',
      status: 'OPEN',
      severity: 'HIGH',
      title: 'Cross-model service interruption acceptance fixture',
      summary: 'A service interruption has linked field, payment and customer follow-up work.',
    }).select('id').single();
    assert.ifError(scenarioSituation.error);
    const scenarioWork = await alpha.client.from('work_items').insert([
      { organization_id: alpha.organizationId, situation_id: scenarioSituation.data.id,
        work_type: 'VISIT_SITE', status: 'OPEN', priority: 'HIGH',
        title: 'Inspect affected site' },
      { organization_id: alpha.organizationId, situation_id: scenarioSituation.data.id,
        work_type: 'RECONCILE_PAYMENT', status: 'OPEN', priority: 'HIGH',
        title: 'Reconcile affected account', created_by_actor_id: alphaOrganization.data.created_by_actor_id },
      { organization_id: alpha.organizationId, situation_id: scenarioSituation.data.id,
        work_type: 'CONTACT_CUSTOMER', status: 'OPEN', priority: 'NORMAL',
        title: 'Contact affected customer', created_by_actor_id: alphaOrganization.data.created_by_actor_id },
    ]).select('id,work_type');
    assert.ifError(scenarioWork.error);
    assert.equal(scenarioWork.data.length, 3);

    // Run the actual worker step processor against this exact generated run.
    // The run lease is acquired with a compare-and-set update on the fixture ID;
    // this avoids the global claim_agent_runs RPC taking unrelated shared
    // acceptance work while still exercising the production step handlers,
    // step-lease RPCs, heartbeat, sequential transitions and approval hand-off.
    const workerErrors = [];
    for (let stepIndex = 0; stepIndex < 4; stepIndex += 1) {
      const currentRun = await admin.from('agent_runs')
        .select('id,organization_id,agent_key,objective,status,lease_token,lease_expires_at,attempt_count,requested_by_actor_id,started_at')
        .eq('id', eventRun.data.id).eq('organization_id', alpha.organizationId).single();
      assert.ifError(currentRun.error);
      assert.equal(currentRun.data.status, 'QUEUED', 'each preceding worker step must release the run back to the queue');
      const runLeaseToken = crypto.randomUUID();
      const leasedRun = await admin.from('agent_runs').update({
        status: 'RUNNING',
        lease_token: runLeaseToken,
        lease_expires_at: new Date(Date.now() + 120_000).toISOString(),
        attempt_count: currentRun.data.attempt_count + 1,
        started_at: currentRun.data.started_at ?? new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }).eq('id', eventRun.data.id).eq('organization_id', alpha.organizationId).eq('status', 'QUEUED')
        .select('id,organization_id,agent_key,objective,status,lease_token,lease_expires_at,attempt_count,requested_by_actor_id')
        .single();
      assert.ifError(leasedRun.error);
      await processAgentRunWithLease(admin, leasedRun.data, liveHandlers, 90,
        error => workerErrors.push(error instanceof Error ? error.message : String(error)));
      assert.deepEqual(workerErrors, [], 'worker step processing must not emit errors');
      const state = await admin.from('agent_runs').select('status,error_code')
        .eq('id', eventRun.data.id).single();
      assert.ifError(state.error);
      const stepState = await admin.from('agent_steps')
        .select('id,sequence_number,step_type,status,error_code,output')
        .eq('agent_run_id', eventRun.data.id)
        .eq('sequence_number', stepIndex)
        .single();
      assert.ifError(stepState.error);
      const diagnostic = {
        stepIndex,
        stepType: stepState.data.step_type,
        stepStatus: stepState.data.status,
        stepErrorCode: stepState.data.error_code,
        stepOutput: stepState.data.output,
        runStatus: state.data.status,
        runErrorCode: state.data.error_code,
      };
      console.log('[agent-live-event-worker-step]', JSON.stringify(diagnostic));
      assert.equal(state.data.status, stepIndex === 3 ? 'WAITING_APPROVAL' : 'QUEUED',
        JSON.stringify(diagnostic));
      assert.equal(state.data.error_code, null, JSON.stringify(diagnostic));
    }

    const completedWorkerSteps = await admin.from('agent_steps')
      .select('id,sequence_number,step_type,status,output')
      .eq('agent_run_id', eventRun.data.id).order('sequence_number', { ascending: true });
    assert.ifError(completedWorkerSteps.error);
    assert.deepEqual(completedWorkerSteps.data.map(step => [step.step_type, step.status]), [
      ['OBSERVE_OPERATIONAL_STATE', 'SUCCEEDED'],
      ['ANALYZE_OPERATIONAL_STATE', 'SUCCEEDED'],
      ['PLAN_OPERATIONAL_RESPONSE', 'SUCCEEDED'],
      ['REQUEST_APPROVAL', 'WAITING_APPROVAL'],
    ]);
    const approvalStep = completedWorkerSteps.data[3];
    const generatedPlans = completedWorkerSteps.data[2].output;
    assert.equal(generatedPlans.planningType, 'OPERATING_MODEL_ADAPTED_RESPONSE_PLAN');
    assert.equal(generatedPlans.executionPermitted, false);
    assert.equal(generatedPlans.planCount, 1);
    const crossModelTasks = generatedPlans.plans[0].tasks;
    assert.ok(crossModelTasks.every(task => !('businessModel' in task)));
    assert.deepEqual(crossModelTasks.map(task => task.function).sort(),
      ['CUSTOMER_OPERATIONS', 'FIELD_OPERATIONS', 'FINANCE_OPERATIONS'].sort());
    assert.deepEqual(crossModelTasks.map(task => task.requiredCapability).sort(),
      ['CUSTOMER_SUPPORT', 'FIELD_SERVICE', 'PAYMENT_RECONCILIATION'].sort());

    // Approval is a real tenant-authenticated decision by a distinct OWNER.
    // A WAITING_APPROVAL run must remain unclaimable until this route succeeds.
    const pendingApproval = await admin.from('agent_approval_requests')
      .select('id,status,requested_by_actor_id')
      .eq('organization_id', alpha.organizationId)
      .eq('agent_run_id', eventRun.data.id)
      .single();
    assert.ifError(pendingApproval.error);
    assert.equal(pendingApproval.data.status, 'PENDING');
    assert.notEqual(pendingApproval.data.requested_by_actor_id, alphaApproverIdentity.actorId,
      'the approver must be independent of the requester');
    const approvalDecision = await request(alphaApproverIdentity,
      '/api/agent-approvals/' + pendingApproval.data.id + '/decision', 'POST', {
        decision: 'APPROVED',
        reason: 'Independent authenticated approval for the isolated live worker test',
      });
    const approvalDecisionBody = await approvalDecision.json();
    assert.equal(approvalDecision.status, 200, JSON.stringify(approvalDecisionBody));
    assert.equal(approvalDecisionBody.approval?.status, 'APPROVED', JSON.stringify(approvalDecisionBody));

    const persistedDecision = await admin.from('agent_approval_requests')
      .select('status,decision_actor_id')
      .eq('id', pendingApproval.data.id).single();
    assert.ifError(persistedDecision.error);
    assert.equal(persistedDecision.data.status, 'APPROVED');
    assert.equal(persistedDecision.data.decision_actor_id, alphaApproverIdentity.actorId,
      'the persisted decision must identify the authenticated independent approver');

    // This shared database contains unrelated expired runs. A global queue
    // claim is bounded to 50 and may never include this fixture; it also leases
    // other tests' work. Use the same fixture-only compare-and-set lease as the
    // preceding steps. Step claims, heartbeats, effects and finalization still
    // run through the real production worker and lease-fenced database RPCs.
    async function claimScenarioRun() {
      const current = await admin.from('agent_runs')
        .select('*').eq('organization_id', alpha.organizationId).eq('id', eventRun.data.id).single();
      assert.ifError(current.error);
      assert.equal(current.data.status, 'QUEUED');
      assert.ok(current.data.attempt_count < current.data.max_attempts);
      assert.ok(Date.parse(current.data.available_at) <= Date.now());
      const now = new Date().toISOString();
      const claimed = await admin.from('agent_runs').update({
        status: 'RUNNING', lease_token: crypto.randomUUID(),
        lease_expires_at: new Date(Date.now() + 120_000).toISOString(),
        attempt_count: current.data.attempt_count + 1,
        started_at: current.data.started_at ?? now, updated_at: now,
      }).eq('organization_id', alpha.organizationId).eq('id', eventRun.data.id)
        .eq('status', 'QUEUED').eq('attempt_count', current.data.attempt_count)
        .lte('available_at', now).select('*').single();
      assert.ifError(claimed.error);
      assert.ok(claimed.data.lease_token);
      return claimed.data;
    }
    const resumedRun = await claimScenarioRun();
    // Lose only the transport response AFTER the real finalization transaction
    // commits. The worker must recover the durable receipt, not repeat the effect.
    let lostCompletionResponses = 0;
    const loseCommittedResponse = new Proxy(admin, {
      get(target, property) {
        if (property === 'rpc') return async (name, args) => {
          const result = await target.rpc(name, args);
          if (name === 'finish_agent_action_attempt' && !result.error && result.data === true) {
            lostCompletionResponses++;
            return { data: null, error: { message: 'Injected transport loss after real commit' } };
          }
          return result;
        };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const resumedErrors = [];
    await processAgentRunWithLease(loseCommittedResponse, resumedRun, liveHandlers, 90,
      error => resumedErrors.push(error instanceof Error ? error.message : String(error)));
    assert.equal(lostCompletionResponses, 1, 'the fault must occur after an actual committed completion');
    assert.deepEqual(resumedErrors, [], 'committed completion must recover despite the lost response');

    // The worker deliberately processes one step per run lease. The approval
    // handler and real adapter complete the approval step in this invocation;
    // a following lease lets the worker observe that every step is terminal
    // and settle the run itself as SUCCEEDED.
    const executedApprovalStep = await admin.from('agent_steps')
      .select('status,output,error_code').eq('id', approvalStep.id).single();
    assert.ifError(executedApprovalStep.error);
    assert.equal(executedApprovalStep.data.status, 'SUCCEEDED', JSON.stringify(executedApprovalStep.data));
    assert.equal(executedApprovalStep.data.output.recovered, true);
    const executedAction = await admin.from('actions')
      .select('status').eq('id', generatedPlans.proposedActionId).single();
    assert.ifError(executedAction.error);
    assert.equal(executedAction.data.status, 'SUCCEEDED', JSON.stringify({
      step: executedApprovalStep.data, action: executedAction.data,
    }));

    const settlementRun = await claimScenarioRun();
    const settlementErrors = [];
    await processAgentRunWithLease(admin, settlementRun, liveHandlers, 90,
      error => settlementErrors.push(error instanceof Error ? error.message : String(error)));
    assert.deepEqual(settlementErrors, [], 'terminal run settlement must not emit errors');

    const finalRun = await admin.from('agent_runs').select('status,error_code')
      .eq('id', eventRun.data.id).single();
    assert.ifError(finalRun.error);
    assert.equal(finalRun.data.status, 'SUCCEEDED');
    assert.equal(finalRun.data.error_code, null);
    const completedApprovalStep = await admin.from('agent_steps')
      .select('status,output').eq('id', approvalStep.id).single();
    assert.ifError(completedApprovalStep.error);
    assert.equal(completedApprovalStep.data.status, 'SUCCEEDED');

    const succeededAction = await admin.from('actions')
      .select('id,status,requested_by_actor_id,authorized_by_actor_id,work_item_id')
      .eq('id', generatedPlans.proposedActionId).single();
    assert.ifError(succeededAction.error);
    assert.equal(succeededAction.data.status, 'SUCCEEDED');
    assert.equal(succeededAction.data.authorized_by_actor_id, alphaApproverIdentity.actorId);

    const attempts = await admin.from('action_attempts')
      .select('id,status,execution_idempotency_key,result_code')
      .eq('organization_id', alpha.organizationId)
      .eq('action_id', generatedPlans.proposedActionId);
    assert.ifError(attempts.error);
    assert.equal(attempts.data.length, 1);
    assert.equal(attempts.data[0].status, 'SUCCEEDED');
    assert.equal(attempts.data[0].execution_idempotency_key, 'agent:' + eventRun.data.id + ':' + approvalStep.id);

    const receipts = await admin.from('agent_execution_receipts')
      .select('id,receipt_type,external_reference,action_attempt_id')
      .eq('organization_id', alpha.organizationId)
      .eq('action_attempt_id', attempts.data[0].id);
    assert.ifError(receipts.error);
    assert.equal(receipts.data.length, 1);
    assert.equal(receipts.data[0].receipt_type, 'SYSTEM_ACTION_SUCCEEDED');
    assert.equal(executedApprovalStep.data.output.receiptId, receipts.data[0].id);
    const workerReplay = await liveHandlers.EXECUTE_ACTION({
      serviceDb: admin, run: resumedRun,
      step: { ...approvalStep, input: { actionId: generatedPlans.proposedActionId } },
      signal: new AbortController().signal,
      assertActive: async () => { throw new Error('A receipt replay must not start execution'); },
    });
    assert.equal(workerReplay.status, 'SUCCEEDED');
    assert.equal(workerReplay.output.replayed, true);
    assert.equal(workerReplay.output.receiptId, receipts.data[0].id);


    const followUpItems = await admin.from('work_items')
      .select('id,title,created_by_actor_id,idempotency_key')
      .eq('organization_id', alpha.organizationId)
      .eq('idempotency_key', 'agent-action:' + generatedPlans.proposedActionId);
    assert.ifError(followUpItems.error);
    assert.equal(followUpItems.data.length, 1);

    // Exercise the real database RPC again after the worker has completed.
    // Deliberately use expired/unknown lease tokens: a completed replay must
    // return the durable result without requiring a live lease or creating
    // another attempt, receipt, or work item.
    const completedReplay = await admin.rpc('execute_ellie_follow_up_work_item', {
      p_organization_id: alpha.organizationId,
      p_action_id: generatedPlans.proposedActionId,
      p_agent_run_id: eventRun.data.id,
      p_agent_step_id: approvalStep.id,
      p_run_lease_token: crypto.randomUUID(),
      p_step_lease_token: crypto.randomUUID(),
      p_execution_idempotency_key: attempts.data[0].execution_idempotency_key,
    });
    assert.ifError(completedReplay.error);
    assert.equal(completedReplay.data.status, 'ALREADY_CREATED');
    assert.equal(completedReplay.data.work_item_id, followUpItems.data[0].id);

    // Negative replay identity checks: a completed action must never disclose
    // or replay its result when any supplied tenant/action/run/step identity
    // differs from the original execution. These calls use invalid leases so
    // only the strictly validated completed-replay branch could return success.
    const invalidReplayCases = [
      {
        label: 'foreign tenant',
        args: { p_organization_id: beta.organizationId },
      },
      {
        label: 'foreign action',
        args: { p_action_id: crypto.randomUUID() },
      },
      {
        label: 'foreign run',
        args: { p_agent_run_id: crypto.randomUUID() },
      },
      {
        label: 'foreign execution step',
        args: { p_agent_step_id: crypto.randomUUID() },
      },
    ];
    for (const invalidCase of invalidReplayCases) {
      const rejectedReplay = await admin.rpc('execute_ellie_follow_up_work_item', {
        p_organization_id: alpha.organizationId,
        p_action_id: generatedPlans.proposedActionId,
        p_agent_run_id: eventRun.data.id,
        p_agent_step_id: approvalStep.id,
        p_run_lease_token: crypto.randomUUID(),
        p_step_lease_token: crypto.randomUUID(),
        p_execution_idempotency_key: attempts.data[0].execution_idempotency_key,
        ...invalidCase.args,
      });
      assert.ok(rejectedReplay.error,
        invalidCase.label + ' replay identity must be rejected, never treated as ALREADY_CREATED');
      assert.notEqual(rejectedReplay.data?.status, 'ALREADY_CREATED');
    }

    const replayCounts = await Promise.all([
      admin.from('action_attempts').select('id', { count: 'exact', head: true })
        .eq('organization_id', alpha.organizationId).eq('action_id', generatedPlans.proposedActionId),
      admin.from('agent_execution_receipts').select('id', { count: 'exact', head: true })
        .eq('organization_id', alpha.organizationId).eq('action_attempt_id', attempts.data[0].id),
      admin.from('work_items').select('id', { count: 'exact', head: true })
        .eq('organization_id', alpha.organizationId)
        .eq('idempotency_key', 'agent-action:' + generatedPlans.proposedActionId),
    ]);
    for (const result of replayCounts) assert.ifError(result.error);
    assert.deepEqual(replayCounts.map(result => result.count), [1, 1, 1],
      'database-level replay must not duplicate the attempt, receipt, or work item');
    assert.ok(followUpItems.data[0].created_by_actor_id, 'the follow-up item must retain its trusted system creator');
    assert.notEqual(followUpItems.data[0].created_by_actor_id, alphaOrganization.data.created_by_actor_id);
    assert.notEqual(followUpItems.data[0].created_by_actor_id, alphaApproverIdentity.actorId);
    const systemCreator = await admin.from('actors')
      .select('id,actor_type,status')
      .eq('id', followUpItems.data[0].created_by_actor_id)
      .single();
    assert.ifError(systemCreator.error);
    assert.equal(systemCreator.data.actor_type, 'SYSTEM', 'the work item must be attributed to the Ellie system actor');
    assert.equal(systemCreator.data.status, 'ACTIVE');

    const recallTitle = 'handoff' + generatedPlans.proposedActionId.replaceAll('-', '');
    const outcomeScope = 'verified-agent-action:' + generatedPlans.proposedActionId;
    const recallOutcomes = (organizationId, query = recallTitle) =>
      loadTenantEllieMemories(admin, organizationId, query, { knowledgeTypes: ['OUTCOME'] });
    assert.deepEqual(await recallOutcomes(alpha.organizationId), [],
      'an execution receipt without independent evidence is not a learned outcome');

    // A third authorized human supplies independent verification evidence and
    // links it to the immutable receipt.
    const observation = await admin.from('observations').insert({
      organization_id: alpha.organizationId,
      actor_id: alphaVerifierIdentity.actorId,
      source: 'PEEKABOO_TEST',
      observation_type: 'FOLLOW_UP_COMPLETION_CHECK',
      observed_at: new Date().toISOString(),
      received_at: new Date().toISOString(),
      value: { workItemId: followUpItems.data[0].id, result: 'confirmed' },
      provenance: { test: 'ellie-live-worker-action', method: 'independent-human-inspection' },
    }).select('id').single();
    assert.ifError(observation.error);
    const partial = await admin.from('verifications').insert({
      organization_id: alpha.organizationId,
      situation_id: scenarioSituation.data.id,
      work_item_id: followUpItems.data[0].id,
      action_id: generatedPlans.proposedActionId,
      verification_type: 'INDEPENDENT_OPERATIONAL_CHECK',
      status: 'PARTIAL',
      verified_by_actor_id: alphaVerifierIdentity.actorId,
      verified_at: new Date().toISOString(),
      result: { summary: recallTitle + ' was reported but remained unconfirmed.' },
      observation_id: observation.data.id,
    }).select('id').single();
    assert.ifError(partial.error);
    const refused = await admin.rpc('link_agent_execution_receipt_verification', {
      p_organization_id: alpha.organizationId,
      p_receipt_id: receipts.data[0].id,
      p_verification_id: partial.data.id,
      p_verified_by_actor_id: alphaVerifierIdentity.actorId,
    });
    assert.match(refused.error?.message ?? '', /AGENT_RECEIPT_INDEPENDENT_VERIFICATION_REQUIRED/);
    assert.deepEqual(await recallOutcomes(alpha.organizationId), [],
      'a matching but partially verified report must not be recalled as fact');

    const verification = await admin.from('verifications').insert({
      organization_id: alpha.organizationId,
      situation_id: scenarioSituation.data.id,
      work_item_id: followUpItems.data[0].id,
      action_id: generatedPlans.proposedActionId,
      verification_type: 'INDEPENDENT_OPERATIONAL_CHECK',
      status: 'VERIFIED',
      verified_by_actor_id: alphaVerifierIdentity.actorId,
      verified_at: new Date().toISOString(),
      result: { result: 'confirmed', summary: recallTitle + ': independent supervisor confirmed the inspection handoff.', test: 'ellie-live-worker-action' },
      observation_id: observation.data.id,
    }).select('id').single();
    assert.ifError(verification.error);
    const receiptLink = await admin.rpc('link_agent_execution_receipt_verification', {
      p_organization_id: alpha.organizationId,
      p_receipt_id: receipts.data[0].id,
      p_verification_id: verification.data.id,
      p_verified_by_actor_id: alphaVerifierIdentity.actorId,
    });
    assert.ifError(receiptLink.error);
    assert.equal(receiptLink.data, 'LINKED');
    assert.notEqual(alphaVerifierIdentity.actorId, alphaApproverIdentity.actorId);
    assert.notEqual(alphaVerifierIdentity.actorId, alphaOrganization.data.created_by_actor_id);

    const newCustomerResponse = await request(alpha, '/api/resources/customers', 'POST', { name: 'CI Later Handoff Customer' });
    const newCustomerBody = await newCustomerResponse.json();
    assert.equal(newCustomerResponse.status, 201, JSON.stringify(newCustomerBody));
    const laterCaseResponse = await request(alpha, '/api/capability-operations/CUSTOMER_SUPPORT/records', 'POST', {
      title: recallTitle, customerId: newCustomerBody.customer.id, category: 'TECHNICAL',
    });
    const laterCaseBody = await laterCaseResponse.json();
    assert.equal(laterCaseResponse.status, 201, JSON.stringify(laterCaseBody));
    assert.notEqual(laterCaseBody.record.id, scenarioSituation.data.id);
    assert.equal(laterCaseBody.record.title, recallTitle);

    const recalled = await recallOutcomes(alpha.organizationId, laterCaseBody.record.title);
    assert.equal(recalled.length, 1, 'a later distinct case can retrieve one verified outcome');
    assert.equal(recalled[0].scopeKey, outcomeScope);
    assert.equal(recalled[0].occurrenceCount, 1);
    assert.match(recalled[0].statement, /independent supervisor confirmed/);
    for (const id of [receipts.data[0].id, verification.data.id, observation.data.id]) {
      assert.ok(recalled[0].evidenceRefs.includes(id), 'the outcome retains independent evidence');
    }
    assert.ok(!recalled[0].evidenceRefs.includes(partial.data.id), 'partial verification cannot enter the learned outcome');
    assert.deepEqual(await recallOutcomes(beta.organizationId), [],
      'a second organisation must not recall the outcome');

    for (const [path, collection, ownId, foreignId] of [
      ['/api/agent-schedules', 'schedules', scheduleA.id, scheduleB.id],
      ['/api/agent-event-triggers', 'triggers', eventA.id, eventB.id],
    ]) {
      const own = await request(alpha, path);
      const ownBody = await own.json();
      assert.equal(own.status, 200, JSON.stringify(ownBody));
      assert.ok(ownBody[collection].some(item => item.id === ownId));
      assert.ok(!ownBody[collection].some(item => item.id === foreignId), 'foreign tenant row must not be listed');
      assert.equal(ownBody.organizationId, alpha.organizationId);
    }

    const foreignScheduleMutation = await request(alpha, '/api/agent-schedules/' + scheduleB.id + '/enabled', 'PATCH', { enabled: false });
    assert.equal(foreignScheduleMutation.status, 404, await foreignScheduleMutation.text());
    const foreignEventMutation = await request(alpha, '/api/agent-event-triggers/' + eventB.id + '/enabled', 'PATCH', { enabled: false });
    assert.equal(foreignEventMutation.status, 404, await foreignEventMutation.text());

    const betaScheduleCheck = await request(beta, '/api/agent-schedules');
    const betaScheduleBody = await betaScheduleCheck.json();
    assert.equal(betaScheduleBody.schedules.find(item => item.id === scheduleB.id)?.enabled, true);
    const betaEventCheck = await request(beta, '/api/agent-event-triggers');
    const betaEventBody = await betaEventCheck.json();
    assert.equal(betaEventBody.triggers.find(item => item.id === eventB.id)?.enabled, true);

    const ownHistory = await request(alpha, '/api/agent-runs');
    const ownHistoryBody = await ownHistory.json();
    assert.equal(ownHistory.status, 200, JSON.stringify(ownHistoryBody));
    assert.ok((ownHistoryBody.runs || []).every(run => run.organization_id === alpha.organizationId));
    const betaHistory = await request(beta, '/api/agent-runs');
    const betaHistoryBody = await betaHistory.json();
    assert.equal(betaHistory.status, 200, JSON.stringify(betaHistoryBody));
    assert.ok((betaHistoryBody.runs || []).every(run => run.organization_id === beta.organizationId));

    // Native event-to-Home acceptance. Refuse any target other than Peekaboo.
    // This fixture makes no payment, sends no message and never opens chat.
    assert.equal(new URL(supabaseUrl).hostname, 'nbtsjtemfvnrnohmbzie.supabase.co');
    assert.equal(new URL(apiUrl).hostname, '127.0.0.1');
    const homeOwner = await createWorkspace('NativeHome');
    const homePath = '/api/intelligence/ellie/home-attention';
    const sample = {
      title: 'Synthetic report: payment reported but token missing',
      summary: 'No payment, token delivery or service restoration is verified. Synthetic QA only.',
      observationValue: { reportedPayment: true, reportedTokenMissing: true, synthetic: true },
      observationType: 'CUSTOMER_OPERATIONAL_ISSUE',
      workType: 'INVESTIGATE',
      priority: 'NORMAL',
      severity: 'MEDIUM',
      idempotencyKey: crypto.randomUUID(),
    };
    const before = await request(homeOwner, homePath);
    assert.equal(before.status, 200);
    assert.deepEqual((await before.json()).items, []);
    const filed = await request(homeOwner, '/api/operational-issues', 'POST', sample);
    const filedBody = await filed.json();
    assert.equal(filed.status, 201, JSON.stringify({ status: filed.status, code: filedBody.code }));
    const { situationId, workItemId } = filedBody;
    assert.ok(situationId && workItemId);
    const beforeWorker = await request(homeOwner, homePath);
    assert.equal(beforeWorker.status, 200);
    assert.deepEqual((await beforeWorker.json()).items, [],
      'a saved report alone is not Ellie observing it');

    const history = await admin.from('work_item_history').select('id')
      .eq('organization_id', homeOwner.organizationId).eq('work_item_id', workItemId)
      .eq('event_type', 'WORK_ITEM_CREATED').single();
    assert.ifError(history.error);
    // Follow the current durable source binding, not the retired run.input.eventType
    // field. The event type is authoritative on the canonical event row.
    const nativeRuns = await admin.from('agent_runs').select('*')
      .eq('organization_id', homeOwner.organizationId)
      .contains('input', {
        source: 'native_workspace_activity',
        sourceRecordType: 'work_item_history',
        sourceRecordId: history.data.id,
        workItemId,
      }).limit(3);
    assert.ifError(nativeRuns.error);
    assert.equal(nativeRuns.data.length, 1, 'native insert must queue exactly one default awareness run');
    const nativeRun = nativeRuns.data[0];
    const nativeEvent = await admin.from('events').select('id,event_type,source_observation_id,provenance')
      .eq('organization_id', homeOwner.organizationId).eq('id', nativeRun.input.eventId).single();
    assert.ifError(nativeEvent.error);
    assert.equal(nativeEvent.data.event_type, 'WORK_ITEM_CREATED');
    assert.equal(nativeEvent.data.source_observation_id, nativeRun.input.observationId);
    assert.equal(nativeEvent.data.provenance.source_record_id, history.data.id);
    const wakeup = await admin.from('agent_wakeups').select('id')
      .eq('organization_id', homeOwner.organizationId).eq('agent_run_id', nativeRun.id)
      .eq('wakeup_type', 'RUN_READY');
    assert.ifError(wakeup.error);
    assert.equal(wakeup.data.length, 1, 'work-history trigger must persist a wakeup');

    // Claim only this fixture's run. Use the real worker; never drain another tenant's queue.
    for (const sequence of [0, 1, 2]) {
      const owned = await admin.from('agent_runs').select('*')
        .eq('organization_id', homeOwner.organizationId).eq('id', nativeRun.id).single();
      assert.ifError(owned.error);
      assert.equal(owned.data.status, 'QUEUED');
      const leased = await admin.from('agent_runs').update({
        status: 'RUNNING',
        lease_token: crypto.randomUUID(),
        lease_expires_at: new Date(Date.now() + 120_000).toISOString(),
        attempt_count: owned.data.attempt_count + 1,
        started_at: owned.data.started_at ?? new Date().toISOString(),
      }).eq('organization_id', homeOwner.organizationId).eq('id', nativeRun.id).eq('status', 'QUEUED')
        .select('*').single();
      assert.ifError(leased.error);
      const errors = [];
      await processAgentRunWithLease(admin, leased.data, liveHandlers, 90,
        error => errors.push(error instanceof Error ? error.message : String(error)));
      assert.deepEqual(errors, []);
      const step = await admin.from('agent_steps').select('status,error_code')
        .eq('organization_id', homeOwner.organizationId).eq('agent_run_id', nativeRun.id)
        .eq('sequence_number', sequence).single();
      assert.ifError(step.error);
      assert.equal(step.data.status, 'SUCCEEDED', JSON.stringify({ sequence, code: step.data.error_code }));
    }

    const visible = await request(homeOwner, homePath);
    assert.equal(visible.status, 200);
    const home = await visible.json();
    assert.equal(home.organizationId, homeOwner.organizationId);
    assert.equal(home.items.length, 1);
    assert.equal(home.items[0].title, sample.title);
    assert.equal(home.items[0].href, '/workspace/work/' + workItemId);
    assert.equal(home.items[0].reason, 'Needs an owner');
    assert.equal(home.items[0].eventId, undefined, 'never return internal event identifiers to Home');
    const record = await request(homeOwner, '/api/operations/work?recordId=' + encodeURIComponent(workItemId));
    assert.equal(record.status, 200);
    assert.equal((await record.json()).work[0].situation_id, situationId);

    const foreign = await request(beta, homePath);
    assert.equal(foreign.status, 200);
    assert.ok(!(await foreign.json()).items.some(item => item.href === home.items[0].href));
    const replayed = await request(homeOwner, '/api/operational-issues', 'POST', sample);
    assert.equal(replayed.status, 201);
    assert.equal((await replayed.json()).workItemId, workItemId);
    const afterReplay = await request(homeOwner, homePath);
    assert.equal(afterReplay.status, 200);
    assert.deepEqual((await afterReplay.json()).items.map(item => item.href), [home.items[0].href]);
    const conversations = await admin.from('ellie_conversations').select('id', { count: 'exact', head: true })
      .eq('organization_id', homeOwner.organizationId);
    assert.ifError(conversations.error);
    assert.equal(conversations.count, 0);

    // Financial settlement and the service outcome are independent facts.
    // Insert only synthetic observations in the isolated tenant. This
    // intentionally simulates provider/field evidence, never a real payment.
    const evidence = async (observationType, value) => {
      const result = await admin.from('observations').insert({
        organization_id: homeOwner.organizationId, actor_id: filedBody.actorId,
        source: 'synthetic_ci', observation_type: observationType,
        observed_at: new Date().toISOString(), value: { ...value, synthetic: true },
      }).select('id').single();
      assert.ifError(result.error);
      return result.data.id;
    };
    const receipt = await evidence('PAYMENT_CONFIRMATION', { paymentConfirmed: true });
    for (const verificationType of ['PAYMENT_CONFIRMATION', 'OPERATOR_CONFIRMATION']) {
      const rejected = await request(homeOwner, '/api/verifications', 'POST', {
        situationId, workItemId, observationId: receipt, verificationType, status: 'VERIFIED',
      });
      assert.equal(rejected.status, 422);
      assert.equal((await rejected.json()).code, 'PAYMENT_IS_NOT_CASE_OUTCOME');
    }
    const stillOpen = await admin.from('situations').select('status')
      .eq('organization_id', homeOwner.organizationId).eq('id', situationId).single();
    assert.ifError(stillOpen.error);
    assert.equal(stillOpen.data.status, 'OPEN');
    const noVerification = await admin.from('verifications').select('id', { count: 'exact', head: true })
      .eq('organization_id', homeOwner.organizationId).eq('situation_id', situationId);
    assert.ifError(noVerification.error);
    assert.equal(noVerification.count, 0, 'receipt-only closure must not write a verification');

    const restored = await evidence('OUTCOME_CONFIRMATION', { serviceRestored: true, reportedBy: 'synthetic customer simulation' });
    const resolved = await request(homeOwner, '/api/verifications', 'POST', {
      situationId, workItemId, observationId: restored, verificationType: 'CUSTOMER_CONFIRMATION', status: 'VERIFIED',
      result: { summary: 'Synthetic service-restoration evidence checked independently of the payment record.' },
    });
    const resolvedBody = await resolved.json();
    assert.equal(resolved.status, 201, JSON.stringify({ status: resolved.status, code: resolvedBody.code }));
    assert.equal(resolvedBody.verification.situation_status, 'RESOLVED');
    const closedAttention = await request(homeOwner, homePath);
    assert.equal(closedAttention.status, 200);
    assert.deepEqual((await closedAttention.json()).items, []);
  } finally {
    for (const organizationId of organizations.reverse()) {
      // Delete the disposable tenant as one aggregate. Its cascading purge is
      // the only permitted removal path for immutable execution evidence.
      // The database enforces an active OWNER on every provisioned
      // organization. Test teardown must first move the disposable fixture
      // back into the explicitly exempt onboarding state; deleting its owner
      // membership/role directly would violate that invariant.
      // The live gate can briefly lose its PostgREST connection while the
      // API process and disposable tenant are being torn down. Retry only
      // transport-level failures; database errors remain immediately fatal.
      let pendingAuthority;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        pendingAuthority = await admin.from('organizations')
          .update({ onboarding_state: 'PENDING_AUTHORITY' })
          .eq('id', organizationId)
          .select('id')
          .maybeSingle();
        if (!pendingAuthority.error) break;
        const message = String(pendingAuthority.error.message || '');
        const transportFailure = /fetch failed|network|timeout|socket/i.test(message);
        if (!transportFailure || attempt === 3) {
          throw new Error('Failed to prepare organization for test cleanup: ' + message);
        }
        await new Promise(resolve => setTimeout(resolve, attempt * 1000));
      }
      // Verified outcome notifications intentionally restrict deletion of
      // their referenced verification evidence. Remove this disposable
      // tenant's notification rows before deleting the aggregate root.
      const removedNotifications = await admin.from('ellie_notification_outbox')
        .delete().eq('organization_id', organizationId);
      if (removedNotifications.error) {
        throw new Error('Failed to clean organization notifications: ' + removedNotifications.error.message);
      }
      // Delete the test organization as the aggregate root. Do not remove
      // its membership-role rows first: the database enforces that every
      // surviving organization retains an active owner. The organization
      // deletion cascades its memberships and role assignments together.
      const removedOrganization = await admin.from('organizations').delete().eq('id', organizationId);
      if (removedOrganization.error) throw new Error('Failed to clean organization: ' + removedOrganization.error.message);
    }
    for (const userId of users) {
      const deleted = await admin.auth.admin.deleteUser(userId);
      if (deleted.error) throw new Error('Failed to clean test identity ' + userId + ': ' + deleted.error.message);
    }
    // Recover disposable Auth identities left by interrupted historical CI
    // runs. Restrict cleanup to this test's email namespace and identities
    // older than ten minutes so a recently started gate is never disturbed.
    const staleCutoff = Date.now() - 10 * 60 * 1000;
    const staleAuthUsers = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (staleAuthUsers.error) throw new Error('Failed to list stale CI identities: ' + staleAuthUsers.error.message);
    for (const staleUser of staleAuthUsers.data.users ?? []) {
      if (!staleUser.email?.startsWith('enerlectra-agent-ci-') ||
          !staleUser.created_at || new Date(staleUser.created_at).getTime() >= staleCutoff) continue;
      const deleted = await admin.auth.admin.deleteUser(staleUser.id);
      if (deleted.error) throw new Error('Failed to clean stale CI identity ' + staleUser.id + ': ' + deleted.error.message);
    }
    if (emails.length) {
      const actors = await admin.from('actors').delete().in('email', emails);
      if (actors.error) throw new Error('Failed to clean test actors: ' + actors.error.message);
    }
    for (const client of clients) await client.auth.signOut();
  }
});
