# Enerlectra security, trust and production-hardening assessment

**Assessment date:** 2026-12-04  
**Canonical commit reviewed:** `280dc2fa4` (`origin/main`)  
**Review worktree:** `security/baseline-assessment`  
**Production schema:** unchanged by this assessment  
**Scope:** application server, browser client, Supabase schema/RLS, authentication and sessions, Connected Tools, Ellie and governed execution, CI security gates, dependencies, repository history.

## Purpose and boundaries

This assessment recovers the controls that already exist, tests the claims that matter for tenant isolation and governed execution, and records only corrections that can be reviewed and verified. It deliberately does **not** reopen the completed website release, rewrite Git history, rotate credentials, mutate the production database, or trigger the protected `authenticated-live-gates` job.

The assessment distinguishes four states throughout:

- **Implemented** — the control exists in reviewed source or schema.
- **Tested** — a deterministic regression test exercises it.
- **Deployed** — evidence that the control is present in the running environment.
- **Verified** — an independent observation (live request or database inspection) confirms the deployed behaviour.

No finding is marked resolved unless its verification step passed.

## Overall result

The platform has a strong, deliberately designed core:

- Bearer-token API authentication with server-side tenant resolution on every operational route.
- A single canonical tenant resolver that rejects unauthenticated, inactive, revoked, ambiguous or role-less actors and resolves permissions fresh on every request.
- RLS on all 104 public tables in the production project, with the overwhelming majority of authenticated policies gated by `private.has_org_permission` / `private.is_active_member`.
- A fixed, server-side Ellie tool/action registry; model output cannot name an arbitrary tool, provider, URL or SQL statement.
- A governed action ledger with separation of duties, approval expiry, consequence-class matching, immutable identity and target, idempotency, replay detection and independent receipt verification.
- Signed OAuth state with nonce, expiry and PKCE; AES-256-GCM credential envelopes; signed and replay-protected provider webhooks.

The assessment also confirmed material gaps that are not visible from unit tests:

| ID | Severity | Finding | Status |
|---|---|---|---|
| SEC-001 | Critical | A historical `.env` commit exposes an Anthropic key, two 32-byte wallet private keys, JWT and internal API secrets | Confirmed; rotation and history purge require approval |
| SEC-002 | High (drift risk) | The `actors_update_self` policy permits any column of an actor's own row, so an actor could update its own `status` / `actor_type` through PostgREST and reactivate itself **in any environment whose `public.actors` ACL still carries the migration 001 table-level `UPDATE`** | **Corrected 2026-12-07:** the effective privilege has been column-scoped since migration 022, so this is a drift risk rather than an open canonical gap. Migration 203 reasserts the control; live-verified on test; production application pending founder-approved window |
| SEC-003 | High | RLS tenant helpers do not require the organisation itself to be `ACTIVE`, so direct PostgREST access bypasses the API's suspended-organisation block | Confirmed; fixed in migration 203; live-verified on test; production application pending founder-approved window |
| SEC-004 | Medium | `actions.metadata` remains mutable after approval, weakening parameter binding | Confirmed; fixed in migration 203; live-verified on test; production application pending founder-approved window |
| SEC-005 | Medium | The test project schema has drifted from the repository migrations (trigger ACL and function settings) | Drift repaired on test by migration 203; unreleased branch migration 202 still needs reconciliation; production currently correct |
| SEC-006 | Medium | CSP permits `unsafe-inline` and `unsafe-eval`, while the browser session lives in `localStorage` | Staged fix deployed: `unsafe-eval` removed and framing/object/base/form restrictions added on the app and public site, live-verified in a browser; `unsafe-inline` and `localStorage` remain for a later auth-architecture change |
| SEC-007 | Low | API CORS is `*` and several responses lack platform security headers | Fixed and live: headers present, wildcard CORS removed, metrics/docs fail closed |
| SEC-008 | Medium | No application-level rate limit or quota on AI/expensive endpoints | Deployed: per-IP API/AI limits and per-actor daily AI budget in the running API; regression-covered, not load-tested |
| SEC-009 | Low | A live Supabase **anon** JWT is hard-coded in an unmounted admin page | Removed from tree; anon keys are public by design |
| SEC-010 | Low | Twenty public tables are not `FORCE ROW LEVEL SECURITY` | Confirmed; defence-in-depth only |
| SEC-011 | Info | `private.mark_tenant_aggregate_purge()` has no `search_path` | Reviewed; **false positive** (deliberate per migration 150) |
| SEC-012 | Medium | A 24-char ExchangeRate-API key was hard-coded in a legacy client service | Removed from tree; provider rotation unverified |
| SEC-013 | Medium | A predictable admin key was hard-coded in a legacy test script | Removed from tree; legacy deployment usage unverified |
| SEC-014 | Medium (High for privileged organisation accounts) | No MFA enrolment or step-up authentication | Open; acceptance criteria and release classification recorded |
| SEC-015 | Medium | AI quota is instance-local; no durable organisation-scoped usage accounting | Open; in-process limit is a safety net only |

