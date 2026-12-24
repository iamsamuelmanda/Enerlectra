# Database and tenant isolation assessment

**Projects inspected:** production/canonical and designated test project (read-only inspection)  
**Date:** 2026-12-04  
**Schema mutation:** none. Migration 202 is repository-only.

## Inventory

| Measure | Production | Test project |
|---|---|---|
| Public tables | 104 | 104 |
| Tables with RLS enabled | 104 | 104 |
| Policies | 147 | 147 |
| `SECURITY DEFINER` functions | 67 | 67 |
| Tables without `FORCE RLS` | 20 | 20 |

The high policy count and the consistent use of `private.has_org_permission` / `private.is_active_member` show that tenant isolation is a designed property, not an afterthought. Tables with RLS and zero authenticated policies are service-role-only paths, which is the safe default.

## SEC-002 — Actor self-reactivation and self-role mutation (High, drift risk)

> **Correction (2026-12-07).** The original evidence line "`public.actors` grants `UPDATE` to `authenticated`" was derived from migration 001 in isolation and mis-stated the **effective** privilege. A privilege is the accumulated result of every statement that touched it, and the canonical schema has not carried a table-level actor `UPDATE` since migration 022. The finding is therefore reclassified: it is a **drift risk**, not an open canonical gap, and migration 203 reasserts an existing control rather than closing one. The read-only production inspection of 2026-12-04 found the column-scoped grant already in place.

**Evidence**

- Policy `actors_update_self` (`supabase/v2/migrations/025_actor_rls_initplan_optimization.sql`) is:
  - `USING (auth_user_id = (select auth.uid()))`
  - `WITH CHECK (auth_user_id = (select auth.uid()))`
- It does not restrict columns. The earlier 001 policy's `actor_type = 'HUMAN'` clause was dropped in 025.
- Columns include `status`, `actor_type`, `email`, `phone`, `display_name`, `auth_user_id`.
- **The effective privilege is narrower than the policy.** Migration 022 revoked the table-level `UPDATE` on `public.actors` and granted `UPDATE (display_name, email, phone)` instead, and migration 023 revoked the table-level `INSERT`. The 2026-12-04 read-only inspection of production confirmed `authenticated` held **no table-level `UPDATE`**, with column grants limited to the three profile columns. The 2026-12-04 live verification below independently confirms the effect: the lifecycle writes were refused with `permission denied for table actors`, which is a privilege-layer refusal, not a policy-layer refusal.
- The policy therefore remains the only broad element: the control depends entirely on the column-level grant being present in every deployed environment.

**Attack** (reachable only where the migration 001 table-level grant is still deployed)

1. An actor is suspended by an administrator (`actors.status = 'SUSPENDED'` or `'DISABLED'`).
2. The actor still has a valid Supabase session/refresh token.
3. The actor calls PostgREST directly with its own JWT: `PATCH /rest/v1/actors?id=eq.<own id>` with `{"status":"ACTIVE"}`.
4. RLS allows the row because `auth_user_id = auth.uid()`; no column guard exists.
5. The resolver now sees `ACTIVE` and restores access. `actor_type` could also be changed to `SYSTEM`, which some workflows treat differently.

**Blast radius:** any tenant the actor still has an active membership in. It does not by itself restore a revoked membership, but it defeats actor-level suspension and any workflow that trusts `actor_type`.

**Reassertion (migration 203):** `REVOKE UPDATE ON public.actors FROM authenticated;` then `GRANT UPDATE (display_name, email, phone) ...`. This preserves self-service profile editing while removing lifecycle and identity fields. Because migration 022 already established this control, migration 203's actor statements are an idempotent reassertion and the behaviour they describe is unchanged.

