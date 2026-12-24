# Native operation harness: Support evidence

Status: the branch has admission, worker dispatch, an isolated transactional writer and default-off APIs. The Support case now has a default-off connected-evidence picker that queues Ellie through the existing approval system; the previously signed-in API proof did not exercise this picker. No release migration or production deployment.

The case and source are independent references. Existing Gmail and WhatsApp projections share one communication adapter. A future source must register a reviewed read adapter and its permission; provider content and caller-supplied identity are not action input. A connection is not a permission grant. Domain validation requires an enabled Support capability, customer access and the same confirmed customer.

## Remaining release barriers

1. Reconcile the private writer prototype with the real migration sequence before numbering it. Its disposable PostgreSQL test proves durable links, immutable source attribution, replay and authority checks against synthetic tables, not the full production migration chain. Confirm planned tenant deletion and source retention behaviour. Do not expose the private helper directly.
2. Mount the staff interaction in Support only after real signed-in validation. Wire durable Ellie execution to the shared transaction, binding approvals to case and evidence and rechecking current authority. Do not add Work as a prerequisite. Keep generic follow-ups working.
3. Exercise the signed-in route on representative connected records and an unseen provider adapter, including revoked access, changed identity, ambiguous transport, replay, and unknown sources. Test real provider OAuth/inbound separately with approved test accounts.
4. Reuse the execution pattern in Payment Reconciliation before claiming general platform coverage. Keep provider support and live readiness claims separate.

## Disposable transaction proof

`scripts/experiments/native-support-evidence/support-evidence-writer.sql` is a private, non-exposed writer proof only. It resolves both communication channels through the same persisted source kind, checks current grants and locks the rows used to decide, stores one attributable link, and returns its stable ID on repeat. It never updates the case status or condition. No caller can pass an actor identity. The sample staff boundary rejects service-role claims; the future Ellie entry must separately bind the existing approval, actor authority, evidence and native case before reaching the internal write. Do not grant generic function or table access to bridge that gap.

Run with a local PGlite 0.3.14 installation:

```sh
ENERLECTRA_PGLITE_ENTRY=/path/to/@electric-sql/pglite/dist/index.js node --test scripts/experiments/native-support-evidence/verify-support-evidence-writer.mjs
```

The branch includes a default-off staff API endpoint `POST /capability-operations/customer-support/:id/evidence-links`. The application flag is not authorization. The disposable RPC also requires authenticated JWT context and an active tenant policy `support_evidence_attachment_enabled` before the writer checks membership, source and domain grants. It exposes neither table access nor direct private-writer execution. The RPC is not a numbered migration. The route will return 404 unless enabled; do not enable or set opt-in until migration reconciliation and live signed-in tests are ready. The current request-scoped RPC is for staff; do not pass a worker service token to that endpoint.

## Shared write proof with separate staff and Ellie authority

The tested SQL consumes the exact case, communication reference and customer binding. Staff reaches the same private commit function via authenticated JWT and tenant opt-in. The candidate Ellie wrapper accepts only a worker service context, locks the canonical run, step, action, attempt and independent approval, requires the exact reviewed target on the approval step, checks current actors/permission/policy and expiration, and records an authoritative link receipt in the same transaction. An absent receipt rolls back the link. A staff call afterward returns that same link, without changing the original actor or case status.

The disposable test stubs the ledger finalizer, principal lookup, and external actor checker and seeds positive approved records. It does **not** prove that the existing approval RPC writes `reviewedNativeTarget`, that canonical admission produces the action, or that the live runner invokes it. Those are intentional fail-closed blockers. Next, bind and persist the reviewed target in the existing approval flow, register the operation and validate canonical source event at admission, then wire existing receipt verification and the two UI entry points. Do not broaden the staff RPC or introduce a second approval service.

## Native versus Work planning

