// Synthetic fixture lifecycle for the live acceptance suites.
//
// The live suites create real identities, organisations and tenant records in
// a live Supabase project. Two properties matter more than convenience:
//
//   1. A synthetic resource is registered for cleanup the moment it is
//      created, not at the end of a successful setup. A setup that fails
//      half-way must not leave accounts behind.
//   2. Cleanup removes exactly what this run created, in dependency order,
//      inspects the error returned by every operation, and reports anything it
//      could not remove. It never widens a delete to "everything in the
//      tenant" when the tenant contains resources this run did not create,
//      and it never touches a resource that was not registered by this run.
//
// Some rows are not created by the test at all. The application creates
// recommendations, conversation messages and action attempts while it serves
// a request, and the test may only learn their identifiers from the response.
// A test that registers such a row after asserting on the response can leak
// it when an assertion fails first. Those rows are therefore removed by a
// *bounded sweep*: a delete scoped to a container this run created and
// registered — the synthetic organisation, the synthetic conversation, the
// synthetic action. The sweep can only reach rows inside a synthetic
// container, so it can never touch a resource the run did not create.
//
// The ledger is deliberately transport-agnostic so that the failure-injection
// tests in test/synthetic-fixture-cleanup.test.mjs can drive it against an
// in-memory double without a database.

export const FIXTURE_KIND = {
  AUTH_USER: 'authUser',
  ACTOR: 'actor',
  ORGANIZATION: 'organization',
  MEMBERSHIP: 'membership',
  ROLE: 'role',
  CUSTOMER: 'customer',
  SITUATION: 'situation',
  RECOMMENDATION: 'recommendation',
  ACTION: 'action',
  ACTION_ATTEMPT: 'actionAttempt',
  MEMORY: 'memory',
  CONVERSATION: 'conversation',
  CONVERSATION_MESSAGE: 'conversationMessage',
};

/**
 * The cleanup plan. Order is dependency order: dependents are removed before
 * the resources they reference, because several of those references are
 * `on delete restrict` and would otherwise refuse the delete.
 *
 * Each step carries one or more scopes.
 *
 *   { mode: 'ids',     kind, column }
 *       Delete the rows whose primary key is one of the registered ids of
 *       `kind`.
 *
 *   { mode: 'derived', kind, from, column }
 *       Delete the rows whose `column` is one of the registered ids of
 *       `from`. This is the bounded sweep: `from` is always a container this
 *       run created, so the sweep cannot reach a foreign row.
 */