**Verification:** static contract test added, and live verification performed on the test project on 2026-12-04. A request authenticated as a suspended actor could update `display_name` but not `status` or `actor_type`; both denied with `permission denied for table actors`. A profile `email` change did not alter `auth.users.email`. Synthetic fixtures were removed afterwards. `test/migration-203-detection-control.test.mjs` now derives the effective privilege by replaying the ordered grant/revoke chain and asserts that the canonical pre-203 baseline was already column-scoped.

## SEC-003 — RLS helpers ignore organisation status (High)

**Evidence (production function bodies obtained with `pg_get_functiondef`)**

`private.is_active_member` and `private.has_org_permission` join `memberships` and `actors`, check `a.status = 'ACTIVE'` and `m.status = 'ACTIVE'`, but never join or check `organizations.status`.

The API resolver **does** reject `ORGANIZATION_INACTIVE`. However, the browser holds the Supabase publishable key, so a member can call PostgREST directly and bypass the API. RLS then evaluates only membership and actor status.

**Attack:** a member of a suspended or archived organisation keeps reading and mutating tenant data through PostgREST. If the organisation is suspended for non-payment, abuse or offboarding, the restriction is only cosmetic.

**Fix (migration 203):** both helpers join `public.organizations o on o.id = m.organization_id` and require `o.status = 'ACTIVE'`.

**Behavioural trade-off:** a suspended organisation's own manager can no longer reactivate it through tenant RLS; platform administration must use the service role. This is the intended security posture and should be confirmed by the product owner.

**Verification:** applied to the test project on 2026-12-04. An active member of an active test organisation saw it; the same member saw 0 rows for a suspended test organisation, and the suspended organisation's owner could not reactivate it (`0` rows). `service_role` could perform controlled recovery. Production remains pending.

## SEC-004 — Action metadata mutable after approval (Medium)

**Evidence**

- `actions_update_operator` allows any authenticated member with `action.create`, `action.authorize` or `work.execute` to update rows in their organisation.
- `private.enforce_action_integrity()` (migration 199) freezes organisation, work item, scope, action type, consequence class, requester, idempotency key and `target`, but **not** `metadata`.
- `actions.metadata.capabilityInvocation` is read by the worker and validated with `hasCapabilityInvocationBinding`, which only compares `capabilityKey`, `operationKey` and `contractVersion` (all fixed per action type).
- `target` carries the executable parameters and is already immutable, so the practical impact is bounded: an attacker can corrupt or clear the binding (denial/failure) but cannot retarget the action.

**Why it still matters:** approval integrity should bind the entire execution contract. Freezing `metadata` removes a class of TOCTOU ambiguity and prevents future use of metadata for parameters.

**Fix (migration 203):** add `old.metadata is distinct from new.metadata` to the immutable field set.

**Verification:** live test on 2026-12-04. Authenticated `metadata`, `target` and `consequence_class` mutations were rejected with `AUTHORIZED_ACTION_FIELDS_IMMUTABLE`; `PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED` succeeded; a terminal mutation was rejected with `ACTION_TERMINAL_IMMUTABLE`.

## SEC-005 — Test-project schema drift (Medium assurance)

**Evidence**

- Production: `public.capture_capability_operation_event()` ACL is `postgres` + `service_role`; `search_path=pg_catalog`.
- Test project: same function ACL is `PUBLIC` + `anon` + `authenticated` + `service_role`; `search_path=pg_catalog, public`.
- Repository migration 177 revokes `PUBLIC`, `anon`, `authenticated`; the test project has older migration names (`173_*`, `174_*`) rather than the repository's `176_*`, `177_*`.

`capture_capability_operation_event` is a trigger function; PostgreSQL refuses direct invocation outside a trigger, so the test ACL is not an immediate exploit. The finding is that **the test environment does not faithfully represent the repository's security migrations**, which weakens every "tested" claim made against it.

**Action:** migration 203 was applied to the test project on 2026-12-04 and repaired the trigger-function ACL/search_path, the helper functions and the action trigger. The test project also retains an unreleased branch migration `202_customer_import_execution_and_recovery`; that migration must be reconciled through its owning branch, not replayed or deleted. Do not hand-edit production. Keep migration numbering/name reconciliation as a separate reviewed change.

