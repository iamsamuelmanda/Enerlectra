// Migration 203 — detection control.
//
// The authenticated acceptance suite in
// test/migration-203-tenant-access-hardening.live.test.mjs proves the four
// conditions hardened by migration 203 behaviourally, against a live database.
//
// This file proves the complementary half: that the detection logic those checks
// rely on actually distinguishes the secure migration from the insecure states it
// replaces. It runs without credentials, so it executes in the standard CI
// suite and pins the detection capability even when the authenticated gates are
// not run.
//
// It does four things.
//
//   1. Establishes the canonical pre-203 baseline by replaying the migration
//      directory in order. For the two function findings the baseline is the
//      last definition of each hardened function before 203. For the actor
//      privilege finding the baseline is the *effective* privilege state
//      produced by replaying the ordered grant/revoke chain, not the grant
//      that migration 001 happened to leave in place. A privilege is the
//      accumulated result of every statement that touched it, so the baseline
//      has to be derived the same way.
//
//   2. Classifies each finding from that baseline. Two of the four findings
//      are genuine gaps in the canonical schema. The other two are
//      **reassertions**: the repository already carried the control before
//      203, so migration 203 re-states it rather than closing a gap. The
//      classification is a fact about the repository, and it is asserted from
//      the replay rather than asserted in prose.
//
//   3. Proves the shipped migration satisfies all four conditions.
//
//   4. Mutates the migration history and the shipped migration one condition
//      at a time and proves the detector reports each mutant. This is the
//      demonstration that the suite detects the relevant insecure behaviour:
//      a regression that removes any single condition is caught rather than
//      absorbed.
//
// A note on what this file does not claim. The trigger-function finding was
// reported as deployment drift. This file asserts only what the repository
// contains — that migration 177 already carried the revoke and the pinned
// search path. Whether any deployed project matched the repository is a
// production observation, and it is recorded in the assessment and the release
// procedure, never here.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const migrationsDirectory = new URL('../supabase/v2/migrations/', import.meta.url);
const migrationFile = new URL('../supabase/v2/migrations/203_tenant_access_hardening.sql', import.meta.url);

// Extracts a single function definition. Migrations in this repository close
// their bodies with either $$ or $function$, so both terminators are accepted.
function functionBody(sql, name) {
  const pattern = new RegExp(
    `create or replace function ${name.replace('.', '\\.')}\\([\\s\\S]*?(?:\\$\\$|\\$function\\$)\\s*;`,
    'i',
  );
  const match = sql.match(pattern);
  assert.ok(match, `a definition of ${name} must be present`);
  return match[0];
}

async function readMigrationHistory() {
  const entries = await readdir(migrationsDirectory);
  const numbered = entries
    .filter((name) => /^\d+_.*\.sql$/.test(name))
    .map((name) => ({ name, order: Number(name.slice(0, name.indexOf('_'))) }))
    .sort((left, right) => left.order - right.order);
  const history = [];
  for (const entry of numbered) {
    history.push({ ...entry, sql: await readFile(new URL(entry.name, migrationsDirectory), 'utf8') });
  }
  return history;
}

function lastDefinitionBefore(history, objectName, cutoff) {
  let found = null;
  for (const entry of history) {
    if (entry.order >= cutoff) break;
    const pattern = new RegExp(
      `create or replace function ${objectName.replace('.', '\\.')}\\([\\s\\S]*?(?:\\$\\$|\\$function\\$)\\s*;`,
      'i',
    );
    const match = entry.sql.match(pattern);
    if (match) found = { file: entry.name, sql: match[0] };
  }
  return found;
}

// ---------------------------------------------------------------------------
// The ordered grant/revoke replay.
//
// A privilege on a table is the accumulated result of every statement that
// touched it, in order. Migration 001 granted a table-level UPDATE on
// public.actors; migration 022 revoked that table-level grant and issued a
// column-scoped grant instead; migration 023 revoked the table-level INSERT.
// Reading migration 001 in isolation reports a table-level UPDATE that the
// canonical schema has not carried since 022, so the baseline for the actor
// finding has to be derived by replaying the chain.
// ---------------------------------------------------------------------------