The worker now has a separate, default-off path for a trusted persisted plan step with a versioned native operation and exact target ID. It reads current capability and actor permission and reloads authoritative event provenance before preparing a native intent. The legacy Work/Situation planner is unchanged for ordinary follow-ups. The native branch is planning-only: it never asks for approval, persists an Action or claims execution. The trusted step producer and durable admission RPC are still to be wired. Do not enable the flag before that contract is verified, including current governance, signed-in exact-target approval and shared transactional receipt.

## Exact-target approval bridge

The existing approval queue can show the native Support case, customer and evidence reference to authorised reviewers and send that exact target when approving. Older actions retain their existing route. The guarded disposable SQL patch extends the existing `decide_agent_approval_with_target` transaction on a verified baseline: missing or changed target cannot authorize; the same step output records `reviewedNativeTarget`, which the worker preserves after resuming. No extra queue, no generic Work requirement, and no shared DB changes. The next gate is durable native proposal admission and dispatch against the actual reviewed migration chain, then a real signed-in test. The test fixture proves the existing decision function body plus patch in local PostgreSQL, not the live approval screen or a newly admitted production action.

## Durable admission proof

The native planner calls a narrowly scoped admission RPC for an opted-in tenant. Admission reloads canonical event, occurrence, source, customer and case; locks the current plan/run leases and requires sequential existing approval and execution steps. It inserts one PROPOSED organisation-scoped action attributed to Ellie’s principal and binds the existing execution step to that action ID. Neither admission nor registry grants a public generic action invocation. The human requester is separately bound from the Ellie actor and must differ from the approver. SQL replay and bad-source rejection are verified against a disposable schema. The path remains disabled pending a trusted persisted plan producer, canonical attempt-claim/runtime compatibility, migration sequencing and a signed-in end-to-end test. No second approval queue, no Work item, and no production writes.

## Event-to-plan queue

The default-off staff endpoint accepts only a Support case path and selected event ID. The disposable RPC derives the actor from authenticated context, verifies the source event, occurrence and currently confirmed customer, and atomically saves one existing ledger run, the native plan/approval/execution sequence, and a recognized RUN_READY wakeup. Replay by the requester returns the same run; it creates no business action or link before planner admission and independent approval. It does not rely on Work or Situation to land the plan. UI case/evidence selection, canonical migration integration, and real signed-in proof remain open. Both application switches stay off; do not apply experiment SQL to a shared database.

## Proposal identity compatibility

The live-format action INSERT guard on the clean Peekaboo baseline requires an auth user in `private.is_active_member`, even when `has_org_permission` recognises an active Ellie principal. Disposable reproduction returned `ACTIVE_ORG_MEMBERSHIP_REQUIRED` under service context with no human auth UID, despite an active membership and action.create.

The guarded candidate patch changes only this action’s INSERT branch. The native admission function creates one private, transaction-local-by-use fence row after checking leases, provenance, identity and current grants. For this one native action the trigger uses the checked human requester's action.create at admission and the verified Ellie principal rather than granting Ellie generic action.create, then consumes the exact organisation, scope, idempotency key, target and metadata. Direct unadmitted creation and other service actions remain rejected. The ordinary human membership check and all action update branches are unchanged. The disposable suite loads the exact baseline from Peekaboo and tests native proposal admission, no fence leftovers and legacy denial with no human auth UID. Do not apply the baseline fixture on shared projects. The SQL is still unnumbered and not installed anywhere shared; review rollout and exact teardown before the signed-in gate.

## Combined database rehearsal

The disposable suite now takes the same admitted Support Action through the exact captured Peekaboo decision transaction (with target-review patch), action INSERT/UPDATE guard, attempt claim, private effect, and canonical receipt finalizer. It proves one link, one receipt, source and reviewer attribution, no repeat execution, and no status change to the case. It uses synthetic tenants and simulated step leasing and auth context; it is not a signed-in browser or real Supabase test. No shared schema changes were made.

## Isolated signed-in acceptance

The protected candidate suite imports the dedicated Support harness test. It skips explicitly when the test fixture is absent and must never be reported as passed on a skip. With an installed fixture, real Supabase password sign-ins in synthetic accounts exercise a selected verified event, the live app routes on a temporary loopback server, the actual planner/worker and independent exact-target approval. The test forbids self-approval and stale evidence, expects one stored link and receipt, and accepts no Work side record. It does not exercise a real external provider or the browser UI.