## SEC-010 — Tables without FORCE RLS (Low, defence in depth)

Twenty tables rely on normal RLS, including `actors`, `organizations`, `memberships`, `intelligence_memories`, `intelligence_learning_events` and several service-only evidence/conversation tables. Normal RLS still constrains `authenticated` and `anon`; `FORCE` only removes the table owner's bypass. The service role is intentionally allowed to bypass. No direct exposure was found, but forcing RLS on tenant tables reduces the chance that a future definer function or owner-run job accidentally bypasses policy. Recommend a follow-up after confirming service-role jobs do not depend on owner bypass.

## SEC-011 — `mark_tenant_aggregate_purge` without `search_path` (Info, false positive)

**Evidence:** `private.mark_tenant_aggregate_purge()` has `proconfig = (none)`. Migration 105 set `search_path = ''`, but migration 150 deliberately recreated the function without it.

**Rationale (migration 150 comment):** a function-level `search_path` setting is restored when the function exits, which would discard the transaction-local `app.tenant_aggregate_purge_id` marker before FK cascades run. The function only calls `pg_catalog.set_config` and reads `OLD.id`, both fully qualified. The `private` schema is not usable by `anon`/`authenticated`.

**Conclusion:** not a vulnerability. Retain as a documented exception with the same regression protection as the approval RPC.

## Definer-function and grant review

- 66 of 67 definer functions set an empty or explicit `search_path`.
- The exception above is documented and safe.
- `public.capture_capability_operation_event` is correctly restricted in production; migration 203 re-asserts the revoke idempotently.
- `public.decide_agent_approval` grants execute only to `authenticated`; the security exception is documented in `docs/architecture/AGENT-APPROVAL-SECURITY-EXCEPTION.md`.
- No `SECURITY DEFINER` view with missing `security_invoker` was found in the inspected set.
- Service-role-only tables have no authenticated policies; authenticated grants on tables such as `intelligence_memories` are inert without an INSERT/UPDATE/DELETE policy.

## Production reconciliation for migration 203 (read-only, 2026-12-04)

Production (`supabase-canonical`) migration history has 214 entries; the latest is `20261204053036` = `202_customer_import_execution_and_recovery`. Migration 203 is **not** applied. Read-only inspection of the production objects that 203 changes shows:

| Object | Production now | Effect of 203 |
|---|---|---|
| `private.is_active_member(uuid)` | Checks actor and membership status; does **not** join `organizations` | Adds `organizations.status = 'ACTIVE'`; stricter only |
| `private.has_org_permission(uuid, text)` | Checks actor, membership, role and permission; does **not** join `organizations` | Adds `organizations.status = 'ACTIVE'`; stricter only |
| `private.enforce_action_integrity()` | Freezes identity, target and consequence fields, but **not** `metadata` | Adds `metadata` to the immutable set; stricter only |
| `public.actors` grants | `authenticated` has **no table `UPDATE`**; column grants are only `display_name`, `email`, `phone` | Re-asserts the same least-privilege grant; no behavioural change |
| `capture_capability_operation_event` | ACL is `postgres` + `service_role`, `search_path=pg_catalog` | Idempotent re-assert; no change |

No production data rows are rewritten. The only intended behaviour changes are: direct PostgREST access by a member of a suspended/archived organisation stops returning rows, and `actions.metadata` can no longer be changed after creation. Both are stricter security controls; neither changes the documented API contract.

**Current deployment state (2026-12-04, 19:04 UTC):** the hardened API and both Vercel frontends are deployed and live-verified against production data at migration 202. `/api/health` returns 200 through the `app.enerlectra.com` proxy, so the pre-203 application is healthy. The `supabase-canonical` tooling available to this programme is read-only (SQL and migration listing, no apply operation); production application of 203 therefore requires the founder-approved controlled runner and cannot be performed from this environment. No production mutation has occurred.

