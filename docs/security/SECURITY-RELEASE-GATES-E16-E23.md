# Security release gates E16–E23 — founder procedures

This document tells the founder exactly how to discharge the four release
gates that block the migration-203 controlled release, and exactly what to
record as evidence.

It **complements**, and does not replace,
[`MIGRATION-203-CONTROLLED-RELEASE.md`](MIGRATION-203-CONTROLLED-RELEASE.md).
That document is the controlled release procedure and remains authoritative:
where the two disagree, the controlled-release document governs. This one
answers a narrower question — *what do I personally have to do, and what do I
have to hand over?*

Merge request **!344** (`integration/consolidated-203-216` → `main`) is
the consolidated release candidate. Use the **exact candidate tree** to list
its numbered migrations; the branch name is historical. E16 evidence must
name **!344** and its exact source-head SHA, not an earlier candidate or
superseded stack (!299, !300, !301, !310 and !311).

**Release in two stages.** The linked runbook and its A1–A5 approvals
apply to **203 only**. The migrations after 203 need a separate reviewed
manifest, execution window, compatibility and recovery plan. Rehearse that
ordered sequence from an isolated restored 202 baseline with the same pinned
runner; verify one matching history entry per file and verify the expected
object state before advancing. A passed application test against an already
upgraded database is not that rehearsal. Do not merge the consolidated
application after applying only 203: the auto-deploy may start code that
depends on later migrations. Establish deployment order and rollback before
opening the production window. This paragraph grants no release approval.

---

## The two Supabase projects are not interchangeable

Almost every failure mode in this release comes from pointing the right tool
at the wrong database. Record both refs before starting anything.

| Role | Project | Project ref | Where it is used |
|---|---|---|---|
| Canonical **Peekaboo verification** project | Peekaboo Inventory | `nbtsjtemfvnrnohmbzie` | The authenticated CI gates (E16) and the isolated acceptance suites. Disposable. |
| **Production** project | `enerlectra-v2` | `mtyhzvkiuibigjximsix` | The migration window (E22). The migration must be applied here. |

The CI job hard-asserts the verification ref: the authenticated gate throws if
the resolved project is not `nbtsjtemfvnrnohmbzie`. A migration applied to the
verification project leaves production untouched and the release point
unchanged — this is why the production ref must be read from founder-held
runner configuration, not from this document.

---

## E16 — Authenticated acceptance against the exact candidate revision

### What it proves

That the **exact bytes** of the candidate that is about to be merged actually
work against a real Supabase project with real authenticated sessions, real
tenant data and real RLS — rather than only against fakes in the unit suite.
It exercises the migration-203 tenant-isolation hardening and the Ellie
generation authorisation boundary end to end, including the negative controls
that prove a read-only actor is refused *before* any inference provider is
called and before anything is written.

Until E16 exists, the only evidence for the candidate is a static suite. The
controlled-release procedure states plainly that the release stops at the
release candidate if neither E16 procedure can be run.

### Exact prerequisites

Four **protected GitLab CI/CD variables** on the `Enerlectra` project. They
are protected on purpose: merge-request pipelines never receive them, so a
candidate can never read them.

| Variable | Source |
|---|---|
| `SUPABASE_TEST_URL` | `https://nbtsjtemfvnrnohmbzie.supabase.co` — the canonical Peekaboo verification project |
| `SUPABASE_TEST_ANON_KEY` | Peekaboo project → **Project Settings → API** → the `anon` / publishable key |
| `SUPABASE_TEST_SERVICE_ROLE_KEY` | Peekaboo project → **Project Settings → API** → the `service_role` key |
| `SUPABASE_TEST_PROJECT_REF` | The literal `nbtsjtemfvnrnohmbzie` |

Set them under **Settings → CI/CD → Variables**, each marked **Protected** and
**Masked**. Never commit them, never paste them into a ticket, and never put
them in a merge-request pipeline.

The suites themselves fail closed. `test/support/live-test-target.mjs` reads
**only** the four `SUPABASE_TEST_*` variables — it never falls back to the
application's `SUPABASE_URL`, `SUPABASE_ANON_KEY` or
`SUPABASE_SERVICE_ROLE_KEY` — and it refuses a target whose URL ref and
declared ref disagree, or whose anon key belongs to a different project.

