# Organisation activity in the existing action ledger

## The Work dependency that still needs to be removed

Native capabilities are where routine business operations happen. A generic Work item is an optional, independently owned responsibility; it is not a container, authorization token, or receipt for ordinary operations. Keep existing Work-linked actions for work that genuinely exists. Keep Situations for exceptions that require coordination. Neither is created solely to give Ellie something to target.

The split is concrete: the staff capability routes can act on domain records directly, and the existing action ledger supports organisation-scoped actions, but the background proposal path still derives a Work item ID from its candidate. The shared invocation registry on main covers generic follow-up creation. Receiving connected evidence does not change that split. A staff-only endpoint or a provider-specific adapter is not a fix.

| Responsibility | Required source of truth |
|---|---|
| Identify the operation and target | A registered, versioned native operation and its exact tenant-scoped domain record. An organisation scope is routing, not blanket authority. |
| Establish the reason to act | Server-resolved evidence with verified identity and source access. Provider statements are not proof of payment, repair, or delivery. |
| Authorize and commit | The same domain rules and transactional writer for staff and Ellie. For Ellie, exact target/evidence must be bound to the existing approval, and current policy, actor and resource grants must still allow it at commit. No invented sign-in or service-role bypass. |
| Confirm the effect | Authoritative domain result and existing receipt/verification lifecycle, where required. Unknown outcomes are reconciled, not assumed to be success or blindly retried. Link to the native record; no second Work record. |

First acceptance: against one Support case, staff and an independently approved Ellie operation use the same writer to attach evidence from two existing sources and a registered test source. An unapproved request, changed case/evidence, revoked grant, mismatched identity, and unknown source must not write; a retry returns the original link without changing case status. The existing Work-linked route still passes its own tests. Repeat the equivalent native path in Payment Reconciliation before claiming a reusable harness. Add no provider-specific condition to a domain workflow or a second approval queue.

Implementation status in !342: the staff path and a read-only intent builder share the Support domain binding. The builder names the case and evidence instead of generic Work, but does not register, authorize, or execute Ellie actions. Durable Ellie admission, receipt binding, and signed-in acceptance remain release blockers. No production enablement is implied.

## Earlier implementation checkpoints

Routine operations must not require a fabricated Work item. This increment recovers organisation-scoped action targets from the preserved OpenCode implementation and reconciles them with main after the native lookup release. It uses the existing action ledger, authorization transitions, operational-event projector and invocation registry.

Migration 199 is a new corrective migration, rather than a replay of the conflicting draft 191. Peekaboo already has the draft scope columns; production does not. Before application, inspect actual columns, constraints, grants and function definitions. Keep a recoverable function baseline. Preserve the tenant Work FK and existing permissions. The operational event projector must accept action history without manufacturing Work while retaining actor, action and source provenance.

The API accepts either an existing Work identifier or an explicit organisation scope. Organisation and requester identity still come from the authenticated tenant context. A scope cannot carry client-supplied actor or organisation identities. Existing registered follow-up Work operations retain their Work scope; the canonical invocation contract enforces it.

Action target identity is immutable through authorization, execution and reconciliation, including a combined retarget-and-authorize UPDATE. Approval attribution cannot be replaced by later execution or cancellation. Request-key recovery compares organisation, requester, action, consequence, scope, target and invocation binding. An exact retry returns its existing receipt; a different request returns a conflict. Recovering a receipt does not execute or repeat a business effect.

Local verification passes 702 regression cases and the server typecheck. The new authenticated acceptance journey checks the real API and database for no synthetic Work, tenant isolation, forged identities, immutable authorization/approval, event provenance, membership revocation and Work-linked compatibility. Database application and this runtime journey are still pending at the initial implementation checkpoint.

This is the shared execution foundation, not completion of the recovered 38-operation programme. Domain adapters must be reconciled with current native services and permissions before they are enabled. In particular, preserve maintenance occurrence identity and independent commissioning acceptance. Do not apply the historical draft migrations or expose unsupported provider execution as operational functionality.


Migration 199 was applied only to Peekaboo as version `20261203214743`. Both function-body hashes match the committed SQL, constraints are validated, forced RLS remains enabled and function execution grants remain restricted. The first protected run passed its 60 platform checks and seven existing domain journeys. The new journey attempted to revoke its organisation's only owner and correctly failed with `ORGANIZATION_MUST_HAVE_ACTIVE_OWNER`. The revised fixture instead revokes an ordinary member. Production has not received this change.

Migration 200 removes the remaining Work-read coupling for organisation-scoped ledger activity. Requesters with the existing `action.create` permission can read their own organisation proposals, attempts and history; organisation managers can review them. Other people's organisation actions are not opened to Work readers. Work-scoped rules are retained. Requesters can cancel their own unapproved organisation proposal without receiving Work-execution or approval authority. The real runtime fixture now includes an originator with only `action.create`, denied access to Work and other people's actions, private key-collision handling, and legitimate non-owner membership revocation. Migration 200 and the revised protected acceptance remain pending.

The event-context loader also reconciles organisation activity without a Work reference. Because its database client bypasses RLS, it loads the authoritative action and checks its scope and requester/manager visibility before exposing event or observation content. Work-reader permission alone cannot disclose another person's organisation action. Work-scoped activity still requires its actual Work reference and Work-read permission. Eight additional behavioural cases cover both action-history and execution-receipt sources, restricted access, revoked permissions and forged associations; all 23 focused event-awareness cases and the server typecheck pass. The preceding revision `c2b6d0ae` passed all 704 regression tests and all four branch CI jobs. The subsequent runtime-context revision requires its own CI and protected acceptance.

The first attempt to apply migration 200 expired at the database connector confirmation step and did not change the schema. A subsequent acceptance run was started prematurely against that unchanged database. It cannot establish acceptance of migration 200. Do not merge or deploy until the migration is confirmed, its actual policies verified and the exact final candidate passes the protected test.
