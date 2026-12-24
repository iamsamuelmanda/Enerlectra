# Remote-service safety attempts — controlled rollout (migrations 215 and 216)

This note records how the recovered remote-service safety work from !237 is
released. It is deliberately separate from the migration 203 controlled release
procedure: that procedure governs the tenant-access hardening release, and this
one governs the remote-service safety attempt history that lands on top of it.

## What changes

| Migration | Change |
|---|---|
| `215_remote_service_safety_check_attempts.sql` | Adds `attempt_number`, replaces the one-result-per-check-key constraint with a per-attempt unique index, and adds `record_remote_service_safety_check_attempt` (advisory-lock serialised) and `activate_remote_service_session_with_safety_checks` (session-row locked, latest attempt per mandatory key, atomic status change). |
| `216_remote_service_safety_rpc_validation.sql` | Adds the immutable evidence validator used by the table constraint, and hardens both RPCs with active-membership, evidence-structure, outcome and expected-status validation. |

Before these migrations, a remote-service safety check could be recorded only
once per session and check key, and activation read the recorded checks before
updating the session. After them, every attempt is preserved, a failed check can
be re-attempted, and activation is a single serialised operation.

## Deployment order

The application release and the database release are independent, in both
directions.

1. **Deploy the application first (or in parallel).** The new behaviour is
   gated behind `REMOTE_SERVICE_SAFETY_RETRIES_ENABLED`. While that variable is
   unset, the application keeps the current one-result-per-check behaviour and
   never references the new column or the new functions, so it is safe to deploy
   before the migrations.
2. **Apply migrations 215 and 216** in the normal migration runner, after
   migration 214 and after the 203 release has completed.
3. **Enable the flag** on the server environment:

   ```
   REMOTE_SERVICE_SAFETY_RETRIES_ENABLED=true
   ```

   The flag is read from `process.env` on every request, so no code change and
   no rebuild are needed. The running process must still be restarted to pick
   the value up: Render injects environment variables when the service starts,
   so a dashboard change is applied by a service restart (Render performs one
   automatically when a variable is saved) and not by editing a running
   container. Confirm the value in the service's environment before testing
   behaviour, and confirm it is absent or `false` again after a rollback.
4. **Verify** the behaviour described below before considering the work
   complete.

## Pre-flight before applying migration 216

Migration 215 is purely additive. Migration 216 is stricter than migration
185: the original table constraint only required `evidence` to be a non-empty
JSON array, while migration 216 requires every element to be an object with a
non-empty `type` and `reference` string. Rows that were written by any path
other than the HTTP route may not satisfy the stricter rule, and the `alter
table` that adds the constraint will fail while such rows exist.

Run this before the migration runner is allowed to apply 216:

```sql
-- Rows that migration 216's evidence constraint would reject.
select id, organization_id, session_id, check_key, evidence
  from public.remote_service_safety_checks
 where case
   when jsonb_typeof(evidence) is distinct from 'array' then true
   when jsonb_array_length(evidence) = 0 then true
   else exists (
     select 1 from jsonb_array_elements(evidence) as item(value)
      where jsonb_typeof(item.value) is distinct from 'object'
         or jsonb_typeof(item.value->'type') is distinct from 'string'
         or btrim(item.value->>'type') = ''
         or jsonb_typeof(item.value->'reference') is distinct from 'string'
         or btrim(item.value->>'reference') = ''
   )
 end;
```

If the query returns rows, do not apply 216 yet. Each row is historical
evidence, so it must not be deleted silently: agree the correction with the
organisation that owns the session, and either repair the evidence payload to
the documented shape or record a signed decision to archive the row. Re-run the
query until it returns nothing, then apply the migration.

If 216 fails after 215 has already been applied, the failure is contained: 215
is additive, the application continues to work with the flag unset, and the
migration can be re-run once the offending rows are resolved. Do not enable the
flag until both migrations have been applied successfully.

## Verification after the flag is enabled