### Exact steps

There are two procedures. **Procedure A** is preferred because it leaves the
result on the platform as a pipeline record.

**Procedure A — protected candidate pipeline (preferred).**

1. Record the candidate identity: the merge request IID (`344`) and the exact
   source-head SHA (`git rev-parse origin/integration/consolidated-203-216`).
   Both go into the change record. If the SHA is not the current head of that
   merge request, stop.
2. Confirm the four protected CI variables above are present, masked and
   protected.
3. Trigger a **protected candidate** pipeline on `main` through the GitLab
   API, with `pipeline_mode: protected_candidate`, `candidate_mr_iid: 344` and
   `candidate_sha: <the recorded SHA>`. The pipeline must be created through
   the API on the protected `main` branch — the `workflow: rules` block only
   admits a `protected_candidate` pipeline from
   `$CI_PIPELINE_SOURCE == "api"` on a protected `main` ref, and refuses every
   other source for that mode.
4. Play the **`authenticated-candidate-gates`** job on that pipeline. It is
   `when: manual` and `allow_failure: false`, so it never runs unattended and
   a skipped suite fails the job rather than passing it.
5. If the Inventory or after-sales pilot suites are in scope, set
   `inventory_fixture_run_id` to the exact UUID of a staged, isolated fixture
   and `inventory_fixture_suite` to `inventory` or `after_sales`. The default
   `off` means those suites do not run. The job selects each pilot suite with
   a `test -f` existence check, so the chosen suite file
   (`test/native-inventory-pilot.live.test.mjs` or
   `test/native-after-sales-pilot.live.test.mjs`) must be present in the
   candidate; if it is not, the job fails rather than silently skipping.

**Procedure B — operator command against the exact candidate.**

Use this when Procedure A cannot be run (for example, when the gate
definition has not yet landed on `main`). It is the full block in
§8 step 8a of the controlled-release document; the essential shape is:

```sh
set -euo pipefail
export CANDIDATE_MR_IID="344"
export CANDIDATE_SHA="<the exact source-head SHA>"

# Fetch the merge-request head, not a bare SHA, and prove it is the SHA named.
git fetch origin "+refs/merge-requests/${CANDIDATE_MR_IID}/head:refs/remotes/origin/mr-${CANDIDATE_MR_IID}"
test "$(git rev-parse "refs/remotes/origin/mr-${CANDIDATE_MR_IID}")" = "$CANDIDATE_SHA"
git worktree add --detach ../enerlectra-candidate-verify "$CANDIDATE_SHA"
cd ../enerlectra-candidate-verify
test "$(git rev-parse HEAD)" = "$CANDIDATE_SHA"

npm ci
npm --prefix client ci

export SUPABASE_TEST_PROJECT_REF="nbtsjtemfvnrnohmbzie"
export SUPABASE_TEST_URL="https://${SUPABASE_TEST_PROJECT_REF}.supabase.co"
export SUPABASE_TEST_ANON_KEY="..."      # founder-held credential store
export SUPABASE_TEST_SERVICE_ROLE_KEY="..."
```

Run the two self-contained migration 203 acceptance suites as a baseline.
This baseline alone does not replace the other applicable authenticated
candidate suites from Procedure A. For those suites, follow the controlled
release runbook's API setup and record separate no-skip results before marking
the candidate accepted.

```sh
REQUIRE_MIGRATION_203_TESTS=true REQUIRE_ELLIE_GENERATION_AUTHORIZATION_TESTS=true \
  node --test-concurrency=1 --import tsx --test-reporter=tap --test \
  test/migration-203-tenant-access-hardening.live.test.mjs \
  test/v2-ellie-generation-authorization.live.test.mjs \
  | tee /tmp/m203-candidate.tap
if grep -q '# SKIP' /tmp/m203-candidate.tap; then
  echo 'Candidate verification unexpectedly skipped a test.' >&2
  exit 1
fi
for evidence in \
  'check 1' \
  'check 8' \
  'an authorised generation saves both conversation turns without shared writes' \
  'a VIEWER actor holds recommendation.read but cannot generate' \
  'the denial occurs before inference, recommendation persistence and conversation writes'
do
  grep -qE "^[[:space:]]*ok [0-9]+ - .*${evidence}" /tmp/m203-candidate.tap || {
    echo "Authenticated candidate verification did not report a pass for '${evidence}'." >&2
    exit 1
  }
done
```

