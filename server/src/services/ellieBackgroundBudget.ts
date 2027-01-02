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
  "if not current or not requested or not ceiling or current < 0 or requested <= 0 then return -1 end",
  "if current + requested > ceiling then return 0 end",
  "redis.call('SET', KEYS[1], current + requested, 'EX', 172800)",
  "return 1",
].join('\n');

export type BackgroundBudgetDetail =
  | 'UNSUPPORTED_PROVIDER' | 'UNSUPPORTED_MODEL' | 'INVALID_TOKEN_LIMIT'
  | 'INVALID_TOOL_TRANSCRIPT' | 'INVALID_DAILY_LIMIT' | 'REQUEST_EXCEEDS_DAILY_LIMIT'
  | 'REDIS_TOKEN_MISSING' | 'REDIS_URL_INVALID' | 'REDIS_AUTH_REJECTED'
  | 'REDIS_RATE_LIMITED' | 'REDIS_HTTP_ERROR' | 'REDIS_TIMEOUT'
  | 'REDIS_TRANSPORT_ERROR' | 'REDIS_INVALID_RESPONSE' | 'REDIS_COMMAND_REJECTED'
  | 'INVALID_STORED_COUNTER' | 'DAILY_BUDGET_EXHAUSTED' | 'PACKET_TOO_LARGE';

export class BackgroundInferenceUnavailable extends Error {
  // Fixed codes only: never put the caught exception, URL, headers, prompts,
  // request/response bodies or customer identifiers in this diagnostic.
  constructor(readonly detail: BackgroundBudgetDetail) { super('ELLIE_BACKGROUND_INFERENCE_BUDGET_UNAVAILABLE'); }
}

export function estimateBackgroundNeurons(request: ChatCompletionRequest): number {
  if (request.model !== MODEL) throw new BackgroundInferenceUnavailable('UNSUPPORTED_MODEL');
  if (!Number.isInteger(request.maxTokens) || request.maxTokens < 1 || request.maxTokens > 1800) {
    throw new BackgroundInferenceUnavailable('INVALID_TOKEN_LIMIT');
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
      if (adapter.provider !== 'cloudflare') throw new BackgroundInferenceUnavailable('UNSUPPORTED_PROVIDER');
      // Llama's tool transcript accepts only one tool call per assistant turn.
      // The registered background tools are read-only. Keep only the first
      // requested call and let the next turn choose another if necessary.
      const serialRequest: ChatCompletionRequest = request.tools?.length ? {
        ...request,
        messages: request.messages.map((message, index) => index === 0 && message.role === 'system'
          ? {...message, content: message.content + '\nRequest at most one tool call per assistant turn. Once evidence is sufficient, return the required JSON without another tool call.'}
          : message),
      } : request;
      if (serialRequest.messages.some(message => (message.toolCalls?.length ?? 0) > 1)) throw new BackgroundInferenceUnavailable('INVALID_TOOL_TRANSCRIPT');
      const cost = estimateBackgroundNeurons(serialRequest);
      const limit = Number(env.PLATFORM_ELLIE_BACKGROUND_DAILY_NEURONS ?? MAX_DAILY_NEURONS);
      if (!Number.isInteger(limit) || limit < 0 || limit > MAX_DAILY_NEURONS) throw new BackgroundInferenceUnavailable('INVALID_DAILY_LIMIT');
      if (cost > limit) throw new BackgroundInferenceUnavailable('REQUEST_EXCEEDS_DAILY_LIMIT');
      const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
      if (!token) throw new BackgroundInferenceUnavailable('REDIS_TOKEN_MISSING');
      let url: URL;
      try { url = new URL(env.UPSTASH_REDIS_REST_URL ?? ''); }
      catch { throw new BackgroundInferenceUnavailable('REDIS_URL_INVALID'); }
      if (url.protocol !== 'https:' || !url.hostname.endsWith('.upstash.io') ||
          url.username || url.password || url.search || url.hash || url.pathname !== '/') {
        throw new BackgroundInferenceUnavailable('REDIS_URL_INVALID');
      }
      // One shared UTC-date key across workers and restarts, no organization
      // identifiers, model prompts, or customer information in Redis.
      const day = now().toISOString().slice(0, 10);
      let response: Response;
      const signal = AbortSignal.timeout(3000);
      try {
        response = await fetcher(url, {
          method: 'POST', redirect: 'error', cache: 'no-store',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify(['EVAL', RESERVE, '1', 'enerlectra:ellie:background-neurons:' + day, String(cost), String(limit)]),
          signal,
        });
      } catch {
        throw new BackgroundInferenceUnavailable(signal.aborted ? 'REDIS_TIMEOUT' : 'REDIS_TRANSPORT_ERROR');
      }
      if (!response.ok) {
        throw new BackgroundInferenceUnavailable(response.status === 401 || response.status === 403 ? 'REDIS_AUTH_REJECTED'
          : response.status === 429 ? 'REDIS_RATE_LIMITED' : 'REDIS_HTTP_ERROR');
      }
      let reservationResult: unknown;
      try { reservationResult = await response.json(); }
      catch { throw new BackgroundInferenceUnavailable(signal.aborted ? 'REDIS_TIMEOUT' : 'REDIS_INVALID_RESPONSE'); }
      if (!reservationResult || typeof reservationResult !== 'object' || Array.isArray(reservationResult)) throw new BackgroundInferenceUnavailable('REDIS_INVALID_RESPONSE');
      const reply = reservationResult as Record<string, unknown>;
      if ('error' in reply) throw new BackgroundInferenceUnavailable('REDIS_COMMAND_REJECTED');
      if (reply.result === -1) throw new BackgroundInferenceUnavailable('INVALID_STORED_COUNTER');
      if (reply.result === 0) throw new BackgroundInferenceUnavailable('DAILY_BUDGET_EXHAUSTED');
      if (reply.result !== 1) throw new BackgroundInferenceUnavailable('REDIS_INVALID_RESPONSE');
      const result = await adapter.complete(serialRequest);
      if (!serialRequest.tools?.length && result.toolCalls?.length) throw new Error('ELLIE_BACKGROUND_UNEXPECTED_TOOL_CALL');
      return serialRequest.tools?.length && (result.toolCalls?.length ?? 0) > 1
        ? {...result, toolCalls: result.toolCalls!.slice(0, 1)} : result;
    },
  };
}

