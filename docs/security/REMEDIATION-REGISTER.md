# Risk-ranked remediation register

**Date:** 2026-12-04  
**Baseline:** `origin/main` @ `8470a1fbf` (assessment began at `280dc2fa4`; the branch was reconciled without force-pushing shared history)  
**Branch:** `security/baseline-assessment`  
**Verification states:** implemented / tested / deployed / independently verified. No item is marked resolved without all applicable states.

## Ranked register

### SEC-001 — Historical `.env` credential exposure

| Field | Detail |
|---|---|
| Component | Repository history / secrets |
| Evidence | Commit `63fe2ec705b8`; `.env` blob present in the shared object database and reachable from `origin/compyle/*` and `origin/dependabot/*`; not an ancestor of `origin/main` |
| Root cause | `.env` was committed once and later removed from the tree without rotating the values; CI only scans frontend bundles |
| Preconditions | Access to the repository, a clone, or a branch containing the commit |
| Impact | Anthropic spend/data exposure, wallet theft, JWT/internal API/mobile-money compromise |
| Severity | **Critical** |
| Existing mitigation | `.env` is now ignored and untracked; values are not in the current tree |
| Remediation | Rotate every exposed value first; move wallet funds; then purge history and cached objects with coordinated force-push; add a history secret scanner |
| Regression test | CI secret-history job (to be added) with an allowlist for vendor fixtures |
| Verified | **Partially contained, not purged.** Anthropic key inactive (401); mainnet wallets empty; Amoy wallet is testnet-only but retains `DEFAULT_ADMIN_ROLE` on three valueless test contracts (see credential register). JWT, internal API and legacy mobile-money values remain unverified. History still contains the blob. |
| Owner approval | Required for rotation order, optional testnet role renunciation, force-push and branch cleanup. No mainnet fund movement is required. |

### SEC-002 — Actor self-reactivation / self-role mutation

| Field | Detail |
|---|---|
| Component | Database RLS / `public.actors` |
| Evidence | The RLS policy `actors_update_self` (migration 025) permits any column of the actor's own row. The **effective** privilege is narrower: migration 022 revoked the table-level `UPDATE` on `public.actors` and granted `UPDATE (display_name, email, phone)` instead, and migration 023 revoked the table-level `INSERT`. The read-only production inspection on 2026-12-04 confirmed production already held no table-level `UPDATE`, with column grants limited to the three profile columns. |
| Root cause | The original finding was derived from migration 001 in isolation, which mis-stated the effective privilege. The residual issue is a **drift risk**: the policy still permits any column, so the control depends entirely on the column-level grant being present in every deployed environment. |
| Preconditions | A deployment whose `public.actors` ACL still carries the table-level `UPDATE` from migration 001, **and** a valid Supabase session for a suspended actor. Neither holds in the canonical schema or in the dated production observation. |
| Impact | In such a deployment only: regained access to every tenant with an active membership; possible `actor_type` confusion. |
| Severity | **High** as a drift risk. The canonical control already exists, so this is not an open canonical gap. |
| Existing mitigation | Migration 022's column-scoped grant, present throughout the canonical history and confirmed by the dated production inspection; membership revocation still blocks; the resolver requires an active actor |
| Remediation | Migration 203 **reasserts** the control: revoke table `UPDATE`, grant only `display_name, email, phone`; do not grant lifecycle/identity columns. It must not be recorded as the closure of a canonical gap. |
| Regression test | `test/tenant-access-hardening-contract.test.mjs`; `test/migration-203-detection-control.test.mjs` derives the effective privilege by replaying the ordered grant/revoke chain and proves the baseline was already column-scoped |
| Verified | **Canonical control confirmed; reassertion verified on the test project 2026-12-04.** Live `authenticated` request as a suspended actor: `UPDATE status` rejected with `permission denied for table actors`; `UPDATE actor_type` rejected; `UPDATE display_name` succeeded. Profile `email` change did not alter the verified `auth.users.email`. Fixtures removed. **Not deployed to production.** |
| Owner approval | Production migration window, to record the reassertion rather than to close a new gap |

