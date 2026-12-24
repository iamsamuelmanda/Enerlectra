# Security control inventory

**Baseline:** `origin/main` @ `280dc2fa4` (2026-12-04)  
**Legend:** I = implemented in reviewed source/schema; T = deterministic test; D = observed in the deployed environment; V = independently verified by live observation. "Gap" means the control is partial or absent.

## Identity and session

| Control | Evidence | State |
|---|---|---|
| Supabase Auth is the only password/session system | `client/src/lib/supabase.ts`, no server password store | I, D |
| Password policy: 12 chars, upper/lower/digit/symbol | `client/src/lib/password-policy.ts`, `test/auth-password-policy.test.mjs` | I, T |
| Access token verified server-side on every request | `server/src/middleware/auth.ts` (`auth.getUser`) | I |
| Session persisted in browser `localStorage` | `client/src/lib/supabase.ts` | I, D (also SEC-006) |
| Session listing and revocation | `client/src/components/SecuritySessionsSettings.tsx`, `server/src/routes/organizationSecurity.ts` | I |
| Session revocation events retained | `organizationSecurity` + `user_session_revocations` policies | I |
| Multi-factor authentication | No enrolment/step-up flow found; sessions expose `aal`/`has_mfa_factor` but nothing enforces AAL2. Acceptance criteria recorded as SEC-014 | **Gap** |
| CSRF middleware | `server/src/middleware/csrf.ts` exists but is not mounted; bearer auth makes CSRF largely inapplicable | Reviewed, not a defect |
| Rate limiting on auth | Delegated to Supabase Auth defaults | I (external) |

## Tenant resolution and authorisation

| Control | Evidence | State |
|---|---|---|
| Single canonical resolver | `server/src/platform/tenant/resolver.ts` | I, T |
| Rejects inactive actor / membership / organisation | resolver error codes | I, T |
| Fresh permissions on every request | resolver queries `role_permissions` each time | I, T |
| Canonical `membership_roles`, not legacy `memberships.role_id` | resolver + `test/v2-tenant-context.test.mjs` | I, T |
| Organisational boundary from header, membership-verified | resolver; `x-organization-id` only selects among the actor's memberships | I, T |
| Route-level permission checks | `requirePermission` / `canManage` across `server/src/routes/*.ts` | I |
| Service role never trusts request tenant | service-role routes resolve tenant first | I |
| RLS requires active organisation | **Before migration 203: no** (SEC-003) | Gap → fix authored |

## Database and RLS

| Control | Evidence | State |
|---|---|---|
| RLS enabled on all public tables | production inventory: 104/104 | D, V |
| Authenticated policies scoped to tenant membership | `pg_policies` inspection; `private.has_org_permission` / `is_active_member` | D, V |
| Service-role-only tables have no authenticated policies | policy inventory | D, V |
| `SECURITY DEFINER` functions use empty/qualified `search_path` | 67-function audit; one documented exception | D, V |
| Trigger functions not executable by API roles | production ACL; migration 203 re-asserts | D, V |
| `FORCE ROW LEVEL SECURITY` on sensitive tables | 20 tables not forced (SEC-010) | Partial |
| Append-only evidence/action history | immutability triggers (`reject_agent_evidence_mutation`, `reject_capability_operation_event_mutation`) | I, D |
| Actor lifecycle not self-editable | Column-scoped `UPDATE` on `public.actors` since migration 022; migration 203 reasserts it; production ACL confirmed column-scoped on 2026-12-04 (SEC-002, corrected 2026-12-07) | I — canonical control, drift risk tracked |
| Action execution contract immutable | target/identity frozen; `metadata` frozen by migration 203 (SEC-004) | I → hardened |

## Governed execution and approvals

| Control | Evidence | State |
|---|---|---|
| Fixed server-side action adapter registry | `createAgentStepHandlers`, `agentActionAdapters.ts` | I, T |
| Model cannot select tools/providers/URLs | no model-controlled dispatch; fixed adapters | I, T |
| Approval is human, tenant-bound, permission-checked | `decide_agent_approval` (migration 100) | I, T |
| Separation of duties | approver ≠ approval requester ≠ action requester | I, T |
| Approval expiry and consequence match | RPC checks | I, T |
| Approval replay / duplicate decision | `status='PENDING'` + row lock + dedup wakeup key | I, T |
| Execution idempotency | `execution_idempotency_key`, attempt uniqueness, replay lookup | I, T |
| Uncertain outcome/reconciliation | `EXECUTION_UNKNOWN` transitions, receipt verification | I, T |
| Independent receipt verification | `test/agent-receipt-verification-route.test.mjs`, receipt RPCs | I, T |
| Changed parameters after approval | target immutable; `metadata` now frozen | I → hardened |
| Revoked permission at execution time | RPC re-checks permission/active membership | I, T |

## Connected Tools

| Control | Evidence | State |
|---|---|---|
| OAuth state signed, expiring, nonce-bound | `integrationConnections.ts` `signOAuthState` / `verifyOAuthState` | I, T |
| State replay rejected | stored pending nonce + consumed once | I, T |
| PKCE for Google Workspace | encrypted `code_verifier`, token exchange | I |
| Credentials encrypted at rest | AES-256-GCM, random IV, auth tag, 32-byte key | I, T |
| Credentials never returned to browser | connection list excludes ciphertext | I |
| Provider webhook signature verification | Lenco HMAC, WhatsApp `X-Hub-Signature-256` | I, T |
| Replay/dedup | source event ID uniqueness / inbox | I, T |
| Tenant resolved from credential/phone, not payload | `trustedConnectorRegistry.ts`, WhatsApp phone/WABA lookup | I, T |
| Unsupported payment callbacks fail closed | 503 handlers in `server/src/index.ts` | I, D |
| Per-webhook rate limit | `express-rate-limit` on ingress | I, T |
| Global API and AI rate limits | `express-rate-limit` on `/api` and `/api/intelligence` | I, T |
| Durable organisation usage/quota | Not implemented; the daily AI budget is `RateLimiterMemory` and resets per instance/restart. Acceptance criteria recorded as SEC-015 | **Gap** |