const ACTOR_STATEMENT = /(grant|revoke)\s+([^;]+?)\s+on\s+(?:table\s+)?public\.actors\s+(to|from)\s+authenticated\s*;/gi;

function parseActorStatements(sql) {
  const statements = [];
  const pattern = new RegExp(ACTOR_STATEMENT.source, 'gi');
  let match;
  while ((match = pattern.exec(sql)) !== null) {
    const privilegeText = match[2];
    const columnsMatch = /\(([^)]*)\)/.exec(privilegeText);
    statements.push({
      verb: match[1].toLowerCase(),
      direction: match[3].toLowerCase(),
      privileges: privilegeText
        .replace(/\([^)]*\)/, '')
        .split(',')
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean),
      columns: columnsMatch
        ? columnsMatch[1].split(',').map((value) => value.trim().toLowerCase()).filter(Boolean)
        : [],
    });
  }
  return statements;
}

/**
 * Replays the ordered grant/revoke chain and reports the effective
 * privileges that `authenticated` holds on public.actors.
 */
function replayActorPrivileges(entries) {
  const tableLevel = new Set();
  const columnLevel = new Map();

  const apply = (sql) => {
    for (const statement of parseActorStatements(sql)) {
      const grant = statement.verb === 'grant';
      for (const privilege of statement.privileges) {
        if (statement.columns.length) {
          const columns = columnLevel.get(privilege) ?? new Set();
          for (const column of statement.columns) {
            if (grant) columns.add(column);
            else columns.delete(column);
          }
          columnLevel.set(privilege, columns);
        } else if (grant) {
          tableLevel.add(privilege);
        } else {
          tableLevel.delete(privilege);
        }
      }
    }
  };

  for (const entry of entries) apply(entry.sql);

  const columnUpdate = [...(columnLevel.get('update') ?? [])].sort();
  return {
    tableLevel: [...tableLevel].sort(),
    columnUpdate,
    hasTableLevelUpdate: tableLevel.has('update'),
    hasColumnUpdate: columnUpdate.length > 0,
    hasAnyUpdate: tableLevel.has('update') || columnUpdate.length > 0,
    hasTableLevelInsert: tableLevel.has('insert'),
    hasTableLevelSelect: tableLevel.has('select'),
    hasTableLevelDelete: tableLevel.has('delete'),
  };
}