### SEC-003 — RLS ignores organisation status

| Field | Detail |
|---|---|
| Component | `private.is_active_member`, `private.has_org_permission` |
| Evidence | Function bodies do not join `organizations`; API resolver does block inactive organisations |
| Root cause | RLS was written against membership/actor state only; organisation lifecycle added later at the API layer |
| Preconditions | Valid member token; suspended/archived organisation; direct PostgREST access |
| Impact | Continued tenant read/write after organisation suspension/archival |
| Severity | **High** |
| Existing mitigation | API routes deny access (resolver), but PostgREST bypasses the API |
| Remediation | Migration 203 adds `organizations.status = 'ACTIVE'` to both helpers |
| Regression test | `test/tenant-access-hardening-contract.test.mjs`; live RLS test performed |
| Verified | **Applied to test project 2026-12-04.** Live `authenticated` request as an active actor: active organisation visible; suspended organisation returned 0 rows and helper result false; suspended organisation owner could not self-reactivate (`0` rows); `service_role` recovery update succeeded. **Not deployed to production.** |
| Owner approval | Product confirmation of suspended-organisation behaviour; production migration window |

### SEC-004 — Action metadata mutable after approval

| Field | Detail |
|---|---|
| Component | `public.actions`, `private.enforce_action_integrity` |
| Evidence | 199 trigger freezes target but not `metadata`; `actions_update_operator` permits updates by `action.create`/`action.authorize`/`work.execute` |
| Root cause | Immutability list omitted `metadata` |
| Preconditions | Authenticated member with one of the action permissions |
| Impact | Corrupt/clear the capability invocation binding; future risk if metadata carries parameters. Target remains immutable, limiting current impact |
| Severity | **Medium** |
| Existing mitigation | `hasCapabilityInvocationBinding` rejects mismatched capability/operation/version; target frozen |
| Remediation | Migration 203 freezes `metadata` |
| Regression test | `test/tenant-access-hardening-contract.test.mjs` |
| Verified | **Applied to test project 2026-12-04.** Live authenticated updates changing `metadata`, `target` or `consequence_class` after proposal/authorisation were rejected with `AUTHORIZED_ACTION_FIELDS_IMMUTABLE`; authorised `PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED` transitions succeeded; terminal mutation rejected with `ACTION_TERMINAL_IMMUTABLE`. **Not deployed to production.** |

### SEC-005 — Test-project schema drift

| Field | Detail |
|---|---|
| Component | Test Supabase project |
| Evidence | Test `capture_capability_operation_event` grants `PUBLIC`/`anon`/`authenticated`; production grants only `postgres`/`service_role`; test migration names `173/174` vs repository `176/177` |
| Root cause | Test project applied an earlier draft migration set; no drift check in CI |
| Preconditions | Reliance on the test project for security verification |
| Impact | False confidence; controls present in the repository may not be exercised by the test environment |
| Severity | **Medium (assurance)** |
| Existing mitigation | Production ACL is correct; trigger functions cannot be called directly |
| Remediation | Migration 203 repairs the `capture_capability_operation_event` ACL/search_path drift on the test project. The unreleased branch migration `202_customer_import_execution_and_recovery` remains recorded in the test project and must be reconciled through the owning branch, not replayed or deleted. Add a schema-drift check in CI. |
| Regression test | Compare function ACLs/settings and migration versions between repo and test |
| Verified | **Partially repaired 2026-12-04.** Test project now has `capture_capability_operation_event` ACL `postgres, service_role` and `search_path=pg_catalog`; helper functions include organisation status; action trigger freezes `metadata`. Remaining drift: test history contains unreleased `202_customer_import_execution_and_recovery`. |

### SEC-006 — CSP permits `unsafe-inline`/`unsafe-eval`; token in `localStorage`

