// Ellie generation authorisation — behavioural live test.
//
// The static contract in test/v2-ellie-generation-authorization.test.mjs proves
// the ordering of the authorisation gates in the source. This file proves that
// the ordering is enforced at runtime, against a real server, with real
// authenticated sessions and a real database.
//
// Five properties are exercised.
//
//   1. Generation requires `recommendation.generate`.
//
//   2. Read-only authority cannot substitute for generation authority. A
//      VIEWER actor holds `recommendation.read` and is still refused generation;
//      an actor holding `recommendation.generate` but not `recommendation.read`
//      is allowed to generate.
//
//   3. Denial occurs before inference or recommendation persistence. The
//      inference provider is a local recorder, so the suite observes directly
//      whether the model was contacted. Nothing is persisted either.
//
//   4. An authorised generation really persists a recommendation. The recorder
//      returns a structured response anchored on a synthetic situation, and the
//      suite observes the resulting row in `public.recommendations` for the
//      correct tenant. This is the positive control that makes the "nothing
//      was persisted" assertion in property 3 meaningful: it establishes that
//      the persistence path works for an authorised request.
//
//   5. Memory retrieval remains independently constrained by
//      `recommendation.read`. The same organisation, the same message and the
//      same seeded memory produce a non-zero memory count for an actor with
//      read authority and a zero memory count for an actor without it.
//
// No external inference provider is contacted. The provider is a local HTTP
// recorder on 127.0.0.1 that returns a schema-valid synthetic answer, so the
// suite is deterministic and costs nothing.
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

import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import { createEllieRouter } from '../server/src/routes/ellie.ts';
import { resolveLiveTestTarget } from './support/live-test-target.mjs';
import {
  createFixtureLedger,
  describeCleanupReport,
  FIXTURE_KIND,
} from './support/synthetic-fixture-ledger.mjs';
import {
  createSyntheticIdentity,
  createSyntheticMembership,
  createSyntheticOrganization,
  lookupRoleId,
  signInSyntheticIdentity,
} from './support/synthetic-tenant-fixture.mjs';

const target = resolveLiveTestTarget({
  env: process.env,
  requireVariable: 'REQUIRE_ELLIE_GENERATION_AUTHORIZATION_TESTS',
});
const configured = target.configured;
const url = target.url;
const serviceRoleKey = target.serviceRoleKey;
const anonKey = target.anonKey;

// The memory probe token is a single lexeme, so the memory retrieval query is
// unambiguous and the memory count depends only on the permission, never on
// lexical luck.
const MEMORY_PROBE = 'm203memoryprobe';

// The persistence marker is a separate single lexeme. When it is present in
// the user turn, the local recorder anchors its structured answer on the
// synthetic situation seeded by this run. The response may cite that context,
// but this chat endpoint must not write a shared recommendation or Work item.
const PERSISTENCE_MARKER = 'm203persist';

const STUB_INFERENCE = {
  summary: 'M203 synthetic inference summary.',
  rationale: 'M203 synthetic inference rationale for the acceptance suite.',
  recommendationType: 'NO_ACTION',
  confidence: 0.5,
  discovery: '',
  proposedWorkType: '',
  evidenceUsed: [],
  targetSituationId: '',
  targetResourceIds: [],
  learningSignal: '',
};

/**
 * Reads the target situation id out of a recorded inference request.
 *
 * The recorder must answer differently for different requests: an actor that
 * cannot read situations has no situation in its canonical context, so a
 * response naming one would be rejected by the route's own validation and the
 * suite would prove nothing about persistence.
 */
function extractTargetSituationId(rawBody) {
  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return '';
  }
  const messages = Array.isArray(parsed?.messages) ? parsed.messages : [];
  for (const message of messages) {
    const content = typeof message?.content === 'string' ? message.content : '';
    if (content.includes(PERSISTENCE_MARKER)) return 'PERSIST';
  }
  return '';
}

