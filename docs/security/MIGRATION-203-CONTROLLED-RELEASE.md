# Migration 203 — controlled production release procedure

**Status:** release candidate prepared for independent review. Not authorised for production execution.
**Scope:** Security Closure 01 — `supabase/v2/migrations/203_tenant_access_hardening.sql`.
**Prepared on:** 2026-12-07, from `origin/main` at `caed19d97d597f2190c7f3fc771b8e64aa264f88`.
**Branch:** `security/migration-203-release-preparation`.

This document is the runbook for a single, controlled, independently reviewed
production application of migration 203. It is written so that a reviewer can
confirm every claim in it, and so that an operator can execute the window
without improvising.

Nothing in this document has been executed against production. The preparation
work is repository work: an authenticated acceptance suite, a repaired Ellie
authorisation test, a detection control, CI wiring, and this procedure.

---

## 1. What migration 203 changes, and what it does not

Migration 203 addresses four findings from the December 2026 security
assessment. It is **additive and stricter only**: it rewrites three function
bodies, narrows one table grant, and re-asserts one trigger-function ACL and
search path.

Two of the four are **canonical gaps** and two are **reassertions**. The
distinction matters for this release: a reassertion states a control the
canonical schema already carried, so it changes no behaviour in a correctly
deployed environment, and it must not be recorded as the closure of a live
gap. The classification below is derived by replaying the ordered migration
history in `test/migration-203-detection-control.test.mjs`, not asserted.

| # | Finding | Classification | Change | Effect |
|---|---|---|---|---|
| 1 | `private.is_active_member` / `private.has_org_permission` did not consider the organisation's own status | **Canonical gap.** The last pre-203 definitions (002 and 190) check actor and membership status but never join `public.organizations`. | Both helpers join `public.organizations` and require `o.status = 'ACTIVE'` | A caller using a Supabase access token directly against PostgREST can no longer read tenant rows of a suspended or archived organisation. The API tenant resolver already blocked this; 203 closes the PostgREST path that bypassed it. |
| 2 | `actors_update_self` lets an authenticated actor update every column of its own actor row | **Reassertion.** The policy is broad, but the *effective* privilege was already column-scoped: migration 022 revoked the table-level `UPDATE` on `public.actors` and granted `UPDATE (display_name, email, phone)` instead, and migration 023 revoked the table-level `INSERT`. The 2026-12-04 read-only production inspection confirmed the same state in production. | `revoke update on public.actors from authenticated;` then `grant update (display_name, email, phone)` | **No canonical behaviour change.** A suspended actor could already not reactivate itself. The acceptance check is retained as a **drift detector**: it fails in any deployed environment whose actor ACL still carries the migration 001 table-level grant. |
| 3 | The action integrity trigger froze identity, target and consequence fields but not `metadata` | **Canonical gap.** The last pre-203 definition (199) freezes ten fields, and `metadata` is not among them. | `old.metadata is distinct from new.metadata` added to the immutable set | An approved action's invocation binding can no longer be rewritten. |
| 4 | The trigger-function ACL and search path had drifted on the test project | **Reassertion.** The repository carried the revoke and the pinned search path since migration 177. The 2026-12-04 read-only inspection found production already correct and the **designated test project** drifted. | `alter function … set search_path = pg_catalog` and `revoke all … from public, anon, authenticated` | Defence in depth. **No production drift is claimed**: the dated observation is that production was already correct and the verification environment was not faithful to the repository. |

Migration 203 does **not** rewrite any production data row, does not change any
documented API contract, and does not introduce a feature flag or configuration
change. The application paths that the hardening touches remain functional:
profile edits use the three granted columns, and
`server/src/services/actions.ts` transitions actions by writing only `status`,
`authorized_by_actor_id` and the timestamp fields.

The two reassertions (findings 2 and 4) are still worth applying. They make the
control explicit and idempotent in the applied migration, they re-establish it
in any environment whose ACL drifted, and they give the release window a
single artefact that carries all four conditions. What they do not do is close
a canonical gap, and the release record must say so.

---

## 2. Migration identity and checksum

The reviewed artefact is a single file. Its identity must be confirmed at the
moment of execution, not remembered.

| Property | Value |
|---|---|
| Path | `supabase/v2/migrations/203_tenant_access_hardening.sql` |
| Size | 11 093 bytes, 227 lines |
| Git blob id | `5c6f62211cfc55f8d50e2838c83cb453e72b5f8a` |
| SHA-256 | `caf9ccda8909fb60be004d08fd3d54405b512e7842cd302b9a957c6c0f497057` |

The blob id is byte-identical on `origin/main`,
`feat/connected-tools-completion` and `origin/feat/ellie-native-customer-execution`.
The file must **not** be renumbered. 203 is the reviewed number, 204 is the
next free number on `main`, and the connected-tools `204–208` range is a
separate, unreconciled collision that must not be integrated into this release.

Confirm the artefact before applying:

```bash
git rev-parse origin/main
git show origin/main:supabase/v2/migrations/203_tenant_access_hardening.sql | git hash-object --stdin
sha256sum supabase/v2/migrations/203_tenant_access_hardening.sql
```

Both hashes must match the table above. If either differs, stop: the file has
been edited and the review is void.

---

## 3. Exact execution mechanism

The canonical migration path for this repository is the directory
`supabase/v2/migrations/`, applied in ascending numeric order by the controlled
Supabase migration runner. The runner records one row per applied file in
`supabase_migrations.schema_migrations`, and the file is applied as a single
transaction.

Required properties of the execution:

1. **One file, one run.** Apply only `203_tenant_access_hardening.sql`. Do not
   apply 204–206 in this window; they are product capability changes and carry
   their own acceptance coverage.
2. **Through the runner, never by hand.** Do not paste statements into the SQL
   editor. Do not hand-edit `supabase_migrations.schema_migrations`. The runner
   must record the migration exactly once.
3. **The recorded version string is not predictable.** The repository does not
   pin a runner script or a version-string convention, and the version recorded
   in the verification project for this migration was `20261204032110` — a
   timestamp, not the numeric prefix. The operator must therefore record the
   exact runner invocation and the resulting version string in the change
   record. Every verification query in this document keys on
   `name = '203_tenant_access_hardening'` precisely so that the version string
   does not have to be predicted.