| Field | Detail |
|---|---|
| Component | Frontend CSP, browser session storage |
| Evidence | `vercel.json` and `client/vercel.json` CSP; `client/src/lib/supabase.ts` uses `localStorage` |
| Root cause | CSP written for legacy inline/eval dependencies; session persistence choice |
| Preconditions | XSS or malicious script execution in the app origin |
| Impact | Session token theft and full account access |
| Severity | **Medium** |
| Existing mitigation | React output escaping; no source maps in production; CSP still blocks external script origins |
| Remediation | Staged CSP hardening in `vercel.json` and `client/vercel.json`: removed `unsafe-eval`; added `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'` and `upgrade-insecure-requests`; aligned Facebook/Lenco origins. `script-src 'unsafe-inline'` is retained for the Meta SDK/third-party bootstrapping and must be replaced by a nonce/hash policy in a later stage. Session storage remains `localStorage`; moving to httpOnly cookies requires a coordinated auth-architecture change and is not part of this security branch. |
| Regression test | CSP header inspection + Playwright against the deployed app with the hardened CSP response header injected |
| Verified | **Implemented + browser-tested on the live app 2026-12-04.** Hardened CSP injected on `https://app.enerlectra.com/signin` at 1440 and 390 px: page rendered “Welcome back.” with both inputs, no console errors, no horizontal overflow, and one benign `script-src eval` report from Supabase's `Function('')` capability probe (caught inside its own try/catch). Not deployed. |

### SEC-007 — Permissive CORS and missing API headers

