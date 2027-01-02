import type { ChatCompletionRequest, InferenceAdapter } from 'enerlectra-core/ai/inference-adapter.js';

// The production 70B Workers AI model's published neuron rates, per million
// tokens. Reserve conservatively before each completion, including tool rounds.
// A daily reservation allowance is intentionally smaller than the shared free
// quota; foreground chat retains the rest. Unknown pricing fails closed.
const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const MAX_DAILY_NEURONS = 2000;
const CAPTURE_OVERHEAD_TOKENS = 2048;
const RESERVE = [
  "local current = tonumber(redis.call('GET', KEYS[1]) or '0')",
  "local requested = tonumber(ARGV[1])",
  "local ceiling = tonumber(ARGV[2])",
  "if not current or not requested or not ceiling or current < 0 or requested <= 0 or current + requested > ceiling then return 0 end",
  "redis.call('SET', KEYS[1], current + requested, 'EX', 172800)",
  "return 1",
].join('\n');

export class BackgroundInferenceUnavailable extends Error {
  constructor() { super('ELLIE_BACKGROUND_INFERENCE_BUDGET_UNAVAILABLE'); }
}

export function estimateBackgroundNeurons(request: ChatCompletionRequest): number {
  if (request.model !== MODEL || !Number.isInteger(request.maxTokens) || request.maxTokens < 1 || request.maxTokens > 1800) {
    throw new BackgroundInferenceUnavailable();
  }
  // UTF-8 bytes are a deliberately pessimistic input-token approximation;
  // reserve extra for provider templates. No refunds or retries of reservations.
  const inputBound = Buffer.byteLength(JSON.stringify(request), 'utf8') + CAPTURE_OVERHEAD_TOKENS;
  return Math.ceil((inputBound * 26668 + request.maxTokens * 204805) / 1_000_000);
}

export function withBackgroundInferenceBudget(adapter: InferenceAdapter, options: {
  env?: NodeJS.ProcessEnv; now?: () => Date; fetcher?: typeof fetch;
} = {}): InferenceAdapter {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => new Date());
  const fetcher = options.fetcher ?? fetch;
  return {
    provider: adapter.provider,
    async complete(request) {
      if (adapter.provider !== 'cloudflare') throw new BackgroundInferenceUnavailable();
      // Llama's tool transcript accepts only one tool call per assistant turn.
      // The registered background tools are read-only. Keep only the first
      // requested call and let the next turn choose another if necessary.
      const serialRequest: ChatCompletionRequest = request.tools?.length ? {
        ...request,
        messages: request.messages.map((message, index) => index === 0 && message.role === 'system'
          ? {...message, content: message.content + '\nRequest at most one tool call per assistant turn. Once evidence is sufficient, return the required JSON without another tool call.'}
          : message),
      } : request;
      if (serialRequest.messages.some(message => (message.toolCalls?.length ?? 0) > 1)) throw new BackgroundInferenceUnavailable();
      const cost = estimateBackgroundNeurons(serialRequest);
      const limit = Number(env.PLATFORM_ELLIE_BACKGROUND_DAILY_NEURONS ?? MAX_DAILY_NEURONS);
      if (!Number.isInteger(limit) || limit < 0 || limit > MAX_DAILY_NEURONS || cost > limit) throw new BackgroundInferenceUnavailable();
      const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
      let url: URL;
      try { url = new URL(env.UPSTASH_REDIS_REST_URL ?? ''); }
      catch { throw new BackgroundInferenceUnavailable(); }
      if (!token || url.protocol !== 'https:' || !url.hostname.endsWith('.upstash.io') ||
          url.username || url.password || url.search || url.hash || url.pathname !== '/') {
        throw new BackgroundInferenceUnavailable();
      }
      // One shared UTC-date key across workers and restarts, no organization
      // identifiers, model prompts, or customer information in Redis.
      const day = now().toISOString().slice(0, 10);
      let reserved = false;
      try {
        const response = await fetcher(url, {
          method: 'POST', redirect: 'error', cache: 'no-store',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify(['EVAL', RESERVE, '1', 'enerlectra:ellie:background-neurons:' + day, String(cost), String(limit)]),
          signal: AbortSignal.timeout(3000),
        });
        const result = response.ok ? await response.json() as { result?: unknown } : null;
        reserved = result?.result === 1;
      } catch { /* uncertainty is a denial, never an unmetered provider call */ }
      if (!reserved) throw new BackgroundInferenceUnavailable();
      const result = await adapter.complete(serialRequest);
      return serialRequest.tools?.length && (result.toolCalls?.length ?? 0) > 1
        ? {...result, toolCalls: result.toolCalls!.slice(0, 1)} : result;
    },
  };
}
