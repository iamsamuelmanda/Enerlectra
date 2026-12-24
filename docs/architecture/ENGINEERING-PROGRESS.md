# Agentic Energy Business Operating System — Engineering Progress

**Architecture baseline:** 4 November 2026 review of `main` at `441e2e5d`  
**Working implementation:** MR !56, branch `docs/agentic-operating-model-architecture-review`  
**Latest implementation source head:** `71abb57e`  
**Safety boundary:** Peekaboo isolated verification only; canonical production project `enerlectra-v2` remains untouched.

## Completion ledger

| Architecture objective | Status | Evidence and remaining acceptance |
|---|---|---|
| Evidence-based architecture review | COMPLETE | Review document records the original main-branch gaps and target architecture. |
| Preserve one shared operating kernel | COMPLETE — design constraint | No company-specific schemas or separate business applications introduced. Existing Actor/Membership/Organization authorization and customer/site/asset → observation/event/situation → work/action → execution/verification kernel retained. |
| Connector-neutral event intake | FOUNDATION IMPLEMENTED | Migrations 067–070; trusted connector registry, signed/rate-limited ingress, durable idempotent inbox, bounded claims, lease fencing, retries/dead-letter and atomic observation/event projection. Peekaboo smoke-tested. Provider-specific authentication, key lifecycle, replay nonce ledger and connector activation remain. |
| Durable agent runtime | FOUNDATION IMPLEMENTED | Migrations 071–090; runs, ordered plans/steps, checkpoints, wakeups, leases, retries, recovery, cancellation, approvals, system Action attempt lifecycle, immutable receipts and independent verification links. Multiple isolated Peekaboo smoke tests passed; authenticated HTTP tenant isolation and independent worker-process contention now pass in protected live CI. Independent worker-process death immediately after run claim is now verified in protected Peekaboo CI; handler-completion, approval and finalization interruption boundaries remain open. A separate protected test now verifies process death after the durable step RUNNING transition and before finalization. |
| Event and scheduled orchestration | IMPLEMENTED FOUNDATION | Migrations 091–092; event-to-run wakeup bridge, Ellie-only event/schedule rules, bounded approval-only plans, SKIP LOCKED schedule materialization, unique occurrence identity and append-only occurrence history. Peekaboo smoke tests covered matching/non-matching connectors, replay, schedule boundaries, idempotency and tenant FK rejection; schedule materializer contention and independent worker-process run-claim contention have been tested; interruption/recovery acceptance remains. |
| Governed execution | GOVERNANCE FOUNDATION IMPLEMENTED | Typed EXECUTE_ACTION boundary, AUTHORIZED-only Action lookup, server-registered adapter selection, stable run/step idempotency, run/step lease fencing, cancellation guard, atomic Action/attempt finalization, immutable receipt, EXECUTION_UNKNOWN reconciliation boundary and independent verification link. Adapter registry intentionally empty; no real provider side effects enabled. |
| Ellie business handlers | NOT COMPLETE | REQUEST_APPROVAL is the built-in handler. Observation, analysis, planning, execution and verification handlers still require typed domain capabilities and policy checks. No arbitrary model-generated tool names or direct operational table writes. |
| Tenant-governed trigger and history APIs | IMPLEMENTED; AUTHENTICATED LIVE TESTS PASSED | Schedule/event APIs and run history resolve active tenant context, derive role permissions and scope reads/mutations by organization. Authenticated live tests cover two-organization isolation, own-tenant list/create, foreign-row non-disclosure, cross-tenant mutation rejection, unassigned identity denial, history scoping, and positive/negative organization-context authorization. Protected main-only live-gates job passed; feature-branch CI intentionally does not receive protected Peekaboo credentials. |
| Existing PWA control plane | PARTIAL IMPLEMENTATION | Automation & Intelligence is integrated into the existing Console/PWA with schedule management, event-trigger management and recent Ellie execution history. End-to-end browser, permission-state and mobile acceptance still required. |
| Reusable interview-critical business workflows | NOT STARTED | Sales/orders/installments, inventory, returns/warranty, installations/field service, payment reconciliation and provider hand-offs need capability-to-domain/API acceptance definitions and implementation across multiple operating models. |
| Unified operational timeline | PARTIAL FOUNDATION | Canonical observations/events preserve tenant, source, provenance and correlation; unified customer/payment/message/work/provider timeline remains to be implemented and validated. |
| Business-value instrumentation | NOT STARTED | No defensible pilot baselines yet for investigation/resolution time, repeat cases, reconciliation leakage, asset uptime, operating cost or time saved. |
| Model independence and cost safety | NOT COMPLETE | Runtime and handler contracts are model-independent in principle, but Ellie inference remains Anthropic-specific. Provider abstraction, deterministic degraded mode and cost controls remain. |
| CI and release evidence | CURRENT HEAD CI PASSED | Pipeline 3029346928 passed all seven jobs for `d18b220c`: root tests, core checks, client checks, security audit, Vercel and Vercel Preview Comments. CI does not replace live tenant/concurrency acceptance. |