## Evidence summary

### Authentication and sessions

- The browser uses the Supabase publishable key only (`client/src/lib/supabase.ts`), persists the session in `localStorage`, and sends the access token as a bearer token to the API.
- `server/src/middleware/auth.ts` verifies the token with `auth.getUser`; `server/src/platform/tenant/resolver.ts` then resolves the actor, active membership, active organisation, canonical `membership_roles`, fresh permissions and operating context.
- The resolver rejects `UNAUTHENTICATED`, `ACTOR_NOT_FOUND`, `ACTOR_INACTIVE`, `MEMBERSHIP_NOT_FOUND`, `ORGANIZATION_NOT_FOUND`, `ORGANIZATION_INACTIVE`, `AMBIGUOUS_ORGANIZATION` and `ROLE_NOT_FOUND`.
- Regression coverage: `test/v2-tenant-context.test.mjs` (21 targeted assertions passed on 2026-12-04) and `test/auth-password-policy.test.mjs`.
- Session listing/revocation is implemented in `client/src/components/SecuritySessionsSettings.tsx` and `server/src/routes/organizationSecurity.ts`.
- The sign-in and create-account experience was verified against the public brand system on 2026-12-04: `https://app.enerlectra.com/signin` and `?mode=signup` at 1440, 768, 390 and 320 px render “Welcome back.” / “Create your account.” with correctly associated email and password labels, correct `autocomplete` values, no console/page errors and no horizontal overflow. The page uses the same forest/cream/lime palette, brand mark and “Evidence before action.” operating principle as the public site, so no competing redesign was introduced. Password reset, magic-link and Google entry points remain present; live provider round-trips are covered by the protected gates.

### Route and API authorisation

- Operational routers use `createTenantContextResolver` and either `requirePermission` or an explicit permission check. No operational handler trusts an organisation ID from the request body.
- The public mounts are `/api/health`, `/api/info`, `/api/exchange-rate/:from/:to`, `/api/webhooks/status` and provider ingress at `/api/integrations/*` (signature or verify-token gated). `/metrics` and `/api/docs` now require their bearer tokens and return 404 when unconfigured in production.
- `server/src/routes/protocol.ts` and `system.ts` contain unauthenticated handlers but are **not mounted** in `server/src/index.ts`; they are dead code, not reachable exposure. The unmounted simulation route has been deleted.
- CORS now uses an explicit `ALLOWED_ORIGINS`/`CORS_ORIGINS` allowlist. The production app calls the API through the `app.enerlectra.com` Vercel rewrite, so it is same-origin and does not depend on CORS. Direct browser calls from unlisted origins are refused.
- **Post-deployment live verification (2026-12-04, 19:04 UTC):** `https://enerlectra.onrender.com` no longer sends `X-Powered-By` or `Access-Control-Allow-Origin: *`; a request with `Origin: https://evil.example` receives no CORS grant, and `/metrics` and `/api/docs` return 404. `https://app.enerlectra.com/api/health` returns 200 through the same-origin proxy. Both `https://app.enerlectra.com` and `https://enerlectra.com` serve the hardened CSP without `unsafe-eval`, and both rendered at 1440 and 390 px with no console or page errors. The production **database** is still at migration 202; schema hardening awaits the approved window.

