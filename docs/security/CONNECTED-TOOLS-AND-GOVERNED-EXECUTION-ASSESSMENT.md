# Connected Tools and Ellie/governed-execution assessment

**Baseline:** `origin/main` @ `280dc2fa4`  
**Scope:** provider lifecycle, credential storage, webhook ingress, Ellie prompt-injection boundary, tool registry, approval integrity, execution receipts.

## Connected Tools

### OAuth lifecycle

| Control | Evidence | Verdict |
|---|---|---|
| Signed state | `signOAuthState` / `verifyOAuthState` in `integrationConnections.ts` | Pass |
| Expiry | state `expiresAt`; callback rejects expired | Pass |
| Nonce replay protection | nonce stored in `configuration.pending_*`; consumed once; replay returns `..._REPLAYED` | Pass |
| Tenant binding | state carries `organizationId` + `connectionId`; callback re-queries both | Pass |
| PKCE | verifier generated, encrypted at rest, sent on token exchange | Pass |
| Scope validation | granted scopes checked against the requested provider scopes | Pass |
| Provider identity | Google `sub`/`email`, `email_verified` retained | Pass |
| Refresh and revoke | refresh token stored; revoke endpoint called | Pass |
| Disconnect | connection status update and credential removal | Pass |

State signing requires `BYOC_OAUTH_STATE_SECRET` of at least 32 characters; health/readiness reporting exposes missing configuration rather than silently generating a weak secret.

### Credential storage

- AES-256-GCM with a random 96-bit IV and authentication tag (`integrationCredentialVault.ts`).
- Key must decode to exactly 32 bytes; missing/invalid key fails closed.
- Envelope is versioned (`v1`), so a future key rotation/key-id scheme can be added without ambiguity.
- Connection list responses exclude `credential_ciphertext`.
- **Residual:** key custody is external to the database; a database-only compromise does not expose plaintext, but a combined app+DB compromise does. Key rotation is not yet automated.

### Webhook ingress

| Provider | Authentication | Replay/dedup | Tenant source |
|---|---|---|---|
| Lenco | `x-lenco-signature` HMAC verified with the stored API token; timing-safe compare | provider reference + event | matched stored connection credential |
| WhatsApp | `X-Hub-Signature-256` over raw body with `BYOC_WHATSAPP_APP_SECRET`; timing-safe compare | event/message identity through the inbox | configured `phone_number_id` / WABA, never payload org |
| MTN/Airtel | Not implemented | — | Deliberately 503 so providers retry; no silent loss |
| Generic connector | `x-enerlectra-timestamp` + HMAC within a 5-minute window | source event ID | credential digest registry |

- Ingress has a 120 req/min limiter (`express-rate-limit`).
- A webhook cannot supply an organisation ID; the tenant is derived from a stored credential or provider identifier.
- Unsupported fields/states fail closed.

### Readiness blocker — Google Workspace / Gmail

Source-level readiness is complete, but a real Google round-trip cannot be verified until the founder configures the provider project and the API deployment. The server fails closed with `GOOGLE_OAUTH_NOT_CONFIGURED` when any required value is missing, which is the correct behaviour.

**Exact minimum founder action:**

