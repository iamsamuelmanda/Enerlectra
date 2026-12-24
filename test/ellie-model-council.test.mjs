import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEllieCouncilModels,
  runEllieModelCouncil,
} from '../enerlectra-core/src/ai/ellie-model-council.ts';

const configuredEnv = {
  PLATFORM_ELLIE_COUNCIL_NVIDIA_API_KEY: 'test-secret',
  PLATFORM_ELLIE_COUNCIL_KIMI_MODEL: 'moonshotai/kimi-k3.1-pro',
  PLATFORM_ELLIE_COUNCIL_MISTRAL_MODEL: 'mistralai/mistral-large-4',
  PLATFORM_ELLIE_COUNCIL_DEEPSEEK_MODEL: 'deepseek-ai/deepseek-v4.1-flash',
};

test('council config creates three distinct NVIDIA Build adapters without tenant credentials', () => {
  const models = createEllieCouncilModels(configuredEnv);
  assert.deepEqual(models.map((item) => item.id), ['kimi', 'mistral', 'deepseek']);
  assert.equal(new Set(models.map((item) => item.model)).size, 3);
  assert.ok(models.every((item) => item.adapter.provider === 'nvidia_build'));
});

test('council configuration fails closed when credentials or model IDs are missing', () => {
  assert.throws(() => createEllieCouncilModels({}), /ELLIE_COUNCIL_NVIDIA_API_KEY_REQUIRED/);
  assert.throws(() => createEllieCouncilModels({
    PLATFORM_ELLIE_COUNCIL_NVIDIA_API_KEY: 'secret',
  }), /ELLIE_COUNCIL_MODEL_CONFIGURATION_REQUIRED/);
});

test('council rejects unsafe or non-NVIDIA endpoints', () => {
  assert.throws(() => createEllieCouncilModels({
    ...configuredEnv,
    PLATFORM_ELLIE_COUNCIL_BASE_URL: 'http://integrate.api.nvidia.com/v1/chat/completions',
  }), /ELLIE_COUNCIL_NVIDIA_ENDPOINT_INVALID/);
  assert.throws(() => createEllieCouncilModels({
    ...configuredEnv,
    PLATFORM_ELLIE_COUNCIL_BASE_URL: 'https://example.com/v1/chat/completions',
  }), /ELLIE_COUNCIL_NVIDIA_ENDPOINT_INVALID/);
});

test('council requires exactly the three distinct configured model roles', async () => {
  const models = createEllieCouncilModels(configuredEnv);
  await assert.rejects(() => runEllieModelCouncil(models.slice(0, 2), {
    systemPrompt: 'system', userPrompt: 'request', authoritativeContext: '{}',
  }), /ELLIE_COUNCIL_REQUIRES_THREE_DISTINCT_MODELS/);
});

test('council runs independent analyses and one peer review round', async () => {
  const calls = [];
  const models = ['kimi', 'mistral', 'deepseek'].map((id) => ({
    id,
    model: id + '-test',
    adapter: {
      provider: 'mock',
      async complete(request) {
        calls.push({ id, request });
        return {
          content: request.messages.length === 2
            ? 'Initial analysis from ' + id
            : 'Peer review from ' + id,
          model: id + '-test',
          provider: 'mock',
          usage: { totalTokens: 10 },
        };
      },
    },
  }));
  const result = await runEllieModelCouncil(models, {
    systemPrompt: 'Ellie system prompt',
    userPrompt: 'Assess reported generation loss',
    authoritativeContext: JSON.stringify({ organizationId: 'org-a', evidence: ['ev-1'] }),
  });
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.completedModels, 3);
  assert.equal(result.failedModels, 0);
  assert.equal(result.reviewRounds, 1);
  assert.equal(result.findings.length, 3);
  assert.ok(result.findings.every((item) => item.initialResponse && item.reviewResponse));
  assert.equal(calls.length, 6);
  const initialCalls = calls.filter((item) => !item.request.messages[0].content.includes('You are now the critical reviewer.'));
  assert.equal(initialCalls.length, 3);
  assert.ok(initialCalls.every((item) => item.request.messages[1].content.includes('org-a')));
  assert.ok(initialCalls.every((item) => item.request.messages[1].content.includes('Assess reported generation loss')));
});

test('council degrades to partial when one provider fails and stops below quorum', async () => {
  const models = ['kimi', 'mistral', 'deepseek'].map((id) => ({
    id,
    model: id,
    adapter: {
      provider: 'mock',
      async complete(request) {
        if (id === 'deepseek') throw new Error('provider unavailable');
        return { content: 'analysis ' + id, model: id, provider: 'mock' };
      },
    },
  }));
  const partial = await runEllieModelCouncil(models, {
    systemPrompt: 'system', userPrompt: 'request', authoritativeContext: '{}',
  });
  assert.equal(partial.status, 'PARTIAL');
  assert.equal(partial.completedModels, 2);
  assert.equal(partial.failedModels, 1);

  const unavailable = await runEllieModelCouncil(models, {
    systemPrompt: 'system', userPrompt: 'request', authoritativeContext: '{}',
    minimumResponses: 3,
  });
  assert.equal(unavailable.status, 'UNAVAILABLE');
  assert.equal(unavailable.reviewRounds, 0);
});

test('council can disable peer review to bound latency and usage', async () => {
  let calls = 0;
  const models = ['kimi', 'mistral', 'deepseek'].map((id) => ({
    id,
    model: id,
    adapter: {
      provider: 'mock',
      async complete() {
        calls += 1;
        return { content: 'analysis', model: id, provider: 'mock' };
      },
    },
  }));
  const result = await runEllieModelCouncil(models, {
    systemPrompt: 'system', userPrompt: 'request', authoritativeContext: '{}',
    enablePeerReview: false,
  });
  assert.equal(result.reviewRounds, 0);
  assert.equal(calls, 3);
});