const CLEANUP_PLAN = [
  {
    kind: FIXTURE_KIND.ACTION_ATTEMPT,
    table: 'action_attempts',
    scopes: [
      { mode: 'ids', kind: FIXTURE_KIND.ACTION_ATTEMPT, column: 'id' },
      { mode: 'derived', kind: FIXTURE_KIND.ACTION_ATTEMPT, from: FIXTURE_KIND.ACTION, column: 'action_id' },
    ],
  },
  { kind: FIXTURE_KIND.ACTION, table: 'actions', scopes: [{ mode: 'ids', kind: FIXTURE_KIND.ACTION, column: 'id' }] },
  {
    kind: FIXTURE_KIND.RECOMMENDATION,
    table: 'recommendations',
    scopes: [
      { mode: 'ids', kind: FIXTURE_KIND.RECOMMENDATION, column: 'id' },
      {
        mode: 'derived',
        kind: FIXTURE_KIND.RECOMMENDATION,
        from: FIXTURE_KIND.ORGANIZATION,
        column: 'organization_id',
      },
    ],
  },
  {
    kind: FIXTURE_KIND.CONVERSATION_MESSAGE,
    table: 'ellie_conversation_messages',
    scopes: [
      { mode: 'ids', kind: FIXTURE_KIND.CONVERSATION_MESSAGE, column: 'id' },
      {
        mode: 'derived',
        kind: FIXTURE_KIND.CONVERSATION_MESSAGE,
        from: FIXTURE_KIND.CONVERSATION,
        column: 'conversation_id',
      },
    ],
  },
  {
    kind: 'situationHistory',
    table: 'situation_history',
    scopes: [
      { mode: 'derived', kind: 'situationHistory', from: FIXTURE_KIND.SITUATION, column: 'situation_id' },
    ],
  },
  {
    kind: 'situationEventLink',
    table: 'situation_event_links',
    scopes: [
      { mode: 'derived', kind: 'situationEventLink', from: FIXTURE_KIND.SITUATION, column: 'situation_id' },
    ],
  },
  { kind: FIXTURE_KIND.SITUATION, table: 'situations', scopes: [{ mode: 'ids', kind: FIXTURE_KIND.SITUATION, column: 'id' }] },
  { kind: FIXTURE_KIND.MEMORY, table: 'intelligence_memories', scopes: [{ mode: 'ids', kind: FIXTURE_KIND.MEMORY, column: 'id' }] },
  {
    kind: 'learningEvent',
    table: 'intelligence_learning_events',
    scopes: [
      {
        mode: 'derived',
        kind: 'learningEvent',
        from: FIXTURE_KIND.ORGANIZATION,
        column: 'organization_id',
      },
    ],
  },
  { kind: FIXTURE_KIND.CUSTOMER, table: 'customers', scopes: [{ mode: 'ids', kind: FIXTURE_KIND.CUSTOMER, column: 'id' }] },
  {
    kind: 'membershipRole',
    table: 'membership_roles',
    scopes: [
      {
        mode: 'derived',
        kind: 'membershipRole',
        from: FIXTURE_KIND.MEMBERSHIP,
        column: 'membership_id',
      },
    ],
  },
  { kind: FIXTURE_KIND.MEMBERSHIP, table: 'memberships', scopes: [{ mode: 'ids', kind: FIXTURE_KIND.MEMBERSHIP, column: 'id' }] },
  { kind: FIXTURE_KIND.ORGANIZATION, table: 'organizations', scopes: [{ mode: 'ids', kind: FIXTURE_KIND.ORGANIZATION, column: 'id' }] },
  { kind: FIXTURE_KIND.ROLE, table: 'roles', scopes: [{ mode: 'ids', kind: FIXTURE_KIND.ROLE, column: 'id' }] },
  { kind: FIXTURE_KIND.ACTOR, table: 'actors', scopes: [{ mode: 'ids', kind: FIXTURE_KIND.ACTOR, column: 'id' }] },
  { kind: FIXTURE_KIND.AUTH_USER, table: null, scopes: [{ mode: 'ids', kind: FIXTURE_KIND.AUTH_USER, column: null }] },
];