### Database and tenant isolation

- Production inventory: 104 public tables, RLS enabled on all; 147 policies. The vast majority of authenticated policies call `private.has_org_permission` or `private.is_active_member`.
- Tables with RLS but no authenticated policies (`ellie_conversations`, `organization_invitations`, `field_service_completion_reports`, etc.) are intentionally service-role-only.
- `public.capture_capability_operation_event()` is a trigger function. Production ACL is `postgres`/`service_role` only; the test project's wider grant was drift. Migration 203 re-asserts the revoke and pins `search_path=pg_catalog`; the test project now matches.
- `private.mark_tenant_aggregate_purge()` deliberately omits `search_path`. Migration 150 explains that a function-level `search_path` would restore configuration on exit and discard the transaction-local purge marker before FK cascades. All references are schema-qualified. **Not a finding.**

### Governed execution and Ellie

- `private.enforce_action_integrity()` freezes organisation, work item, scope, action type, consequence class, requester, idempotency key and target. Migration 202 adds `metadata`.
- `public.decide_agent_approval()` enforces: active actor, tenant-bound approval and run, `action.authorize`, pending approval, waiting run, separation of duties (decider ≠ requester), step/run/tenant binding, expiry, consequence-class match, and a single transaction. ACL: `authenticated` only.
- The worker registry is fixed in code (`createAgentStepHandlers`); unknown action types fail closed. Approval is not completion; execution and receipt are separate.
- External and model output is framed as untrusted (`agentRuntimeWorker.ts` observation/document prompts; `evidenceAnalysis.ts` parses model output as data).
- Remaining exposure: `actions.metadata` was editable after approval (SEC-004); no application-level inference quota (SEC-008).

### Connected Tools

- OAuth start uses a signed state containing connection, organisation, nonce and expiry; the nonce is stored and consumed once; PKCE verifier is encrypted at rest (`integrationConnections.ts`, `googleWorkspaceAdapter.ts`).
- Credentials are encrypted with AES-256-GCM, a random 96-bit IV and auth tag; the key is validated to 32 bytes (`integrationCredentialVault.ts`).
- Webhooks verify provider signatures with timing-safe comparisons; Lenco events are deduplicated by provider reference + event; WhatsApp validates `X-Hub-Signature-256` and resolves tenant identity only from the configured phone/WABA, never from the payload.
- Unknown or unsupported provider callbacks return 503 rather than acknowledging and losing data.

### Dependencies and CI

- `npm audit` on 2026-12-04: root, `client` and `enerlectra-core` all report **0** vulnerabilities (including the previously documented picomatch advisory path, now clear).
- `scripts/ci/npm-audit-gate.mjs` is the only dependency gate.
- `scripts/ci/frontend-security-gate.mjs` scans frontend source and production bundles for private `VITE_` names, known secret patterns, service-role JWTs and source maps. It does **not** scan Git history or the server/CI configuration.
- Pipeline #4634 on `280dc2fa4`: `client-checks`, `core-checks`, `root-tests` succeeded; `security-audit` was created; `authenticated-live-gates` is manual with `allow_failure: false`. It was not triggered or bypassed during this assessment.

## Corrections authored on this branch

1. `supabase/v2/migrations/203_tenant_access_hardening.sql`
   - Requires `organizations.status = 'ACTIVE'` in `private.is_active_member` and `private.has_org_permission`.
   - Revokes blanket self-update on `public.actors`; grants only `display_name`, `email`, `phone`.
   - Freezes `actions.metadata` in `private.enforce_action_integrity`.
   - Re-asserts the trigger-function execution revoke.
2. `server/src/index.ts`
   - Disables `X-Powered-By`.
   - Adds `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy` and conditional HSTS.
3. `vercel.json`, `client/vercel.json` and `website/vercel.json`
   - Removed `unsafe-eval`, restricted object/base/form/framing, and aligned Meta/Lenco origins. `website/vercel.json` is the config that actually reaches `enerlectra.com`, because the `client` Vercel project builds `website/`. `script-src 'unsafe-inline'` remains only for third-party bootstrapping; a nonce/hash policy is still required.