// The four conditions hardened by migration 203. Each detector reports the
// condition as satisfied or violated for the input it is given. The two helper
// detectors are scoped to one function body at a time, because each helper is
// hardened independently.
const detectors = {
  // Finding 1: the RLS helpers must consider the organisation's own status.
  activeOrganizationRequired(functionSql) {
    const joinsOrganization = /join\s+public\.organizations\s+o\s+on\s+o\.id\s*=\s*m\.organization_id/i.test(functionSql);
    const requiresActive = /o\.status\s*=\s*'ACTIVE'/i.test(functionSql);
    return {
      satisfied: joinsOrganization && requiresActive,
      detail: joinsOrganization
        ? requiresActive
          ? 'joins the organisation and requires an ACTIVE organisation'
          : 'joins the organisation but does not require an ACTIVE organisation'
        : 'does not join the organisation at all',
    };
  },
  // Finding 2, replayed: the effective actor privilege must be column-scoped.
  actorPrivilegeNarrowed(privileges) {
    const expected = ['display_name', 'email', 'phone'];
    const exactColumns =
      privileges.columnUpdate.length === expected.length &&
      expected.every((column) => privileges.columnUpdate.includes(column));
    const lifecycleColumns = privileges.columnUpdate.filter((column) =>
      ['status', 'actor_type', 'auth_user_id', 'id'].includes(column),
    );
    const satisfied = !privileges.hasTableLevelUpdate && exactColumns && lifecycleColumns.length === 0;
    return {
      satisfied,
      detail: privileges.hasTableLevelUpdate
        ? 'authenticated still holds a table-level UPDATE on public.actors'
        : lifecycleColumns.length
          ? `authenticated holds UPDATE on the lifecycle column(s) ${lifecycleColumns.join(', ')}`
          : exactColumns
            ? 'the effective UPDATE is limited to display_name, email and phone'
            : `the effective UPDATE covers ${privileges.columnUpdate.join(', ') || 'no column'}`,
    };
  },
  // Finding 2, as shipped: the reassertion statements must be present in 203.
  actorReassertionPresent(sql) {
    const tableUpdateRevoked = /revoke\s+update\s+on\s+(?:table\s+)?public\.actors\s+from\s+authenticated\s*;/i.test(sql);
    const profileColumnsGranted = /grant\s+update\s*\(\s*display_name\s*,\s*email\s*,\s*phone\s*\)\s+on\s+(?:table\s+)?public\.actors\s+to\s+authenticated\s*;/i.test(sql);
    const lifecycleColumnsGranted = /grant\s+update\s*\([^)]*\b(status|actor_type)\b[^)]*\)/i.test(sql);
    return {
      satisfied: tableUpdateRevoked && profileColumnsGranted && !lifecycleColumnsGranted,
      detail: !tableUpdateRevoked
        ? 'the table-level UPDATE grant on public.actors is not revoked'
        : !profileColumnsGranted
          ? 'the profile column grant is missing'
          : lifecycleColumnsGranted
            ? 'a lifecycle column is granted to authenticated'
            : 'the table-level grant is revoked and only the three profile columns are granted',
    };
  },
  // Finding 3: the action execution contract must be frozen at creation.
  actionMetadataFrozen(functionSql) {
    const frozen = /old\.metadata\s+is\s+distinct\s+from\s+new\.metadata/i.test(functionSql);
    return {
      satisfied: frozen,
      detail: frozen
        ? 'the metadata binding is frozen after creation'
        : 'the metadata binding is not frozen after creation',
    };
  },
  // Finding 4: the trigger function must not be callable by API roles.
  triggerFunctionLocked(sql) {
    const revoked = /revoke\s+all\s+on\s+function\s+public\.capture_capability_operation_event\(\)\s+from\s+public,\s*anon,\s*authenticated\s*;/i.test(sql);
    const pinnedSearchPath =
      /alter\s+function\s+public\.capture_capability_operation_event\(\)\s+set\s+search_path\s*=\s*pg_catalog\s*;/i.test(sql) ||
      /create\s+or\s+replace\s+function\s+public\.capture_capability_operation_event\(\)[\s\S]*?set\s+search_path\s*=\s*pg_catalog/i.test(sql);
    return {
      satisfied: revoked && pinnedSearchPath,
      detail: !revoked
        ? 'the trigger function ACL is not revoked from the API roles'
        : !pinnedSearchPath
          ? 'the trigger function search path is not pinned'
          : 'the trigger function is revoked from the API roles with a pinned search path',
    };
  },
};

const MIGRATION_203 = 203;

test('the shipped migration satisfies every condition hardened by migration 203', async () => {
  const sql = await readFile(migrationFile, 'utf8');
  const history = await readMigrationHistory();

  for (const helper of ['private.is_active_member', 'private.has_org_permission']) {
    const outcome = detectors.activeOrganizationRequired(functionBody(sql, helper));
    assert.equal(outcome.satisfied, true, `migration 203 must harden ${helper}: ${outcome.detail}`);
  }

  const metadataOutcome = detectors.actionMetadataFrozen(functionBody(sql, 'private.enforce_action_integrity'));
  assert.equal(metadataOutcome.satisfied, true, `migration 203 must freeze the action metadata: ${metadataOutcome.detail}`);

  const actorOutcome = detectors.actorReassertionPresent(sql);
  assert.equal(actorOutcome.satisfied, true, `migration 203 must reassert the actor grant: ${actorOutcome.detail}`);

  const triggerOutcome = detectors.triggerFunctionLocked(sql);
  assert.equal(triggerOutcome.satisfied, true, `migration 203 must lock the trigger function: ${triggerOutcome.detail}`);

  // The re-assertion must be an explicit alter, because the trigger function
  // itself is not redefined by this migration.
  assert.match(
    sql,
    /alter\s+function\s+public\.capture_capability_operation_event\(\)\s+set\s+search_path\s*=\s*pg_catalog\s*;/i,
    'migration 203 must re-assert the pinned search path on the existing trigger function',
  );

  // The effective privilege after the whole ordered chain is column-scoped.
  const effective = replayActorPrivileges(history);
  const effectiveOutcome = detectors.actorPrivilegeNarrowed(effective);
  assert.equal(
    effectiveOutcome.satisfied,
    true,
    `the effective actor privilege through 203 must be column-scoped: ${effectiveOutcome.detail}`,
  );
});