function errorMessage(error) {
  if (!error) return null;
  if (typeof error === 'string') return error;
  if (typeof error.message === 'string' && error.message.trim()) return error.message.trim();
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/**
 * Creates a ledger. Every resource this run creates is registered here.
 */
export function createFixtureLedger({
  label = 'live acceptance fixtures', purgeSyntheticOrganizations = false, purgeSyntheticAgreementContracts = false,
} = {}) {
  if (purgeSyntheticAgreementContracts && !purgeSyntheticOrganizations) {
    throw new Error('agreement fixture cleanup requires ownership of the complete synthetic tenant');
  }
  /** @type {Map<string, Array<{ id: string, meta: object }>>} */
  const resources = new Map();

  function register(kind, id, meta = {}) {
    const normalized = String(id ?? '').trim();
    if (!normalized) {
      throw new Error(`cannot register a ${kind} fixture without an id`);
    }
    const bucket = resources.get(kind) ?? [];
    bucket.push({ id: normalized, meta: { ...meta } });
    resources.set(kind, bucket);
    return normalized;
  }

  function idsOf(kind) {
    return (resources.get(kind) ?? []).map((entry) => entry.id);
  }

  function snapshot() {
    return Object.fromEntries(
      [...resources.entries()].map(([kind, entries]) => [kind, entries.map((entry) => entry.id)]),
    );
  }

  function scopeValues(scope) {
    if (scope.mode === 'ids') return idsOf(scope.kind);
    if (scope.mode === 'derived') return idsOf(scope.from);
    return [];
  }

  async function deleteRow(admin, table, column, value) {
    const { error } = await admin.from(table).delete().eq(column, value);
    return errorMessage(error);
  }

  /**
   * Counts the rows that are still present.
   *
   * The row count is taken with `head: true` and `count: 'exact'` and selects
   * every column rather than a primary key. Several of the tables swept here
   * have no `id` column at all — `membership_roles` is keyed by
   * `(membership_id, role_id)` and `situation_event_links` by
   * `(organization_id, situation_id, event_id)` — so a check that named an
   * `id` column would fail against the real database for a reason that has
   * nothing to do with cleanup.
   */
  async function countRows(admin, table, column, value) {
    const { data, count, error } = await admin
      .from(table)
      .select('*', { count: 'exact', head: true })
      .eq(column, value);
    if (error) throw new Error(`residual check on ${table}.${column} failed: ${errorMessage(error)}`);
    if (typeof count === 'number') return count;
    return (data ?? []).length;
  }

  async function cleanup(admin, { onReport } = {}) {
    const report = {
      label,
      attempted: [],
      removed: [],
      residual: [],
      errors: [],
    };

    if (!admin) {
      report.errors.push({ kind: 'ledger', id: null, message: 'no admin client was available for cleanup' });
      onReport?.(report);
      return report;
    }

    // These isolation suites own the entire registered tenant. The database
    // must remove its deferred membership references in the same transaction
    // as the tenant, and the tenant-root trigger protects immutable evidence.
    // Do not use this mode for a tenant shared with other fixtures or users.
    if (purgeSyntheticOrganizations) {
      for (const organizationId of idsOf(FIXTURE_KIND.ORGANIZATION)) {
        // Agreement revisions are append-only and reference both contracts and
        // parties. Let the contract FK cascade remove them *before* tenant
        // deletion reaches parties. This sweep is limited to an exclusively
        // owned test tenant and also covers a failed or lost create response.
        const agreementError = purgeSyntheticAgreementContracts
          ? await deleteRow(admin, 'contracts', 'organization_id', organizationId)
          : null;
        const prior = agreementError ?? await deleteRow(admin, 'ellie_notification_outbox', 'organization_id', organizationId);
        const message = prior ?? await deleteRow(admin, 'organizations', 'id', organizationId);
        report.attempted.push({ kind: 'syntheticOrganizationPurge', id: organizationId, ok: !message });
        if (message) report.errors.push({ kind: 'syntheticOrganizationPurge', id: organizationId, message });
        else report.removed.push({ kind: 'syntheticOrganizationPurge', id: organizationId });
      }
    }
    // If a tenant purge failed, do not fall back to row-by-row deletes.
    // Still run every read-only residual check, including the auth identities.
    const aggregatePurgeFailed = purgeSyntheticOrganizations && report.errors.length > 0;

    // Phase 0 — release the organisation owner invariant for row-by-row cleanup.
    //
    // The deferred `memberships_owner_invariant` constraint trigger refuses a
    // membership delete while the organisation still has no active OWNER
    // membership and its onboarding state is not `PENDING_AUTHORITY`. The
    // release therefore has to happen before the memberships are deleted, not
    // immediately before the organisation row is deleted.
    for (const organizationId of purgeSyntheticOrganizations ? [] : idsOf(FIXTURE_KIND.ORGANIZATION)) {
      const { error } = await admin
        .from('organizations')
        .update({ onboarding_state: 'PENDING_AUTHORITY' })
        .eq('id', organizationId);
      const message = errorMessage(error);
      report.attempted.push({ kind: 'organizationOwnerInvariant', id: organizationId, ok: !message });
      if (message) {
        report.errors.push({ kind: 'organizationOwnerInvariant', id: organizationId, message });
      }
    }

    // Phase 1 — remove the registered resources in dependency order.
    for (const step of aggregatePurgeFailed ? [] : CLEANUP_PLAN) {
      for (const scope of step.scopes) {
        const values = scopeValues(scope);
        if (!values.length) continue;

        for (const value of values) {
          if (step.kind === FIXTURE_KIND.AUTH_USER) {
            const { error } = await admin.auth.admin.deleteUser(value);
            const message = errorMessage(error);
            const alreadyAbsent = Boolean(message && /not[\s_-]?found|does not exist|404/i.test(message));
            report.attempted.push({ kind: step.kind, id: value, ok: !message || alreadyAbsent });
            if (message && !alreadyAbsent) report.errors.push({ kind: step.kind, id: value, message });
            else report.removed.push({ kind: step.kind, id: value });
            continue;
          }
          const message = await deleteRow(admin, step.table, scope.column, value);
          report.attempted.push({ kind: step.kind, id: value, scope: scope.column, ok: !message });
          if (message) report.errors.push({ kind: step.kind, id: value, scope: scope.column, message });
          else report.removed.push({ kind: step.kind, id: value, scope: scope.column });
        }
      }
    }

    // Phase 2 — prove the removals. A delete that reported success but left
    // the row behind is a residual, and it is reported explicitly rather than
    // assumed away.
    if (purgeSyntheticOrganizations) {
      for (const organizationId of idsOf(FIXTURE_KIND.ORGANIZATION)) {
        for (const table of ['agent_runs', 'agent_event_trigger_rules', 'agent_schedule_trigger_rules', 'ellie_notification_outbox']) {
          try {
            const remaining = await countRows(admin, table, 'organization_id', organizationId);
            if (remaining) report.residual.push({ kind: 'syntheticOrganizationPurge', id: organizationId, table, remaining });
          } catch (error) {
            report.errors.push({ kind: 'syntheticOrganizationPurge', id: organizationId, message: errorMessage(error) });
          }
        }
      }
    }
    for (const step of CLEANUP_PLAN) {
      for (const scope of step.scopes) {
        const values = scopeValues(scope);
        if (!values.length) continue;

        for (const value of values) {
          if (step.kind === FIXTURE_KIND.AUTH_USER) {
            const { data, error } = await admin.auth.admin.getUserById(value);
            if (data?.user) {
              report.residual.push({ kind: step.kind, id: value, table: 'auth.users' });
              continue;
            }
            const message = errorMessage(error);
            if (message && !/not[\s_-]?found|does not exist|404/i.test(message)) {
              report.errors.push({ kind: step.kind, id: value, message: `auth user could not be confirmed removed: ${message}` });
            }
            continue;
          }
          try {
            const remaining = await countRows(admin, step.table, scope.column, value);
            if (remaining > 0) {
              report.residual.push({ kind: step.kind, id: value, table: step.table, scope: scope.column, remaining });
            }
          } catch (error) {
            report.errors.push({ kind: step.kind, id: value, scope: scope.column, message: errorMessage(error) });
          }
        }
      }
    }

    onReport?.(report);
    return report;
  }

  return { label, register, idsOf, snapshot, cleanup };
}

/**
 * Renders a cleanup report for the operator. Residuals are always printed,
 * never summarised away.
 */
export function describeCleanupReport(report) {
  const lines = [
    `[fixtures] ${report.label}: ${report.removed.length} removed, ` +
      `${report.errors.length} error(s), ${report.residual.length} residual`,
  ];
  for (const error of report.errors) {
    lines.push(`[fixtures] cleanup error ${error.kind} ${error.id ?? ''}: ${error.message}`);
  }
  for (const residual of report.residual) {
    lines.push(
      `[fixtures] RESIDUAL ${residual.kind} ${residual.id}` +
        (residual.table ? ` in ${residual.table}` : '') +
        (residual.remaining ? ` (${residual.remaining} row(s))` : ''),
    );
  }
  return lines.join('\n');
}