### Exact acceptance evidence

- The merge request IID (**344**) and the exact candidate SHA.
- The checked-out SHA, proved equal to the recorded SHA.
- The tested project ref (`nbtsjtemfvnrnohmbzie`).
- The pipeline ID and job ID of the `authenticated-candidate-gates` job
  (Procedure A), or the captured TAP file path (Procedure B).
- The TAP output showing **no skipped test**, with a passing line for each
  named acceptance check.
- The statement of **which procedure was used** (A or B).

Record all of it against evidence reference **E16**.

### Rollback / abort

E16 is read-and-verify only: it creates and removes synthetic identities in
the **verification** project, never in production. Nothing in production has
changed when E16 finishes or fails.

- If a suite fails, the candidate is **not** ready. Fix the candidate, push a
  new head, and re-run E16 against the **new** SHA. Evidence for a superseded
  SHA is not evidence for the new one.
- If a suite *skips*, that is a failure, not a pass. The job is configured to
  fail in that case; do not work around it.
- If the credential variables are wrong, unset them and re-run. Never point
  the suites at production to "just check" — a production run requires the
  explicit production authorisation in A4 and the separate production
  variables described below.
- The cleanup path is the suites' own: `test/synthetic-fixture-cleanup.test.mjs`
  asserts that an interrupted setup leaves no synthetic account behind and
  that cleanup touches nothing the run did not create.

### Blocker statement

> **The founder must place the four protected Peekaboo CI/CD variables into the
> GitLab project, and must run or authorise the `authenticated-candidate-gates`
> job against the exact candidate SHA of !344.** Nobody else can do this: the
> variables are protected, and protected variables are only readable from the
> protected `main` ref.

### Required production acceptance (separately authorised)

After the authorised migration and before restoring production traffic, run
all eight production acceptance checks. Peekaboo results are not a substitute.
This requires **separate authorisation (A4)** and two more protected variables.
Without A4, do not proceed with the production window:

| Variable | Value |
|---|---|
| `SUPABASE_TEST_PRODUCTION_PROJECT_REF` | `mtyhzvkiuibigjximsix` |
| `SUPABASE_TEST_ALLOW_PRODUCTION` | `true` |

Without `SUPABASE_TEST_ALLOW_PRODUCTION=true`, a non-verification project is
refused outright. The production run creates and removes identities in the
production project and must never touch a real customer account.

---

## E21 — Point-in-time-recovery checkpoint and restore evidence

### What it proves

That a **restorable recovery anchor existed before the window opened**, that
it covers the window, and that the operator can actually invoke the restore.
A checkpoint that has never been confirmed is not a recovery plan.

Migration 203 rewrites no data — the planned recovery restores **definitions
and grants** from the §6 step 3 preflight capture — so the backup is the
last-resort anchor for a defect the definition-restore cannot address, such
as a broken trigger or policy. It still has to exist.

### Exact prerequisites

| Input | Source |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | Supabase dashboard → **Account → Access Tokens**. A personal access token for the organisation owner, stored in the founder-held credential store — never in the repository. |
| Supabase CLI | The organisation's controlled migration runner tool. The repository contains **no** migration-runner script and **no** `supabase/config.toml`; the runner is founder-controlled. |
| Production project ref | `mtyhzvkiuibigjximsix` (`enerlectra-v2`), read from the founder-held runner configuration, not from this document. |

With the CLI unauthenticated, the backup and restore state of the production
project cannot be read at all. `SUPABASE_ACCESS_TOKEN` is therefore not
optional for E21.

### Exact steps

1. Authenticate the CLI against the founder's account:

   ```sh
   export SUPABASE_ACCESS_TOKEN="<from the founder-held credential store>"
   supabase projects list
   ```

   Confirm that `mtyhzvkiuibigjximsix` appears and that the token has access
   to it. If it does not appear, stop and escalate — do not proceed with a
   different project.

