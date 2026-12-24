// Ellie provider failure classification.
//
// Recovered from !90 ("surface actionable Ellie provider configuration errors").
// The original branch carried provider codes that the current inference adapter
// no longer emits, so the intent is re-expressed against the adapter that
// actually runs: `enerlectra-core/src/ai/inference-adapter.ts`.
//
// Two outcomes matter to a workspace member:
//
//   1. The provider is not configured. This is an administrator action, so the
//      response is 503 with an explicit next step and no internal detail.
//
//   2. The provider is configured but unreachable or returned an unusable
//      answer. This is transient from the member's point of view, so the
//      response is 502 and asks them to retry.
//
// Everything else keeps the generic failure response, and no provider message,
// key name, base URL or upstream body is ever returned to the caller.

export type EllieProviderErrorKind = 'not_configured' | 'request_failed' | 'unknown';

export interface EllieProviderErrorResponse {
  status: number;
  body: {
    error: string;
    code: string;
    action?: string;
  };
}

// Configuration problems detected by the inference adapter when it is created.
const NOT_CONFIGURED_PATTERNS: RegExp[] = [
  /Missing inference API key/i,
  /is required for cloudflare provider/i,
  /is required for openai_compatible provider/i,
  /Unsupported PLATFORM_ELLIE_INFERENCE_PROVIDER/i,
  /Invalid PLATFORM_ELLIE_INFERENCE_BASE_URL/i,
  /must use HTTPS, except for localhost development endpoints/i,
  /PLATFORM_ELLIE_INFERENCE_TIMEOUT_MS must be an integer/i,
];

// Failures that happen while talking to a configured provider.
const REQUEST_FAILED_PATTERNS: RegExp[] = [
  /returned HTTP \d{3}/i,
  /returned no user-facing content or tool calls/i,
  /fetch failed/i,
  /ECONNREFUSED/i,
  /ECONNRESET/i,
  /ETIMEDOUT/i,
  /ENOTFOUND/i,
  /EAI_AGAIN/i,
  /UND_ERR_CONNECT_TIMEOUT/i,
  /UND_ERR_SOCKET/i,
  /The operation was aborted/i,
  /This operation was aborted/i,
  /socket hang up/i,
  /network error/i,
];

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : '';
}

/**
 * Classifies an inference failure. The classification never returns provider
 * detail: only the kind of failure and a safe, actionable message.
 */
export function classifyEllieProviderError(error: unknown): EllieProviderErrorKind {
  const message = messageOf(error);
  if (!message) return 'unknown';
  if (NOT_CONFIGURED_PATTERNS.some((pattern) => pattern.test(message))) return 'not_configured';
  if (REQUEST_FAILED_PATTERNS.some((pattern) => pattern.test(message))) return 'request_failed';
  return 'unknown';
}

/**
 * The safe HTTP response for an inference failure.
 */
export function ellieProviderErrorResponse(error: unknown): EllieProviderErrorResponse {
  const kind = classifyEllieProviderError(error);
  if (kind === 'not_configured') {
    return {
      status: 503,
      body: {
        error: 'Ellie is temporarily unavailable because no AI provider is configured.',
        code: 'ELLIE_PROVIDER_NOT_CONFIGURED',
        action: 'CONTACT_WORKSPACE_ADMIN',
      },
    };
  }
  if (kind === 'request_failed') {
    return {
      status: 502,
      body: {
        error: 'Ellie could not reach its configured AI provider. Please try again shortly.',
        code: 'ELLIE_PROVIDER_REQUEST_FAILED',
      },
    };
  }
  return {
    status: 500,
    body: {
      error: 'Ellie could not complete this request.',
      code: 'ELLIE_INFERENCE_FAILED',
    },
  };
}