4. **Production project.** The runner must target the **production** Supabase
   project. The canonical production project is `enerlectra-v2`, whose project
   ref is `mtyhzvkiuibigjximsix`; this is the same identity recorded in
   `docs/verification/2026-12-01-native-workflow-release.md` and
   `docs/security/SECURITY-CONTROL-BASELINE.md`.

   **The isolated Peekaboo verification project `nbtsjtemfvnrnohmbzie` is a
   wrong target for this window.** It is a disposable verification environment
   used by the authenticated CI gates, it has a different migration history,
   and it is not production. If the runner targets it, the migration is applied
   to the wrong database and the production release point is unchanged.

   Before the window opens, the operator must read the project ref from the
   founder-held runner configuration, record it in the change record as E8, and
   confirm that it is `mtyhzvkiuibigjximsix`. The operator does not take this
   value from this document alone; it is a cross-check against founder-held
   configuration, not the source of it. If the two disagree, stop and
   escalate.
5. **Single transaction.** If the runner fails mid-transaction, confirm the
   transaction rolled back before any retry. Do not partially re-run statements.

**The exact runner command line is an operator input, not a repository
constant.** The repository contains no migration-runner script and no
`supabase/config.toml`; the runner is a founder-controlled tool. The operator
must write the exact command into the change record before running it, and the
reviewer must confirm that it applies the single file above in numeric order
and records it once.

---

## 4. Required founder authorisations

All five must be recorded, with name, timestamp and the evidence reference,
before the window opens. This workstream does not carry any of them.

| # | Authorisation | Why it is required |
|---|---|---|
| A1 | Approve the migration artefact and its checksum (§2) | The review is void if the file changes after review. |
| A2 | Approve the execution window, its start and end time, and the observation period | The window is a production change with a rollback path. |
| A3 | Authorise the controlled runner against the production project (§3) | Only the founder holds the production migration path. |
| A4 | Authorise the authenticated production acceptance run against isolated synthetic identities (§8) | This creates and removes identities in the production project. It must never touch a real customer account. |
| A5 | Authorise the preflight capture and the backup/PITR checkpoint (§6, §7) | The capture reads production schema definitions; the checkpoint is the recovery anchor. |

No merge, deployment, migration execution or production configuration change
may occur without these authorisations. No direct push to `main`, and no
bypassing of protected-branch controls.

---

## 5. What is verified, and what is not, at the time of writing

This section exists so that no reviewer mistakes historical documentation for
current verification.

### Verified in the repository (evidence in this branch)

| Claim | Evidence |
|---|---|
| Migration 203 contains all four hardened conditions | `test/migration-203-detection-control.test.mjs`, `test/tenant-access-hardening-contract.test.mjs` |
| The detection logic distinguishes the secure migration from the canonical pre-203 baseline, derived by replaying the ordered migration history | `test/migration-203-detection-control.test.mjs` |
| The canonical pre-203 **actor** baseline is derived by replaying the ordered grant/revoke chain, not by reading migration 001 in isolation, and is already column-scoped | `test/migration-203-detection-control.test.mjs` — the replay is proven to be a detector by removing migration 022's revoke and grant and observing the insecure result |
| The four findings are classified as two canonical gaps and two reassertions, from the replay rather than from prose | `test/migration-203-detection-control.test.mjs`, `test/tenant-access-hardening-contract.test.mjs` |
| A single-condition regression in any of the four hardened conditions is reported | Mutation tests inside the same file (9 mutants) |
| The Ellie generation gate is ordered before inference and persistence, is keyed on `recommendation.generate`, and cannot be satisfied by `recommendation.read` | `test/v2-ellie-generation-authorization.test.mjs` (8 mutants) |
| The eight acceptance checks are implemented as behavioural tests against a real database with real authenticated sessions | `test/migration-203-tenant-access-hardening.live.test.mjs` |
| The Ellie generation boundary is enforced at runtime, with the inference provider observed directly | `test/v2-ellie-generation-authorization.live.test.mjs` |
| An authorised Ellie generation **persists** a recommendation for the seeded situation in the correct tenant, and a read-only actor's request persists nothing, reaches no inference provider and mutates no conversation | `test/v2-ellie-generation-authorization.live.test.mjs` — the positive and negative controls are paired |
| Both live suites fail closed unless the target project is positively identified, and read no generic `SUPABASE_*` variable | `test/support/live-test-target.mjs`; asserted by the `REQUIRE_*` guard that throws instead of skipping |
| An interrupted setup leaves no synthetic account behind, and cleanup touches nothing the run did not create | `test/synthetic-fixture-cleanup.test.mjs` (failure injection at every setup step) |
| The secret scans cannot be weakened into failing open | `test/security-tooling-contract.test.mjs` |

### Not verified — must be established by the operator before the window

| Claim | Current state | How to establish it |
|---|---|---|
| Current production migration head | **Unverified.** The last recorded observation is in `docs/security/DATABASE-TENANT-ISOLATION-ASSESSMENT.md` dated 2026-12-04. That is historical documentation, not current verification, and it must not be cited as the current release point. | §6 step 1 |
| Production `supabase_migrations` history | **Unverified.** Same basis as above. | §6 step 1 |
| Whether `203_tenant_access_hardening` is absent from production | **Unverified.** | §6 step 2 |
| Production function bodies for the three changed functions | **Unverified.** | §6 step 3 |
| Production `public.actors` grants | **Unverified.** The 2026-12-04 observation recorded a column-scoped grant, which is the expected state and means migration 203's actor statements are an idempotent reassertion there. It is a dated observation, not current verification. | §6 step 3 |
| Backup / PITR availability, and a restorable checkpoint | **Not verified. Availability is not confirmed.** A checkpoint must be taken and confirmed in the window; this document does not assert that one exists today or that recovery from one has been rehearsed. | §7 |
| Recovery readiness | **Not verified.** Recovery is planned (§10) but has not been rehearsed against production. | §7, §10 |
| Behaviour of the acceptance suite in the live environment | **Execution pending.** The suites are authored and statically verified; they can only be executed in the authenticated CI gate or by an operator with credentials. | §8 |
| Behaviour of the acceptance suite against the **exact candidate revision** | **Execution pending.** The candidate gate exists and is bound to a SHA (§8 step 8a), but it has not been run against this revision. | §8 step 8a |
| The candidate introduces no additional secret exposure | **Verified for the candidate range** (scoped scan clean; the working-tree scan is unchanged by this change set). The **repository history** still contains the SEC-001/SEC-012/SEC-013 exposure, which is an open, founder-owned blocker. | `docs/security/CREDENTIAL-EXPOSURE-ASSESSMENT.md` |