**Deployment sequence (requires coordinated approval):**

1. Confirm no in-flight import/execution migration is incomplete; `202` is already applied in production, so 203 stacks directly on it.
2. Take the normal Supabase backup/PITR checkpoint and record the migration version before applying.
3. Apply `203_tenant_access_hardening.sql` through the controlled migration runner, not by hand.
4. Verify: function bodies contain the `organizations` join and the `metadata` comparison; `actors` table ACL has no `authenticated UPDATE`; the migration version is recorded.
5. Run authenticated smoke checks: profile edit succeeds; suspended-actor lifecycle edit is denied; suspended-organisation reads return zero rows; approved action execution still succeeds; terminal/approved mutations are rejected.
6. Reconcile `204_native_customer_atomic_execution` separately. It is already stacked after 203 on `origin/feat/ellie-native-customer-execution`; do not apply it as part of this security change.

**Rollback:** re-apply the previous function definitions and grant from the captured pre-change definitions. Do not delete migration history. Because the changes are stricter and non-destructive, rollback is only needed if a legitimate workflow is blocked; capture evidence before changing anything.

**Merge ordering:** `feat/ellie-native-customer-execution` contains an identical 203 plus 204 and explicitly depends on 203. Land 203 first (via this security branch or the feature branch, not both as separate histories), then 204. If both branches apply 203, the migration runner must treat the second as already applied rather than replaying it.

## Verification results and remaining plan

Completed on the test project on 2026-12-04:

1. Migration 203 applied through the migration runner (`20261204032110`).
2. A suspended actor's direct lifecycle-field update was denied; profile columns remained editable.
3. A suspended organisation returned 0 rows to its member and could not self-reactivate; `service_role` recovery worked.
4. Authenticated `actions.metadata`, `target` and `consequence_class` mutations were rejected after proposal/approval.
5. Trigger-function ACL is `postgres` + `service_role`, `search_path=pg_catalog`.

Still required:

1. Re-run the authenticated tenant-isolation suite and the approval/execution suite against the repaired test project.
2. Apply to production in a coordinated window with a rollback plan.
3. Add a schema-drift check so repository and test/production ACLs and migration histories are compared automatically.

## Migration 202 history reconciliation (2026-12-04)

The two environments do **not** have identical `supabase_migrations` histories, and that is now an explicit, reviewed condition rather than an assumption.

| Environment | 202 record | Later records | Meaning |
|---|---|---|---|
| Production `supabase-canonical` | `20261204053036` = `202_customer_import_execution_and_recovery`; 214 total entries | None after 202 | Production is the canonical release point and is exactly one migration behind this branch |
| Test `supabase-test` | `20261204025715` = `202_customer_import_execution_and_recovery` | `20261204032110` = `203_tenant_access_hardening`; `20261204081026` = `204_native_customer_atomic_execution`; `20261204091548` = `205_organization_action_outcome_verification`; `20261204144712` = `206_agent_atomic_run_plan_admission`; `20261204151932` = `207_native_ellie_principal_authority` (parallel native workstream) | Test is a moving verification environment, ahead of both branches, and is not the source of production migration truth |
| Repository `origin/main` | `203_tenant_access_hardening.sql` | None | The security branch adds only 203 |
| Repository `feat/ellie-native-customer-execution` | `203` (identical) plus `204`, `205`, `206` | — | Native work depends on 203 and must not be merged as a second 203 history |

Several older test records also carry drifted names (for example a contract-payment migration recorded under a different numeric prefix). Those rows are historical facts in a disposable verification project. They must not be replayed, renamed or deleted, and they must not be copied into production. The repository files plus the production history are authoritative.