test('the canonical pre-203 baseline is derived from the ordered history and classified per finding', async () => {
  const history = await readMigrationHistory();
  const pre203 = history.filter((entry) => entry.order < MIGRATION_203);

  // Finding 1 is a genuine gap: the last pre-203 definition of each helper
  // does not consider the organisation's own status.
  const activeMember = lastDefinitionBefore(history, 'private.is_active_member', MIGRATION_203);
  assert.ok(activeMember, 'a pre-203 definition of private.is_active_member must exist');
  const activeMemberOutcome = detectors.activeOrganizationRequired(activeMember.sql);
  assert.equal(
    activeMemberOutcome.satisfied,
    false,
    `the pre-203 private.is_active_member (${activeMember.file}) must be reported as insecure: ${activeMemberOutcome.detail}`,
  );

  const hasOrgPermission = lastDefinitionBefore(history, 'private.has_org_permission', MIGRATION_203);
  assert.ok(hasOrgPermission, 'a pre-203 definition of private.has_org_permission must exist');
  const hasOrgPermissionOutcome = detectors.activeOrganizationRequired(hasOrgPermission.sql);
  assert.equal(
    hasOrgPermissionOutcome.satisfied,
    false,
    `the pre-203 private.has_org_permission (${hasOrgPermission.file}) must be reported as insecure: ${hasOrgPermissionOutcome.detail}`,
  );

  // Finding 3 is a genuine gap: the last pre-203 definition of the action
  // integrity trigger does not freeze the metadata binding.
  const actionIntegrity = lastDefinitionBefore(history, 'private.enforce_action_integrity', MIGRATION_203);
  assert.ok(actionIntegrity, 'a pre-203 definition of private.enforce_action_integrity must exist');
  const metadataOutcome = detectors.actionMetadataFrozen(actionIntegrity.sql);
  assert.equal(
    metadataOutcome.satisfied,
    false,
    `the pre-203 private.enforce_action_integrity (${actionIntegrity.file}) must be reported as insecure: ${metadataOutcome.detail}`,
  );

  // Finding 2 is a reassertion, not a gap. The effective privilege is derived
  // by replaying the ordered chain, and the canonical baseline is already
  // column-scoped because migration 022 revoked the table-level grant.
  const pre203Privileges = replayActorPrivileges(pre203);
  const pre203Outcome = detectors.actorPrivilegeNarrowed(pre203Privileges);
  assert.equal(
    pre203Outcome.satisfied,
    true,
    'the canonical pre-203 actor privilege is already column-scoped; migration 203 reasserts it: ' +
      `${pre203Outcome.detail} (table level: ${pre203Privileges.tableLevel.join(', ') || 'none'}; ` +
      `columns: ${pre203Privileges.columnUpdate.join(', ') || 'none'})`,
  );
  assert.equal(
    pre203Privileges.hasTableLevelUpdate,
    false,
    'the canonical pre-203 baseline must not carry a table-level UPDATE on public.actors',
  );
  assert.deepEqual(
    pre203Privileges.columnUpdate,
    ['display_name', 'email', 'phone'],
    'the canonical pre-203 baseline must limit the column UPDATE to the three profile columns',
  );

  // The replay must also account for the other two statements in the chain.
  assert.equal(
    pre203Privileges.hasTableLevelInsert,
    false,
    'migration 023 revoked the table-level INSERT on public.actors; the replay must reflect it',
  );
  assert.equal(
    pre203Privileges.hasTableLevelSelect,
    true,
    'the table-level SELECT on public.actors is never revoked',
  );

  // Finding 4 is a reassertion in the repository. Migration 177 already
  // revoked the trigger function from the API roles and pinned its search
  // path. This asserts a repository fact only.
  const eventHistory = history.find((entry) => entry.name.startsWith('177_'));
  assert.ok(eventHistory, 'the capability operation event migration must exist');
  const pre203TriggerOutcome = detectors.triggerFunctionLocked(eventHistory.sql);
  assert.equal(
    pre203TriggerOutcome.satisfied,
    true,
    'the repository already carried the trigger-function revoke and the pinned search path before 203',
  );
});

