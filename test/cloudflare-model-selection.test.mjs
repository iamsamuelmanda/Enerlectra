import test from 'node:test';
import assert from 'node:assert/strict';
import { createInferenceAdapter } from '../enerlectra-core/src/ai/inference-adapter.ts';

test('Cloudflare defaults to Qwen 3.8 27B even when the shared model is a Hugging Face ID', () => {
  const { adapter, model } = createInferenceAdapter({
    PLATFORM_ELLIE_INFERENCE_PROVIDER: 'cloudflare',
    PLATFORM_ELLIE_MODEL: 'Qwen/Qwen3-4B-Thinking-2507:featherless-ai',
    CF_ACCOUNT_ID: 'account-123',
    CF_API_TOKEN: 'test-cloudflare-token',
  });
  assert.equal(adapter.provider, 'cloudflare');
  assert.equal(model, '@cf/qwen/qwen3.8-27b');
});

test('Cloudflare-specific model override does not mutate or depend on the Hugging Face model setting', () => {
  const { model } = createInferenceAdapter({
    PLATFORM_ELLIE_INFERENCE_PROVIDER: 'cloudflare',
    PLATFORM_ELLIE_MODEL: 'Qwen/Qwen3-4B-Thinking-2507:featherless-ai',
    PLATFORM_ELLIE_CLOUDFLARE_MODEL: '@cf/qwen/qwen3.8-27b',
    CF_ACCOUNT_ID: 'account-123',
    CF_API_TOKEN: 'test-cloudflare-token',
  });
  assert.equal(model, '@cf/qwen/qwen3.8-27b');
});

test('Hugging Face continues to use its existing shared model setting', () => {
  const { adapter, model } = createInferenceAdapter({
    PLATFORM_ELLIE_INFERENCE_PROVIDER: 'huggingface',
    PLATFORM_ELLIE_MODEL: 'Qwen/Qwen3-4B-Thinking-2507:featherless-ai',
    HF_TOKEN: 'test-hf-token',
  });
  assert.equal(adapter.provider, 'huggingface');
  assert.equal(model, 'Qwen/Qwen3-4B-Thinking-2507:featherless-ai');
});
