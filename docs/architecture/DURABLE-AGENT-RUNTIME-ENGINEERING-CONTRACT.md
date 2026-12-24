# Durable Agent Runtime — Engineering Contract

Status: durable persistence, plan insertion, lease-fenced run/step lifecycle, append-only evidence, cancellation, human approval/resumption, event triggers and bounded interval schedules implemented in code; migrations 071–092
Target: MR !56, branch `docs/agentic-operating-model-architecture-review`
Safety boundary: isolated verification database only; no production migration or deployment.

## Scope and authority boundary

The runtime persists runs, ordered steps, checkpoints, wakeups, approval requests and execution receipts. It does not grant Ellie direct write access to operational domain tables or bypass the existing tenant resolver, Actions authorization, action_attempts ledger or verification boundary.

A model may propose plans and tool intents. The server validates typed capabilities, tenant scope, policy and actor authority before an action can be attempted. Approval is a human control point, not an execution shortcut. Receipts record executor-reported outcomes; they are not independent verification.

## State and recovery model

- Runs are queued, leased, resumed, waiting for approval, terminal or recovery-required. Every lease is fenced by a fresh UUID and expiry.
- Plans are inserted atomically for queued runs, with 1–30 validated, ordered steps and unique step identities.
- Steps are sequential within a run. A worker must hold both the current run lease and step lease for every transition.
- Run and step leases can be renewed only while both tokens are current, unexpired and cancellation has not been requested. Renewal is service-role-only and bounded to 10–3600 seconds.
- The worker polls in bounded batches, processes one step per run claim, renews leases during handlers, checks cancellation before/after handler work, fails closed for unregistered step types, and drains approval-decision wakeups. It stops its timer and awaits in-flight work on SIGTERM.
- The only built-in step handler at this checkpoint is `REQUEST_APPROVAL`. It creates a pending human approval request; it does not execute an operational action. Other step types fail closed until a governed handler is implemented and registered.
- Wakeups are durable and deduplicated. Approval wakeups are acknowledged only after the associated run is resumable or already terminal. Unknown wakeup types retry and eventually dead-letter.
- Checkpoints and execution receipts are append-only at the database boundary. UPDATE, DELETE and TRUNCATE are denied.
- Cancellation is cooperative while a run is leased. The authenticated API resolves an active tenant context and requires `work.execute`; the internal service-role RPC revalidates active actor membership, records the request, and cancels non-running work atomically. A running worker must check cancellation before each side-effect boundary and invoke the lease-fenced finalizer.
- Approval decisions are submitted with the authenticated actor JWT. The database function verifies active membership and the existing `action.authorize` permission, enforces separation from the requester and action requester, binds the approval ID to the organization resolved by the API, and checks action consequence class and step/run relationship. For action-linked approvals, it advances the Action through the existing action-integrity trigger. Approval, approval-step completion, run re-queue and deduplicated wakeup insertion occur in one transaction.
- If a run fails or is cancelled, residual steps and wakeups are closed and pending approval requests are cancelled in the same transaction.

## Implemented slices

- Migration 071: tenant-scoped run, step, checkpoint, wakeup, approval-request and receipt tables; forced RLS; service-role-only access; run and wakeup lease/retry primitives.
- Migration 072: indexes for tenant-scoped foreign keys.
- Migration 073: lease-fenced, sequential step claim/start/finish lifecycle.
- Migration 074: append-only enforcement for checkpoints/receipts; cooperative cancellation request and lease-fenced finalization.
- Migrations 075–077: authenticated human approval decision, atomic run resumption and explicit organization binding; obsolete unbound RPC signature removed.
- Migration 078: active actor and active membership revalidation during cancellation.
- Migration 079: cancellation-aware run and step lease renewal.
- Migration 080: atomic validated plan persistence.
- Migration 081: one pending approval request per step and approval-gate step completion on approval, making handler retries idempotent.
- Migration 082: approval action/step/run integrity, consequence-class match and maker-checker separation.
- Migration 083: terminal run failure/cancellation atomically closes residual steps, approvals and wakeups.
- Migration 084: run claims require an existing plan, preventing a worker from claiming a newly created run before its steps are inserted.
- Migration 085: reconciles the approval RPC migration order and removes the unbound approval function overload.
- Migration 086: creates trusted service-role-only system Action attempt claim/finalize RPCs, transitions the existing Action and action_attempts ledger, and writes an immutable execution receipt.
- Migration 087: fences Action attempt creation with the active run and step lease tokens and rejects cancellation-requested runs.
- Migration 088: fences Action attempt finalization with the same active run/step leases, including exact lease-token binding in the attempt metadata, so a stale worker cannot commit a late result.
- Migration 089: indexes the cancellation-request actor tenant foreign key identified by the Supabase performance advisor.
- Migration 090: adds an append-only tenant-bound receipt-to-verification link. It accepts only a successful action receipt paired with a VERIFIED outcome, canonical observation/event evidence, an active verifier with verification.write, and a verifier distinct from the action requester and authorizer.
- `server/src/services/agentRuntimeStore.ts`: validated run/wakeup/step persistence and lifecycle wrappers, plan persistence, approval request idempotency, cancellation, authenticated approval decisions and lease renewal.
- `server/src/services/agentRuntimeWorker.ts`: bounded polling worker that invokes the schedule materializer before wakeup dispatch and run claims, lease heartbeat, step handler registry, approval-request handler, wakeup dispatch and graceful shutdown.
- `server/src/routes/agentApprovals.ts`: `POST /api/agent-approvals/:approvalId/decision`.
- `server/src/routes/agentRuntime.ts`: `POST /api/agent-runs/:runId/cancel`, requiring `work.execute`.
- `server/src/routes/agentScheduleTriggers.ts`: tenant-scoped schedule list/create/enable-disable API requiring `organization.manage`; validates future start, bounded interval/count/end date and Ellie-only approval plans.
- `server/src/routes/agentEventTriggers.ts`: tenant-scoped list/create/enable-disable API for trigger rules. It requires `organization.manage`, fixes the agent to the registered `ellie` key, and accepts only bounded, ordered `REQUEST_APPROVAL` plans. The API does not expose service-role table access or allow user-defined executable handlers.
- `EXECUTE_ACTION` is a typed worker step. It loads the Action within the run tenant, requires status AUTHORIZED, selects only a server-registered adapter by the persisted action_type, and uses stable run/step idempotency. Missing adapters fail closed.
- System Action claims and results use the canonical Actions/action_attempts lifecycle through service-role-only RPCs. A timeout or thrown adapter error is recorded as EXECUTION_UNKNOWN; the runtime refuses a blind repeat and requires reconciliation. Finalization appends an execution receipt in the same database transaction.
- The verification API can link a successful receipt during verification or retry the link later via `POST /api/verifications/:verificationId/agent-receipts/:receiptId`; a link failure is reported as pending rather than misreporting the verification itself as failed.
- `test/agent-runtime-store.test.mjs`: unit contracts for persistence validation, idempotency, leases, cancellation, approval, plan insertion, wakeup dispatch and typed Action adapter gating.