test('the ordered grant/revoke replay detects the loss of the canonical actor control', async () => {
  const history = await readMigrationHistory();
  const pre203 = history.filter((entry) => entry.order < MIGRATION_203);

  // The replay is a detector, not a hard-coded answer: removing the revoke
  // that migration 022 issued must be reported as an insecure baseline.
  const withoutRevoke = pre203.map((entry) =>
    entry.name.startsWith('022_')
      ? { ...entry, sql: entry.sql.replace(/revoke\s+update\s+on\s+table\s+public\.actors\s+from\s+authenticated\s*;/i, '') }
      : entry,
  );
  assert.notEqual(
    withoutRevoke.find((entry) => entry.name.startsWith('022_')).sql,
    pre203.find((entry) => entry.name.startsWith('022_')).sql,
    'the mutation must actually change the history',
  );
  const insecureByRevoke = replayActorPrivileges(withoutRevoke);
  assert.equal(
    detectors.actorPrivilegeNarrowed(insecureByRevoke).satisfied,
    false,
    'removing the migration 022 revoke must be reported as an insecure actor privilege',
  );
  assert.equal(
    insecureByRevoke.hasTableLevelUpdate,
    true,
    'the replay must report the table-level UPDATE that migration 001 granted',
  );

  // Removing the column-scoped grant must remove the update privilege
  // altogether, which is also insecure.
  const withoutGrant = pre203.map((entry) =>
    entry.name.startsWith('022_')
      ? { ...entry, sql: entry.sql.replace(/grant\s+update\s*\(\s*display_name\s*,\s*email\s*,\s*phone\s*\)\s+on\s+table\s+public\.actors\s+to\s+authenticated\s*;/i, '') }
      : entry,
  );
  const insecureByGrant = replayActorPrivileges(withoutGrant);
  assert.equal(
    detectors.actorPrivilegeNarrowed(insecureByGrant).satisfied,
    false,
    'removing the migration 022 column grant must be reported as an insecure actor privilege',
  );
  assert.equal(
    insecureByGrant.hasAnyUpdate,
    false,
    'the replay must report that no UPDATE privilege remains at all',
  );

  // Restoring the migration 022 revoke alone is enough to make the baseline
  // secure again, which is exactly why 203 is a reassertion.
  assert.equal(
    detectors.actorPrivilegeNarrowed(replayActorPrivileges(pre203)).satisfied,
    true,
    'the unmodified canonical baseline must be reported as column-scoped',
  );
});