## Isolated verification record — Peekaboo only

Project: `nbtsjtemfvnrnohmbzie`. Migrations 067–092 were applied to this isolated project. Production `enerlectra-v2` was not migrated or modified.

Verified in isolated SQL smoke tests (transactions rolled back where noted):
- Durable inbox claim, projection to observation + event, provenance/correlation, stale-lease rejection and duplicate protection.
- Agent run/step/wakeup lease fencing, interruption recovery, sequential step gating, plan/claim race prevention, lease renewal and cancellation handling.
- Append-only checkpoint/receipt enforcement and terminal cleanup of residual steps, approvals and wakeups.
- Authenticated approval/resumption with active membership, permission, tenant binding and separation-of-duties checks.
- Synthetic system Action claim/finalization with matching run/step lease tokens, duplicate/stale claim rejection, Action/attempt transition and exactly one immutable receipt. No external provider called.
- Independent verifier linked a successful receipt to VERIFIED canonical evidence; duplicate link returned ALREADY_LINKED.
- Event trigger matching created one tenant-bound run, approval step and RUN_READY wakeup; non-matching connector and stale-lease replay did not create duplicates.
- Schedule materialization smoke test created one tenant-bound Ellie run, ordered approval step, occurrence and wakeup; replay did not duplicate; end/max-occurrence boundaries and cross-organization composite FK rejection were exercised.
- RLS is enabled and forced on runtime/trigger tables; direct anon/authenticated access is denied where specified; internal worker/materializer functions are service-role-only. The authenticated approval decision RPC is intentionally narrow and validates the caller's active membership, permission, tenant and separation of duties.
- Supabase security advisor has also identified pre-existing findings outside this slice (including organization-invitation policy and GraphQL exposure warnings, plus Auth hardening recommendations); these were not broadly changed in this MR.

## Outstanding acceptance gates

1. Execute the new authenticated HTTP integration test using two distinct active actors in two isolated organizations. It covers schedule/event-trigger create and list, foreign-row non-disclosure, cross-tenant enable/disable rejection, unassigned-identity denial and tenant-scoped execution history. Extend acceptance to inactive membership and insufficient-role cases.
2. Execute the new concurrent live tests. They race independent PostgREST requests for schedule materialization and wakeup/run/step claims, asserting exactly one occurrence/run/step/wakeup claim. Add stale-lease finalization, lease expiry/reclaim and simultaneous independent runner sessions.
3. Extend crash-recovery acceptance beyond post-claim and post-start process death: inject interruption during actual handler execution, approval hand-off and finalization. Verify lease expiry/reclaim, cancellation races, retry ceilings and terminal cleanup.
4. Implement and test reusable observation, analysis, planning and verification handlers behind the governed registry. Keep provider adapters disabled until each provider's authentication, idempotency, timeout, cancellation and reconciliation contract is proven.
5. Define and implement reusable commercial, inventory, installation/field-service, warranty/returns, payment-reconciliation and provider hand-off workflows against the shared kernel.
6. Add capability truth/acceptance matrix, unified timeline, and pilot business-value instrumentation.
7. Complete Console/PWA browser, permission and mobile acceptance.
8. Keep MR !56 open and unmerged until release gates are explicitly accepted. No production migration, provider activation or deployment is authorized by this progress record.