`assemble-signed-in-fixture.mjs` only emits exact fixture SQL; it cannot connect to a database. Generate both setup and guarded teardown from the same immutable head and same fixture UUID. Run only on idle, exact Peekaboo migration 209 after reserving a single protected job and applicable approval. Do not set shared environment flags or use other projects. The test runs with its own temporary flags and registers its synthetic org; cleanup restores the previous exact trigger and approval functions and removes only the temporary schema with links from the cohort. It stops for checksum mismatch, unexpected links, or active fixture policies rather than dropping shared data. A disposable rollback test installed and removed the full fixture, preserved unrelated data and refused a mismatched fixture ID. Use a supervised cleanup follow-up even if the candidate fails.
The actual Peekaboo ELLIE_AUTOMATION role grants work.execute but not generic action.create. The final regression models that exact limit: verified native admission succeeds with no system action.create grant, while unrelated proposals remain subject to the existing action.create and membership checks. Fixture setup and exact cleanup passed again with this tighter scope.

## Legacy trigger compatibility in the signed-in queue

The first signed-in run found that `PLAN_OPERATIONAL_RESPONSE` is reserved by the actual Peekaboo trigger for a trigger-rule operating context. The native queue now emits `PLAN_NATIVE_OPERATION`, admitted and dispatched only on the registered native run. Approval loads the appropriate plan step based on the persisted run route. Existing Work and Situation planning, legacy step trigger and context requirement are unchanged. The local test loads the exact Peekaboo trigger: native queue commits, the same run rejects a legacy planning step without a trigger context, and the trigger hash remains unchanged. A fresh protected run using a new exact fixture is required after the previous run is terminal and its fixture is removed.
## Screen-to-receipt acceptance

The new picker uses the case ID already on screen, a permission-checked lookup and a bounded message preview. It neither accepts a pasted identifier nor calls providers. Choosing a message is read-only; the separate “Ask Ellie to prepare a proposal” action submits a request, not an approval. The server and database revalidate identity and tenant access when the request is queued and at execution. The picker is hidden unless the isolated client build explicitly sets `VITE_SUPPORT_EVIDENCE_REVIEW_ENABLED=true`; both server flags and the organisation opt-in remain mandatory.

The picker SQL is separate from the existing temporary fixture. Do not apply an old test fixture or assume previous cleanup covers the new function. A fresh isolated rollout needs a reviewed setup and exact teardown proof. For full acceptance, use separate signed-in requester and reviewer browsers and an authorised synthetic inbound case message. Start from the Support case, select the projected message, verify the proposal appears in organisation approvals with the exact case and source, approve there, then verify one committed link and authoritative result. Repeat the request without creating a second effect or a Work item. Verify the case remains open. A queued request or a generic success response alone does not pass.

Only once that flow passes, exercise Payment Reconciliation using a different projected source and the same planning, approval, dispatch and receipt path. An unverified customer message may open review; confirmation must use a verified provider transaction matched to the intended payment. Replay must not apply a second allocation, confirm an ambiguous match, or imply that service was restored. New source registration must not require changes to Ellie or Home.

The current checksum-pinned Support fixture requires the real browser test. The
existing protected exact-candidate job reaches it through the party relationship
integration suite; no pipeline variable or credential scope changes are needed.
A missing fixture is not a signed-in pass, and an older fixture must not be reused.
Test-only browser dependencies and client dependencies are installed from their
lockfiles with lifecycle scripts disabled in an environment that has no database
credentials. The protected runner checks Chromium's shared libraries and
installs signed Debian dependencies only when missing in its disposable
Bookworm job container. It does not touch the runner host. Chromium only
uses browser-safe authentication. The real Support
picker and Approvals components are mounted in a test-only shell. The test signs
in two separate Supabase browser sessions and drives the actual request and
approval controls. It is not deployed-app navigation, provider OAuth, or a
separate organisational verification decision.
