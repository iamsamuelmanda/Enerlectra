import test from 'node:test';
import assert from 'node:assert/strict';
import { createInferenceAdapter, OpenAICompatibleAdapter } from '../enerlectra-core/src/ai/inference-adapter.ts';

test('Hugging Face is a selectable preset, not a hard-coded inference dependency', () => {
  const { adapter, model } = createInferenceAdapter({
    PLATFORM_ELLIE_INFERENCE_PROVIDER: 'huggingface',
    HF_TOKEN: 'test-token',
    PLATFORM_ELLIE_MODEL: 'Qwen/Qwen3-4B-Thinking-2507',
  });
  assert.equal(adapter.provider, 'huggingface');
  assert.equal(model, 'Qwen/Qwen3-4B-Thinking-2507');
});

test('provider and model can be switched without changing the adapter contract', () => {
  const { adapter, model } = createInferenceAdapter({
    PLATFORM_ELLIE_INFERENCE_PROVIDER: 'groq',
    GROQ_API_KEY: 'test-token',
    PLATFORM_ELLIE_MODEL: 'llama-3.3-70b-versatile',
  });
  assert.equal(adapter.provider, 'groq');
  assert.equal(model, 'llama-3.3-70b-versatile');
});

test('custom OpenAI-compatible endpoints can be configured independently', () => {
  const { adapter } = createInferenceAdapter({
    PLATFORM_ELLIE_INFERENCE_PROVIDER: 'openai_compatible',
    PLATFORM_ELLIE_INFERENCE_BASE_URL: 'http://localhost:11434/v1/chat/completions',
    PLATFORM_ELLIE_MODEL: 'qwen3:4b',
  });
  assert.equal(adapter.provider, 'openai_compatible');
});

test('custom non-local HTTP endpoints are rejected', () => {
  assert.throws(() => createInferenceAdapter({
    PLATFORM_ELLIE_INFERENCE_PROVIDER: 'openai_compatible',
    PLATFORM_ELLIE_INFERENCE_BASE_URL: 'http://inference.example.com/v1/chat/completions',
  }), /must use HTTPS/);
});

test('unsupported providers fail with an actionable error', () => {
  assert.throws(() => createInferenceAdapter({
    PLATFORM_ELLIE_INFERENCE_PROVIDER: 'unknown-provider',
  }), /Unsupported PLATFORM_ELLIE_INFERENCE_PROVIDER/);
});

