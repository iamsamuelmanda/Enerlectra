# Independent Work Dependency Audit — 9 November 2026

Branch: `feat/console-home-experience`  
Scope: read-only repository audit; no schema, application, test, or production changes in this audit.

## Executive finding

The current Work Centre is not yet a universal work system. It is a projection over situation-linked work. The schema, creation transaction, integrity trigger, verification RPC, Ellie context loader, autonomous observation/analysis worker, planner, and Console navigation all encode that assumption.

Do not implement this as a nullable-column-only migration. The correct change is a coordinated domain/API/authorization/verification/agent/UI evolution, preserving the situation workflow as one supported origin.

## Dependency trace

| Boundary | Current evidence | Required change |
|---|---|---|
| Database | Migration 009 declares `work_items.situation_id NOT NULL` and a composite tenant FK to situations. | Make situation an optional typed relationship only after all dependent functions and constraints are revised. |
| Integrity | Migration 010 rejects any change to `situation_id` (`WORK_ITEM_SITUATION_IMMUTABLE`). Work creation and status transitions require `work.execute`; assignment separately requires `work.assign`. | Preserve tenant immutability, actor attribution, active-member assignment, valid transitions and append-only history. Add explicit relationship validation for optional origins/links. |
| Work creation | Migrations 019/020 implement `create_customer_operational_issue`: signal → observation → event → situation → work item. The transaction requires `situation.manage` and `work.execute`; idempotency lookup joins work back to situation. | Add a distinct work-creation transaction/API for work that does not require inventing a situation. Retain the existing issue transaction for situation-originated work. |
| Work API | `GET /operations/work` lists work; no corresponding independent create/update route was found in `server/src/routes/operations.ts`. | Add validated create/read/update/assignment operations with request-scoped authorization, tenant-scoped foreign-key validation, idempotency and audit/history. |
| Situation queue | `GET /operations/queue` selects open situations, then queries work by `situation_id`. It returns no work when there are no open situations. | Keep situation queue as an exception view; make the Work Centre query all authorised work independently. |
| Verification | Migrations 038/039/056/060 resolve a work item to its situation. Migration 056 requires a situation and a post-open outcome observation for VERIFIED. The RPC is service-role-only; API checks `verification.write`. | Define work-level completion/evidence verification that can be recorded without a situation. Preserve stronger situation-resolution verification when a situation is linked. Do not weaken evidence freshness or tenant checks. |
| Actions | Actions belong to work items. Action execution authorization and lifecycle are separately guarded. | Preserve action → work relationship; validate target links independently of situations. |
| Ellie context | `server/src/routes/ellie.ts` loads active situations first and only fetches work for those situation IDs. `ellie-context-builder.ts` builds work by iterating situations. | Load work independently under `work.read`; construct one canonical context with optional situation links and other typed relationships. |
| Ellie planning | `operatingModelPlanner.ts` requires `situationId` in findings and task keys. The agent runtime worker observes situations, queries work only for those IDs, and analyses findings per situation. | Add work-first findings and planning inputs; situation findings remain valid. Keep planning distinct from execution and approval. |
| Console | Work rows navigate only when a linked situation is found. Customer “Record work” currently routes into the situation form. The “new” form is explicitly a situation capture flow. | Provide independent work detail and creation flows. A work row must remain openable with no situation. Customer context should be an optional link, not a disguised situation creation. |
| Types and tests | Client types permit nullable situation IDs, but the database and several server contracts do not. | Align types only after server/schema changes. Add regression tests for zero/one/multiple links, no situation, cross-tenant IDs, permissions, idempotency, evidence and legacy situation flows. |

## Security and lifecycle invariants

1. Every work item is owned by exactly one organisation. All optional relationships must be tenant-validated server-side; IDs supplied by a client never establish authority.
2. Reading a linked customer, asset, site, project, interaction or financial record requires the relevant permission independently of `work.read`.
3. Creation, assignment, status transition, action authorization and action execution remain separate permission boundaries.
4. Creator and organisation are immutable. Assignment requires an active member. History remains append-only.
5. Completion is not equivalent to verified outcome. A work item may be reported complete, await evidence, be verified, or be reopened under explicit rules. Do not silently map work completion to situation resolution.
6. An interaction, payment fact, situation and work item remain distinct records. A single work item may have no situation, or multiple typed links. Do not fabricate a situation to satisfy a foreign key.
7. Existing situation-originated work must continue to function throughout rollout.

## Recommended implementation sequence

### 1. Define the compatible work contract
Keep `situation_id` as a nullable legacy relationship initially; introduce an explicit origin type/reference and a tenant-safe work-link relation for zero-to-many typed links. Avoid an untyped JSON blob as the authoritative relationship store. Decide status semantics and history events before schema changes.

### 2. Add a new creation boundary
Introduce a dedicated work API/RPC that validates actor membership, `work.execute`, optional `work.assign`, optional customer/site/asset and any typed links, idempotency and origin provenance. Do not route through `create_customer_operational_issue`.

### 3. Evolve verification deliberately
Allow work-level evidence and verification with no situation. Only update a situation when one is explicitly linked and the caller is authorised. Preserve the existing outcome-evidence allowlist and freshness checks. Decide whether `COMPLETED` remains a report by the assignee and verification is a separate state/event, rather than changing statuses casually.

### 4. Make reads work-first
Add a tenant- and permission-scoped work query used by the Work Centre, Ellie context and agent observation. Load linked records only when the corresponding permission exists. Keep the situation queue as a separate view.

### 5. Update Ellie and Console
Ellie should reason over work, interactions, evidence, customers, resources and situations as separate entities. The Console should create, open, assign, progress and verify independent work. Situation detail remains a connected view, not the only work detail route.

### 6. Prove compatibility
Test old situation-originated work, new situation-free work, customer-linked work, interaction-originated work, assignment, action authorization/execution, evidence-backed verification, tenant isolation, missing permissions, duplicate idempotency keys, and Ellie planning. Run all relevant CI gates before considering merge.

## Explicit non-goals for this change

- Do not remove situations or incident workflows.
- Do not turn every interaction into work.
- Do not treat payment promises as payments or provider callbacks as reconciled funds.
- Do not give Ellie autonomous authority by changing the work schema.
- Do not deploy migrations or change the production database as part of branch implementation.

## Decision

The next safe implementation slice is a backward-compatible work foundation plus independent work creation and read paths. Verification and Ellie should be evolved in subsequent coordinated slices against that contract; a nullable FK alone is insufficient.