## Ellie / AI boundary

| Control | Evidence | State |
|---|---|---|
| External data framed as untrusted | document/observation prompts in `agentRuntimeWorker.ts` | I |
| Model output parsed as data | `evidenceAnalysis.ts` | I, T |
| Prompt-injection regression coverage | Ellie boundary/benchmark tests | I, T |
| Memory/context tenant-scoped | resolver + RLS + context builder tests | I, T |
| Model/provider allowlist | inference adapter + council tests | I |
| Per-actor daily inference budget | instance-local `rate-limiter-flexible`; provider quota authoritative | I, T (SEC-008) |
| Evidence provenance/source trust labels | `connectedProviderEvidence.ts` (`UNTRUSTED_EXTERNAL_DATA`) | I |

## Platform and deployment

| Control | Evidence | State |
|---|---|---|
| Frontend CSP | `vercel.json` (app), `client/vercel.json`, `website/vercel.json` (public site); `unsafe-eval` removed, object/base/form/framing locked | D, V (served headers and live browser at 1440/390); `unsafe-inline` remains (SEC-006 staged) |
| HSTS at edge | Vercel responses | D, V |
| API security headers | `server/src/index.ts` middleware, before body parsing | I, D, T, V (live Render API) |
| CORS allowlist | explicit `ALLOWED_ORIGINS`/`CORS_ORIGINS`; provider callbacks are server-to-server | I, D, T, V (no grant to a disallowed origin); SEC-007 |
| Diagnostics access | `/metrics` and `/api/docs` bearer-token gated; 404 when unconfigured in production | I, D, T, V (both return 404 live) |
| No stack traces in API errors | handlers return generic codes; `/api/health` minimal | I, D |
| No secrets/tokens in logs | grep of logger/console calls | I |
| Dependency audit | `npm audit` gate, 0 findings | I, T, V |
| Frontend secret/bundle scan | `frontend-security-gate.mjs` | I, T |
| Git-history secret scan | Gitleaks job scans pipeline commits; custom admin-key rule | I, T |
| SAST / dependency scan | Semgrep ERROR gate; Trivy HIGH/CRITICAL lockfile gate | I, T |
| DAST | manual main-only ZAP baseline; `DAST_ALLOWED_HOST` equality plus explicit production-host refusal | I, T |
| Protected live gates | `.gitlab-ci.yml` `authenticated-live-gates`, manual, `allow_failure:false` | I, D |

## Deployment inventory observed read-only (2026-12-04)

| Platform | Observation | Consequence |
|---|---|---|
| Vercel team `samuel-mandas-projects` | Project `enerlectra` (Vite) owns `app.enerlectra.com` and `enerlectra.vercel.app`; project `client` owns `enerlectra.com`, `www.enerlectra.com` (308 → apex) and `client-alpha-seven-51.vercel.app` | Root `vercel.json` applies to the app host. The `client` project builds `website/`, so `website/vercel.json` — not `client/vercel.json` — is the config that reaches `enerlectra.com`. Both are hardened and were verified live after deployment. |
| Vercel | `ssoProtection` is enabled for all deployments except custom domains; password protection is off | Preview deployments are protected; the custom-domain production app is public as intended. |
| Render | The configured MCP credential returns `401 Unauthorized` from `https://api.render.com/v1/owners`; `list_workspaces` also returns `unauthorized`; no Render CLI is installed | Render service/env inventory and decommissioning remain blocked on founder access. This cannot be repaired from the repository: create a new API key at `https://dashboard.render.com/u/settings#api-keys`, update the `Authorization` header for the `render` MCP entry, restart the client, then select the workspace. Do not guess service IDs or mutate Render. |
| Supabase | Production project `supabase-canonical` and test project `supabase-test` are separate; production is at migration `202`, the test project is a moving verification environment (`203`–`207`) | The hardened application code is deployed and works against 202. Production migration 203 is prepared but not applied; see the database assessment for the coordinated sequence. |
| Obsolete providers | Anthropic and blockchain/smart-contract components are retired; no mainnet assets exist | Removal is code/dependency-only; no on-chain migration or production data rewrite is required. |

## Assessed and rejected as findings

- **`private.mark_tenant_aggregate_purge` without `search_path`** — deliberate. Migration 150 removes it because `SET search_path` restores configuration on function exit and would clear the transaction-local purge marker before FK cascades. References are fully qualified.
- **`capture_capability_operation_event` executable on the test project** — repository migration 177 revokes it and production has the correct ACL. Test-project drift, tracked as SEC-005, not a production vulnerability.
- **Unmounted `protocol.ts` / `system.ts`** — not reachable; dead-code cleanup, not an exposure. The unmounted simulation route was deleted and the Anthropic/ethers runtime dependencies were removed.
- **Unused CSRF middleware** — bearer-token API, no cookie-authenticated state-changing routes.
- **`npm audit` picomatch advisory** — no longer present in the 2026-12-04 audit.
