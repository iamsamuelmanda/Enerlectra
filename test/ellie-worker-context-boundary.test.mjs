import test from 'node:test';
import assert from 'node:assert/strict';
import { EllieWorker } from '../enerlectra-core/src/domain/intelligence/workers/ellie-worker.ts';

function executionContext(overrides = {}) {
  const logs = [];
  const logger = {
    error: (...args) => logs.push(['error', ...args]),
    info: (...args) => logs.push(['info', ...args]),
  };
  return {
    actorId: 'actor-a',
    organizationId: 'org-a',
    correlationId: 'correlation-a',
    supabase: {},
    logger,
    posthog: {},
    ellieContext: {
      actorId: 'actor-a',
      organizationId: 'org-a',
      permissions: ['recommendation.read'],
      operatingContext: {},
      capabilities: {},
      policies: {},
      evidence: [],
      situations: [],
      recommendations: [],
      work: [],
      memories: [],
      source: 'canonical',
    },
    ...overrides,
    logger,
  };
}

test('Ellie refuses inference when canonical context is missing', async () => {
  const context = executionContext({ ellieContext: undefined });
  await assert.rejects(
    new EllieWorker().execute('Assess this situation', context),
    /CANONICAL_ELLIE_CONTEXT_REQUIRED/,
  );
});

test('Ellie refuses an otherwise valid context belonging to another actor', async () => {
  const context = executionContext({
    ellieContext: { ...executionContext().ellieContext, actorId: 'actor-b' },
  });
  await assert.rejects(
    new EllieWorker().execute('Assess this situation', context),
    /ELLIE_TENANT_CONTEXT_MISMATCH/,
  );
});

test('Ellie refuses an otherwise valid context belonging to another organization', async () => {
  const context = executionContext({
    ellieContext: { ...executionContext().ellieContext, organizationId: 'org-b' },
  });
  await assert.rejects(
    new EllieWorker().execute('Assess this situation', context),
    /ELLIE_TENANT_CONTEXT_MISMATCH/,
  );
});

test('Ellie rejects an empty message before invoking inference', async () => {
  await assert.rejects(
    new EllieWorker().execute('   ', executionContext()),
    /ELLIE_MESSAGE_REQUIRED/,
  );
});