### Why production state could not be read from the preparation environment

The preparation environment has no authorised read-only path to the production
database. The precise blockers, so a reviewer can reproduce them:

1. No Supabase MCP server or database tool is connected
   (`list_mcp_resources` returns no resources and no templates).
2. The Render deployment exposes **no Postgres instances** — the production
   database is Supabase, so `list_postgres_instances` cannot reach it.
3. `render.get_service` does not expose an `envVars` payload for the production
   service `srv-da12g5dbedkc73bsse80`, so the production Supabase URL and keys
   are not reachable through the Render tooling.
4. No Supabase credentials are present in any local environment or `.env` file
   in any worktree.
5. The application exposes no migration-version endpoint. `/api/health`
   (`server/src/index.ts:275`) probes only `supabase.from('organizations').select('id').limit(1)`.
6. `supabase_migrations.schema_migrations` is not PostgREST-exposed, so it
   cannot be read through the data API even with the anon key.

Accordingly, this procedure does **not** state a production migration head. The
operator establishes it in §6.

---

## 6. Preflight — read-only, and the acceptance criteria for proceeding

Run every step before the window opens. Save the complete output with the
change record. Nothing in this section mutates the database.

### Step 1 — establish the production release point

```sql
select version, name, inserted_at
from supabase_migrations.schema_migrations
order by version desc
limit 10;

select count(*) as total_migrations
from supabase_migrations.schema_migrations;
```

Record the exact head version, its name and the timestamp. **Proceed only if**
the head is the migration immediately preceding 203 in the canonical sequence
and no import or execution migration is in flight.

### Step 2 — confirm 203 is not already applied, and that the query hit production

```sql
select version, name
from supabase_migrations.schema_migrations
where name = '203_tenant_access_hardening';
```

**Must return zero rows.** A non-zero result is a **wrong-target or
already-applied signal**, not bookkeeping:

- **One row.** First establish *which database the query ran against*. If it
  was production, the migration is already applied: stop, do not re-apply, and
  reconcile with the change record. If it was **not** production — most likely
  the isolated Peekaboo verification project `nbtsjtemfvnrnohmbzie` — then the
  query was run against the wrong target: discard the result, re-establish the
  production target from §3 item 4, and re-run the whole of §6 against
  production. A zero-row result on the wrong project is not evidence that
  production is un-migrated.
- **Two rows.** A duplicate history exists: stop and escalate.

Record the project ref alongside the query output, so the reader of the change
record can tell which database answered.

### Step 3 — capture the pre-change definitions

Run `docs/security/sql/203_preflight_capture.sql` in full. It captures, in
read-only form:

- the migration head and the conflicting-203 check;
- the definitions of `private.is_active_member(uuid)`,
  `private.has_org_permission(uuid,text)` and
  `private.enforce_action_integrity()`;
- the `public.actors` table and column privileges;
- the ACL and `proconfig` of `public.capture_capability_operation_event()`;
- the definitions of the deliberate exceptions
  `public.decide_agent_approval(uuid,uuid,text,text)` and
  `private.mark_tenant_aggregate_purge(uuid)`.

These captured definitions **are** the recovery artefact. If the window is
abandoned after a partial change, they are what gets restored.

### Step 4 — evaluate the preflight acceptance criteria

Proceed to §7 only if every criterion below is met.

| # | Criterion | Evidence required |
|---|---|---|
| P1 | The production migration head is the expected predecessor of 203 | §6 step 1 output |
| P2 | `name = '203_tenant_access_hardening'` returns zero rows | §6 step 2 output |
| P3 | The captured `private.is_active_member` does **not** join `public.organizations` | §6 step 3 output, or the absence of that join |
| P4 | The captured `private.has_org_permission` does **not** join `public.organizations` | §6 step 3 output |
| P5 | The captured `private.enforce_action_integrity` does **not** contain `old.metadata is distinct from new.metadata` | §6 step 3 output |
| P6 | `authenticated` has **no** table-level `UPDATE` on `public.actors`, and column `UPDATE` is limited to `display_name`, `email`, `phone` | §6 step 3 output |
| P7 | `public.decide_agent_approval(uuid,uuid,text,text)` is executable by `authenticated` and not by `anon` | §6 step 3 output |
| P8 | `private.mark_tenant_aggregate_purge` has no `search_path` override | §6 step 3 output |
| P9 | The artefact hashes match §2 exactly | `git show` and `sha256sum` output |

**P6 note.** This is the expected outcome, not a discrepancy. The canonical
schema has limited the actor `UPDATE` to the three profile columns since
migration 022, and the 2026-12-04 read-only inspection found the same state in
production. Migration 203's actor statements are therefore an **idempotent
reassertion** there. Record it as "already least-privilege; 203 reasserts it".
A *table-level* `UPDATE` still present in production would be the genuine
discrepancy: it would mean the deployed ACL had drifted from the canonical
history, and it is a stop condition.

**P3–P5 note.** If production already satisfies a criterion, record the same
way. A criterion that is *partially* satisfied — for example
`has_org_permission` joins `organizations` but does not require
`status = 'ACTIVE'` — is a genuine discrepancy: stop and escalate to the
founder, because the deployed schema does not match the reviewed baseline.

---

## 7. Backup and recovery availability

**Availability is not asserted.** This section defines what must be true at the
moment of execution, not what is believed to be true today.

Before the window opens, the operator must:

1. Take the normal Supabase backup or PITR checkpoint for the production
   project, or confirm that the platform's scheduled backup covers the window.
2. Record the checkpoint identifier and its timestamp.
3. Record the retention window and the documented restore procedure for the
   production project.
4. Confirm that the restore procedure is available to the operator **during**
   the window, and record who holds the authority to invoke it.

If any of the four cannot be recorded, the window does not open. A migration
with no confirmed recovery anchor must not be applied, regardless of how
additive the migration is.

