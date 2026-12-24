# Enerlectra Universal Work Model — Domain Contract

**Date:** 9 November 2026. **Status:** Proposed contract for repository reconciliation; not a migration instruction.

## 1. Definition

A work item represents an obligation or activity the organisation has decided must be performed, coordinated, monitored or completed. Work is independent of incidents and situations. A situation may produce work, but it is one possible origin and relationship—not a required parent.

A work item is not the source interaction, financial transaction, asset, customer, project or evidence record. It coordinates action across those records.

## 2. Origins and provenance

Valid origins include customer request/conversation; WhatsApp, call, email, visit or website interaction; collection follow-up or payment exception; stock/replenishment need; scheduled maintenance/inspection; project milestone; employee instruction; system/provider event; approval/management decision; enquiry/quotation; and manual creation.

Origin is provenance, not a mandatory foreign key to one domain table. Preserve source channel/provider, source event/message ID, actor, event and ingestion timestamps, correlation and idempotency keys. Manual work still records its creator and creation provenance.

## 3. Typed optional relationships

A work item may link to zero, one or many records: customer/contact; interaction/thread/message; situation/incident; payment/transaction/collection account; site/meter/asset/equipment; project/installation; product/stock item/location; supplier/contract/warranty; approval/decision.

Every relationship must be validated server-side and organisation-scoped. A link does not grant permission to read its target. Archiving a target must not silently erase work history. Do not add nullable columns for every entity without checking existing link primitives, RLS and query patterns.

## 4. Conceptual contract

| Concern | Required semantics |
|---|---|
| Identity | Stable work ID, organisation ownership and immutable creation provenance |
| Definition | Configured work type ID/stable semantic key, title and description |
| Origin | Origin kind, optional source reference, provenance and correlation key |
| Lifecycle | Status, reason, actor/time and transition history |
| Priority | Priority and rationale; not the same as incident severity |
| Accountability | Responsible person/team, assignment history, optional requester/approver |
| Timing | Created/updated, due, started, waiting, reported-complete and verified-complete timestamps as applicable |
| Relationships | Zero or more typed links |
| Context | Interaction/thread references and justified contextual snapshots |
| Evidence | Updates, attachments, provider confirmations, completion reports and verification |
| Audit | Append-only actor/action/time history for material changes |

This is a domain contract, not a physical table design. Reuse current work, action, event, observation, evidence and audit primitives when semantics fit.

## 5. Lifecycle semantics

- **Open:** recognised and awaiting ownership/action.
- **Assigned:** accountable person/team identified.
- **In progress:** work has begun.
- **Waiting:** depends on an identified prerequisite; reason and next review visible.
- **Reported complete:** responsible person reports completion and supplies available evidence.
- **Verified complete:** required evidence/check confirms the defined outcome.
- **Cancelled:** work will not proceed; reason and authority retained.

Not every work type requires every state. Configurable labels/transitions must preserve semantic differences. Overdue is normally derived from due date plus non-terminal state, not a lifecycle status. Reopening a terminal item is explicit and audited.

## 6. Work type configuration

An organisation defines its own labels mapped to stable platform semantic categories. Configuration may include description, allowed origins, default priority/due policy, default team/owner, allowed transitions, approval/verification requirements, relevant relationship types and permitted automation policy. Labels cannot redefine security semantics.

## 7. Authority and permissions

Separate visibility, assignment, execution, approval and verification authority. Membership does not imply access to every customer/payment/asset/interaction. Work read permission does not imply permission to read every linked record. Assignment does not grant extra permissions. Service-role workers must resolve trusted organisation and narrowly scoped actor/authority context. Every material transition/action is audited.

## 8. Evidence semantics

Distinguish a **claim** (someone says it happened), an **observation** (captured event with source), a **provider confirmation** (external system confirms a state) and **verification** (defined check establishes outcome). A payment promise is not payment; a provider notification is not necessarily reconciled funds; a technician note is not automatically verified repair.

## 9. Reliability and history

Use organisation-scoped provider idempotency; repeated delivery must not create duplicate work or financial facts. Correlate new interactions to existing work without discarding source events. Use safe concurrency for assignment/status changes. Preserve lifecycle and authority history. Retries must be safe and observable.

## 10. Required scenarios

1. Collection follow-up linked to customer/receivable, created by schedule; later linked to payment evidence.
2. Stock replenishment linked to product/location with no customer or situation.
3. Scheduled inspection linked to site/asset without a reported fault.
4. Customer fault interaction linked to customer/asset/interaction; situation optional.
5. Project milestone linked to project/supplier with approvals.
6. Manual internal instruction with no customer or asset.
7. One work item linked to multiple records; one record linked to multiple work items over time.

## 11. Existing V2 schema checkpoint

Repository inspection of the feature branch found:
- Migration 009 creates work_items with situation_id NOT NULL and a composite FK to situations(organization_id,id).
- Migration 046 extends work-type semantics but does not remove the required situation relationship.
- The operations work-list route's nullable TypeScript situation ID does not override the database NOT NULL constraint.
- Console row navigation still depends on a situation-linked queue record.
- Verification paths in migrations 056/060 resolve work through a situation.

Therefore the current Work Centre endpoint/UI is not proof of independent work. Simply making situation_id nullable would leave creation, lifecycle, verification, Ellie context, permissions, reporting and tests inconsistent.

## 12. Migration decision gate

Inventory all work_items DDL, constraints, indexes, triggers and policies; inserts/updates/RPCs/jobs; code/tests/fixtures assuming a situation; action/approval/verification/evidence relations; Ellie context/planner/worker/learning; reporting/customer history/metrics/projections; and canonical-vs-production migration state.

Then compare: (A) generalise existing work_items with optional situation and typed relationships; or (B) introduce a distinct general work entity with explicit compatibility bridge to situation work. Choose on semantic reuse, backward compatibility, RLS complexity, migration risk and query consistency. Preserve existing situation workflows. No production migration is authorised.

## 13. Acceptance tests

Create work from non-incident origins; support zero/one/multiple links; reject cross-organisation links and unauthorised target reads; preserve situation work; test lifecycle/audit; distinguish reported and verified completion; enforce assignment/approval/verification permissions; deduplicate retries; retain history for archived links; and allow mobile users to manage work without opening a situation.