2. Establish the current recovery position for the production project:

   ```sh
   supabase projects list
   supabase db --help   # confirm the CLI's backup/restore surface for the installed version
   ```

   The exact backup and restore commands depend on the CLI version the
   organisation has pinned, so the operator must record the exact invocation
   used, exactly as §3 requires for the migration runner.

3. Take, or confirm, the checkpoint that covers the window:

   ```sh
   # Record the checkpoint identifier and its timestamp.
   # Record the retention window and the documented restore procedure.
   ```

   The controlled-release procedure (§7) requires **four** records:

   1. the backup or PITR checkpoint for the production project, or confirmation
      that the platform's scheduled backup covers the window;
   2. the checkpoint identifier and its timestamp;
   3. the retention window and the documented restore procedure;
   4. confirmation that the restore procedure is available to the operator
      **during** the window, and who holds the authority to invoke it.

4. Confirm restore availability, not just backup existence. The platform's
   point-in-time recovery window and the documented restore path must both be
   checked while the operator can still act on them.

### Exact acceptance evidence

- The checkpoint identifier and its timestamp.
- The retention window and the documented restore procedure.
- The named person or role that holds restore authority, and confirmation
  that the procedure is available **during** the window.
- The CLI invocation used to read the backup/PITR state, with the
  `SUPABASE_ACCESS_TOKEN` confirmed present (the token value itself is never
  recorded).
- The output showing that the production project `mtyhzvkiuibigjximsix` is
  the project that was inspected.

Record it against evidence reference **E21** (the checkpoint itself is E7 in
the controlled-release evidence table).

### Rollback / abort

E21 happens before any change, so there is nothing to roll back.

- If a checkpoint cannot be recorded, **the window does not open**. A
  migration with no confirmed recovery anchor must not be applied, regardless
  of how additive the migration is.
- If restore authority cannot be confirmed, treat it as E21 not being met.
- The checkpoint must **not** be deleted, moved or expired before the
  observation period in A2 has ended.

### Blocker statement

> **The founder must supply `SUPABASE_ACCESS_TOKEN` (or perform the backup and
> restore checks personally) and must confirm the four §7 records for the
> production project `mtyhzvkiuibigjximsix`, including who holds restore
> authority during the window.**

---

## E22 — Release-window authorisation and migration-runner pinning

### What it proves

That a **named person** authorised a specific production change, over a
specific window, against a specific runner command — so that the execution is
an authorised act rather than an inferred one.

This gate is a decision, not a measurement. Nothing in the repository can
discharge it.

### Exact prerequisites

The five founder authorisations from §4 of the controlled-release document.
All five must be recorded, with name, timestamp and evidence reference,
**before** the window opens:

| # | Authorisation | What it covers |
|---|---|---|
| **A1** | Approve the migration artefact and its checksum | The review is void if the file changes after review. |
| **A2** | Approve the execution window — start and end time, and the observation period | A production change needs a rollback path and a watching period. |
| **A3** | Authorise the controlled runner against the production project | Only the founder holds the production migration path. |
| **A4** | Authorise the authenticated production acceptance run against isolated synthetic identities | It creates and removes identities in the production project. It must never touch a real customer account. |
| **A5** | Authorise the preflight capture and the backup/PITR checkpoint | The capture reads production schema definitions; the checkpoint is the recovery anchor. |

Plus **B4**, the migration-runner pinning. The repository pins no runner
script and no version-string convention, and the version recorded in the
verification project for this migration was `20261204032110` — a timestamp,
not the numeric prefix. The exact command line is therefore an operator
input, and the reviewer's job is to pin it before it runs.

### Exact steps

1. Confirm the migration artefact and its checksum. The checksum is recorded
   in the change record; re-compute it and compare it with the recorded value.
   If the file changed after the review, the review is void and the artefact
   must be re-reviewed.