test('OpenAI-compatible adapter normalizes content and token usage', async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, init) => {
    request = { url, init };
    return new Response(JSON.stringify({
      model: 'served-model',
      choices: [{ message: { content: '  Ellie response  ' } }],
      usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const adapter = new OpenAICompatibleAdapter({
      provider: 'test-provider',
      baseUrl: 'https://inference.example.com/v1/chat/completions',
      apiKey: 'secret',
      model: 'test-model',
      timeoutMs: 5000,
    });
    const result = await adapter.complete({
      model: 'test-model',
      maxTokens: 300,
      messages: [{ role: 'user', content: 'hello' }],
    });
    assert.equal(request.url, 'https://inference.example.com/v1/chat/completions');
    assert.equal(request.init.headers.Authorization, 'Bearer secret');
    assert.equal(JSON.parse(request.init.body).model, 'test-model');
    assert.equal(result.content, 'Ellie response');
    assert.equal(result.model, 'served-model');
    assert.deepEqual(result.usage, { promptTokens: 12, completionTokens: 8, totalTokens: 20 });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OpenAI-compatible adapter serializes and parses function tool calls', async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, init) => {
    request = { url, init };
    return new Response(JSON.stringify({
      model: 'gpt-oss-test',
      choices: [{
        message: {
          content: '',
          tool_calls: [{
            id: 'call-1',
            type: 'function',
            function: { name: 'ellie.inspect_situation', arguments: '{"situationId":"s-1"}' },
          }],
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const adapter = new OpenAICompatibleAdapter({
      provider: 'test-provider',
      baseUrl: 'https://inference.example.com/v1/chat/completions',
      apiKey: 'secret',
      model: 'gpt-oss-test',
      timeoutMs: 5000,
    });
    const result = await adapter.complete({
      model: 'gpt-oss-test',
      maxTokens: 300,
      tools: [{
        type: 'function',
        function: {
          name: 'ellie.inspect_situation',
          description: 'Inspect one permitted situation',
          parameters: { type: 'object', properties: { situationId: { type: 'string' } } },
        },
      }],
      messages: [{
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'prior-call', name: 'ellie.inspect_situation', arguments: '{"situationId":"s-0"}' }],
      }],
    });
    const body = JSON.parse(request.init.body);
    assert.equal(body.tool_choice, 'auto');
    assert.equal(body.tools[0].function.name, 'ellie.inspect_situation');
    assert.equal(body.messages[0].tool_calls[0].function.name, 'ellie.inspect_situation');
    assert.deepEqual(result.toolCalls, [{
      id: 'call-1',
      name: 'ellie.inspect_situation',
      arguments: '{"situationId":"s-1"}',
    }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Bedrock GPT-OSS can be selected through the existing OpenAI-compatible adapter', () => {
  const { adapter, model } = createInferenceAdapter({
    PLATFORM_ELLIE_INFERENCE_PROVIDER: 'openai_compatible',
    PLATFORM_ELLIE_INFERENCE_BASE_URL: 'https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1/chat/completions',
    PLATFORM_ELLIE_INFERENCE_API_KEY: 'test-bedrock-key',
    PLATFORM_ELLIE_MODEL: 'openai.gpt-oss-20b-1:0',
  });
  assert.equal(adapter.provider, 'openai_compatible');
  assert.equal(model, 'openai.gpt-oss-20b-1:0');
});

test('Cloudflare Workers AI defaults to its own Qwen model without reading the shared model setting', () => {
  const { adapter, model } = createInferenceAdapter({
    PLATFORM_ELLIE_INFERENCE_PROVIDER: 'cloudflare',
    PLATFORM_ELLIE_MODEL: 'Qwen/Qwen3-4B-Thinking-2507:featherless-ai',
    CF_ACCOUNT_ID: 'account-123',
    CF_API_TOKEN: 'test-cloudflare-token',
  });
  assert.equal(adapter.provider, 'cloudflare');
  assert.equal(model, '@cf/qwen/qwen3.8-27b');
});

test('Cloudflare Workers AI Qwen 3.8 disables hidden reasoning so short requests return answer content', async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (_url, init) => {
    request = JSON.parse(init.body);
    return new Response(JSON.stringify({
      model: '@cf/qwen/qwen3.8-27b',
      choices: [{ finish_reason: 'stop', message: { content: 'ENERLECTRA_CLOUDFLARE_OK' } }],
      usage: { prompt_tokens: 18, completion_tokens: 5, total_tokens: 23 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const { adapter, model } = createInferenceAdapter({
      PLATFORM_ELLIE_INFERENCE_PROVIDER: 'cloudflare',
      CF_ACCOUNT_ID: 'account-123',
      CF_API_TOKEN: 'test-cloudflare-token',
    });
    const result = await adapter.complete({
      model,
      messages: [{ role: 'user', content: 'Return the connectivity test phrase.' }],
      maxTokens: 24,
      temperature: 0,
    });
    assert.deepEqual(request.chat_template_kwargs, { enable_thinking: false, preserve_thinking: false });
    assert.equal(result.content, 'ENERLECTRA_CLOUDFLARE_OK');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Cloudflare provider requires an account ID or explicit inference endpoint', () => {
  assert.throws(() => createInferenceAdapter({
    PLATFORM_ELLIE_INFERENCE_PROVIDER: 'cloudflare',
    CF_API_TOKEN: 'test-cloudflare-token',
  }), /CF_ACCOUNT_ID or PLATFORM_ELLIE_INFERENCE_BASE_URL is required/);
});

test('Cloudflare provider requires a scoped API token', () => {
  assert.throws(() => createInferenceAdapter({
    PLATFORM_ELLIE_INFERENCE_PROVIDER: 'cloudflare',
    CF_ACCOUNT_ID: 'account-123',
  }), /Missing inference API key/);
});