| Field | Detail |
|---|---|
| Component | `server/src/index.ts` |
| Evidence | `app.use(cors())`; live `access-control-allow-origin: *`; API responses lacked `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS; `X-Powered-By: Express`; `/metrics` and `/api/docs` public |
| Root cause | Default Express/CORS setup; no security-header middleware |
| Preconditions | Malicious site (for CORS) or information gathering |
| Impact | Low with bearer tokens (no ambient credentials); information disclosure from docs/metrics |
| Severity | **Low** |
| Existing mitigation | Bearer auth, no cookie session, Vercel HSTS on the frontend |
| Remediation | Headers + `x-powered-by` disabled in source; explicit CORS allowlist with `ALLOWED_ORIGINS`/`CORS_ORIGINS` (defaults to `enerlectra.com`/`www`); `/metrics` and `/api/docs` token-gated and fail closed (404) in production when no token is configured |
| Regression test | `test/api-security-headers-contract.test.mjs` (header ordering, HSTS condition, explicit CORS allowlist, diagnostics gating, rate limits) |
| Verified | **Implemented + static-tested**; not deployed. Provider callbacks are server-to-server and unaffected; test with a real browser and a disallowed origin before enforcing in production |

### SEC-008 — No application-level AI/expensive-endpoint quota

| Field | Detail |
|---|---|
| Component | Ellie/inference routes, transcription, provider calls |
| Evidence | Only `integrationIngress` uses `express-rate-limit`; dedicated rate-limit libraries are dependencies but unused |
| Root cause | Upstream provider limits relied upon |
| Preconditions | Valid account with `recommendation.generate` |
| Impact | Cost abuse, provider quota exhaustion, degraded service |
| Severity | **Medium** |
| Existing mitigation | Permission checks; upstream 429 mapping |
| Remediation | Per-IP global API limit (300/min) and AI route limit (20/min), plus a per-actor daily AI budget (200/day, instance-local) configurable through `API_RATE_LIMIT_PER_MINUTE`, `AI_RATE_LIMIT_PER_MINUTE` and `AI_DAILY_QUOTA_PER_ACTOR`. Upstream provider quota remains authoritative. |
| Regression test | Static contract in `test/api-security-headers-contract.test.mjs`; integration test with a fake clock still required |
| Verified | **Implemented + static-tested**; not deployed. Instance-local counters reset on restart and must be paired with provider budget alerts. |

### SEC-009 — Hard-coded anon JWT in unmounted admin page

| Field | Detail |
|---|---|
| Component | `server/src/admin/index.html` |
| Evidence | Project URL + JWT with decoded `role=anon` |
| Root cause | Legacy static admin page |
| Preconditions | Access to the repository/bundle |
| Impact | Low; anon keys are public by design and RLS-protected. Risk arises only if replaced with a service-role key |
| Severity | **Low** |
| Remediation | Removed the unmounted `server/src/admin/index.html` and `backup.html`; the runtime boundary test now asserts they stay absent |
| Regression test | `test/v2-runtime-boundary.test.mjs` absence assertions |
| Verified | **Removed in repository**; not deployed. No runtime reference existed. |

### SEC-010 — Tables without FORCE RLS

| Field | Detail |
|---|---|
| Component | 20 public tables |
| Evidence | `pg_class.relforcerowsecurity = false` |
| Root cause | Default table creation; service-role bypass intentional |
| Impact | No direct authenticated bypass; owner/definer bypass risk |
| Severity | **Low (defence in depth)** |
| Remediation | Enable FORCE RLS on tenant tables after confirming service-role/owner jobs |
| Regression test | Schema assertion |
| Verified | **Open** |

### SEC-011 — `mark_tenant_aggregate_purge` search_path

| Field | Detail |
|---|---|
| Component | `private.mark_tenant_aggregate_purge` |
| Evidence | `proconfig = (none)`; migration 150 deliberately removes the setting |
| Root cause | `SET search_path` restores configuration on exit and would discard the transaction-local purge marker |
| Impact | None; references are fully qualified; `private` schema is not usable by API roles |
| Severity | **Info / false positive** |
| Action | Retain as a documented exception; no change |

### SEC-012 — Hard-coded ExchangeRate-API key (legacy client service)

| Field | Detail |
|---|---|
| Component | Legacy `client/src/services/exchangeRate.ts` |
| Evidence | 24-character hexadecimal key committed at `b70736ab7`; removed by `d5da3b9d9`; not in the current tree |
| Root cause | Provider key embedded in client code instead of environment configuration |
| Preconditions | Repository/history access; valid provider key |
| Impact | Provider quota/account abuse |
| Severity | **Medium** |
| Existing mitigation | File removed; current server reads `EXCHANGE_RATE_API_KEY` from env and falls back |
| Remediation | Delete/rotate the legacy key at ExchangeRate-API; verify usage |
| Regression test | Gitleaks pipeline scan; current-tree absence |
| Verified | **Removed from tree**; provider rotation unverified |
| Owner approval | Founder console check and rotation |

### SEC-013 — Predictable hard-coded admin key in a legacy test script

| Field | Detail |
|---|---|
| Component | `fixed-test.ps1` (legacy PowerShell test) |
| Evidence | Hard-coded `enerlectra_<environment>_<date>` admin key; low entropy; not detected by the default Gitleaks rules |
| Root cause | Predictable demo key committed to a test script |
| Preconditions | Repository read access; surviving legacy admin endpoint |
| Impact | Admin authentication if a legacy deployment still honours the value |
| Severity | **Medium** |
| Existing mitigation | Current server does not mount the `/api/v1` admin routes |
| Remediation | Script now reads `ADMIN_API_KEY` from the environment; custom Gitleaks rule added; verify no surviving deployment uses the value |
| Regression test | `test/security-tooling-contract.test.mjs`; Gitleaks custom rule |
| Verified | **Removed from tree**; legacy deployment usage unverified |
| Owner approval | Founder search of deployment/CI variables and legacy services |

### SEC-014 — No MFA enrolment or step-up authentication

| Field | Detail |
|---|---|
| Component | Supabase Auth, sign-in/settings UI, privileged API routes |
| Evidence | `CONTROL-INVENTORY.md` records no enrolment/step-up flow; sessions expose `aal`/`has_mfa_factor` but nothing enforces AAL2; password policy is the only authentication factor |
| Root cause | MFA was never implemented after Supabase Auth adoption |
| Preconditions | Password compromise, phishing or credential stuffing |
| Impact | Full organisation access with the victim's role, including `action.authorize`, member management and Connected Tools |
| Severity | **Medium now; High for organisation accounts with financial or execution authority** |
| Existing mitigation | 12-character mixed password policy, session listing/revocation, server-side permission checks, no persistent cookies |
| Remediation | Supabase TOTP enrolment with recovery codes; organisation policy to require MFA for privileged roles; server-side AAL2 (step-up) enforcement before high-consequence approvals/execution and before credential/connection changes |
| Acceptance criteria | 1) Enrol, verify, unenrol and recovery-code flows work; 2) a user with `aal1` is denied on protected routes with `MFA_REQUIRED`/`STEP_UP_REQUIRED`; 3) `aal2` succeeds; 4) revocation and session listing reflect the factor state; 5) policy is organisation-scoped and auditable; 6) tests cover aal1 denial, aal2 success, recovery and revocation |
| Classification | **Commercial-release condition** for customer organisations (required before onboarding organisations that can authorise actions or connect financial providers). Not a blocker for a founder-controlled demo. Step-up on every approval is a subsequent refinement; start with privileged roles and high-consequence actions. |

### SEC-015 — Instance-local AI quota; no durable organisation-scoped usage accounting

| Field | Detail |
|---|---|
| Component | `server/src/index.ts` (`RateLimiterMemory`), future usage metering |
| Evidence | The per-actor daily AI budget is in-process; each instance and restart has its own counter; no usage rows are persisted |
| Root cause | Quota was added as an emergency cost bound, not as an accounting system |
| Preconditions | Multiple API instances, restarts, or provider retries |
| Impact | Effective quota is multiplied by instance count and resets on deploy; no auditable organisation consumption; provider spend can exceed the intended cap |
| Severity | **Medium** |
| Existing mitigation | Per-IP and per-actor minute limits; upstream provider quota remains authoritative |
| Remediation | Add a durable, organisation-scoped usage ledger and atomic quota RPC; the API checks and increments before a provider call, records actual usage afterwards, and reconciles provider-reported tokens. Do **not** add tariffs, invoices or a Billing & Usage redesign in this security workstream |
| Acceptance criteria | 1) `organization_id` is taken from the resolved tenant context, never the request body; 2) a unique `(organization_id, actor_id, metric, period_start)` key makes increments idempotent; 3) check-and-increment is atomic under concurrent requests from two instances; 4) the ledger is append-only or auditable and service-role only; 5) provider errors/retries do not double-charge; 6) quota failure is explicit and observable; 7) retention and organisation-level reporting have a defined owner; 8) tests prove two concurrent clients cannot exceed the shared limit |
| Classification | **Commercial-release condition for multi-instance scale**; not a demo blocker. The current in-process limit remains a valid safety net until the ledger lands. |

**Future ledger contract (design only — no tariffs, invoices or Billing UI in this workstream).** The ledger must be owned by the organisation resolved by the canonical tenant resolver, never by a request body field. A viable shape is:

- `public.usage_events` — append-only: `id`, `organization_id`, `actor_id`, `metric` (for example `ai.tokens.input`, `ai.requests`), `quantity` numeric, `occurred_at`, `source` (`provider`/`app`), `provider_reference`, `idempotency_key`, `metadata` jsonb. Unique `(organization_id, idempotency_key)` for retry safety; RLS enabled, service-role write, organisation-scoped read for authorised roles.
- `public.usage_period_totals` — `organization_id`, `metric`, `period_start` (UTC day), `quantity`, `updated_at`; primary key `(organization_id, metric, period_start)`.
- `public.consume_usage_quota(...)` — one transaction that locks/upserts the period total, compares it with the organisation policy, inserts the event and returns the remaining allowance. Called before the provider request; the provider-reported quantity is reconciled afterwards with a compensating event, not by editing history.
- `public.usage_quota_policies` — organisation-scoped limits and period; defaults are configuration, not commercial pricing. A policy change is auditable and applies from the next period.

This keeps counting correct across instances, restarts and retries, and gives a future Billing programme a trustworthy source without committing to a tariff model now.

## Acceptance criteria and commercial-release classification

These criteria are the closure definition for the remaining risks. They are deliberately stricter than "tests pass" and distinguish a controlled commercial demo from a general customer release.

| Risk | Acceptance criteria (all required to close) | Classification |
|---|---|---|
| SEC-001 | Every value in the credential register is revoked/rotated or proven inactive at the provider; no historical value is honoured by a deployment or CI; history is purged from all refs and cached objects with approval; a canary secret committed on a test branch is caught by Gitleaks | **Commercial-release blocker** (history + active secrets). Obsolete credentials must be revoked before launch even if history is deferred |
| SEC-002 / SEC-003 / SEC-004 | 203 applied to production through the controlled runner; post-deploy SQL assertions pass; authenticated acceptance checks pass; no legitimate workflow regression | **Commercial-release blocker** (production deployment) |
| SEC-005 | Repository migration history and function ACL/`search_path` expectations are compared automatically against each environment; test project either rebuilt from repository migrations or carries a reviewed mapping file; no unreleased branch migration is treated as a repository version | **Not a production blocker** (production is correct), but **blocks relying on test evidence** |
| SEC-006 | `script-src` has no `unsafe-inline`/`unsafe-eval`; session material is not readable by script (httpOnly, Secure, SameSite cookie with CSRF protection); a stored-XSS canary cannot read or replay a session | **Broad-launch blocker**, schedule with the auth-architecture change. Not a demo blocker because the current bearer-token design has no ambient cookie and React escapes output |
| SEC-007 / SEC-008 | Headers/CORS/diagnostics/rate limits deployed and verified against the live API; a disallowed origin is rejected; `/metrics` and `/api/docs` fail closed | **Commercial-release blocker** (deployment + live verification) |
| SEC-010 | `FORCE ROW LEVEL SECURITY` enabled on tenant tables after confirming service-role/owner jobs; negative test with table owner; rollback documented | **Subsequent architectural improvement**; low residual risk, not a launch blocker |
| SEC-014 (MFA) | Enrolment/recovery, organisation policy, AAL2 enforcement on privileged routes, revocation, audit and tests | **Commercial-release condition for customer organisations**; not a founder-demo blocker |
| SEC-015 (durable quota) | Organisation-scoped atomic ledger, multi-instance concurrency test, provider reconciliation, retention owner | **Commercial-release condition at multi-instance scale**; not a demo blocker |
| Live gates | `authenticated-live-gates` executed by the operational programme and green; results recorded; no bypass, no substitution with ordinary CI | **Commercial-release blocker** |

## Status matrix

| ID | Implemented | Tested | Deployed | Independently verified |
|---|---|---|---|---|
| SEC-001 | Partial (containment register + testnet privilege determination) | Partial (live provider/chain checks) | No | No (rotation/purge pending) |
| SEC-002 | Yes (migration 203 reasserts the control migration 022 established; production ACL already column-scoped) | Yes (static + live test DB) | No (test DB applied) | No |
| SEC-003 | Yes (migration 203) | Yes (static + live test DB) | No (test DB applied) | No |
| SEC-004 | Yes (migration 203) | Yes (static + live test DB) | No (test DB applied) | No |
| SEC-005 | Partly (drift repaired on test) | Partial (ACL/search_path live-confirmed) | No | No |
| SEC-006 | Yes (staged CSP; localStorage unchanged) | Yes (live browser with injected header) | No | Confirmed former CSP |
| SEC-007 | Yes (headers, CORS allowlist, diagnostics gate) | Yes (static) | No | Confirmed former permissive CORS |
| SEC-008 | Yes (per-IP + daily AI limits) | Yes (static) | No | Confirmed former absence |
| SEC-009 | Yes (admin page removed) | Yes (absence test) | No | Confirmed former value present |
| SEC-010 | No | No | No | Confirmed schema |
| SEC-011 | N/A (accepted) | N/A | N/A | Confirmed definition + rationale |
| SEC-012 | Yes (removed from tree) | Partial (Gitleaks/absence) | No | No (rotation unverified) |
| SEC-013 | Yes (removed from tree) | Yes (custom Gitleaks rule) | No | No (legacy usage unverified) |
| SEC-014 | No (design + acceptance criteria recorded) | No | No | Confirmed absence of MFA enforcement |
| SEC-015 | Partial (in-process safety limit only) | Static | No | Confirmed instance-local counters |

## Obsolete runtime and architecture decommission

The retired blockchain and Anthropic components were removed from the runtime and repository on 2026-12-04:

- Deleted the unmounted `server/src/controllers/simulation.controller.ts` and `server/src/routes/simulation.ts`; the route was never mounted in `server/src/index.ts`.
- Removed `@anthropic-ai/sdk`, `ethers` and all Hardhat/Web3 packages from root `package.json` and the lockfile. No remaining `server/` or `client/` source imports them.
- Deleted the smart-contract sources (`contracts/EnergyToken.sol`, `contracts/EnergyTrading.sol`), the tracked Hardhat build artefacts, `hardhat.config.cjs`, the Solidity cache and the legacy Hardhat deployment/CI fix scripts.
- Deleted the Anthropic simulation guide and the obsolete free-tier setup guide (Mumbai/Railway/SQLite).
- Deleted the inert Anthropic rendering/simulation backups and the obsolete `backup_20251207` server copy.
- Removed `ANTHROPIC_API_KEY` from both `docker-compose.yml` services.
- Retained `contracts/participation-v1.md` because it is a community participation agreement, not a smart contract, and retained all supported Lenco payment infrastructure and migration history.
- The regression contract now asserts that the retired dependencies, contract files, build artefacts and environment reference cannot return.

No active runtime, build, deployment, scheduled job or operational workflow references the removed components. Server and client typechecks and the full test suite pass after removal. Optional testnet role renunciation remains an external action only if the valueless Amoy contracts are retained; no replacement blockchain infrastructure is to be created.

## Consolidated approval-dependent actions

Everything not listed here is complete or can be executed without founder approval. Each item below is an approval, console login or production-window action.

1. **Obsolete credential revocation (SEC-001/012/013):** delete the Anthropic key; revoke MTN/Airtel and ExchangeRate-API keys; search and remove the legacy internal/admin values. No replacement infrastructure is to be created for Anthropic or blockchain.
2. **Active secret comparison/rotation:** compare `JWT_SECRET` and `INTERNAL_API_KEY` by hash with deployment secrets; rotate only on a match, then update Render/Vercel and re-authenticate users.
3. **Wallet abandonment:** no mainnet movement is required; generate a fresh Amoy-only key for future test work and treat `0x6A6F…1e8d` and `0xdbed…de20` as compromised testnet identities.
4. **Coordinated history purge/force-push and branch cleanup (SEC-001):** only after every value is invalid. Include Git host cached-object expiry and fork cleanup.
5. **Production migration 203 window:** apply through the controlled runner with a backup/PITR checkpoint and the post-deploy assertions in `docs/security/sql/203_post_deploy_verify.sql`. Land 203 before 204 (MR !293).
6. **Production API/CSP deployment approval:** deploy the API and both Vercel projects, then verify the served headers, CORS, diagnostics gating, tenant isolation and auth in the real environment.
7. **Protected live gates:** coordinate `authenticated-live-gates` with the operational programme; do not bypass or substitute ordinary CI.
8. **Render access:** the local Render API key returns `401`; create a new key and update the MCP credential before completing Render inventory or decommissioning. Render CLI is not installed.
9. **Google Workspace/Gmail:** configure the Gmail API, consent screen, redirect URI and `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`/`GOOGLE_REDIRECT_URI`, then run a real grant/revoke round-trip.
10. **Product decisions:** confirm suspended-organisation behaviour and approve the MFA/quota roadmap classification above.

The free/OSS scanners (Gitleaks, Semgrep, Trivy, OWASP ZAP) were approved and added pinned by version and digest. No paid service was introduced and no existing required gate was weakened.

## What this register does **not** claim

- It does not claim any high/critical item is fixed.
- It does not claim that migration 203 closed a canonical actor-privilege gap: the effective privilege on `public.actors` has been column-scoped since migration 022, so migration 203 reasserts an existing control. The finding it closes is a drift risk.
- It does not claim the test environment is a faithful copy of production.
- It does not claim real-device or live-provider verification.
- It does not authorise history rewrite, credential rotation or production schema mutation.