**A checkpoint is not the recovery plan.** Migration 203 rewrites no data, so
the planned recovery (§10) restores definitions and grants from the §6 step 3
capture rather than restoring a backup. The backup remains the last-resort
anchor for a defect that the definition-restore cannot address, and it must
still exist.

---

## 8. Execution and post-deployment verification

### Step 5 — apply

1. Confirm the authorisations A1–A5 are recorded.
2. Confirm the artefact hashes one final time (§2).
3. Apply `203_tenant_access_hardening.sql` through the controlled runner
   against the production project, applying nothing else.
4. Record: the runner invocation, the target project ref, the start and end
   time, the recorded migration version, and the runner output.

### Step 6 — post-deployment SQL verification

Run `docs/security/sql/203_post_deploy_verify.sql` immediately, before traffic
is restored.

The script returns one row per check with a `passed` boolean. **Every row must
be `passed = true`.**

| Check | Expected after 203 |
|---|---|
| `migration_203_recorded` | must flip to `true` |
| `is_active_member_requires_active_organisation` | must flip to `true` |
| `has_org_permission_requires_active_organisation` | must flip to `true` |
| `action_metadata_frozen_after_creation` | must flip to `true` |
| `actors_no_table_level_update_for_authenticated` | must remain `true` |
| `actor_profile_columns_still_editable` | must remain `true` |
| `actor_lifecycle_columns_not_editable` | must remain `true` |
| `trigger_function_not_executable_by_api_roles` | must remain `true` |
| `trigger_function_search_path_pinned` | must remain `true` |
| `approval_exception_preserved` | must remain `true` |
| `purge_marker_exception_preserved` | must remain `true` |

The four "flip" checks are the ones migration 203 changes. The seven
"remain" checks are the ones it must not disturb. A "remain" check failing
means the migration had an unintended effect: stop and go to §10.

Also confirm the migration appears **exactly once**:

```sql
select count(*) as occurrences
from supabase_migrations.schema_migrations
where name = '203_tenant_access_hardening';
```

### Step 7 — authenticated production acceptance

The eight acceptance checks must be executed **with real authenticated
sessions on the production project**. The automated suite is:

```
test/migration-203-tenant-access-hardening.live.test.mjs
```

It drives **PostgREST directly with the user's own bearer token**, not the
application API. This is deliberate: migration 203 exists because a caller
holding a Supabase access token could call PostgREST directly and bypass the
API tenant resolver. A denial observed only through the application API would
not prove that the boundary 203 closes is closed.

The suite creates its own synthetic identities and organisation, runs all
eight checks plus the negative controls, and removes every fixture afterwards.
It uses `@example.invalid` addresses only and reads no real customer data.

**Preconditions for running it against production:**

1. Authorisation A4 is recorded.
2. The suite is pointed at the **production** URL, anon key and service-role
   key, with `REQUIRE_MIGRATION_203_TESTS=true`.
3. The operator has confirmed the service-role key is the production key and
   that the project ref is the production project. The suite's credentials are
   read from `SUPABASE_TEST_URL`, `SUPABASE_TEST_ANON_KEY`,
   `SUPABASE_TEST_SERVICE_ROLE_KEY` and `SUPABASE_TEST_PROJECT_REF`. **There
   is no fallback to `SUPABASE_URL`, `SUPABASE_ANON_KEY` or
   `SUPABASE_SERVICE_ROLE_KEY`**: the suites read only the `SUPABASE_TEST_*`
   variables, so an application credential can never redirect a destructive test
   to a project the operator did not name.
4. The suite identifies its target positively and fails closed. It derives the
   project ref from the URL host, requires it to equal
   `SUPABASE_TEST_PROJECT_REF`, checks the ref embedded in the anon key when
   present, and accepts only:
   - the designated Peekaboo verification project `nbtsjtemfvnrnohmbzie`; or
   - a production project, and only when the operator additionally sets
     `SUPABASE_TEST_ALLOW_PRODUCTION=true` and states the production ref in
     `SUPABASE_TEST_PRODUCTION_PROJECT_REF`.

   With `REQUIRE_MIGRATION_203_TESTS=true`, an unusable target makes the suite
   **throw**. It never skips, because a skipped suite must never be reported as
   a successful authenticated verification.
5. The operator has read the suite's cleanup behaviour and accepts that it
   creates and deletes synthetic identities, one synthetic organisation and
   synthetic tenant records in production. Every synthetic resource is
   registered for cleanup the moment it is created, cleanup runs after a
   partial setup failure as well as after an assertion failure or ordinary
   completion, and the suite fails loudly if it cannot remove something or
   leaves a residual behind.

**The eight checks, and how each is discharged:**

| # | Check | Discharged by |
|---|---|---|
| 1 | Profile `display_name`/`email`/`phone` update succeeds | `check 1` — updates the three columns and re-reads them through the same session |
| 2 | A suspended actor cannot update `status`/`actor_type` | `check 2` — suspends the actor, then asserts both writes are refused, and that tenant reads return zero rows |
| 3 | A suspended organisation returns zero rows and cannot self-reactivate | `check 3` — suspends the organisation, asserts zero rows across three tables, asserts the self-reactivation attempt changes nothing |
| 4 | `service_role` recovery of a suspended organisation succeeds | `check 4` — suspends, asserts the tenant is denied and the service role still sees the rows, recovers, asserts access returns |
| 5 | Action `metadata`/`target`/`consequence_class` rewrite is rejected after approval | `check 5` — approves the action, then asserts all three rewrites are rejected and the persisted row is unchanged |
| 6 | `PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED` still succeeds | `check 6` — performs the full lifecycle and asserts each attributed timestamp |
| 7 | Terminal action mutation is rejected | `check 7` — reaches `SUCCEEDED`, asserts both a status rewrite and a payload rewrite are rejected and the row is unchanged |
| 8 | `anon` has no table access | `check 8` — asserts zero rows and an authorisation refusal on four protected tables, with a control that the same tables are populated and reachable for the authorised member |

**Negative controls.** The suite also carries a paired negative-control group.
Each control performs a permitted operation and a denied one on the same row
through the same PostgREST path, so a denial can only be attributed to the
security condition under test. Reverting any one of the four hardened
conditions turns exactly one control from a denial into a success and fails
exactly one numbered check. The controls are:

- the organisation-status gate and the actor-status gate are independently
  detectable — removing either predicate alone is detected;
- the actor column grant is the only reason a lifecycle write is refused — a
  profile column remains writable on the same row in the same session;
- the action ledger accepts the legal transition and refuses the frozen-field
  rewrite on the same row.

**The suite must be executed, not merely authored.** A passing static contract
is not evidence that production behaves correctly. Record the suite output
with the change record.

### Step 8 — the Ellie generation authorisation boundary

`test/v2-ellie-generation-authorization.live.test.mjs` exercises the related
Ellie boundary against a running server with real sessions. It is **not** part
of the migration 203 release gate — migration 203 does not change the Ellie
route — but it is the regression cover for the repaired static test in §10's
change set, and it should be run in the same window so that the two
authorisations are not separated.

It requires the same production credentials and authorisation A4, and it
contacts no external inference provider: the provider is a local recorder, so
the suite can observe directly whether a denied generation reached a model.

The suite proves five properties, of which two are a paired control:

| Property | How it is discharged |
|---|---|
| Generation requires `recommendation.generate` | A VIEWER actor holds `recommendation.read` and is refused with `MISSING_PERMISSION` naming `recommendation.generate` |
| Read authority cannot substitute for generation authority | An actor holding `recommendation.generate` and not `recommendation.read` generates successfully |
| **Authorised generation saves conversation turns** | The local recorder answers using the synthetic situation. The suite verifies the two saved turns without creating a shared recommendation, action, or Work item |
| **A refused request persists nothing** | The paired negative: the same read-only actor's request reaches no inference provider, inserts no recommendation and writes no conversation turn, while the positive control above has just proved the persistence path is live |
| Memory retrieval is independently constrained by `recommendation.read` | The owner retrieves the seeded memory; the generate-only actor retrieves none, even though it may generate |

### Step 8a — authenticated verification of the exact candidate revision

Before the candidate is merged, the exact revision that is to be merged must
clear the same acceptance suites. Two properties of the platform make this
harder than it looks, and both are properties of GitLab rather than of this
repository. They are stated here because a procedure that does not account for
them produces a verification that did not happen.

**Constraint 1 — a pipeline uses the CI file of the branch that owns it.**
GitLab builds a pipeline from the `.gitlab-ci.yml` of the pipeline's own ref.
A pipeline on `main` uses `main`'s job definitions, whatever the job checks
out afterwards. Checking out a candidate SHA inside a job does not reload the
job definition.

The consequence is precise: **the hardened `authenticated-candidate-gates`
definition in this change set does not gate the merge request that introduces
it.** On the current `main` that job is still `allow_failure: true` and runs
neither live suite, because the suites do not exist on `main` either. A
reviewer who runs that job today and sees it succeed has verified nothing.

**Constraint 2 — protected variables are exposed only on protected refs.** The
Peekaboo credentials are protected variables. A pipeline whose ref is the
candidate branch is not a protected ref, so it does not receive them, and a
merge-request pipeline never receives them. The credentials therefore cannot
reach a pipeline that runs the candidate's own CI configuration.

Together these mean the authenticated verification of an exact candidate is
performed by one of the two procedures below, and the change record must name
which one was used.

#### Procedure A — the candidate gate, once its definition is on `main`

Because the job checks out the candidate SHA and then runs the suites **from
that checkout**, the job definition on `main` is sufficient to verify a
candidate that carries the suites. The definition does not have to be on the
candidate. That is what makes this procedure possible at all.

1. **Land the gate definition on `main` first.** The gate definition, the two
   suites and their support modules must reach `main` before any merge request
   can be gated by them. If the suites are still absent from `main`, the
   definition must also land with them, otherwise the gate would run no suite
   for a candidate and report success.
2. Record the candidate revision: the merge-request IID and the exact source
   head SHA. Both are inputs to the candidate gate, and the gate refuses to run
   if the SHA is not the current head of that merge request.
3. From a protected `main` pipeline, run the `authenticated-candidate-gates`
   job with `candidate_mr_iid` and `candidate_sha` set to those values. The job
   fetches and checks out the exact SHA, re-verifies that it is still the
   merge-request head, and then runs the suites against that checkout.
4. The job is `allow_failure: false`. It also captures the TAP output and
   fails if any test was skipped or if the named acceptance checks are not
   present as passing tests. **A skipped suite is a failed verification, not a
   passing one.**
5. **Confirm that the job log contains both suites.** The job definition is
   the thing that runs the suites, so the log must show both suite files
   executed. A job that ran neither suite is not a verification, whatever its
   exit status.
6. The job records the merge-request IID, the candidate SHA, the checked-out
   SHA and the tested project ref. Keep that record with the change record:
   the verification evidence is bound to the exact revision, not to "the
   branch".
7. The tested project is the designated Peekaboo verification project. The
   protected credentials are never exposed to a merge-request pipeline, and
   the suites cannot be pointed at another project without the operator
   explicitly stating its ref and setting the production switch (§8 step 7,
   precondition 4).

#### Procedure B — the operator command against the exact candidate

This procedure needs no change to `main` and no merge-request pipeline. It
needs an operator who already holds the protected Peekaboo credentials in the
founder-held credential store.