4. Retired runtime and architecture
   - Deleted the unmounted simulation controller/router.
   - Removed `@anthropic-ai/sdk`, `ethers` and all Hardhat/Web3 packages from the root dependency graph.
   - Deleted the smart-contract sources, tracked Hardhat artefacts, `hardhat.config.cjs`, Solidity cache, legacy Hardhat deployment scripts, the Anthropic simulation guide, the obsolete Mumbai/Railway/SQLite setup guide and the inert Anthropic/simulation backups.
   - Removed `ANTHROPIC_API_KEY` from `docker-compose.yml`; retained the community participation agreement, supported Lenco payments and migration history.
5. `test/tenant-access-hardening-contract.test.mjs`, `test/api-security-headers-contract.test.mjs`, `test/security-tooling-contract.test.mjs` and the `npm test` list.
   - Static contract tests for every schema hardening above, API header/CORS/diagnostics/rate-limit behaviour, CSP restrictions and the retired dependency absence.
6. `docs/security/sql/203_preflight_capture.sql` and `docs/security/sql/203_post_deploy_verify.sql`
   - Read-only preflight capture and eleven post-deploy assertions. The assertions currently pass 11/11 on the test project and fail exactly the four expected checks on production (203 absent, helpers without the organisation join, metadata not frozen).

**Verification performed:** the full `npm test` suite passes (761/761), and both `npm run typecheck:server` and `npm run typecheck:client` pass. Migration 203 was applied to the designated test project on 2026-12-04 and live adversarial checks passed: suspended-actor lifecycle writes and suspended-organisation reads/reactivation were denied; action metadata/target/consequence rewrites were rejected; authorised execution transitions succeeded; trigger ACL is `postgres`/`service_role` with `search_path=pg_catalog`. Synthetic fixtures were removed. The exposed Amoy key was checked read-only: it holds only valueless testnet tokens and `DEFAULT_ADMIN_ROLE` on three Amoy contracts, with 0 POL on Polygon mainnet, so no mainnet rescue is required. The API and both Vercel sites are deployed and live-verified (headers, diagnostics, CORS and rendered pages at 1440/390 px). The production database remains at migration 202; applying 203 is the remaining production change and requires the founder-approved window.

## Remaining founder / owner approvals

1. Rotate every credential exposed by commit `63fe2ec705b8` (Anthropic, wallet keys, JWT secret, internal API key, mobile-money credentials) before any history rewrite.
2. Approve a coordinated history purge/force-push and branch cleanup; this assessment did not rewrite history.
3. Approve a production migration window for migration 203 (test project already applied and live-verified).
4. Approve the remaining CSP nonce/hash and httpOnly-session migration; the deployed CSP no longer allows `unsafe-eval`, but `unsafe-inline` remains.
5. Coordinate the manual `authenticated-live-gates` run with the operational programme; do not bypass it.
6. Restore Render access: the local Render API credential returns `401`. Create a new key at https://dashboard.render.com/u/settings#api-keys, update the MCP `Authorization` header, select the correct workspace, and only then complete inventory/decommissioning.
7. Configure Google Workspace/Gmail if it is to be part of the release: enable the Gmail API, consent screen and redirect URI, set the three `GOOGLE_*` values in Render, and run a real grant/revoke round-trip.
8. Confirm the MFA and durable-quota roadmap classifications (commercial conditions, not demo blockers) and schedule them with the product programme.

The CI scanners are green on merge pipelines #4677 (security remediation) and #4681 (website CSP). `dependency-vulnerability-scan` is advisory only because the shared runner intermittently runs out of disk; repeated runs proved it passes when capacity allows. `npm audit` remains the required gate.

## Not claimed

- This assessment does not claim the platform is "secure" or "fully hardened".
- It does not claim real-device QA, production RLS mutation, credential rotation or history cleanup.
- Lab-only website performance evidence is unchanged and out of scope.