2. Pin the runner command. Write the **exact** command line into the change
   record. The reviewer confirms that it:

   - applies **only** `203_tenant_access_hardening.sql` in this window (204+
     are product capability changes and carry their own acceptance coverage);
   - runs through the controlled runner, never by pasting statements into the
     SQL editor and never by hand-editing
     `supabase_migrations.schema_migrations`;
   - targets the **production** project `mtyhzvkiuibigjximsix`, confirmed
     against founder-held runner configuration rather than against this
     document;
   - applies the file as a **single transaction**, so a mid-run failure rolls
     back completely;
   - records the migration exactly once, and the resulting version string is
     recorded even though it is not predictable.

3. Record the window from A2: start, end, observation period, and the
   named observer.

4. Record A1, A3, A4 and A5 with name, timestamp and evidence reference.

5. Confirm the preflight (§6) has been executed against production and its
   acceptance criteria met, and that E16 and E21 are already recorded.

### Exact acceptance evidence

- A1–A5, each with the name of the authorising person, the timestamp and the
  evidence reference.
- The pinned runner command line, verbatim, in the change record.
- The recorded production project ref, confirmed as `mtyhzvkiuibigjximsix`
  against founder-held configuration.
- The artefact checksum, re-computed and matched.
- The window start, end and observation period.
- Confirmation that E16 and E21 are already recorded.

Record it against evidence reference **E22**.

### Rollback / abort

E22 is the point of no return for the window.

- If any of A1–A5 or the runner pinning is missing, **the window does not
  open**. Nothing is applied.
- If the runner fails mid-transaction, confirm the transaction rolled back
  before any retry. Do not partially re-run statements. The controlled-release
  procedure §10.1 covers this case.
- If a legitimate workflow is blocked after a successful apply, §10.2 applies:
  restore the definitions and grants from the §6 step 3 capture.
- **Do not delete the migration row** as part of a recovery. The recovery is a
  definition restore, and the difference between intended and restored state
  has to stay on the record.

### Blocker statement

> **The founder must give A1–A5, and must pin the exact migration-runner
> command line against the production project `mtyhzvkiuibigjximsix`.** This
> gate cannot be discharged by the repository, by CI, or by any automated
> check.

### If E22 is not granted

The release stops **at the release candidate**. Concretely:

- The candidate stays as merge request **!344**, open and unmerged.
- **No** migration is applied to production, and **no** production schema,
  configuration or data change is made.
- The candidate continues to be verified: CI runs on it, and E16 and E21 may
  still be discharged independently, so the evidence is ready for the next
  window.
- Nothing is lost and nothing is rolled back, because nothing was changed.
  The remote-service safety behaviour stays behind
  `REMOTE_SERVICE_SAFETY_RETRIES_ENABLED` and off.
- The stacked merge requests !299, !300, !301, !310 and !311 stay closed;
  their content is carried in !344 by merge, so no work is lost by waiting.

E22 is the **only** gate whose absence blocks everything downstream. E16, E21
and E23 can each be discharged on their own, in any order, and each one
removes work from the founder's list.

---

## E23 — Credential revocation/rotation and history purge

### What it proves

That the credentials exposed in the repository's history are **dead at the
provider**, and only then that the history is rewritten so the values are no
longer readable.

The order matters and is not negotiable: **rotate first, clean history
second.** A rewritten repository still leaks every existing clone and every
cached object.

### What is in scope

The historical exposure is recorded in
[`CREDENTIAL-EXPOSURE-ASSESSMENT.md`](CREDENTIAL-EXPOSURE-ASSESSMENT.md).
The items that block this release:

| Item | Evidence | Action owner |
|---|---|---|
| **SEC-001** — historical `.env` commit | A committed `.env` blob containing an Anthropic key, an internal API key, mobile-money keys, the Supabase **JWT secret** and an **Amoy wallet** private key. | Founder + each provider |
| **SEC-009** — hard-coded Supabase anon key in an unmounted admin page | A JWT whose decoded `role` is `anon`, project ref `tlaqxnblzerlegezekml`, in `server/src/admin/index.html`. The page was unmounted and removed from the current tree; `test/v2-runtime-boundary.test.mjs` asserts it stays absent. | Founder (project owner) — **optional**, see below |
| **SEC-012** — hard-coded ExchangeRate-API key | `client/src/services/exchangeRate.ts` at commit `b70736ab7`; removed by `d5da3b9d9`. | Founder (ExchangeRate-API account) |
| **SEC-013** — predictable legacy admin API key | `fixed-test.ps1`, of the form `enerlectra_<environment>_<date>`. The current server does not mount the `/api/v1` admin routes. | Founder (Render / Vercel / GitLab variables) |