```sh
# Run this block in Bash. `-e` stops on a failed command, `-u` on an unset
# variable and `-o pipefail` makes the test pipeline below report the test
# command's status rather than `tee`'s.
set -euo pipefail

# 0. The two inputs, recorded in the change record.
export CANDIDATE_MR_IID="299"
export CANDIDATE_SHA="<the exact source-head SHA>"   # what the change record names

# 1. A clean checkout of the exact candidate revision. The merge-request ref is
#    fetched rather than the SHA alone, because servers do not all allow a fetch
#    by bare SHA; the fetched head must then equal the recorded SHA.
git fetch origin "+refs/merge-requests/${CANDIDATE_MR_IID}/head:refs/remotes/origin/mr-${CANDIDATE_MR_IID}"
test "$(git rev-parse "refs/remotes/origin/mr-${CANDIDATE_MR_IID}")" = "$CANDIDATE_SHA"
git worktree add --detach ../enerlectra-candidate-verify "$CANDIDATE_SHA"
cd ../enerlectra-candidate-verify
test "$(git rev-parse HEAD)" = "$CANDIDATE_SHA"

# 2. The dependencies the suites need.
npm ci
npm --prefix client ci

# 3. The credentials, taken from the founder-held credential store. They are
#    never written into the repository, never committed, never echoed, and
#    never placed in a merge-request pipeline. The project ref is set first,
#    because the URL is derived from it.
export SUPABASE_TEST_PROJECT_REF="nbtsjtemfvnrnohmbzie"
export SUPABASE_TEST_URL="https://${SUPABASE_TEST_PROJECT_REF}.supabase.co"
export SUPABASE_TEST_ANON_KEY="..."
export SUPABASE_TEST_SERVICE_ROLE_KEY="..."

# 4. The suites, with the fail-closed guard and the TAP output captured.
#    `pipefail` is what makes a failing test command stop the block through the
#    `tee`; without it, `tee`'s exit status would mask it.
REQUIRE_MIGRATION_203_TESTS=true \
REQUIRE_ELLIE_GENERATION_AUTHORIZATION_TESTS=true \
node --test-concurrency=1 --import tsx --test-reporter=tap --test \
  test/migration-203-tenant-access-hardening.live.test.mjs \
  test/v2-ellie-generation-authorization.live.test.mjs | tee /tmp/m203-candidate.tap

# 5. The same two checks the CI job makes, so a skipped suite can never be
#    reported as a passing verification. The `if` keeps the no-skip case from
#    tripping `set -e` on grep's exit status.
if grep -q '# SKIP' /tmp/m203-candidate.tap; then
  echo "Authenticated candidate verification reported a skipped test." >&2
  exit 1
fi
# The passing-test pattern is anchored at the start of the TAP line, so it
# cannot match a `not ok` line. `ok` nested under a suite may be indented, hence
# the leading whitespace class.
for evidence in \
  'check 1' \
  'check 8' \
  'an authorised generation saves both conversation turns without shared writes' \
  'a VIEWER actor holds recommendation.read but cannot generate' \
  'the denial occurs before inference, recommendation persistence and conversation writes'
do
  grep -qE "^[[:space:]]*ok [0-9]+ - .*${evidence}" /tmp/m203-candidate.tap || {
    echo "Authenticated candidate verification did not report a passing test matching '${evidence}'." >&2
    exit 1
  }
done
```

The output of step 4, together with the checked-out SHA, the merge-request IID
and the tested project ref, is evidence E16.

**Which procedure applies to this merge request.** The gate definition in this
change set is on the candidate branch, not on `main`. By Constraint 1 it
cannot gate this merge request. This merge request's E16 is therefore
discharged by **Procedure B**, or by landing the gate definition on `main`
first and then running Procedure A against this merge request's exact SHA.
The change record must state which procedure was used. The gate definition in
this change set takes effect for candidates merged after it.

**Migration state of the tested project.** The suites are themselves the
evidence. The organisation-status gate and the frozen action metadata are both
exercised negatively: if the tested database did not carry migration 203's
function bodies, the corresponding control would flip from a denial to a
success and the named acceptance check would fail. For the production
migration itself, the migration state is established separately by §6 step 1
and §6 step 3 against production, because the verification project and
production have independent migration histories.

**If neither procedure can be run.** The release stops at the release
candidate. It does not merge on the strength of the static suite, and it does
not report the acceptance suites as verified.

### Step 9 — traffic and observation

Restore normal traffic only after steps 5–7 have all passed. Watch API error
rates and the approval/execution flows for the agreed observation period from
A2. Record the results against the change record.

---

## 9. Stop conditions

Stop immediately, do not continue the sequence, and notify the founder if any
of the following occurs.

**Before the mutation:**

- A preflight criterion P1–P9 fails, or a criterion is only partially
  satisfied.
- The artefact hashes do not match §2.
- The backup/PITR checkpoint cannot be recorded (§7).
- Any authorisation A1–A5 is missing.
- The runner would apply any file other than `203_tenant_access_hardening.sql`.
- The target project ref is not confirmed to be the production project.
- The target project ref is the isolated Peekaboo verification project
  `nbtsjtemfvnrnohmbzie`, or the runner and the preflight queries cannot be
  shown to have targeted the same database.

**During the mutation:**

- The runner reports an error, a partial run, or a migration history that does
  not contain exactly one row for `203_tenant_access_hardening` afterwards.
- The runner's transaction state is unclear. Confirm the rollback before any
  retry; never re-run statements by hand.

**After the mutation, before traffic is restored:**

- Any row of the post-deploy SQL verification returns `passed = false`.
- Any of the eight authenticated acceptance checks fails.
- Any negative control fails, indicating the deployed schema does not match
  the reviewed baseline.
- The acceptance suite cannot complete its cleanup, leaving synthetic fixtures
  in production. Clean them up explicitly and record what was left behind.

**After traffic is restored:**

- API error rates rise above the agreed threshold, or any legitimate
  approval/execution flow is blocked, in the observation window.

A stop condition is not a failure of the migration; it is a refusal to
continue without evidence. Record what was observed and why the sequence
stopped.

---

## 10. Recovery procedure

Migration 203 rewrites no data. Recovery restores **definitions and grants**,
not data, and it never deletes the migration history row.

### 10.1 If the runner failed and the transaction rolled back

Nothing changed. Confirm the rollback:

```sql
select count(*) as occurrences
from supabase_migrations.schema_migrations
where name = '203_tenant_access_hardening';

select pg_get_functiondef('private.is_active_member(uuid)'::regprocedure);
```

Re-run the §6 preflight capture and correct the cause before a single retry.
Do not re-run statements by hand.

### 10.2 If a legitimate workflow is blocked after a successful apply

1. Capture the current state again with `docs/security/sql/203_preflight_capture.sql`
   so the change record shows what was actually applied.
2. Restore the captured pre-change definitions of
   `private.is_active_member(uuid)`, `private.has_org_permission(uuid,text)` and
   `private.enforce_action_integrity()` from the §6 step 3 capture.
3. Restore the captured `public.actors` grants from the same capture.
4. Restore the captured ACL and `proconfig` of
   `public.capture_capability_operation_event()` if it changed.