type BackgroundFinding = {
  id:string; evidenceRefs:string[]; reasons:string[]; severity?:string; status?:string; priority?:string;
  readOnlySnapshot:unknown;
};
function boundedText(value:string,size:number):string {
  if(Buffer.byteLength(value,'utf8')<=size)return value;
  return Buffer.from(value,'utf8').subarray(0,size-4).toString('utf8')+'…';
}
function boundedJson(value:unknown,size:number):unknown {
  const encoded=JSON.stringify(value??null);
  if(Buffer.byteLength(encoded,'utf8')<=size)return value??null;
  return {truncated:true,preview:boundedText(encoded,Math.floor(size/3))};
}
function boundedFinding(item:BackgroundFinding,index:number) {
  return {id:item.id,severity:item.severity,status:item.status,priority:item.priority,
    reasons:item.reasons.slice(0,3).map(reason=>boundedText(reason,90)),
    evidenceRefs:item.evidenceRefs.slice(0,4),readOnlySnapshot:boundedJson(item.readOnlySnapshot,550),rank:index+1};
}
/** Model augmentation is restricted to the selected, bounded packet.
 * All rule-based findings remain intact; omitted evidence is explicit. */
export function buildBoundedBackgroundPacket(input:{
  organizationalIntelligenceOverview:unknown;workspaceCapabilityInventory:unknown;triggeringEvent:unknown;organizationEvidence:unknown;
  situationFindings:BackgroundFinding[];independentWorkFindings:BackgroundFinding[];totalSituations:number;totalWork:number;
}) {
  const situationFindings=input.situationFindings.slice(0,3).map(boundedFinding);
  const independentWorkFindings=input.independentWorkFindings.slice(0,3).map(boundedFinding);
  const packet={
    organizationalIntelligenceOverview:boundedJson(input.organizationalIntelligenceOverview,650),
    workspaceCapabilityInventory:boundedJson(input.workspaceCapabilityInventory,650),
    triggeringEvent:boundedJson(input.triggeringEvent,1200),
    organizationEvidence:boundedJson(input.organizationEvidence,450),
    situationFindings,independentWorkFindings,
    omittedSituations:Math.max(0,input.totalSituations-situationFindings.length),
    omittedIndependentWork:Math.max(0,input.totalWork-independentWorkFindings.length),
    requestedOutput:{summary:'brief evidence-backed summary',
      situationAssessments:[{situationId:'supplied id',rationale:'brief',evidenceRefs:['supplied ref'],recommendedNextStep:'brief'}],
      independentWorkAssessments:[{workItemId:'supplied id',rationale:'brief',evidenceRefs:['supplied ref'],recommendedNextStep:'brief'}]},
  };
  if(Buffer.byteLength(JSON.stringify(packet),'utf8')>9500)throw new BackgroundInferenceUnavailable('PACKET_TOO_LARGE');
  return packet;
}
