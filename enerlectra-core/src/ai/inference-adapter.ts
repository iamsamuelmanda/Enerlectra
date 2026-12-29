import { randomUUID } from 'node:crypto';

export interface ChatToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ChatToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  toolCallId?: string;
  toolCalls?: ChatToolCall[];
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
  temperature?: number;
  tools?: ChatToolDefinition[];
  toolChoice?: 'auto' | 'none';
}

export interface ChatCompletionResult {
  content: string;
  model: string;
  provider: string;
  toolCalls?: ChatToolCall[];
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

export interface InferenceAdapter {
  readonly provider: string;
  complete(request: ChatCompletionRequest): Promise<ChatCompletionResult>;
}

export interface InferenceAdapterConfig {
  provider: string;
  baseUrl: string;
  apiKey?: string;
  model: string;
  timeoutMs: number;
}

function readUsage(value: unknown): ChatCompletionResult['usage'] {
  if (!value || typeof value !== 'object') return undefined;
  const usage = value as Record<string, unknown>;
  const promptTokens = Number(usage.prompt_tokens ?? usage.input_tokens);
  const completionTokens = Number(usage.completion_tokens ?? usage.output_tokens);
  const totalTokens = Number(usage.total_tokens);
  return {
    ...(Number.isFinite(promptTokens) && promptTokens >= 0 ? { promptTokens } : {}),
    ...(Number.isFinite(completionTokens) && completionTokens >= 0 ? { completionTokens } : {}),
    ...(Number.isFinite(totalTokens) && totalTokens >= 0 ? { totalTokens } : {}),
  };
}

function readContent(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (!Array.isArray(value)) return '';
  return value
    .filter((part): part is { type?: string; text?: string } => Boolean(part) && typeof part === 'object')
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text ?? '')
    .join('')
    .trim();
}

/** Adapter for providers exposing the OpenAI chat-completions wire protocol. */
export class OpenAICompatibleAdapter implements InferenceAdapter {
  readonly provider: string;

  constructor(private readonly config: InferenceAdapterConfig) {
    this.provider = config.provider;
  }