5. **Do not delete the migration row.** The recovery is a definition restore
   under a recorded migration, so the history remains truthful.
6. Re-run the §6 step 1, 2 and 4 checks and record the result.
7. Re-run the §6 step 3 capture and file it alongside the original, so the
   difference between intended and restored state is on record.
8. Re-open the review with the founder. The next attempt is a new change
   record, not a continuation of this one.

### 10.3 If the failure is not a definition and grant difference

A defect that the definition-restore cannot address — for example one caused
by a trigger, a policy or an unrelated object — requires a backup restore.
That is a heavier operation with its own data-loss window, and it is outside
this procedure. The operator must:

1. Stop traffic.
2. Escalate to the founder with the evidence collected so far.
3. Treat the backup/PITR restore as a separate, separately authorised change
   with its own loss assessment.

**Recovery has not been rehearsed.** No production recovery drill has been run
as part of this preparation. The procedure above is a plan, and it should be
rehearsed against a disposable environment before it is relied upon.

---

## 11. Evidence record

The change record for this release must contain, in order:

| # | Evidence | Source |
|---|---|---|
| E1 | Authorisations A1–A5, with name and timestamp | §4 |
| E2 | Approved artefact identity: branch, commit, blob id, SHA-256 | §2 |
| E3 | Production release point: migration head, total count, timestamp | §6 step 1 |
| E4 | Conflicting-203 check returning zero rows | §6 step 2 |
| E5 | Complete preflight capture output | §6 step 3 |
| E6 | Preflight criteria P1–P9, each marked pass/fail with the reason | §6 step 4 |
| E7 | Backup/PITR checkpoint identifier, timestamp, retention and restore authority | §7 |
| E8 | Runner invocation, target project ref, timing, recorded version, output | §8 step 5 |
| E9 | Complete post-deploy SQL verification output, every row `passed = true` | §8 step 6 |
| E10 | Migration recorded exactly once | §8 step 6 |
| E11 | Complete authenticated acceptance suite output, all eight checks and the negative controls | §8 step 7 |
| E12 | Ellie generation authorisation suite output | §8 step 8 |
| E13 | Observation-window results: error rates, approval/execution flows | §8 step 9 |
| E14 | Any stop condition encountered, what was observed, and what was done | §9 |
| E15 | Recovery actions, if any, with the re-run capture attached | §10 |
| E16 | Authenticated candidate verification: merge-request IID, candidate SHA, checked-out SHA, tested project ref, and the TAP output showing no skipped test | §8 step 8a |
| E17 | Candidate-introduced secret scan result for the candidate range | `docs/security/CREDENTIAL-EXPOSURE-ASSESSMENT.md` |

---

## 12. Change set under review

| File | Change | Kind |
|---|---|---|
| `test/migration-203-tenant-access-hardening.live.test.mjs` | Rewritten. The eight documented acceptance checks as behavioural tests against a real database with real authenticated sessions, driven through PostgREST, plus paired negative controls. Now fail closed on an unidentified target, registers every synthetic resource for cleanup at creation, and cleans up after a partial setup failure as well as after an assertion failure or ordinary completion. | Test |
| `test/v2-ellie-generation-authorization.live.test.mjs` | Rewritten. Same fixture discipline, plus the recommendation-persistence proof: a synthetic open situation is seeded, the local recorder answers per request, an authorised generation is observed to persist a recommendation for the correct tenant, and the paired refused request is observed to persist nothing, reach no inference provider and mutate no conversation. | Test |
| `test/migration-203-detection-control.test.mjs` | Rewritten. The canonical pre-203 actor baseline is now derived by replaying the **ordered** grant/revoke chain rather than by reading migration 001 in isolation, the four findings are classified as two canonical gaps and two reassertions, and the actor mutation controls are recast as reassertion-detectors. The replay is itself proved to be a detector by removing migration 022's statements. | Test |
| `test/tenant-access-hardening-contract.test.mjs` | Extended. Records that the actor grant change reasserts the control migration 022 established and that the trigger-function hardening reasserts the control migration 177 established. | Test |
| `test/synthetic-fixture-cleanup.test.mjs` | New. Fourteen failure-injection and lifecycle tests: the setup is interrupted at every step and must leave no synthetic account behind; cleanup touches nothing the run did not create; dependents are deleted before the resources they reference; cleanup is idempotent; every operation error and residual resource is reported; the bounded sweeps remove application-created rows that were never registered and never reach a foreign container; and the residual check works for the tables that have no `id` column. | Test |
| `test/support/live-test-target.mjs` | New. Fail-closed identification of the project a live suite may operate on. Reads only the `SUPABASE_TEST_*` variables, derives the ref from the URL, checks the anon key, and accepts only the designated verification project or an explicitly authorised production project. | Test support |
| `test/support/synthetic-fixture-ledger.mjs` | New. The fixture ledger: immediate registration, dependency-ordered idempotent cleanup, bounded sweeps for the rows the application creates inside a synthetic container, per-operation error inspection and explicit residual reporting. | Test support |
| `test/support/synthetic-tenant-fixture.mjs` | New. The canonical synthetic identity, organisation and membership creation, shared by both live suites and by the failure-injection tests. | Test support |
| `test/support/fake-supabase-admin.mjs` | New. An in-memory stand-in for the Supabase admin client, so the fixture lifecycle can be exercised without a database. It models PostgREST's column validation, which is what lets the failure-injection tests cover the tables that have no `id` column. | Test support |
| `test/v2-ellie-generation-authorization.test.mjs` | Repaired. The stale assertion `route.includes("tenant.permissions.includes('recommendation.read')") === false` was both failing and over-broad: it forbade the legitimate, independently-scoped memory gate that migration `1d43a0b17c` added on 2026-11-12, eight days after this test was written on 2026-11-04. The test now asserts the four properties precisely — generation gated on `recommendation.generate`, read authority unable to substitute, denial ordered before inference and persistence, memory retrieval independently gated on `recommendation.read` — and proves each detector fails on a mutation. | Test |
| `test/security-tooling-contract.test.mjs` | Extended. Asserts that neither secret scan can be weakened into failing open: same pinned digest, same configuration, no `allow_failure`, no `|| true`, no `--exit-code 0`, no `.gitleaksignore`, no `--exclude-path`, and no allowlist in `.gitleaks.toml`. | Test |
| `test/canonical-boundary.test.mjs` | Extended. Asserts that the authenticated candidate gate cannot report a skipped suite as a passing verification: the gate is `allow_failure: false`, both live gates pass the explicitly named project ref and no generic application credential to the destructive suites, the TAP output is inspected for skipped tests, the named acceptance checks must appear as passing tests, and the evidence is bound to the exact candidate SHA. | Test |
| `package.json` | Adds `test/synthetic-fixture-cleanup.test.mjs` to the `npm test` list. The repaired Ellie static test was an orphan — present on disk, never executed by CI — and `test/migration-203-detection-control.test.mjs` was already wired. | Wiring |
| `.gitlab-ci.yml` | The two live suites are invoked with the `SUPABASE_TEST_*` variables only, the TAP output is captured and checked so a skipped suite fails the job, `authenticated-candidate-gates` is no longer `allow_failure: true`, and the candidate gate records its SHA-bound evidence. A new additive `secret-candidate-scan` job always scans the commits a candidate introduces, including on a branch-creation push where no before-SHA exists. The baseline `secret-history-scan` job, the scanner version, the image digest and `.gitleaks.toml` are unchanged. | Wiring |
| `.gitleaks.toml` | Comment only. The configuration now describes the two scans accurately. No rule, allowlist or exclusion was added, removed or relaxed. | Documentation |
| `docs/security/MIGRATION-203-CONTROLLED-RELEASE.md` | This procedure, corrected: the finding classification, the production project identity, the wrong-target reading of a non-zero step-2 result, the authenticated candidate verification path, and the residual blockers. | Documentation |
| `docs/security/CREDENTIAL-EXPOSURE-ASSESSMENT.md` | The CI secret-scan analysis for the failing job: scanner and version, scanned ranges, configuration, the reproduction, the classification, and the founder action that remains required. | Documentation |
| `docs/security/REMEDIATION-REGISTER.md` | SEC-002 corrected: the effective actor privilege was already column-scoped since migration 022, so migration 203 reasserts an existing control. | Documentation |
| `docs/security/DATABASE-TENANT-ISOLATION-ASSESSMENT.md` | SEC-002 corrected in the same way, with the correction stated in the document rather than silently edited. | Documentation |
| `docs/security/SECURITY-ASSESSMENT-2026-12.md` | SEC-002's summary row corrected: the finding is a drift risk, not an open canonical gap. | Documentation |
| `docs/security/CONTROL-INVENTORY.md` | The "actor lifecycle not self-editable" row corrected: the control is canonical since migration 022 and migration 203 reasserts it. | Documentation |

