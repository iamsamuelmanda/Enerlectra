import { createInferenceAdapter } from '../../../enerlectra-core/src/ai/inference-adapter.js';

export async function runCloudflareProductionProbe(): Promise<void> {
  if (process.env.CLOUDFLARE_INFERENCE_PROBE_ON_START !== 'true') return;

  try {
    const { adapter, model } = createInferenceAdapter({
      ...process.env,
      PLATFORM_ELLIE_INFERENCE_PROVIDER: 'cloudflare',
    });

    const result = await adapter.complete({
      model,
      messages: [
        { role: 'system', content: 'You are a connectivity test. Reply with exactly: ENERLECTRA_CLOUDFLARE_OK' },
        { role: 'user', content: 'Return the exact connectivity test phrase.' },
      ],
      maxTokens: 24,
      temperature: 0,
    });

    console.info('[cloudflare-inference-probe] success', {
      provider: result.provider,
      model: result.model,
      nonEmptyResponse: result.content.length > 0,
      responseLength: result.content.length,
      usage: result.usage ?? null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown inference error';
    console.error('[cloudflare-inference-probe] failed', {
      error: message.slice(0, 500),
    });
  }
}