  async complete(request: ChatCompletionRequest): Promise<ChatCompletionResult> {
    const inferenceRequestId = randomUUID();
    const startedAt = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const isCloudflareQwen38 = this.provider === 'cloudflare'
        && request.model.toLowerCase().includes('qwen3.8-27b');
      const body = {
        model: request.model,
        messages: request.messages.map((message) => ({
          role: message.role,
          content: message.content,
          ...(message.name ? { name: message.name } : {}),
          ...(message.toolCallId ? { tool_call_id: message.toolCallId } : {}),
          ...(message.toolCalls ? {
            tool_calls: message.toolCalls.map((call) => ({
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: call.arguments },
            })),
          } : {}),
        })),
        max_tokens: request.maxTokens,
        ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
        ...(request.tools?.length ? { tools: request.tools, tool_choice: request.toolChoice ?? 'auto' } : {}),
        // Qwen 3.8 defaults to xhigh reasoning. Short completions can spend the
        // entire token budget on reasoning and return content=null. Ellie needs
        // the user-facing answer channel, not hidden reasoning tokens.
        ...(isCloudflareQwen38 ? { chat_template_kwargs: { enable_thinking: false, preserve_thinking: false } } : {}),
      };
      const response = await fetch(this.config.baseUrl, {
        method: 'POST',
        headers: {
          ...(this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {}),
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 2000);
        throw new Error(`Inference provider "${this.provider}" returned HTTP ${response.status}: ${detail}`);
      }
      const data = await response.json() as {
        model?: string;
        choices?: Array<{
          finish_reason?: string | null;
          message?: {
            content?: unknown;
            tool_calls?: Array<{ id?: unknown; function?: { name?: unknown; arguments?: unknown } }>;
          };
        }>;
        usage?: unknown;
      };
      const choice = data.choices?.[0];
      const message = choice?.message;
      const content = readContent(message?.content);
      const toolCalls = (message?.tool_calls ?? []).flatMap((call) => {
        const id = typeof call.id === 'string' ? call.id : '';
        const name = typeof call.function?.name === 'string' ? call.function.name : '';
        const args = typeof call.function?.arguments === 'string' ? call.function.arguments : '';
        return id && name && args ? [{ id, name, arguments: args }] : [];
      });
      if (!content && toolCalls.length === 0) {
        const finishReason = choice?.finish_reason ?? 'unknown';
        throw new Error(`Inference provider "${this.provider}" returned no user-facing content or tool calls (finish_reason=${finishReason}, model=${data.model || request.model})`);
      }
      const result = { content, model: data.model || request.model, provider: this.provider, ...(toolCalls.length ? { toolCalls } : {}), usage: readUsage(data.usage) };
      console.info('[ellie-inference] completed', {
        requestId: inferenceRequestId,
        provider: result.provider,
        model: result.model,
        durationMs: Date.now() - startedAt,
        responseKind: toolCalls.length ? (content ? 'content_and_tool_calls' : 'tool_calls') : 'content',
        responseLength: content.length,
        toolCallCount: toolCalls.length,
        usage: result.usage ?? null,
      });
      return result;
    } catch (error) {
      console.error('[ellie-inference] failed', {
        requestId: inferenceRequestId,
        provider: this.provider,
        model: request.model,
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message.slice(0, 500) : 'Unknown inference error',
      });
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}

export function createInferenceAdapter(env: NodeJS.ProcessEnv = process.env): {
  adapter: InferenceAdapter;
  model: string;
} {
  const provider = (env.PLATFORM_ELLIE_INFERENCE_PROVIDER || 'huggingface').trim().toLowerCase();
  const defaultModel = provider === 'cloudflare' ? '@cf/qwen/qwen3.8-27b' : 'Qwen/Qwen3-4B-Thinking-2507:featherless-ai';
  // Keep Cloudflare's model selection independent of PLATFORM_ELLIE_MODEL, which
  // may contain a Hugging Face model identifier in the same deployment.
  const model = provider === 'cloudflare'
    ? env.PLATFORM_ELLIE_CLOUDFLARE_MODEL?.trim() || defaultModel
    : env.PLATFORM_ELLIE_MODEL?.trim() || defaultModel;
  const timeoutMs = Number(env.PLATFORM_ELLIE_INFERENCE_TIMEOUT_MS || 45000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 180000) {
    throw new Error('PLATFORM_ELLIE_INFERENCE_TIMEOUT_MS must be an integer between 1000 and 180000');
  }

  const presets: Record<string, { baseUrl: string; keyNames: string[] }> = {
    huggingface: {
      baseUrl: 'https://router.huggingface.co/v1/chat/completions',
      keyNames: ['HF_TOKEN', 'HUGGINGFACEHUB_API_TOKEN'],
    },
    openai: {
      baseUrl: 'https://api.openai.com/v1/chat/completions',
      keyNames: ['OPENAI_API_KEY'],
    },
    groq: {
      baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
      keyNames: ['GROQ_API_KEY'],
    },
    together: {
      baseUrl: 'https://api.together.xyz/v1/chat/completions',
      keyNames: ['TOGETHER_API_KEY'],
    },
    fireworks: {
      baseUrl: 'https://api.fireworks.ai/inference/v1/chat/completions',
      keyNames: ['FIREWORKS_API_KEY'],
    },
    openai_compatible: {
      baseUrl: env.PLATFORM_ELLIE_INFERENCE_BASE_URL || '',
      keyNames: ['PLATFORM_ELLIE_INFERENCE_API_KEY'],
    },
    cloudflare: {
      baseUrl: env.PLATFORM_ELLIE_INFERENCE_BASE_URL || (env.CF_ACCOUNT_ID?.trim()
        ? `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID.trim()}/ai/v1/chat/completions`
        : ''),
      keyNames: ['CF_API_TOKEN'],
    },
  };
  const preset = presets[provider];
  if (!preset) {
    throw new Error(`Unsupported PLATFORM_ELLIE_INFERENCE_PROVIDER "${provider}". Supported: ${Object.keys(presets).join(', ')}`);
  }
  const baseUrl = (env.PLATFORM_ELLIE_INFERENCE_BASE_URL || preset.baseUrl).trim();
  if (!baseUrl) {
    if (provider === 'cloudflare') throw new Error('CF_ACCOUNT_ID or PLATFORM_ELLIE_INFERENCE_BASE_URL is required for cloudflare provider');
    throw new Error('PLATFORM_ELLIE_INFERENCE_BASE_URL is required for openai_compatible provider');
  }
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
      throw new Error('Inference base URL must use HTTPS, except for localhost development endpoints');
    }
  } catch (error) {
    throw new Error(`Invalid PLATFORM_ELLIE_INFERENCE_BASE_URL: ${error instanceof Error ? error.message : String(error)}`);
  }
  const apiKey = preset.keyNames.map((name) => env[name]).find((value) => Boolean(value?.trim()));
  if (provider !== 'openai_compatible' && !apiKey) {
    throw new Error(`Missing inference API key. Configure one of: ${preset.keyNames.join(', ')}`);
  }
  return {
    adapter: new OpenAICompatibleAdapter({ provider, baseUrl, apiKey, model, timeoutMs }),
    model,
  };
}

/** Restrict Google-derived or unclassified canonical work data to the
 * reviewed direct Workers AI service. Do not send it through a model
 * council or a configurable intermediary. No other model settings mutate. */
export function googleSafeInferenceEnv(base:NodeJS.ProcessEnv=process.env):NodeJS.ProcessEnv{
  const configured=base.PLATFORM_ELLIE_CLOUDFLARE_MODEL?.trim();
  const env={...base,PLATFORM_ELLIE_INFERENCE_PROVIDER:'cloudflare',
    PLATFORM_ELLIE_CLOUDFLARE_MODEL:configured?.startsWith('@cf/')?configured:'@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    PLATFORM_ELLIE_COUNCIL_ENABLED:'false'} as NodeJS.ProcessEnv;
  delete env.PLATFORM_ELLIE_INFERENCE_BASE_URL;
  return env;
}