**No credential value is reproduced in this document.** Compare hashes; never
paste a value into a ticket, a chat, a commit message or a merge request.

### Exact prerequisites

- Access to each provider's console: **Anthropic**, **Supabase** (the project
  that owns ref `tlaqxnblzerlegezekml`), **Render**, **Vercel**, **GitLab
  CI/CD variables**, **ExchangeRate-API**, and the **mobile-money** (MTN /
  Airtel) developer accounts.
- A wallet tool for the Amoy testnet key, and access to **Polygonscan** /
  Amoy explorers.
- The founder's approval, recorded, for the history rewrite itself (this is a
  separate approval from the rotation).

### Exact steps

Rotation first, in this order (from the assessment's founder-action list):

1. **Anthropic** — open the keys console, delete the exposed key, and confirm
   Usage/Billing shows no unexpected spend. Expected: the old key returns
   `401`; no active key is required by the current platform.
2. **Wallets** — treat the exposed Amoy address as compromised. Move any
   funds to a newly generated wallet, generate a fresh Amoy-only key for
   testing, abandon the old address, and check both addresses on
   Polygonscan/Amoy for any transaction that was not authorised. There are no
   mainnet funds in the Hardhat default account; do not move mainnet funds.
3. **JWT secret** — in the Supabase dashboard compare the exposed value's
   hash with the project's JWT secret using your secrets manager. If they are
   equal, schedule a JWT-secret rotation, update the Render and Vercel
   variables, and expect every user to sign in again.
4. **Internal API key** — search the Render, Vercel and GitLab CI/CD variables
   for the exposed value (compare hashes). Replace it, redeploy, and confirm
   the old value is rejected.
5. **Mobile money** — log in to the MTN/Airtel developer accounts. If the
   exposed key still exists, revoke it; if the account is closed, record that.
   Do not re-enable the MTN/Airtel webhooks until signature verification and
   reconciliation exist.
6. **Provider-wide audit** — review the Anthropic, Supabase, Render, Vercel,
   GitLab, Lenco and wallet-adjacent account audit logs and billing for
   activity between 2025-08-08 and today. Record findings without copying
   secrets.
7. **SEC-009 / SEC-012 / SEC-013** — for SEC-009, the anon/publishable key in
   project `tlaqxnblzerlegezekml`: an anon key is **public by design** and
   protected by RLS, so this is a maintenance and blast-radius issue rather
   than a secret leak, and the canonical register records it as **no emergency
   rotation**. The founder may optionally rotate that project's API keys
   after the production release and redeploy the client; what it does require
   is **inclusion in the history purge**, so the key stops being readable from
   the repository's history. For SEC-012: sign in to the ExchangeRate-API
   dashboard, delete the legacy key if it still exists, and issue a new key
   only into the deployment secret store (`EXCHANGE_RATE_API_KEY`). For
   SEC-013: search the deployment configuration for the legacy admin value,
   replace it with a random value or remove the legacy service, and verify the
   old value returns `401`/`403`.
8. **Only after steps 1–7** — approve the coordinated history purge:
   purge the commit from all refs and the reflog, force-push with coordinated
   approval, and ask the Git host to expire cached objects and forks.

The scan configuration is **not** weakened to make this pass. The CI
`secret-history-scan` and `secret-candidate-scan` jobs use a pinned scanner
and a configuration with no allowlist and no per-path exclusion, and they
fail on any finding — including the historical exposure. The historical
findings are resolved by rotating the credentials and purging the history,
not by suppressing the scan.

### Exact acceptance evidence

Per item:

- The provider's rejection of the old value (`401`, revoked key, deleted
  project) and the usage/billing statement showing no unexplained activity.
- The audit-log review statement, with findings recorded and no secret values
  copied.
