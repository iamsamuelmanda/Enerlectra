# Contract payment schedule and Collections handoff

The unfinished contract-to-collections path now records agreed payment terms, issues each term into the existing Collections ledger, and reads receipts and outstanding balances from that ledger. It does not execute a payment provider transaction.

## Existing infrastructure

The contract owns immutable payment terms. Each has a title, exact amount, currency, due date and agreement reference. The existing native route mounts a small domain router. A service-only transaction independently checks current membership, financial authority and enabled capabilities, locks the contract/term, then calls the existing create_collection_obligation function. That existing function creates the existing collection event. Subsequent attempts, manual receipt allocation and balances use the existing APIs unchanged. Source links are stored on both the term and obligation.

The contract's existing append-only capture trigger records the term operation through server-owned, non-financial change metadata. Raw amounts are not copied into customer-readable contract history. A bounded payment-term source extends Ellie's existing native evidence loader and canonical permission filter. It requires organisation-management authority and enabled Contract management; collection links are withheld when Collections is disabled. No second capability registry, assistant, executor or financial ledger is added.

## Rules and recovery

- Only current organisation managers may read or change financial terms. Native activation and financial authority are checked independently.
- Draft and review contracts may hold a payment schedule. Issuance requires an active contract with a saved customer and Collections enabled.
- A caller-generated term UUID makes an uncertain create retry reuse the same term. Different details under that ID conflict. Issuance serialises on the contract and term and reuses its existing obligation on repeat calls, including after a contract ends.
- Amounts and agreement references cannot be silently edited. Unissued terms can be cancelled with a note, then replaced with a newly referenced term. Issued terms retain their financial source and cannot be cancelled here. Ending a contract does not erase an existing debt or receipt history.
- No physical/provider payment is claimed by issuance or a recorded manual receipt. Future billing, credit notes and project/service-plan linkage remain separate unfinished scope; Contract management remains Partial.

## Interface

A direct Payment schedule link opens the existing contract workspace at the task. The schedule shows prerequisites and recoverable errors. Issued payments open that exact Collections record, with history already loaded; a return link restores the corresponding contract term and current outstanding balance. Unrelated record controls and list pagination are suppressed in focused task views. Other contracts remain available through the existing register link.

Purpose: turn agreed amounts into collectable, attributable work. Agency: explicit issuance and cancellation with visible consequences. Responsibility: immutable agreement terms, independent permissions, no false execution claims. Simplicity and Craft: one linked workflow, plain labels, useful empty/error states and direct task access.

## Migration coordination

Canonical migration 194 follows released main 193, as required by the repository's contiguous-version invariant. The initial attempt to reserve 194–196 for the parallel drafts and use 197 failed that invariant; the filename is corrected to 194. All six uncommitted parallel Ellie migrations (191–196) must be rebased, reconciled and renumbered after current main before integration. That checkout was preserved. The isolated database already holds the identical schema from the initial connector application named 197_contract_payment_schedule; its history has not been rewritten. Production will receive the canonical 194 migration after acceptance. The CLI could not start because its telemetry path was read-only; this repository-format migration was applied through the database connector to the designated test project only.

## Evidence so far

- The isolated database acceptance transaction in test/sql/contract-payment-schedule.sql passed under service_role: creation, idempotency, date/precision validation, authority/capability checks, issuance/source event linkage, immutable amounts, partial/full receipts, cancellation and non-public access. All fixture changes rolled back.
- 51 focused API/evidence/lifecycle cases passed. A later 44-case targeted run passed after focused-navigation changes.
- Local Firefox used the real React workspaces with controlled API responses to save a term, issue it, open the focused Collections record and return with the receipt and balance visible. Widths 500, 820 and 1440 had no horizontal overflow or script errors. Screenshots were inspected. This is browser viewport evidence, not physical-device acceptance.
- Schema security/performance/health checks completed without findings for the new term table or functions; pre-existing unrelated findings remain.
- Authenticated HTTP acceptance is implemented in test/contract-payment-schedule.live.test.mjs and is required before release. CI, final typechecks and release status are recorded in the merge request. No production migration or application change has been applied for this payment-schedule work.