1. In Google Cloud Console, select/create the production project and enable the **Gmail API** (`gmail.googleapis.com`).
2. Configure the OAuth consent screen (external or internal as appropriate). Add the scope `https://www.googleapis.com/auth/gmail.readonly`; add the pilot Google accounts as test users if the app is still in testing, or complete verification before opening it to customers. Do not request broader Gmail scopes.
3. Create an OAuth 2.0 **Web application** client and register the exact authorised redirect URI used by the API, for example `https://enerlectra.onrender.com/api/integrations/connections/oauth/google/callback`. The value must match `GOOGLE_REDIRECT_URI` byte-for-byte, including scheme, host, path and absence of a trailing slash.
4. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_REDIRECT_URI` in the Render API service's environment (protected/secret where supported). Redeploy so the process sees them.
5. Verify readiness: open Settings → Connections → Google Workspace, start the OAuth flow from a test organisation, grant only the Gmail read scope, and confirm the callback stores the connection, lists the granted scope, and that the shared workspace exposes Gmail message context only when the actor also has `communication.read`. Revoke access from the Google account and confirm the connection shows revoked/reconnect.

Until steps 1–5 are complete, treat Gmail as **configured in code, not ready in production**. Drive/Sheets remain separate capability decisions; do not advertise them as complete just because Gmail works.

### Findings

- **No high-severity Connected Tools finding.**
- Rate limiting is per-IP at ingress only; provider-level quotas and per-connection backoff are not implemented. Medium operational risk, not a data-isolation break.
- Credential key rotation lacks a key-ID envelope. Low/medium hardening item.

## Ellie and governed execution

### Prompt-injection boundary

- Business records, documents and provider evidence are explicitly labelled untrusted in prompts (`agentRuntimeWorker.ts` lines ~792 and ~1257; `connectedProviderEvidence.ts` uses `UNTRUSTED_EXTERNAL_DATA`).
- Model output is parsed as data (`evidenceAnalysis.ts`), not executed.
- The action registry is fixed in code; unknown step/action types fail closed (`createAgentStepHandlers`, `getCapabilityInvocationForAction`).
- No model-controlled URL fetch, SQL, provider selection or arbitrary function call was found.
- Memory and context are tenant-scoped and covered by boundary tests (`v2-ellie-context-builder`, `ellie-worker-context-boundary`, `ellie-inference-boundary`).
- **Residual:** prompt injection can still influence content/quality and could produce a misleading proposal. Human approval and evidence-backed receipts are the mitigation. No application-level inference quota exists (SEC-008).

### Governed approval and execution

`public.decide_agent_approval()` (migration 100) was reviewed line by line:

- Active actor required (`private.current_actor_id()`).
- Decision restricted to `APPROVED`/`REJECTED`; reason length bounded.
- Approval loaded by ID **and** organisation, with `FOR UPDATE`.
- Active membership and `action.authorize` re-checked in the database.
- Run loaded by ID and organisation; must be `WAITING_APPROVAL`.
- Approval must be `PENDING`; repeated decisions are idempotent/no-op rather than re-executing.
- Separation of duties: decider cannot be the approval requester or the action requester.
- Step must belong to the same tenant/run and be `WAITING_APPROVAL`.
- Expiry moves approval/run/steps to terminal failure.
- Action must still be `PROPOSED`; consequence class must match.
- Decision, action authorization, run/step transition and wakeup insert are one transaction.
- ACL: execute only to `authenticated`; revoked from `PUBLIC`, `anon`, `service_role`.

### Execution integrity

- `private.enforce_action_integrity()` freezes identity, scope, action type, consequence class, requester, idempotency key and target for every update; migration 203 adds `metadata`.
- Action attempts have a unique execution idempotency key and a constrained lifecycle.
- `EXECUTION_UNKNOWN` is a first-class state; reconciliation is required rather than blind retry.
- Receipts are separately verified; a SUCCEEDED replay requires a matching receipt before it is trusted.
- `test/agent-approval-security-contract.test.mjs` asserts the definer/search-path/grants and the API's independent tenant + permission check.
- `test/agent-receipt-verification-route.test.mjs`, `test/ellie-proposal-approval-execution.test.mjs`, `test/agent-runtime-authorization.test.mjs` and the cancellation contract cover the main abuse cases.

### Findings

| ID | Finding | Severity | Status |
|---|---|---|---|
| SEC-004 | `actions.metadata` mutable after approval | Medium | Fix authored |
| SEC-008 | No application-level AI quota/rate limit | Medium | Open |
| — | Prompt injection can influence proposal content | Medium | Accepted with human approval + fixed tools |
| — | Approval RPC definer warning | Info | Documented exception, controls verified |

## Verification status

- Source and schema reviewed.
- The full `npm test` suite passes (761/761) in the clean worktree on 2026-12-04, including the tenant/approval, API-header, CSP and dependency-retirement contracts.
- No live provider OAuth or webhook test was run in this pass; those are covered by the protected authenticated gates and require coordination.
- No production mutation was performed.