No production application source file, no migration file and no deployment
configuration is changed by this change set. Migration 203 itself is unchanged
from `origin/main`, and the migration artefact's blob id and SHA-256 are
unchanged. The only repository configuration this change set touches is
`.gitlab-ci.yml` — which gains the additive candidate secret scan, hardens the
authenticated gates and binds their evidence to a SHA — and `.gitleaks.toml`,
which is changed by comment only.

---

## 13. Residual blockers

| # | Blocker | Blocks | Owner |
|---|---|---|---|
| B1 | Production migration state is unreadable from the preparation environment (§5). | The release point and the preflight baseline cannot be asserted from here. | Founder / operator, via §6 |
| B2 | Backup and PITR availability is not confirmed, and recovery has not been rehearsed. | The window must not open. | Founder, via §7 |
| B3 | The live suites have not been executed. Their credentials exist only as protected GitLab CI variables, so execution happens in the manual `authenticated-live-gates` job, or by an operator with credentials. | The suites are authored and statically verified; they are not yet behavioural evidence. | Maintainer / founder |
| B4 | The migration runner command is not pinned by the repository. | The exact execution step cannot be pre-reviewed as a command line. | Founder, via §3 and §4 A3 |
| B5 | The GitLab API is readable unauthenticated for project, merge-request, pipeline and job **metadata**, because the project is public. **Job traces and merge-request notes and discussions return `401`**, so the exact failing job output and the review conversation cannot be read from this environment. The §4 secret-scan conclusion is therefore a faithful local reproduction with the same pinned scanner and configuration, not a copy of the platform's own log. | Reading the platform's own trace, and closing the review conversation with platform evidence. | Reviewer, on the platform |
| B6 | Migration 204 onward is a live collision: `204` is free on `main`, while connected-tools occupies `204–208` and MR !293 occupies `204–209`. | Any migration after 203 in this release window. It is explicitly out of scope here. | Separate workstream |
| B7 | The repository history still contains the SEC-001/SEC-012/SEC-013 credential exposure (38 scanner findings across 16 historical commits). The candidate introduces no additional exposure, but the baseline `secret-history-scan` job fails on every branch-creation push until the credentials are revoked and the history is purged. | The branch's push pipeline, and therefore the repository-wide security gate. Not a blocker on the candidate's own content. | Founder: revoke first, then authorise and execute the coordinated history purge (`docs/security/CREDENTIAL-EXPOSURE-ASSESSMENT.md`) |
| B8 | The exact candidate revision has not cleared the authenticated acceptance suites. The `authenticated-candidate-gates` job exists, is `allow_failure: false`, is bound to the candidate SHA, and fails on a skipped suite — but it has not been run against this revision. | The claim that the candidate is behaviourally verified. The release stops at the release candidate until it has run. | Founder / maintainer, via §8 step 8a |

---

## 14. Related documents

- `docs/security/DATABASE-TENANT-ISOLATION-ASSESSMENT.md` — the underlying
  assessment and the reconciliation table. Its production observations are
  dated 2026-12-04 and are historical; §5 of this document supersedes them as
  the statement of current production state.
- `docs/security/REMEDIATION-REGISTER.md` — SEC-002, SEC-003, SEC-004 and
  SEC-005 are the register entries that migration 203 discharges.
- `docs/security/sql/203_preflight_capture.sql` — the read-only preflight
  capture.
- `docs/security/sql/203_post_deploy_verify.sql` — the post-deploy SQL
  verification, and the authoritative list of the eight acceptance checks.
- `supabase/v2/migrations/203_tenant_access_hardening.sql` — the artefact.
