import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const route = read('../server/src/routes/ellie.ts');
const learning = read('../server/src/platform/intelligence/ellie-learning.ts');
const migration = read('../supabase/v2/migrations/056_require_verified_outcome_evidence.sql');
const intelligence = read('../server/src/platform/intelligence/organizational-intelligence.ts');
import { buildOrganizationalIntelligence } from '../server/src/platform/intelligence/organizational-intelligence.ts';

test('Ellie conversation is conditioned on tenant-scoped organisational memory', () => {
  assert.match(route, /loadTenantEllieMemories\(db, tenant\.organizationId, message/);
  assert.match(route, /resourceIds: \[\.\.\.new Set\(resourceIds\)\]/);
  assert.match(route, /buildCanonicalEllieContext\(\s*tenant,\s*queue,\s*memories/);
  // Ordinary conversation stays on the injectable, tool-free inference call.
  assert.match(route, /infer\(promptWithHistory,\s*JSON\.stringify\(\{\s*\.\.\.context,\s*wholeBusiness,\s*workspaceTools: tools\.workspaceTools,\s*connectedToolGuidance,\s*businessPulse,\s*ellieProposals,?\s*\}\),\s*undefined,\s*await ellieInferenceOptions\(db,\s*tenant\.organizationId\)\)/);
  // The explicit action flow is the only route that may expose a model-facing operation.
  assert.match(route, /askEllieStructured\(promptWithHistory, JSON\.stringify\(context\),/);
  assert.match(route, /Previous messages in this same conversation/);
  assert.match(route, /Current user message/);
  assert.match(route, /memoryCount: memories\.length/);
});

test('learning retrieval enforces tenant, lifecycle, temporal and resource boundaries', () => {
  assert.match(learning, /\.eq\('organization_id', organizationId\)/);
  assert.match(learning, /\.eq\('status', 'ACTIVE'\)/);
  assert.match(learning, /validFrom > now \|\| validUntil < now/);
  assert.match(learning, /resourceRefs\.every\(\(id\) => resourceIds\.includes\(id\)\)/);
  assert.match(learning, /contradictionPenalty/);
});

test('verified learning requires independently linked outcome evidence', () => {
  assert.match(route, /db\.rpc\('record_ellie_feedback'/);
  assert.match(route, /db\.rpc\('promote_ellie_memory_to_pattern'/);
  assert.match(route, /knowledge\.manage/);
  assert.match(route, /verificationId/);
  assert.match(migration, /VERIFICATION_OUTCOME_EVIDENCE_REQUIRED/);
  assert.match(migration, /p_observation_id/);
  assert.match(migration, /p_event_id/);
});

test('conversation retains evidence references and governed feedback retains correlation', () => {
  assert.match(route, /evidenceUsed: inference\.evidenceUsed/);
  assert.match(route, /memoryCount: memories\.length/);
  assert.match(route, /p_correlation_id: tenant\.correlationId/);
});


test('organizational intelligence compiles canonical context and explicit epistemic classes', () => {
  const now = new Date('2026-11-12T06:00:00.000Z');
  const result = buildOrganizationalIntelligence({
    now,
    tenant: {
      actorId: 'actor-a', organizationId: 'org-a', membershipId: 'membership-a',
      roles: ['OWNER'],
      permissions: ['recommendation.read', 'customer.read', 'site.read', 'asset.read', 'observation.read', 'event.read', 'work.read'],
      operatingContext: {
        profileId: 'profile-a', profileName: 'Solar EPC',
        profileConfiguration: { businessModels: ['EPC'] },
        capabilities: ['CUSTOMER_OPERATIONS', 'FIELD_OPERATIONS'],
        capabilityConfiguration: { FIELD_OPERATIONS: { enabled: true } },
        policies: { approvalRequired: true },
      },
      correlationId: 'corr-a', requestId: 'req-a', source: 'api',
    },
    organizationSnapshot: {
      customerCount: 12, siteCount: 8, assetCount: 21,
      openSituationCount: 3, openWorkItemCount: 5, activeActionCount: 2,
    },
    operationalDigest: {
      recentEvidence: [
        { id: 'observation-a', type: 'OBSERVATION:FIELD_REPORT' },
        { id: 'event-a', type: 'EVENT:INSTALLATION_COMPLETED' },
        { id: 'attempt-a', type: 'ACTION_ATTEMPT_RESULT' },
      ],
      availableResourceTypes: ['CUSTOMER', 'SITE', 'ASSET', 'OBSERVATION', 'EVENT'],
    },
    memories: [
      {
        id: 'pattern-a', memoryType: 'OPERATIONAL_PATTERN', knowledgeType: 'PATTERN',
        scopeKey: 'installation', statement: 'Commissioning checks prevent repeat callbacks.',
        evidenceRefs: ['verification-a', 'verification-b', 'verification-c'], resourceRefs: [],
        confidence: 0.94, evidenceStrength: 0.91, occurrenceCount: 3, contradictionCount: 0,
        lastConfirmedAt: now.toISOString(),
      },
      {
        id: 'outcome-a', memoryType: 'OUTCOME_PATTERN', knowledgeType: 'OUTCOME',
        scopeKey: 'case-1', statement: 'A site inspection resolved this case.',
        evidenceRefs: ['verification-d'], resourceRefs: ['asset-a'],
        confidence: 0.8, evidenceStrength: 0.9, occurrenceCount: 1, contradictionCount: 1,
        lastConfirmedAt: now.toISOString(),
      },
    ],
  });
  assert.equal(result.organizationId, 'org-a');
  assert.equal(result.organizationProfile.name, 'Solar EPC');
  assert.deepEqual(result.organizationProfile.enabledCapabilities, ['CUSTOMER_OPERATIONS', 'FIELD_OPERATIONS']);
  assert.equal(result.operationalPosture.customerCount, 12);
  assert.equal(result.evidenceCoverage.observationCount, 1);
  assert.equal(result.evidenceCoverage.eventCount, 1);
  assert.equal(result.evidenceCoverage.actionResultCount, 1);
  assert.equal(result.learningSummary.repeatedPatterns, 1);
  assert.equal(result.learningSummary.outcomeRecords, 0);
  assert.equal(result.learningSummary.contestedClaims, 1);
  assert.equal(result.contestedClaims[0].epistemicState, 'CONTESTED');
  assert.ok(result.knownUnknowns.some((item) => item.includes('counter-evidence')));
});

test('organizational intelligence does not convert an omitted evidence digest into zero evidence', () => {
  const result = buildOrganizationalIntelligence({
    tenant: {
      actorId: 'actor-a', organizationId: 'org-a', membershipId: 'membership-a',
      roles: ['OWNER'], permissions: ['observation.read', 'event.read', 'recommendation.read'],
      operatingContext: {
        profileId: 'profile-a', profileName: 'Operating profile', profileConfiguration: {},
        capabilities: [], capabilityConfiguration: {}, policies: {},
      },
      correlationId: 'corr-a', requestId: 'req-a', source: 'api',
    },
    memories: [],
  });
  assert.equal(result.evidenceCoverage.observationCount, null);
  assert.equal(result.evidenceCoverage.eventCount, null);
  assert.ok(result.knownUnknowns.some((item) => item.includes('observation volume is unknown')));
  assert.ok(result.knownUnknowns.some((item) => item.includes('event volume is unknown')));
});

test('organizational intelligence reports permission blind spots instead of false zeroes', () => {
  const result = buildOrganizationalIntelligence({
    tenant: {
      actorId: 'actor-a', organizationId: 'org-a', membershipId: 'membership-a',
      roles: ['VIEWER'], permissions: ['recommendation.read'],
      operatingContext: {
        profileId: null, profileName: null, profileConfiguration: {},
        capabilities: [], capabilityConfiguration: {}, policies: {},
      },
      correlationId: 'corr-a', requestId: 'req-a', source: 'api',
    },
    memories: [],
    operationalDigest: { recentEvidence: [], availableResourceTypes: [] },
  });
  assert.equal(result.evidenceCoverage.observationAccess, false);
  assert.equal(result.evidenceCoverage.eventAccess, false);
  assert.equal(result.evidenceCoverage.knowledgeAccess, true);
  assert.equal(result.evidenceCoverage.observationCount, null);
  assert.equal(result.evidenceCoverage.eventCount, null);
  assert.equal(result.evidenceCoverage.activeSituationCount, null);
  assert.equal(result.evidenceCoverage.activeWorkCount, null);
  assert.ok(result.knownUnknowns.some((item) => item.includes('observation')));
  assert.ok(result.knownUnknowns.some((item) => item.includes('count is unknown, not zero')));
  assert.ok(result.knownUnknowns.some((item) => item.includes('No active organisational knowledge claims')));
});

test('Ellie route exposes permission-gated observation and event intelligence', () => {
  assert.match(intelligence, /missing access is a blind spot, never zero/);
  assert.match(route, /router\.get\('\/ellie\/organization'/);
  assert.match(route, /can\('observation\.read'\)/);
  assert.match(route, /can\('event\.read'\)/);
  assert.match(route, /OBSERVATION:/);
  assert.match(route, /EVENT:/);
});


test('persistent Ellie conversations are tenant- and actor-scoped on every endpoint', () => {
  assert.match(route, /router\.get\('\/ellie\/conversations'/);
  assert.match(route, /router\.post\('\/ellie\/conversations'/);
  assert.match(route, /router\.get\('\/ellie\/conversations\/:conversationId\/messages'/);
  assert.match(route, /\.eq\('organization_id', tenant\.organizationId\)/);
  assert.match(route, /\.eq\('actor_id', tenant\.actorId\)/);
  assert.match(route, /ELLIE_CONVERSATION_NOT_FOUND/);
  assert.match(route, /recommendation\.read/);
  assert.match(route, /recommendation\.generate/);
});

test('Ellie persists user and assistant turns and reuses bounded conversation context', () => {
  assert.match(route, /role: 'USER', content: message/);
  assert.match(route, /retryMessageId/);
  assert.match(route, /ELLIE_MESSAGE_NOT_RETRYABLE/);
  assert.match(route, /pendingUserMessageId = retryMessageId/);
  assert.match(route, /role: 'ASSISTANT', content: assistantText/);
  assert.match(route, /\.order\('created_at', \{ ascending: false \}\)\.limit\(40\)/);
  assert.match(route, /remainingHistoryCharacters = 24000/);
  assert.match(route, /boundedHistory\.reverse\(\)/);
  assert.match(route, /Previous messages in this same conversation/);
  assert.match(route, /Current user message/);
  assert.match(route, /infer\(promptWithHistory,\s*JSON\.stringify\(\{\s*\.\.\.context,\s*wholeBusiness,\s*workspaceTools: tools\.workspaceTools,\s*connectedToolGuidance,\s*businessPulse,\s*ellieProposals,?\s*\}\),\s*undefined,\s*await ellieInferenceOptions\(db,\s*tenant\.organizationId\)\)/);
});

test('Ellie workspace can switch saved conversations without racing initial restore', () => {
  const workspace = read('../client/src/components/EllieConversationPage.tsx');
  assert.match(workspace, /restoreStarted\.current = true/);
  assert.match(workspace, /activeConversationRef/);
  assert.match(workspace, /loadConversation/);
  assert.match(workspace, /Choose a saved Ellie conversation/);
  assert.match(workspace, /New chat/);
  assert.match(workspace, /deliveryStatus === 'FAILED'/);
  assert.match(workspace, /> Retry</);
  assert.match(workspace, /apiPostAudio<\{ transcript: string \}>\('\/intelligence\/ellie\/transcribe', audio\)/);
  assert.match(workspace, /setMessage\(result\.transcript \|\| ''\)/);
  assert.match(workspace, /recorder\.onstop = async \(\) =>/);
  assert.match(workspace, /setError\('No clear speech was detected/);
  assert.match(workspace, /const displayText = ellieMessageDisplayText\(item\.content, item\.role\)/);
  assert.match(workspace, /<p>\{displayText\}<\/p>/);
  assert.match(workspace, /speakText\(displayText\)/);
  assert.doesNotMatch(workspace, /speakText\(item\.content\)/);
  assert.match(workspace, /sendToEllie\(item\.content, item\.id\)/);
  assert.match(workspace, /restoreEpoch\.current !== restoreToken/);
  assert.doesNotMatch(workspace, /setEllieOpen|aria-modal/);
  assert.doesNotMatch(workspace, /DELETE.*ellie\/conversations/i);
});

test('Ellie conversation migration enforces tenant linkage and private database access', () => {
  const schema = read('../supabase/migrations/20261115171302_ellie_persistent_conversations.sql');
  assert.match(schema, /foreign key \(conversation_id, organization_id\)/i);
  assert.match(schema, /references public\.ellie_conversations\(id, organization_id\)/i);
  assert.match(schema, /enable row level security/i);
  assert.match(schema, /revoke all on public\.ellie_conversations from anon, authenticated/i);
  assert.match(schema, /grant all on public\.ellie_conversations to service_role/i);
  const indexes = read('../supabase/migrations/20261115171415_ellie_conversation_foreign_key_indexes.sql');
  assert.match(indexes, /ellie_conversations_actor_id_idx/);
  assert.match(indexes, /ellie_conversation_messages_actor_id_idx/);
  assert.match(indexes, /ellie_conversation_messages_conversation_tenant_fk_idx/);
});