- For the JWT secret: the rotation date and confirmation that the Render and
  Vercel variables were updated.
- For SEC-012: confirmation that the old key is rejected and that the FX
  endpoint still works with the new key.
- For SEC-013: confirmation that the old value returns `401`/`403`.
- For the wallet: the address-level transaction review, with funds moved to a
  newly generated wallet.
- The history-purge approval, with name and timestamp, **dated after** the
  rotation evidence.

Record it against evidence reference **E23**.

### Rollback / abort

- **Rotation cannot be rolled back.** A revoked credential is revoked; if a
  service still needs it, the answer is a new key issued into the deployment
  secret store, never re-enabling the old one.
- If any step in 1–7 fails, **stop before step 8**. A history purge without
  complete rotation destroys the evidence that the values were ever live,
  while leaving them live.
- If the history rewrite is interrupted, it can be re-run, but the rotation
  evidence must already be in place. Do not rewrite history before rotation.
- The scanner stays blocking. If `secret-history-scan` fails after the purge,
  treat that as a real remaining exposure, not as a scan artefact.

### Blocker statement

> **The founder must revoke or rotate every exposed credential at the provider
> — Anthropic, the Supabase project that owns ref `tlaqxnblzerlegezekml`, the
> wallet, the internal API key, ExchangeRate-API, the legacy admin key and the
> mobile-money keys — and only then approve the coordinated history purge.**
> Rotation is a provider-side act that cannot be performed from this
> repository.

---

## Recommended order: E16 → E21 → E22 → E23

| Step | Gate | Why here |
|---|---|---|
| 1 | **E16** | Cheapest and least risky. It runs against the disposable verification project, needs no production change and no window, and it is the gate most likely to surface a candidate defect that would otherwise be found during the production window. Do it first. |
| 2 | **E21** | Also independent of the window, but it depends on the CLI credential and on the production project's backup configuration, so it needs a little setup. Its output — a confirmed recovery anchor — is a precondition for opening the window at all. |
| 3 | **E22** | The decision. It needs E16 and E21 already on the record, because the window cannot open without a verified candidate and a confirmed recovery anchor. |
| 4 | **E23** | Last of the four. Rotation is independent and can be done earlier, but the **history purge** must come after the rotation, and the purge should not destabilise the repository while the release candidate is being reviewed and verified. |

**If E22 is not granted**, the release stops at the release candidate. See
"E22 → If E22 is not granted" above for the exact consequences. E16, E21 and
E23 can still be discharged, and doing so removes work from the next window.

---

## Status

| Gate | Proves | Needs | Status | Evidence location |
|---|---|---|---|---|
| **E16** | The exact candidate SHA works against a real project with real authenticated sessions and real RLS, including the negative controls | 4 protected `SUPABASE_TEST_*` CI variables; a run or authorisation of `authenticated-candidate-gates` | **Blocked on founder** — the variables are founder-held and protected | Change record, reference **E16**; pipeline/job IDs (Procedure A) or the captured TAP file (Procedure B) |
| **E21** | A restorable recovery anchor exists for the production project and covers the window | `SUPABASE_ACCESS_TOKEN`; the controlled CLI; confirmation of the four §7 records for `mtyhzvkiuibigjximsix` | **Blocked on founder** — the token and the backup path are founder-held | Change record, reference **E21** (checkpoint itself is **E7**) |
| **E22** | A named person authorised a specific production change over a specific window with a pinned runner command | Authorisations A1–A5; the exact runner command line; confirmed production ref | **Blocked on founder** — this is a decision, not a measurement | Change record, reference **E22** |
| **E23** | The exposed credentials are dead at the provider, and only then the history is rewritten | Access to each provider console; the wallet tool; the history-purge approval | **Blocked on founder** — provider-side revocation cannot be performed from the repository | Change record, reference **E23**; `docs/security/CREDENTIAL-EXPOSURE-ASSESSMENT.md` |

**Engineering status.** All four gates are engineering-complete: the
procedures, the fail-closed guards, the suites and the scanner configuration
exist in the repository and are covered by the static suite. What is missing
is exclusively founder-held authority and founder-held credentials. No further
engineering work is required to discharge any of the four.