## Progress rules

- COMPLETE requires implementation, passing automated tests and required isolated verification.
- FOUNDATION IMPLEMENTED means the core code and selected smoke tests exist but full acceptance is not proven.
- Source inspection and static regex tests are not substitutes for authenticated HTTP or concurrent database tests.
- Never infer operational capability from a UI label or architecture diagram.
- Keep production, provider credentials and external side effects isolated until a separately reviewed release is authorized.

## Runtime acceptance reconciliation (5 November 2026)

**Verified source head:** `a83ed5e6`  
**Live pipeline:** [3030289665](https://gitlab.com/iamsamuelmanda/Enerlectra/-/pipelines/3030289665) — all five jobs passed.  
**Authenticated live job:** [17759382851](https://gitlab.com/iamsamuelmanda/Enerlectra/-/jobs/17759382851) — passed against isolated Peekaboo project `nbtsjtemfvnrnohmbzie`.  
**Standard MR pipeline:** [3030288986](https://gitlab.com/iamsamuelmanda/Enerlectra/-/pipelines/3030288986) — passed.

The authenticated live job checked out commit `a83ed5e6` and executed 52 tests: 52 passed, 0 failed, 0 skipped. The live test provisioned two authenticated organizations and an unassigned identity; verified unauthenticated and unassigned-identity denial; created tenant-scoped schedule and event-trigger rules; verified own-tenant listing and foreign-row non-disclosure; rejected cross-tenant schedule/event-trigger mutation; checked tenant-scoped run history; and raced independent database requests for schedule materialization and run, step and wakeup claims. It asserted exactly one schedule occurrence/run and at most one claim per worker resource.

The live job also exercised authenticated onboarding isolation. The protected job's output confirms the test ran against Peekaboo, not production. Canonical production project `enerlectra-v2` remains untouched.

Two corrective test/database changes were required:
- The schedule concurrency fixture now moves `starts_at` and `next_run_at` together when making a schedule due, preserving the `next_run_at >= starts_at` constraint.
- Migration `094_allow_agent_evidence_tenant_purge.sql` permits append-only evidence deletion only as part of deletion of its owning organization aggregate. The live test now deletes the disposable organization as an aggregate instead of deleting schedule rows directly. The migration is recorded in Peekaboo as `allow_agent_evidence_tenant_purge`; production has not received it.

**Acceptance boundary:** this closes the first authenticated two-tenant API and same-job concurrent-claim acceptance gate. It does not yet prove multi-process independent runner sessions, lease-expiry/reclaim under elapsed time, stale-lease finalization, injected worker crashes at every lifecycle boundary, cancellation races, inactive-membership denial, or insufficient-role denial. These remain explicit tests, not assumed passes.

The latest live trace also logged a non-fatal diagnostic from the customer operational issue test (`db.from is not a function` in an audit-record write path); that test passed, but the diagnostic should be investigated separately rather than ignored. The install reported four moderate npm audit vulnerabilities; the security-audit CI job passed, but dependency hygiene remains a follow-up to inspect.

### Updated next acceptance gates

1. Extend authenticated authorization coverage to inactive memberships and insufficient-role users, and verify all relevant endpoints fail closed.
2. Add independent runner-process contention tests, lease expiry/reclaim and stale-token finalization rejection.
3. Inject worker interruption at claim, handler, approval and finalization boundaries; verify retries, cancellation races and terminal cleanup.
4. Implement typed Ellie observation, analysis, planning and verification handlers behind the governed capability registry.
5. Implement reusable commercial, inventory, installation/field-service, warranty/returns, payment-reconciliation and provider hand-off workflows against the shared kernel.
6. Complete the unified operational timeline, capability acceptance matrix and pilot business-value instrumentation.
7. Complete Console/PWA browser, permission-state and mobile acceptance.
8. Review dependency vulnerabilities and the non-fatal operational audit diagnostic.
9. Keep MR !56 open and unmerged until remaining release gates are explicitly accepted. No production migration, provider activation or deployment is authorized by this progress record.


## Independent worker-process acceptance reconciliation (5 November 2026)

**Verified source head:** `71abb57e87408c34817b1c9f5f5c27473213ce20`  
**Live pipeline:** [3033553628](https://gitlab.com/iamsamuelmanda/Enerlectra/-/pipelines/3033553628) — all five jobs passed.  
**Authenticated live job:** [17784122581](https://gitlab.com/iamsamuelmanda/Enerlectra/-/jobs/17784122581) — passed against isolated Peekaboo.

The live-gates suite executed 52 tests: 52 passed, 0 failed, 0 skipped. The agent automation tenant-isolation test now starts two independent Node.js worker processes, each with its own Supabase client, to compete for the same scheduled run. The test asserts that exactly one worker claims the run. This closes the previously outstanding independent-process run-claim contention gap.

The same live test retains lease-expiry/reclaim and fencing checks: reclaimed run and step leases receive rotated tokens; stale run/step lease renewal is rejected; stale step finalization is rejected; and step attempt count increments exactly once on reclaim. These checks ran as part of the authenticated live-gates job.

The complete pipeline also passed root tests, core checks, client checks and security audit. The authenticated job explicitly validated the isolated Peekaboo test project. Canonical production project `enerlectra-v2` remains untouched.

**Acceptance boundary:** independent worker-process contention and the covered lease/fencing assertions are now accepted. This does not prove worker process interruption/crash recovery at every claim, handler, approval and finalization boundary, cancellation races, retry ceilings under injected faults, provider-side idempotency, or production readiness. Those remain open.

### Updated architecture review position

- Tenant isolation and authorization: authenticated live acceptance passed, including the organization-context positive control and negative membership/role cases from the preceding accepted pipeline.
- Durable orchestration / agent runtime: independent worker-process claim contention and run/step lease fencing accepted in Peekaboo.
- Connector integrations and provider activation: foundation only; provider-specific authentication, replay protection and side-effect reconciliation remain.
- Ellie typed business handlers: incomplete.
- Commercial, inventory, installation, warranty/returns and payment workflows: not started.
- Unified operational timeline: partial foundation.
- Console/PWA browser, permission-state and mobile acceptance: outstanding.
- Model/provider independence and cost controls: incomplete.
- Business-value instrumentation: not started.

### Updated next acceptance gates

1. Inject worker interruption at claim, handler, approval and finalization boundaries; verify recovery, retries, cancellation races and terminal cleanup.
2. Complete typed Ellie observation, analysis, planning, execution and verification handlers behind the governed capability registry.
3. Implement reusable commercial, inventory, installation/field-service, warranty/returns, payment-reconciliation and provider hand-off workflows against the shared kernel.
4. Complete the unified operational timeline, capability acceptance matrix and pilot business-value instrumentation.
5. Complete Console/PWA browser, permission-state and mobile acceptance.
6. Review dependency vulnerabilities and investigate the non-fatal customer operational issue audit diagnostic.
7. Keep MR !56 open and unmerged until remaining release gates are explicitly accepted. No production migration, provider activation or deployment is authorized by this progress record.


## Worker process crash acceptance reconciliation (5 November 2026)

**Verified source head:** `45764cc8f19f952c234e7553c9148405e6d01c11`  
**Live pipeline:** [3033625024](https://gitlab.com/iamsamuelmanda/Enerlectra/-/pipelines/3033625024) — all five jobs passed.  
**Authenticated live job:** [17784686731](https://gitlab.com/iamsamuelmanda/Enerlectra/-/jobs/17784686731) — passed against isolated Peekaboo project `nbtsjtemfvnrnohmbzie`.

The protected live test starts two independent Node.js worker processes, each with its own Supabase client, to contend for the same scheduled run. Each process remains alive after reporting its claim; the test forcibly terminates both processes before step execution or finalization. Exactly one process claims the run. The test then expires the abandoned run lease in the isolated database, reclaims it, and verifies the fencing token rotates. Existing step recovery assertions verify step lease reclaim, attempt-count increment, stale run/step renewal rejection and stale step finalization rejection.

Pipeline `3033625024` passed root tests, core checks, client checks, authenticated live gates and security audit. Root tests executed 120 tests with 120 passing. The authenticated live-gates suite executed 52 tests with 52 passing, 0 failed and 0 skipped.

**Acceptance boundary:** process death immediately after run claim is now verified. The test uses controlled lease expiry after process termination; it does not wait for the full production lease duration. It does not yet inject process death while a handler is executing, during approval hand-off, or during step/run finalization. Cancellation races, retry ceilings under injected faults, terminal cleanup after each interruption point, and external provider side-effect reconciliation remain open. This is not production acceptance; canonical production project `enerlectra-v2` remains untouched.


## Running-step worker process interruption acceptance (5 November 2026)

**Verified source head:** `5f2d84bda25e3957c2dc84e21a372a5e3ea69c09`  
**Live pipeline:** [3033699018](https://gitlab.com/iamsamuelmanda/Enerlectra/-/pipelines/3033699018) — all five jobs passed.  
**Authenticated live job:** [17785301751](https://gitlab.com/iamsamuelmanda/Enerlectra/-/jobs/17785301751) — passed against isolated Peekaboo project `nbtsjtemfvnrnohmbzie`.

The live suite now advances the claimed step through the database's `start_agent_step` transition and asserts that it is durably RUNNING. It then starts an independent worker process representing the in-flight handler and forcibly terminates that process before any step finalization. The test expires the run and step leases in Peekaboo, reclaims both, and verifies token rotation, one-attempt increment, and rejection of stale renewals/finalization.

Pipeline `3033699018` passed all five jobs. The authenticated live suite executed 53 tests: 53 passed, 0 failed, 0 skipped. Root tests, core checks, client checks and security audit also passed.

**Acceptance boundary:** process death after run claim and after the durable step RUNNING transition are verified. The second test simulates the active handler process lifetime after the database transition; it does not yet execute a real registered handler with an external side effect. Actual handler side-effect interruption/reconciliation, approval hand-off interruption, finalization interruption, cancellation races, retry ceilings under injected faults and terminal cleanup at each interruption point remain open. Production project `enerlectra-v2` remains untouched.


## Handler-interruption and tenant-context CI reconciliation (5 November 2026)

**Verified source head:** `648ed78fe3b4f7ad6dc6efe0d79c4fcc1871973e`  
**Pipeline:** [3033873670](https://gitlab.com/iamsamuelmanda/Enerlectra/-/pipelines/3033873670) — all five jobs passed: root tests, core checks, client checks, authenticated live gates and security audit.  
**Authenticated live job:** [17786674100](https://gitlab.com/iamsamuelmanda/Enerlectra/-/jobs/17786674100) — 54 passed, 0 failed, 0 skipped, against isolated Peekaboo.

The PWA tenant-context contract test now verifies the actual abstraction boundary: `Console.tsx` uses the organization-context API, while `client/src/lib/api.ts` owns the `sessionStorage` reads/writes/removal. The API implementation is checked to contain no `localStorage` usage for the active organization key. This removes the stale assumption that storage calls must be embedded in the page component.

The authenticated live test now exercises handler interruption after the durable step has entered `RUNNING`: a separate Node.js process reads the exact step ID, run ID, live lease token and unexpired lease from Peekaboo, emits `HANDLER_ACTIVE_READY`, and is forcibly terminated with `SIGKILL`. The test then expires the isolated run/step leases, reclaims them, checks token rotation and attempt increment, and proves the stale worker cannot renew or finalize the reclaimed step. The same live test also retains independent run-claim contention and schedule/wakeup/step claim assertions.

**Acceptance boundary:** handler-process interruption at the durable `RUNNING` boundary and stale-token recovery are now accepted in isolated live CI. The child is a controlled process simulating an active handler; this does not yet prove interruption during a real external provider side effect. Approval hand-off interruption and finalization interruption remain open. Provider adapters remain disabled and production `enerlectra-v2` remains untouched.

The tenant-context correction is covered by root and authenticated live CI. The client Vercel project settings were corrected to root directory `client`, Vite, `npm ci`, `npm run build`, output `dist`, Node 24. A fresh Vercel deployment could not be created through the available API because the team reached Vercel's daily API deployment limit (HTTP 402); therefore the corrected client build configuration still requires a fresh deployment/build confirmation. The existing pipeline's Vercel statuses refer to deployments created before the settings correction and are not evidence of the new configuration.

### Next runtime acceptance gates

1. Simulate interruption during approval hand-off: persist the approval/wakeup boundary, kill the independent worker after durable hand-off, and verify exactly-once approval visibility/resumption with no duplicate execution.
2. Simulate interruption during finalization: terminate after durable handler result but before run/step finalization; verify idempotent recovery, immutable receipt behavior and stale-token rejection.
3. Add a real-handler failure case with no external provider side effect, plus explicit retry-ceiling and terminal-cleanup assertions.
4. Obtain a fresh client Vercel preview build after the API quota resets or an authorized CLI deployment path is available.
5. Keep production database, provider adapters and production deployments untouched until separately authorized.


## Runtime release-gate reconciliation (6 November 2026)

**Canonical branch:** `main`  
**Verified head:** `cb0126b64f763c3d978ab5d604420f45c8b92e2c`  
**Pipeline:** [3037066767](https://gitlab.com/iamsamuelmanda/Enerlectra/-/pipelines/3037066767) — all five jobs passed.  
**Authenticated live job:** [17809798128](https://gitlab.com/iamsamuelmanda/Enerlectra/-/jobs/17809798128) — 54 passed, 0 failed, 0 skipped, against isolated Peekaboo project `nbtsjtemfvnrnohmbzie`.

This section supersedes earlier statements in this document that approval hand-off, finalization recovery and retry-ceiling/terminal cleanup remained open. Those gates are now covered by the live acceptance suite at this head.

### Accepted runtime gates

- Independent worker claim contention and run/step lease fencing.
- Recovery after worker interruption at the durable RUNNING boundary.
- Approval hand-off interruption and recovery without duplicate approval/execution.
- Finalization interruption and recovery.
- Real action-handler failure with an unregistered provider adapter: the action is persisted as failed without invoking a provider.
- Retry ceiling: an expired final permitted step attempt becomes terminally FAILED rather than being reclaimed.
- Terminal run cleanup: remaining pending steps are CANCELLED, pending approval is CANCELLED, and wakeups are moved to DEAD_LETTER with leases cleared.
- Tenant authorization and authenticated cross-tenant isolation.

The retry-ceiling and cleanup assertions were added in commit `cb0126b6`. Root tests passed 123/123; the authenticated live suite passed 54/54. Core checks, client checks and security audit also passed.

**Environment boundary:** live acceptance used Peekaboo only. Canonical production project `enerlectra-v2`, production data and external provider adapters were not used or changed.

### Current architecture position

| Area | Status |
|---|---|
| Canonical tenant identity, active membership and role-derived authorization | Accepted |
| Durable run/step/wakeup leases and stale-token fencing | Accepted |
| Approval and finalization interruption recovery | Accepted |
| Fail-closed handler failure, retry ceiling and terminal cleanup | Accepted |
| Typed Ellie observation, analysis, planning, execution and verification handlers | Incomplete |
| Reusable commercial, inventory, installation/field-service, warranty/returns and payment-reconciliation workflows | Not implemented end-to-end |
| Unified operational timeline | Partial |
| Console/PWA browser, permission-state and mobile acceptance | Outstanding |
| Provider independence, deterministic degraded mode and cost controls | Incomplete |
| Business-value instrumentation and pilot baselines | Not implemented |

### Next implementation sequence

1. Implement typed, permission-aware Ellie observation and verification handlers using the canonical tenant and action/evidence contracts. No arbitrary model-selected tools, URLs, SQL or provider calls.
2. Add deterministic planning/analysis contracts that consume persisted canonical evidence and produce bounded, auditable plans.
3. Connect reusable commercial, inventory, installation/field-service, warranty/returns and payment-reconciliation workflows to situations, work, actions, approvals and verification.
4. Complete the unified timeline and PWA supervision surfaces for run history, approvals, retries, blocked work and human takeover.
5. Add provider-independent deterministic degraded mode, hard spend limits and business-outcome instrumentation.

Do not mark a workflow as complete merely because a table, route or generic work item exists. Acceptance requires a tenant-scoped end-to-end path with permissions, auditability, recovery and independent outcome verification. No production migration, provider activation or deployment is authorized by this reconciliation.