```sql
-- The attempt column and the per-attempt unique index exist.
select column_name from information_schema.columns
 where table_schema = 'public' and table_name = 'remote_service_safety_checks'
   and column_name = 'attempt_number';

select indexname from pg_indexes
 where schemaname = 'public' and tablename = 'remote_service_safety_checks'
   and indexname = 'remote_service_safety_checks_attempt_uidx';

-- The one-result-per-check-key constraint is gone.
select conname from pg_constraint
 where conrelid = 'public.remote_service_safety_checks'::regclass
   and contype = 'u';

-- Both functions exist and are not executable by anon or authenticated.
select proname, prosecdef from pg_proc
 where pronamespace = 'public'::regnamespace
   and proname in ('record_remote_service_safety_check_attempt',
                   'activate_remote_service_session_with_safety_checks');
```

Behavioural checks, with a real organisation member:

- Record a failed attempt for one mandatory check, then record a passed attempt
  for the same check. Both rows must exist, with attempt numbers 1 and 2, and
  the read view must show both.
- Attempt activation while a mandatory check's latest attempt has failed. The
  activation must be refused with `REMOTE_SERVICE_SAFETY_CHECKS_REQUIRED`.
- Attempt activation with every mandatory check passed on its latest attempt.
  The session must become `ACTIVE` and the attempt history must remain intact.

## Rollback

Migrations 215 and 216 are additive. The application flag can be turned off to
return to the one-result-per-check behaviour without a database change. Rolling
the schema back is not required, and the attempt history is retained as
evidence either way.

Turning the flag off does not undo anything that was already recorded: every
attempt row, including failed attempts, stays in the table and remains
readable.

### What the flag-off application does against the migrated schema

| Behaviour | With the flag off, after 215/216 |
|---|---|
| Reading checks | The route selects the columns that exist in migration 185 and does not reference `attempt_number`, so it works before and after the migration. |
| Recording a check | The row is inserted without `attempt_number`, which takes the column default of `1`. Because the one-result-per-check-key constraint was replaced by the per-attempt unique index, a second attempt for the same key under the same session now collides on `(organization_id, session_id, check_key, 1)` and is refused by the database. The legacy one-attempt-per-check rule therefore still holds, and it holds by failing closed. |
| Activating a session | The route reads the recorded checks in `performed_at` order and evaluates the last recorded attempt for each mandatory key. It does not reference `attempt_number`, so it works before and after the migration. |

### When it is safe to turn the flag off

Turning the flag off is safe when no remote-service session has accumulated
more than one attempt for the same check key. Check that first:

```sql
-- Sessions with more than one attempt for the same check key.
select organization_id, session_id, check_key, count(*) as attempts
  from public.remote_service_safety_checks
 group by organization_id, session_id, check_key
having count(*) > 1;
```

- **No rows returned.** The flag can be turned off. The legacy path sees exactly
  one row per mandatory check, and its behaviour is identical to the behaviour
  before the migrations.
- **Rows returned.** Prefer leaving the flag on. The flag-on path evaluates the
  latest attempt per key inside the database, which is the behaviour the
  migrations exist to provide. The flag-off path evaluates the last row the
  read returns, which follows `performed_at` and therefore normally selects
  the latest attempt, but it is not guaranteed by the schema and it cannot
  distinguish two attempts recorded in the same millisecond. If the flag must
  be turned off anyway, activate those sessions with the flag on first, or have
  the organisation owner confirm each session's latest attempt in the review
  queue before it is started.

### Turning the flag off

1. Set `REMOTE_SERVICE_SAFETY_RETRIES_ENABLED` to `false` (or remove it) in
   the server environment.
2. Restart the service so the running process reads the new value, and confirm
   the value in the service's environment.
3. Confirm the flag-off behaviour: the checks view no longer returns
   `attempt_number`, and a repeated attempt for the same key is refused rather
   than recorded a second time.
4. No schema rollback is required, and the attempt history is retained.

## Scope note

The mandatory checklist evaluated by the activation function is the canonical
application checklist in `server/src/routes/capabilityOperations.ts`
(`REMOTE_SERVICE_REQUIRED_SAFETY_CHECKS`). The migration and the application
are asserted to agree by `test/remote-service-safety-attempts.test.mjs`, so the
function cannot silently refuse a fully checked session after a naming change.
