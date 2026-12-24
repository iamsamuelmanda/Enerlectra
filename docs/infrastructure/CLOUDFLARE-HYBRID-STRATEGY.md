# Cloudflare Hybrid Infrastructure Strategy

Status: implementation increment; no Cloudflare account resources or production DNS have been changed.

## Architecture decision

Cloudflare is an optional edge and infrastructure layer. Enerlectra's application and authority boundaries remain unchanged:

- **Cloudflare edge:** DNS, proxying, TLS, caching and available edge security controls for `enerlectra.com` and, when deliberately configured, `app.enerlectra.com`.
- **Cloudflare AI:** Workers AI is an optional, replaceable inference provider. The application calls it through the existing `InferenceAdapter` contract.
- **Enerlectra application:** Render continues to host the Node application and background workers.
- **System of record:** canonical Supabase remains authoritative for tenant data, permissions, evidence, organisational knowledge, approvals, execution and verification.
- **Object/event services:** R2 and Queues are reserved for a later, justified integration increment. They are not introduced as new sources of truth in this change.

This is intentionally hybrid. Cloudflare does not become the application database, tenant-authorisation system, agent runtime or owner of organisational intelligence.

## Workers AI provider configuration

The existing OpenAI-compatible adapter now supports `PLATFORM_ELLIE_INFERENCE_PROVIDER=cloudflare`.

Configure these as **server-side Render environment variables**, never in the browser or client bundle:

| Variable | Required | Purpose |
| --- | --- | --- |
| `PLATFORM_ELLIE_INFERENCE_PROVIDER` | Yes, to opt in | Set to `cloudflare` |
| `CF_ACCOUNT_ID` | Yes, unless explicit base URL is set | Cloudflare account identifier |
| `CF_API_TOKEN` | Yes | Account-scoped token with Workers AI permission |
| `PLATFORM_ELLIE_MODEL` | Optional | Workers AI model identifier; default is `@cf/meta/llama-3.1-8b-instruct` |
| `PLATFORM_ELLIE_INFERENCE_BASE_URL` | Optional | Explicit OpenAI-compatible endpoint override |
| `PLATFORM_ELLIE_INFERENCE_TIMEOUT_MS` | Optional | Existing adapter timeout control |

Default endpoint:

`https://api.cloudflare.com/client/v4/accounts/<CF_ACCOUNT_ID>/ai/v1/chat/completions`

The adapter returns provider/model/usage metadata using the same contract as existing providers. Model availability and tool-calling compatibility must be verified for the chosen model before enabling production inference.

## Free-plan guardrails

As of 14 November 2026, Cloudflare documents:

- Workers Free: 100,000 requests/day and 10 ms CPU per invocation.
- Workers AI: 10,000 Neurons/day on Free. Requests fail after the daily allocation is exhausted; a paid Workers plan is required for usage above it.
- R2: 10 GB-month storage, 1 million Class A operations and 10 million Class B operations per month in the free allocation.
- Queues: 10,000 operations/day on Workers Free.

These are ceilings, not guaranteed capacity. Do not enable a paid plan, prepaid credits, paid-only models or automatic billing to work around quota exhaustion.

## Data protection and authority

1. Keep Cloudflare credentials in Render's server-side secret environment.
2. Never send service-role keys, database credentials, raw tenant database records or cross-tenant context to an inference provider.
3. Continue to pass only the already-authorized, bounded context prepared by Enerlectra.
4. Model output remains advisory. Tool requests must still pass through the capability registry, tenant permission checks, approval path and durable runtime.
5. Do not configure automatic provider failover that silently forwards tenant prompts to a different vendor. Provider changes require explicit review of data-processing and retention terms.
6. Use synthetic tenant data for initial provider verification. Production inference remains disabled until response format, tool calls, rate limits, retention terms and failure behaviour are verified.

## Rollout sequence

1. Merge the provider adapter and tests without changing Render production variables.
2. Verify a Cloudflare account, Workers AI access and a least-privilege token in the Cloudflare dashboard.
3. Test the provider from a non-production environment using synthetic data and a low-cost model available on the Free plan.
4. Verify JSON response parsing, tool-call compatibility, timeout behaviour, quota exhaustion and error handling.
5. Only then opt in by setting server-side Render variables. Keep the existing provider configuration available for deliberate rollback.
6. Configure Cloudflare DNS/proxy for the public domain only after reviewing current DNS records, mail records, TLS mode and origin behaviour. Do not proxy or change the application hostname as part of this code-only increment.
7. Add R2 or Queues only when a specific workload needs object storage or asynchronous edge ingress and tenant identity, signature, idempotency and reconciliation contracts are defined.

## Explicit non-goals

- No migration from Render to Workers.
- No migration from Supabase to D1, KV or R2.
- No automatic Cloudflare DNS or nameserver change.
- No production environment-variable changes.
- No paid Cloudflare upgrade, paid model or prepaid AI credits.
- No claim that custom model weights can be hosted by placing them in R2. Custom model inference requires a supported inference runtime.