---

## Credentials and decisions needed from you

Everything below is founder-held. It can be answered in one pass. **No
credential value should ever be pasted into a chat, a ticket or a merge
request** — each item is either a secret to be placed directly into the named
store, or a decision to be stated.

### Credentials to place (do not send to anyone, including this agent)

1. **`SUPABASE_TEST_URL`** — `https://nbtsjtemfvnrnohmbzie.supabase.co`.
   GitLab → Settings → CI/CD → Variables → **Protected**, **Masked**.
2. **`SUPABASE_TEST_ANON_KEY`** — the Peekaboo verification project's `anon`
   / publishable key. Same place, Protected and Masked.
3. **`SUPABASE_TEST_SERVICE_ROLE_KEY`** — the Peekaboo verification project's
   `service_role` key. Same place, Protected and Masked.
4. **`SUPABASE_TEST_PROJECT_REF`** — the literal `nbtsjtemfvnrnohmbzie`. Same
   place, Protected and Masked.
5. **`SUPABASE_ACCESS_TOKEN`** — a Supabase personal access token from the
   founder's account. Keep it in the founder-held credential store; it is
   only needed for the E21 backup/PITR checks and is not a CI variable.
6. *(Required for the separately authorised production acceptance run)* **`SUPABASE_TEST_PRODUCTION_PROJECT_REF`**
   = `mtyhzvkiuibigjximsix` and **`SUPABASE_TEST_ALLOW_PRODUCTION`** = `true`,
   both Protected and Masked.

### Decisions to state

7. **A1 — artefact approval.** "I approve migration
   `203_tenant_access_hardening.sql` with checksum `<value>` as at
   `<timestamp>`." The review is void if the file changes afterwards.
8. **A2 — the window.** "I authorise the execution window
   `<start>` → `<end>`, with an observation period of `<duration>`."
9. **A3 — runner authorisation.** "I authorise the controlled runner against
   the production project `mtyhzvkiuibigjximsix`."
10. **A4 — production acceptance.** "I authorise the authenticated production
    acceptance run against isolated synthetic identities in
    `mtyhzvkiuibigjximsix`." Without A4, postpone the window; do not waive acceptance.
11. **A5 — preflight and backup.** "I authorise the preflight capture and the
    backup/PITR checkpoint for `mtyhzvkiuibigjximsix`."
12. **B4 — the runner command.** The exact command line that applies
    `203_tenant_access_hardening.sql` only, in numeric order, as a single
    transaction, recording it exactly once, against
    `mtyhzvkiuibigjximsix`. Write it verbatim into the change record.
13. **E21 restore authority.** "Restore authority during the window is held
    by `<name or role>`", plus the checkpoint identifier, its timestamp, the
    retention window and the documented restore procedure.
14. **E23 rotation confirmations.** Per provider: the old value is rejected /
    deleted / revoked, and the audit-log review is complete:
    Anthropic · the Supabase project owning ref `tlaqxnblzerlegezekml`
    *(optional rotation only — an anon key is public by design; inclusion in
    the history purge is the required part)* · the Amoy wallet · the internal
    API key in Render / Vercel / GitLab · ExchangeRate-API (SEC-012) · the
    legacy admin key (SEC-013) · MTN and Airtel.
15. **E23 history-purge approval.** "I approve the coordinated history purge,
    force-push and cached-object expiry, dated after the rotation evidence
    above." (This must be dated **after** item 14.)

### One last thing that is not a credential and not a decision

**The merge itself.** Merge request !344 merges into `main`, and `main` is
configured to auto-deploy: the Render server (`render.yaml`, `branch: main`,
`autoDeploy: true`) and the Vercel website both deploy on merge. The merge is
therefore a **production release event** and needs its own explicit
authorisation, on top of E16–E23. The exact authorisation to give is:

> **"I authorise merge request !344 (source `integration/consolidated-203-216`,
> head `<exact SHA>`) into `main`, and I accept the resulting automatic
> deployments to the Render service `enerlectra` and the Vercel website."**

Record that authorisation in the change record alongside A1–A5, and do not
merge before E16, E21, E22 and E23 are on the record.