test('the detector reports every single-condition regression in migration 203', async () => {
  const shipped = await readFile(migrationFile, 'utf8');
  const history = await readMigrationHistory();

  const mutants = [
    {
      name: 'the organisation join is removed from private.is_active_member',
      expected: 'activeOrganizationRequired',
      subject: 'private.is_active_member',
      mutate: (body) => body.replace(/\s*join public\.organizations o on o\.id = m\.organization_id/i, ''),
    },
    {
      name: 'the organisation status requirement is removed from private.is_active_member',
      expected: 'activeOrganizationRequired',
      subject: 'private.is_active_member',
      mutate: (body) => body.replace(/\s*and o\.status = 'ACTIVE'/i, ''),
    },
    {
      name: 'the organisation join is removed from private.has_org_permission',
      expected: 'activeOrganizationRequired',
      subject: 'private.has_org_permission',
      mutate: (body) => body.replace(/\s*join public\.organizations o on o\.id = m\.organization_id/i, ''),
    },
    {
      name: 'the organisation status requirement is removed from private.has_org_permission',
      expected: 'activeOrganizationRequired',
      subject: 'private.has_org_permission',
      mutate: (body) => body.replace(/\s*and o\.status = 'ACTIVE'/i, ''),
    },
    {
      name: 'the table-level actor UPDATE grant is not revoked',
      expected: 'actorReassertionPresent',
      subject: null,
      mutate: (sql) => sql.replace(/revoke update on public\.actors from authenticated;/i, ''),
    },
    {
      name: 'the profile column grant is not issued',
      expected: 'actorReassertionPresent',
      subject: null,
      mutate: (sql) => sql.replace(/grant update \(display_name, email, phone\) on public\.actors to authenticated;/i, ''),
    },
    {
      name: 'the action metadata binding is not frozen',
      expected: 'actionMetadataFrozen',
      subject: 'private.enforce_action_integrity',
      mutate: (body) => body.replace(/\s*or old\.metadata is distinct from new\.metadata/i, ''),
    },
    {
      name: 'the trigger function ACL is not revoked',
      expected: 'triggerFunctionLocked',
      subject: null,
      mutate: (sql) =>
        sql.replace(/revoke all on function public\.capture_capability_operation_event\(\) from public, anon, authenticated;/i, ''),
    },
    {
      name: 'the trigger function search path is not pinned',
      expected: 'triggerFunctionLocked',
      subject: null,
      mutate: (sql) =>
        sql.replace(/alter function public\.capture_capability_operation_event\(\) set search_path = pg_catalog;/i, ''),
    },
  ];

  for (const mutant of mutants) {
    const subject = mutant.subject ? functionBody(shipped, mutant.subject) : shipped;
    const mutated = mutant.mutate(subject);
    assert.notEqual(mutated, subject, `the mutation "${mutant.name}" must actually change the source`);
    const outcome = detectors[mutant.expected](mutated);
    assert.equal(
      outcome.satisfied,
      false,
      `the detector must report the regression "${mutant.name}": ${outcome.detail}`,
    );
  }
});

test('the actor reassertion is load-bearing for the artefact but not for the effective state', async () => {
  const history = await readMigrationHistory();
  const shipped = await readFile(migrationFile, 'utf8');

  // Removing 203's actor statements leaves the effective privilege unchanged,
  // because migration 022 already established it. That is precisely what
  // makes the finding a reassertion, and it is asserted rather than assumed.
  const mutatedShipped = shipped
    .replace(/revoke update on public\.actors from authenticated;/i, '')
    .replace(/grant update \(display_name, email, phone\) on public\.actors to authenticated;/i, '');
  assert.notEqual(mutatedShipped, shipped, 'the mutation must actually change the shipped migration');

  const mutatedHistory = history.map((entry) =>
    entry.order === MIGRATION_203 ? { ...entry, sql: mutatedShipped } : entry,
  );
  const effective = replayActorPrivileges(mutatedHistory);
  assert.equal(
    detectors.actorPrivilegeNarrowed(effective).satisfied,
    true,
    'removing the reassertion from 203 must not change the effective privilege, because migration 022 already established it',
  );

  // The artefact must still carry the reassertion, and its absence must be
  // detected even though the effective state is unaffected.
  assert.equal(
    detectors.actorReassertionPresent(mutatedShipped).satisfied,
    false,
    'the detector must report a missing reassertion even when the effective state is unchanged',
  );
  assert.equal(
    detectors.actorReassertionPresent(shipped).satisfied,
    true,
    'the shipped migration must carry the reassertion',
  );
});