**Decision:** 202 is already applied in both environments and in the repository; it is not replayed. 203 is applied exactly once, from this branch, on top of production 202. The native branch rebases onto the resulting main and contributes 204–206 afterwards. The test project's 203/204/205/206 rows are retained as evidence and are not promoted by copying rows.

**Residual drift risk:** because the test project was built from an earlier draft set, a passing test is not proof that production will behave identically. The post-deploy assertions below are the production acceptance gate; test results are supporting evidence only.

## Production release sequence for 203

This is the exact sequence for the approved production window. Steps 1–3 are read-only; step 4 is the only mutation.

1. **Confirm release point.** Production must report `202_customer_import_execution_and_recovery` as its latest migration and must have no in-flight import/execution work. Record the version and time.
2. **Capture pre-change state.** Run `docs/security/sql/203_preflight_capture.sql` against production and store the output with the change record. Confirm `203_tenant_access_hardening` is absent.
3. **Checkpoint.** Take the normal Supabase backup/PITR checkpoint and record it. Confirm the migration file checksum matches the reviewed branch.
4. **Apply.** Run only `supabase/v2/migrations/203_tenant_access_hardening.sql` through the controlled migration runner. Do not hand-edit functions, grants or migration rows. Do not apply 204–206 in this window.
5. **Assert.** Run `docs/security/sql/203_post_deploy_verify.sql`. Every row must be `passed = true`. The migration must appear exactly once.
6. **Authenticated acceptance.** With real sessions on the production project, verify: profile edit succeeds; suspended actor lifecycle edit is denied; suspended organisation returns zero rows and cannot self-reactivate; `service_role` recovery works; action `metadata`/`target`/`consequence_class` rewrites are rejected after approval; `PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED` succeeds; terminal mutation is rejected; `anon` has no table access.
7. **Traffic and observation.** Restore normal traffic and watch API error rates and approval/execution flows for the agreed observation window. Record results against the change record.

**Expected post-deploy assertion result:** the four currently failing production checks — `migration_203_recorded`, `is_active_member_requires_active_organisation`, `has_org_permission_requires_active_organisation` and `action_metadata_frozen_after_creation` — must all flip to `true`. The other seven checks already pass in production and must remain `true`.

**Compatibility with the application flow:** `server/src/services/actions.ts` authorises and transitions actions by writing only `status`, `authorized_by_actor_id` and the timestamp fields; it does not rewrite `metadata` after creation. Freezing `metadata` therefore closes the post-approval binding gap without breaking the documented approval or execution path. No self-service code path was found that updates `actors.status` or `actors.actor_type`; profile edits use the three granted columns.

**Verified on the test project (2026-12-04):** all 11 assertions in the post-deploy SQL pass. **Production (read-only, same date):** the four checks above fail and the seven preservation checks pass, exactly matching the reconciliation table.

**Recovery:** 203 is additive and stricter only. If a legitimate workflow is blocked, restore the captured pre-change definitions and the `actors` grants from step 2 and re-run the preflight capture; do not delete the migration row. Because no data is rewritten, recovery does not require a data restore. If the migration runner fails mid-transaction, confirm the transaction rolled back before retrying; do not partially re-run statements by hand.

## Migration ordering with the native capability workstream

- **203 first.** Land MR !292 (security) or otherwise apply 203 once. MR !293 (`feat/ellie-native-customer-execution`) already contains an identical 203 and explicitly depends on it.
- **Then 204, 205, 206** from MR !293 in numeric order. 204 is `native_customer_atomic_execution`; 205 is `organization_action_outcome_verification`; 206 is `agent_atomic_run_plan_admission`.
- **Do not merge both branches as independent 203 histories.** If the native branch is rebased after 203 lands, its 203 becomes a no-op/already-applied; the runner must record it once. The native branch also needs to reconcile the current `main` (it is two commits behind) and resolve the `package.json` test-list union.
- **No production 204–206 in the security release window.** They are product capability changes and carry their own acceptance coverage.