## Isolated verification

Peekaboo (`nbtsjtemfvnrnohmbzie`) only:

- Migrations 071–091 applied; canonical production project `enerlectra-v2` untouched.
- Run/wakeup lease fencing, interruption recovery, sequential step gating and stale step lease rejection passed.
- Queued cancellation stopped the run, pending step, wakeup and approval request.
- Running cancellation preserved the active lease until the lease-fenced cancellation finalizer completed.
- Checkpoint UPDATE and DELETE were rejected by the append-only trigger.
- Authenticated approval RPC smoke test approved a waiting run and generated a deduplicated resume wakeup in one transaction.
- An approval-linked waiting step became SUCCEEDED on approval, while the run became QUEUED; this prevents replaying the approval step after resumption.
- Approval RPC privileges were rechecked after migration-order reconciliation: only the tenant-bound authenticated signature exists; authenticated users cannot read approval rows, and service_role cannot execute the decision RPC.
- A mismatched organization ID returned NOT_FOUND; authenticated users cannot read the approval table directly; the approval RPC is executable by authenticated users only and not service_role.
- Run and step lease renewal passed; renewal was rejected after cancellation was requested. Lease-renewal RPCs are service-role-only.
- Atomic plan insertion passed for a two-step plan and rejected a duplicate plan.
- A run with no plan was not claimable; after atomic plan insertion, it became claimable. This closes the run-creation/plan-insertion race.
- Terminal run failure closed residual pending steps, approvals and wakeups atomically.
- A synthetic Action was proposed and authorized by an active Peekaboo actor, then claimed and finalized through matching active run/step leases. The system attempt transitioned through EXECUTING to SUCCEEDED, the Action reached SUCCEEDED, and exactly one immutable receipt was appended. Repeated claim was rejected as reconciliation-required; stale run leases were rejected at both claim and finalization. The smoke transaction was rolled back and no external provider was called.
- Both Action execution RPCs were confirmed non-executable by anon/authenticated and executable only by service_role.
- A second active test actor independently recorded an outcome observation and VERIFIED action result; the receipt link returned LINKED, and a repeat returned ALREADY_LINKED. The full synthetic action/verification transaction was rolled back.
- Migration 091 event-bridge smoke test: a connector-specific event matched exactly one configured rule, created one tenant-bound run, one approval step and one RUN_READY wakeup, and acknowledged the inbox event atomically. A different connector rule did not match; stale-lease replay did not duplicate the run. The transaction was rolled back.
- Migration 091 privilege check: trigger-rule table has forced RLS, anon/authenticated direct SELECT denied, service_role SELECT granted; projection RPC execute denied to anon/authenticated and granted to service_role.
- SQL smoke-test transactions were rolled back and standalone smoke records were cleaned up. No production data was created.

## Remaining work

1. Apply migration 092 to Peekaboo and verify concurrent materialization, occurrence deduplication, schedule exhaustion, end-date handling and tenant isolation. Schedule disable prevents future materialization; already materialized runs remain subject to the normal run-cancellation API.
2. Add operator-facing UI for the trigger-rule API and an audit trail for rule creation/enablement changes.
3. Register real typed adapters only after provider authentication, idempotency, timeout, cancellation and reconciliation contracts are implemented. The current production registry is deliberately empty; no provider side effects are enabled.
4. Add business handlers for observe/analyse/plan/execute/verify using typed capabilities and strict policy checks. The trigger-management API currently permits approval-only plans; no arbitrary model-generated tool names or direct operational table writes.
5. Add full integration tests for competing workers, tenant isolation, crash recovery, cancellation races, approval separation-of-duties, action-linked approval and representative payment-to-token operations.
6. Confirm current-head GitLab CI for the trigger-management API and keep MR !56 unmerged until all release gates pass.

## Acceptance rule

A runtime slice is not complete because rows can be inserted. It is complete only when concurrent-worker, stale-lease, tenant-boundary, crash-recovery, cancellation, approval, authorization, action execution and independent verification tests pass against an isolated Supabase project. Production remains untouched until a separate reviewed release.
