# Ellie Capability Registry and AI Gateway

## Responsibility boundary

- Enerlectra owns tenant data, organisational knowledge, permissions, capability policy and execution.
- Ellie owns operational intelligence: context selection, evidence-based reasoning, prioritisation and coordination.
- The inference provider supplies reasoning only.
- The agent runtime owns durable execution, leases, approvals, receipts, verification and recovery.

The model is replaceable. Backend capability changes are published through runtime tool definitions; no model retraining is required.

## Capability contract

Every capability has an immutable identifier and positive version, description, JSON input schema, required permission, execution class, approval policy, applicable operating contexts and verification requirements.

The registry exposes only capabilities for which the current tenant actor has the required permission. Operating-context applicability is an additional filter, never an authorization grant.

## Tool execution

The model can request a registered tool using the OpenAI-compatible function-calling wire format. The application parses arguments, validates the schema, checks the tenant actor permission again and dispatches only to an application-owned handler.

Read-only handlers may execute inside the application. Mutating capabilities are converted into approval requests and cannot invoke a mutation handler from the model loop. The existing agent/action runtime remains responsible for authorized execution and receipts.

Provider-side tool execution is intentionally not used. The model provider never receives database credentials or direct access to Enerlectra tools.

## Provider independence

The registry and reasoning loop depend on the InferenceAdapter interface, not a specific vendor. An OpenAI-compatible provider can host GPT-OSS without changing capability contracts.

## GPT-OSS on Amazon Bedrock

For the initial cloud GPT-OSS integration, use the OpenAI-compatible Chat Completions surface on Bedrock Runtime. The existing adapter can be configured without a provider-specific code path:

- Provider: openai_compatible
- Base URL: https://bedrock-runtime.<region>.amazonaws.com/openai/v1/chat/completions
- Model: openai.gpt-oss-20b-1:0
- Credential: Amazon Bedrock API key supplied through PLATFORM_ELLIE_INFERENCE_API_KEY

This route is intentionally client-side tool use: Bedrock returns tool requests and Enerlectra dispatches them through the registry. Do not use Bedrock server-side tools for this workflow because execution authority must remain in the Enerlectra runtime. GPT-OSS 20B supports Chat Completions on Bedrock Runtime; its Responses API is not supported on that endpoint. Region/model availability must be checked for the selected AWS account and region before enabling inference.

The adapter currently authenticates with a bearer API key. Treat that as the initial connection path; production credential hardening should use short-lived credentials/IAM signing or an approved secret-rotation mechanism rather than embedding long-lived credentials.

## Production enablement gates

1. Implement concrete read-only handlers using tenant-scoped queries and permission-derived projections.
2. Connect mutation approval callbacks to the existing approval/action runtime.
3. Test the chosen GPT-OSS endpoint for function-call compatibility and confirm regional availability.
4. Add per-tenant rate limits, inference budgets, redacted telemetry and prompt-injection tests.
5. Enable inference only after credentials, model availability, region and timeout/retry behaviour are verified.
6. Keep deterministic fallback behaviour when inference is unavailable.

## Verified execution outcome learning

Successful provider execution is not itself an organisational fact. Migration 118 adds a database-side learning transition after a successful execution receipt is linked to an independent, same-tenant `VERIFIED` record with canonical observation or event evidence.

The trigger uses only the verifier's recorded outcome summary. It does not learn from adapter success text, model rationale, a plan, or an unverified action attempt. It writes an idempotent learning event and an evidence-linked `OUTCOME` memory in the same transaction. The evidence references include the immutable receipt, action attempt, verification and any canonical observation/event. The memory is tenant-scoped, time-bounded and remains an instance-level outcome; it is not automatically promoted to an organisational pattern.

This creates the feedback path into subsequent Ellie reasoning: a later permission-scoped observation can retrieve the new outcome memory, while pattern promotion remains subject to the existing minimum verified-outcome, evidence-strength and contradiction thresholds. If the verifier provides no outcome summary, no learning claim is created.

## Organisational context in runtime reasoning

The operational observation step now compiles a permission-scoped organisational intelligence snapshot from the active operating profile, enabled capabilities, active policies, authorised operational posture and eligible organisational memories. The model receives a bounded overview and can request the full snapshot through `ellie.inspect_organizational_intelligence`, which is gated by `recommendation.read`.

Knowledge claims retain their evidence references, confidence, occurrence count, contradiction count and epistemic classification. Contested claims and known unknowns are surfaced explicitly. If an evidence digest was not loaded, evidence volume is reported as unknown rather than as zero. This prevents the model from interpreting missing context as proof that an organisation has no evidence or activity.

The snapshot is an observation-time view, not a new source of truth. Canonical records and existing verification/learning workflows remain authoritative. The model may use this context to improve analysis, but it cannot promote memories, change operating policies or write organisational facts.

This increment establishes the registry, provider-neutral tool protocol, application-managed dispatch boundary and organisational-context handoff into reasoning. It does not claim every operational capability is already implemented or enabled.