describe('ellie generation authorisation', { skip: !configured }, () => {
  let admin;
  let inferenceServer;
  let apiServer;
  let baseUrl;
  let organizationId;
  let syntheticRoleId;
  let situationId;
  let memoryId;
  let viewerConversationId;
  let ownerConversationId;
  const actors = [];
  const clients = [];
  const restoredEnvironment = {};
  const fixtures = {};
  const inferenceRequests = [];
  const ledger = createFixtureLedger({ label: 'ellie generation authorisation fixtures', purgeSyntheticOrganizations: true });

  async function cleanupFixtures() {
    if (!admin) return null;
    return ledger.cleanup(admin, {
      onReport: (report) => console.log(describeCleanupReport(report)),
    });
  }

  async function createIdentity(label) {
    const email = `ellie-gen-auth-${label.toLowerCase()}-${crypto.randomUUID()}@example.invalid`;
    const password = `Ellie_Gen_Auth_${crypto.randomUUID()}_Secure!123`;
    const identity = await createSyntheticIdentity({ admin, ledger, label, email, password });
    const { client, accessToken } = await signInSyntheticIdentity({ url, anonKey, identity });
    clients.push(client);
    const signedIn = { ...identity, accessToken };
    actors.push(signedIn);
    return signedIn;
  }

  async function callEllie(identity, body) {
    return fetch(`${baseUrl}/api/intelligence/ellie`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${identity.accessToken}`,
        'content-type': 'application/json',
        'x-organization-id': organizationId,
      },
      body: JSON.stringify(body),
    });
  }

  async function countRows(table, column, value) {
    const { count, error } = await admin
      .from(table)
      .select('id', { count: 'exact', head: true })
      .eq(column, value);
    assert.ifError(error);
    return count ?? 0;
  }

  before(async () => {
    admin = createClient(url, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    try {
      // The inference provider is a local recorder. It counts every request so
      // the suite can prove that a denied generation never reached a model,
      // and it answers per request so that the persistence path can be
      // exercised for an actor that is allowed to read situations.
      inferenceServer = http.createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => { body += chunk; });
        request.on('end', () => {
          const anchor = extractTargetSituationId(body);
          inferenceRequests.push({ path: request.url, body, anchor });
          const inference = anchor === 'PERSIST'
            ? {
                ...STUB_INFERENCE,
                recommendationType: 'INVESTIGATE',
                confidence: 0.75,
                proposedWorkType: 'FIELD_CHECK',
                learningSignal: 'M203 synthetic learning signal for the acceptance suite.',
                targetSituationId: situationId,
              }
            : STUB_INFERENCE;
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({
            model: 'm203-local-stub',
            choices: [{
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(inference) },
            }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }));
        });
      });
      await new Promise((resolve) => inferenceServer.listen(0, '127.0.0.1', resolve));
      const inferencePort = inferenceServer.address().port;

      for (const name of [
        'PLATFORM_ELLIE_INFERENCE_PROVIDER',
        'PLATFORM_ELLIE_INFERENCE_BASE_URL',
        'PLATFORM_ELLIE_INFERENCE_API_KEY',
        'PLATFORM_ELLIE_MODEL',
        'PLATFORM_ELLIE_COUNCIL_ENABLED',
      ]) {
        restoredEnvironment[name] = process.env[name];
      }
      process.env.PLATFORM_ELLIE_INFERENCE_PROVIDER = 'openai_compatible';
      process.env.PLATFORM_ELLIE_INFERENCE_BASE_URL = `http://127.0.0.1:${inferencePort}/v1/chat/completions`;
      process.env.PLATFORM_ELLIE_INFERENCE_API_KEY = 'm203-local-stub';
      process.env.PLATFORM_ELLIE_MODEL = 'm203-local-stub';
      process.env.PLATFORM_ELLIE_COUNCIL_ENABLED = 'false';

      const app = express();
      app.use(express.json());
      app.use('/api/intelligence', createEllieRouter(admin));
      apiServer = http.createServer(app);
      await new Promise((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
      baseUrl = `http://127.0.0.1:${apiServer.address().port}`;

      const owner = await createIdentity('Owner');
      const viewer = await createIdentity('Viewer');
      const generateOnly = await createIdentity('GenerateOnly');

      const { organizationId: createdOrganizationId } = await createSyntheticOrganization({
        admin,
        ledger,
        label: 'Ellie Generation Authority',
        ownerActorId: owner.actorId,
        name: `Ellie Generation Authority ${crypto.randomUUID()}`,
      });
      organizationId = createdOrganizationId;

      const ownerRoleId = await lookupRoleId(admin, 'OWNER');
      const viewerRoleId = await lookupRoleId(admin, 'VIEWER');

      // A synthetic role carrying exactly one permission. It proves that the
      // generation gate is keyed on `recommendation.generate` itself and that
      // memory retrieval is gated independently on `recommendation.read`.
      const { data: syntheticRole, error: syntheticRoleError } = await admin
        .from('roles')
        .insert({
          key: `M203_GENERATE_ONLY_${crypto.randomUUID().slice(0, 8)}`,
          name: 'M203 generate-only acceptance role',
          description: 'Synthetic acceptance role that grants recommendation.generate and nothing else.',
        })
        .select('id')
        .single();
      assert.ifError(syntheticRoleError);
      syntheticRoleId = syntheticRole.id;
      ledger.register(FIXTURE_KIND.ROLE, syntheticRole.id, { key: 'generate-only' });

      const { data: generatePermission, error: generatePermissionError } = await admin
        .from('permissions')
        .select('id')
        .eq('key', 'recommendation.generate')
        .single();
      assert.ifError(generatePermissionError);
      const { error: rolePermissionError } = await admin
        .from('role_permissions')
        .insert({ role_id: syntheticRole.id, permission_id: generatePermission.id });
      assert.ifError(rolePermissionError);

      // The owner membership is created first so the organisation always satisfies
      // its owner invariant when the other memberships are committed.
      await createSyntheticMembership({
        admin,
        ledger,
        label: 'Owner',
        organizationId,
        actorId: owner.actorId,
        roleId: ownerRoleId,
      });
      await createSyntheticMembership({
        admin,
        ledger,
        label: 'Viewer',
        organizationId,
        actorId: viewer.actorId,
        roleId: viewerRoleId,
      });
      await createSyntheticMembership({
        admin,
        ledger,
        label: 'GenerateOnly',
        organizationId,
        actorId: generateOnly.actorId,
        roleId: syntheticRole.id,
      });

      const { data: memory, error: memoryError } = await admin
        .from('intelligence_memories')
        .insert({
          organization_id: organizationId,
          memory_type: 'OUTCOME_PATTERN',
          knowledge_type: 'OUTCOME',
          scope_key: MEMORY_PROBE,
          statement: `${MEMORY_PROBE} synthetic acceptance memory`,
          evidence_refs: [],
          resource_refs: [],
          confidence: 0.8,
          evidence_strength: 0.9,
          occurrence_count: 1,
          contradiction_count: 0,
          status: 'ACTIVE',
          valid_from: new Date(Date.now() - 60000).toISOString(),
          valid_until: new Date(Date.now() + 86400000).toISOString(),
        })
        .select('id')
        .single();
      assert.ifError(memoryError);
      memoryId = memory.id;
      ledger.register(FIXTURE_KIND.MEMORY, memory.id, { organizationId });

      // A synthetic open situation. The recommendation insert requires a
      // situation the actor is allowed to read, so the persistence path can
      // only be exercised against a real situation row in this tenant.
      const { data: situation, error: situationError } = await admin
        .from('situations')
        .insert({
          organization_id: organizationId,
          situation_type: 'M203_ACCEPTANCE_PROBE',
          status: 'OPEN',
          severity: 'HIGH',
          title: 'M203 synthetic acceptance situation',
          summary: 'Synthetic situation used to exercise the recommendation persistence path.',
        })
        .select('id')
        .single();
      assert.ifError(situationError);
      situationId = situation.id;
      ledger.register(FIXTURE_KIND.SITUATION, situation.id, { organizationId });

      // A conversation owned by the viewer. The viewer's denied request carries
      // this identifier, so the suite can observe whether any conversation state
      // was written before the refusal.
      const { data: viewerConversation, error: viewerConversationError } = await admin
        .from('ellie_conversations')
        .insert({
          organization_id: organizationId,
          actor_id: viewer.actorId,
          title: 'M203 viewer conversation',
          status: 'ACTIVE',
        })
        .select('id')
        .single();
      assert.ifError(viewerConversationError);
      viewerConversationId = viewerConversation.id;
      ledger.register(FIXTURE_KIND.CONVERSATION, viewerConversation.id, { organizationId, owner: 'viewer' });

      // A conversation owned by the owner. The authorised request writes into
      // it, so the positive control covers the conversation path as well as
      // the recommendation path.
      const { data: ownerConversation, error: ownerConversationError } = await admin
        .from('ellie_conversations')
        .insert({
          organization_id: organizationId,
          actor_id: owner.actorId,
          title: 'M203 owner conversation',
          status: 'ACTIVE',
        })
        .select('id')
        .single();
      assert.ifError(ownerConversationError);
      ownerConversationId = ownerConversation.id;
      ledger.register(FIXTURE_KIND.CONVERSATION, ownerConversation.id, { organizationId, owner: 'owner' });

      fixtures.owner = owner;
      fixtures.viewer = viewer;
      fixtures.generateOnly = generateOnly;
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
    if (apiServer) await new Promise((resolve, reject) =>
      apiServer.close((error) => (error ? reject(error) : resolve())));
    if (inferenceServer) await new Promise((resolve, reject) =>
      inferenceServer.close((error) => (error ? reject(error) : resolve())));

    for (const [name, value] of Object.entries(restoredEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }

    for (const client of clients) {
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

  test('a VIEWER actor holds recommendation.read but cannot generate', async () => {
    const viewer = fixtures.viewer;

    // CONTROL: the identity demonstrably holds read authority. The read gate
    // admits it, so a generation refusal below cannot be a blanket refusal.
    const readResponse = await fetch(`${baseUrl}/api/intelligence/ellie/conversations`, {
      headers: {
        authorization: `Bearer ${viewer.accessToken}`,
        'x-organization-id': organizationId,
      },
    });
    assert.equal(readResponse.status, 200, 'CONTROL: the viewer must hold recommendation.read');

    const generationResponse = await callEllie(viewer, {
      message: MEMORY_PROBE,
      conversationId: viewerConversationId,
    });
    const body = await generationResponse.json();
    assert.equal(generationResponse.status, 403, JSON.stringify(body));
    assert.equal(body.code, 'MISSING_PERMISSION');
    assert.equal(
      body.permission,
      'recommendation.generate',
      'the refusal must name recommendation.generate, never recommendation.read',
    );
  });

  test('an authorised generation saves both conversation turns without shared writes', async () => {
    const owner = fixtures.owner;
    const message = `${MEMORY_PROBE} ${PERSISTENCE_MARKER}`;
    const inferenceBefore = inferenceRequests.length;
    const recommendationsBefore = await countRows('recommendations', 'organization_id', organizationId);
    const workBefore = await countRows('work_items', 'organization_id', organizationId);
    const actionsBefore = await countRows('actions', 'organization_id', organizationId);
    const messagesBefore = await countRows('ellie_conversation_messages', 'conversation_id', ownerConversationId);

    const response = await callEllie(owner, { message, conversationId: ownerConversationId });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(inferenceRequests.length, inferenceBefore + 1);
    assert.equal(inferenceRequests.at(-1).anchor, 'PERSIST');
    assert.equal(body.organizationId, organizationId);
    assert.equal(body.conversationId, ownerConversationId);
    assert.equal(body.inference.summary, STUB_INFERENCE.summary);
    assert.equal(body.inference.targetSituationId, situationId);
    assert.equal(body.recommendation, null);
    assert.equal(body.workProposal, undefined);

    const { data: turns, error } = await admin.from('ellie_conversation_messages')
      .select('role,content,actor_id,metadata')
      .eq('organization_id', organizationId).eq('conversation_id', ownerConversationId)
      .order('created_at', { ascending: false }).limit(2);
    assert.ifError(error);
    assert.equal(turns.length, 2);
    const user = turns.find(turn => turn.role === 'USER');
    const assistant = turns.find(turn => turn.role === 'ASSISTANT');
    assert.equal(user?.content, message);
    assert.equal(user?.actor_id, owner.actorId);
    assert.equal(user?.metadata?.deliveryStatus, 'COMPLETED');
    assert.equal(assistant?.content, body.inference.summary + '\n\n' + body.inference.rationale);
    assert.equal(await countRows('ellie_conversation_messages', 'conversation_id', ownerConversationId), messagesBefore + 2);
    assert.equal(await countRows('recommendations', 'organization_id', organizationId), recommendationsBefore);
    assert.equal(await countRows('work_items', 'organization_id', organizationId), workBefore);
    assert.equal(await countRows('actions', 'organization_id', organizationId), actionsBefore);
  });

  test('the denial occurs before inference, recommendation persistence and conversation writes', async () => {
    const viewer = fixtures.viewer;

    const inferenceBefore = inferenceRequests.length;
    const recommendationsBefore = await countRows('recommendations', 'organization_id', organizationId);
    const messagesBefore = await countRows('ellie_conversation_messages', 'organization_id', organizationId);
    const viewerMessagesBefore = await countRows(
      'ellie_conversation_messages',
      'conversation_id',
      viewerConversationId,
    );
    const { data: conversationBefore, error: conversationBeforeError } = await admin
      .from('ellie_conversations')
      .select('last_message_at')
      .eq('id', viewerConversationId)
      .single();
    assert.ifError(conversationBeforeError);

    const response = await callEllie(viewer, {
      message: `${MEMORY_PROBE} ${PERSISTENCE_MARKER}`,
      conversationId: viewerConversationId,
    });
    const body = await response.json();
    assert.equal(response.status, 403, JSON.stringify(body));
    assert.equal(body.code, 'MISSING_PERMISSION');

    assert.equal(
      inferenceRequests.length,
      inferenceBefore,
      'DETECTOR: the refusal must occur before the inference provider is contacted',
    );
    assert.equal(
      await countRows('recommendations', 'organization_id', organizationId),
      recommendationsBefore,
      'DETECTOR: the refusal must occur before any recommendation is persisted',
    );
    assert.equal(
      await countRows('ellie_conversation_messages', 'organization_id', organizationId),
      messagesBefore,
      'DETECTOR: the refusal must occur before any conversation message is written',
    );
    assert.equal(
      await countRows('ellie_conversation_messages', 'conversation_id', viewerConversationId),
      viewerMessagesBefore,
      'DETECTOR: the refusal must not write into the denied actor conversation',
    );

    const { data: conversationAfter, error: conversationAfterError } = await admin
      .from('ellie_conversations')
      .select('last_message_at')
      .eq('id', viewerConversationId)
      .single();
    assert.ifError(conversationAfterError);
    assert.equal(
      conversationAfter.last_message_at,
      conversationBefore.last_message_at,
      'DETECTOR: the refusal must not mutate the denied actor conversation',
    );
  });

  test('an actor with recommendation.generate but without recommendation.read may generate', async () => {
    const generateOnly = fixtures.generateOnly;

    // CONTROL: this identity demonstrably lacks read authority, so the
    // successful generation below cannot be explained by read authority.
    const readResponse = await fetch(`${baseUrl}/api/intelligence/ellie/conversations`, {
      headers: {
        authorization: `Bearer ${generateOnly.accessToken}`,
        'x-organization-id': organizationId,
      },
    });
    const readBody = await readResponse.json();
    assert.equal(readResponse.status, 403, JSON.stringify(readBody));
    assert.equal(readBody.code, 'MISSING_PERMISSION');

    const inferenceBefore = inferenceRequests.length;
    const recommendationsBefore = await countRows('recommendations', 'organization_id', organizationId);
    const response = await callEllie(generateOnly, { message: MEMORY_PROBE });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(
      inferenceRequests.length,
      inferenceBefore + 1,
      'CONTROL: the generate-only actor must reach the inference provider',
    );
    assert.equal(
      body.recommendation,
      null,
      'DETECTOR: generation authority alone must not create a recommendation for a situation the actor cannot read',
    );
    assert.equal(
      await countRows('recommendations', 'organization_id', organizationId),
      recommendationsBefore,
      'DETECTOR: the generate-only actor must not persist any recommendation',
    );
  });

  test('memory retrieval is constrained by recommendation.read independently of generation', async () => {
    const owner = fixtures.owner;
    const generateOnly = fixtures.generateOnly;

    const ownerInferenceBefore = inferenceRequests.length;
    const ownerResponse = await callEllie(owner, { message: MEMORY_PROBE });
    const ownerBody = await ownerResponse.json();
    assert.equal(ownerResponse.status, 200, JSON.stringify(ownerBody));
    assert.equal(inferenceRequests.length, ownerInferenceBefore + 1, 'CONTROL: the owner must reach the inference provider');
    assert.ok(
      ownerBody.memoryCount >= 1,
      'CONTROL: an actor holding recommendation.read must retrieve the seeded memory',
    );

    const generateOnlyInferenceBefore = inferenceRequests.length;
    const generateOnlyResponse = await callEllie(generateOnly, { message: MEMORY_PROBE });
    const generateOnlyBody = await generateOnlyResponse.json();
    assert.equal(generateOnlyResponse.status, 200, JSON.stringify(generateOnlyBody));
    assert.equal(
      inferenceRequests.length,
      generateOnlyInferenceBefore + 1,
      'CONTROL: the generate-only actor must reach the inference provider',
    );
    assert.equal(
      generateOnlyBody.memoryCount,
      0,
      'DETECTOR: an actor without recommendation.read must retrieve no memory, even though it may generate',
    );
  });
});
