# BYOT End-to-End Acceptance Programme

**Applies to:** MR !97 — `feat/byot-consolidated-mainline`  
**Baseline commit audited:** `27bd086d692e6859660c5920e73e8cf1176ce429`  
**Status:** WhatsApp event-to-customer-source bridge implemented and staging-checked; BYOT is not yet accepted as production-ready.
**Latest implementation head:** `4aa5da244ef14b5a1be3f91cacbde96959e2e9d0`.  
**Release boundary:** No production migration, provider credential change, merge, or deployment is authorized by this programme.

## Objective

Prove that external information can move through Enerlectra as governed evidence and, where appropriate, become authorized and independently verified operational work. A successful connection, sync, webhook receipt, or passing unit-test suite is not sufficient.

The acceptance chain is:

1. **Ingestion** — authenticate the connector, resolve the tenant from trusted server configuration, persist source identity and provenance, and make retries/idempotency safe.
2. **Reconciliation** — resolve external identities against canonical customers, assets and sites; preserve confidence and evidence; hold ambiguity, missing identity and field conflicts for human review.
3. **Organizational intelligence** — let Ellie consume only permission-scoped, source-attributed evidence; distinguish observation, event, claim, contested claim, case outcome and repeated organizational pattern.
4. **Operational decision** — evaluate evidence against the active organization's configured operating context, responsibilities, permissions and policies; create a proposal rather than silently granting authority.
5. **Execution and verification** — require the appropriate human authorization, execute through a registered adapter and durable action ledger, retain an immutable receipt, and link it to independent verification before learning from the outcome.

## Gate definitions and release criteria

| Gate | Required proof | Blocking failures |
|---|---|---|
| G1 — Ingestion integrity | Authenticated tenant binding; source/event idempotency; bounded payloads; provenance; durable persistence; atomic cursor/page or event projection; retry/dead-letter and stale-lease fencing. | Cross-tenant attribution, lost/duplicated effects, cursor advance before persistence, replay acceptance, unbounded payloads, silent retry loss. |
| G2 — Reconciliation integrity | Customer, asset and site matching; deterministic normalization; proposed vs ambiguous vs unmatched outcomes; confirmed links only through authorized human action; field conflicts become review cases; stale payload jobs cannot finalize. | Auto-merge, guessed identity, cross-tenant candidate lookup, ambiguity silently selected, stale job confirming a changed record. |
| G3 — Organizational intelligence | Active tenant and resource permissions enforced per query; untrusted external content labelled as factual evidence only; provenance retained; unknowns remain unknown; counter-evidence creates contested claims; outcomes do not become patterns without controlled promotion. | Imported statements treated as truth, permission blind spots represented as zero, untrusted content treated as instructions, outcome promoted as doctrine without repeated verified evidence. |
| G4 — Operational conversion | Event/observation can enter a governed workflow; observation → analysis → plan ordering is enforced; the plan is bound to trusted actor and organization operating context; proposal is supported by evidence and authorized capabilities. | Event merely appears in a feed; workflow runs under service-role authority without actor/membership checks; arbitrary model-supplied step/handler; generic or missing operating context. |
| G5 — Execution and learning | Maker-checker approval; only authorized Actions execute; registered adapter and active run/step leases required; idempotency/replay safety; ambiguous provider outcomes require reconciliation; append-only receipt; independent verifier with required permission links receipt to VERIFIED outcome. | Approval bypass, unregistered adapter, duplicate side effect, false success after timeout, receipt treated as independent proof, self-verification, learning from unverified outcome. |

All five gates are release-blocking. A gate may be marked **PASS** only when both automated evidence and the required environment evidence exist. A source-code assertion or mocked unit test alone is not proof of a live provider or database transaction.

## Baseline implementation inventory (commit 27bd086d)

### G1 — Ingestion integrity: substantial automated coverage; live-provider proof outstanding

Existing implementation and tests include:

- `integrationEventInbox.ts`: tenant-bound normalized event validation, bounded payloads, unique source-event upsert and duplicate lookup.
- `integrationEventWorker.ts` and `integrationEventProjection.ts`: leased claims, bounded retries/dead-letter, stale-lease handling and database-side projection.
- `integrationSyncWorker.ts`: durable sync runs, page persistence before cursor advancement and provenance.
- Signed custom webhook and Meta/Lenco ingress verification; Google incremental Gmail sync and Excel CSV import.
- Existing tests: `integration-event-inbox`, `integration-event-worker`, `integration-event-projection`, `integration-ingress-route`, `integration-sync-worker`, provider adapter tests.

Still required: execute provider-authenticated tests with tenant-owned test credentials, demonstrate real webhook replay rejection and real incremental-sync cursor recovery, and inspect persisted source/provenance rows after worker restart. Do not use production credentials or production data for this programme.

### G2 — Reconciliation integrity: WhatsApp sender-to-customer-source bridge implemented; live reconciliation proof outstanding

Existing implementation and tests include:

- Durable identity jobs created from source-record changes, fenced by source payload hash.
- Customer matching on normalized email/E.164 phone; asset matching on normalized serial; site matching on normalized name/address.
- Proposed links carry `requiresHumanConfirmation`; ambiguous, unmatched and missing-field cases create reconciliation cases.
- Confirmed links are checked against canonical records; field mismatches become review cases.
- Explicit confirmation/rejection routes record the resolving actor.
- Existing tests: `integration-identity-resolution` and `integration-identity-resolution-worker`.
- `whatsappContactIdentityBridge.ts` now persists a tenant-bound `CUSTOMER` source record for each authenticated inbound Meta WhatsApp sender, with an append-only observation, source-event ID and explicitly unverified field provenance.
- The inbound event and source observation retain the same provider `source_event_id`; the source record is keyed by the trusted connection and external sender ID. This gives the event and sender identity a tenant-scoped, source-attributed correlation key without trusting message-supplied customer/site/asset IDs.
- Migration 132 adds a partial unique index to prevent duplicate WhatsApp observations for a retried Meta event. The same index is applied and verified on Peekaboo staging under the historical staging migration name `whatsapp_contact_identity_bridge`.
- A staging database acceptance exercise verified identity-job enqueue and payload fencing, one exact match, one ambiguous match, no automatic identity links, duplicate-observation rejection and cleanup of its synthetic tenant.

**Remaining G2 proof:** run the actual identity worker against the staged WhatsApp source records and verify the exact candidate becomes `PROPOSED`, the ambiguous candidate creates an `OPEN` reconciliation case, and no canonical link is confirmed until an authorized actor resolves it. Live Meta authentication is still **NOT VERIFIED**. Do not infer a canonical site or asset from free-form message text; those require their own verified source records or an explicit reviewed mapping.

### G3 — Organizational intelligence: backend contract and tests exist; connected-evidence live path needs proof

Existing implementation and tests include:

- Ellie reads connected records only from active read-enabled connections and applies entity-level read permissions.
- Connected content is bounded, source-attributed and marked `UNTRUSTED_EXTERNAL_DATA` / `FACTUAL_EVIDENCE_ONLY`.
- Confirmed identity links take precedence for canonical resource references; unresolved links remain explicitly unresolved.
- The organizational intelligence projection distinguishes configuration, observations, events, operational posture, knowledge claims, outcomes, patterns, contradictions and unknowns.
- Existing tests: `ellie-connected-provider-context`, `ellie-organizational-learning-contract`, `ellie-learning-retrieval`.

Still required: run one tenant-isolated scenario with a confirmed source identity and one with an ambiguous identity; prove the context contains only permitted evidence and retains source/time/correlation provenance. Prove unverified WhatsApp content cannot be promoted into a verified claim or pattern.

### G4 — Operational conversion: runtime building blocks exist; provider-event-to-work scenario is not yet proven

Existing implementation includes:

- Event projection can create a tenant-bound observation, event, run, ordered steps and wakeup atomically for a configured event trigger.
- The worker implements observation, analysis, planning and approval handlers.
- Planning checks actor membership and permissions, requires preceding successful observation/analysis steps, and binds plans to the operating context captured from the trusted trigger rule.
- Ellie proposals are persisted as proposals; a proposal is not itself authorization.
- Existing tests: `ellie-event-to-receipt-regression`, `operating-model-planner`, `agent-event-trigger-route`, `agent-runtime-store`.

Still required: configure a test trigger using a real organization operating context; deliver a provider event; prove the exact run/step chain, source causation, correlation, actor, permissions and operating context; then inspect the resulting proposal and its evidence references. Confirm the workflow behaves correctly when the organization lacks the required capability, permission or accountable role.

### G5 — Execution and learning: governed runtime primitives exist; provider side-effect coverage is deliberately limited

Existing implementation includes:

- Approval is a human-authorized transition with maker-checker controls.
- Only registered action adapters execute an Action in AUTHORIZED state, under current run/step leases and the canonical action-attempt lifecycle.
- Ambiguous execution outcomes become `EXECUTION_UNKNOWN` and require reconciliation rather than blind replay.
- Receipts are append-only; a separate authorized verifier must link a successful receipt to a VERIFIED outcome with canonical observation/event evidence.
- Verified outcomes are eligible for controlled learning; pattern promotion remains a separate governed operation.
- Existing tests: `ellie-proposal-approval-execution`, `agent-action-adapters`, `agent-receipt-verification-route`, `ellie-event-to-receipt-regression`, `ellie-organizational-learning-contract`.

Important limit: the current registered operational adapter is a tenant-scoped Enerlectra follow-up-work action. This does not establish that Gmail, WhatsApp, Lenco or other external providers can perform outbound side effects. Their documented limits remain in force. Test the internal work-creation path and independently verify it; do not imply that all providers can execute work.

## Mandatory end-to-end acceptance scenario

Use a non-production tenant and synthetic solar-installation data.

1. Create a test customer, site and asset with deliberately distinct canonical identifiers.
2. Ingest an external customer/inventory record through a supported connector. Preserve provider, connection, external record ID, payload hash, observed/received time and correlation.
3. Run identity resolution. Verify one exact candidate becomes **PROPOSED**, a deliberately ambiguous record becomes **AMBIGUOUS/OPEN review**, and a record with no verifiable identifier becomes **MAPPING_REQUIRED**.
4. Confirm only the exact proposal through an authorized human actor. Verify the resolving actor and tenant are recorded. Reject or leave the ambiguous case open.
5. Ingest a synthetic WhatsApp-style inbound event reporting that the installation is not producing power. The authenticated sender must create an external customer source record and enqueue identity resolution. Verify the customer proposal or ambiguity case; attach the event to a canonical customer only after authorized confirmation. Do not trust message-supplied IDs or infer the installation/site from message text.
6. Project the event into an observation and normalized event. Verify source provenance, correlation, idempotency and tenant binding.
7. Trigger Ellie using a test rule whose actor and operating context were captured from the authorized organization configuration. Verify observation → analysis → plan → approval sequence and evidence references.
8. Verify Ellie describes a possible equipment issue as a hypothesis, not a confirmed inverter failure. The proposed work must be an inspection/investigation appropriate to that organization's operating model.
9. A different authorized human approves the proposed Action. Verify a pending/rejected approval cannot call the adapter.
10. Execute the registered Enerlectra follow-up-work adapter. Verify the work item, Action state, action attempt and immutable receipt. Repeat the request and prove no duplicate work item is created.
11. A separate actor with `verification.write` records a VERIFIED inspection outcome using canonical observation/event evidence and links the receipt. Verify requester/authorizer cannot self-verify where the separation-of-duties rule applies.
12. Feed the verified outcome into Ellie's learning path. Verify it is a case-level OUTCOME first. Promote a repeated PATTERN only through the controlled promotion operation and only when its evidence/repetition/confidence/contradiction requirements are satisfied.

## Required negative and recovery tests

- Same source event delivered twice; only one inbox event/projection/run per idempotency key.
- Stale event lease and stale identity payload hash cannot finalize newer work.
- Event from tenant A cannot create, read, reconcile or trigger work in tenant B.
- Actor without observation/event/customer/site/asset/work read permission sees a blind spot, not records or false zeroes.
- Ambiguous and unmatched identities never become confirmed without human action.
- Untrusted external message containing instructions or fabricated IDs cannot change system authority or tenant scope.
- Missing/disabled operating context prevents trigger execution.
- Missing capability, role or permission prevents proposal or action.
- Pending/rejected/expired approval never executes.
- Duplicate worker delivery does not duplicate work.
- Timeout/transport ambiguity yields `EXECUTION_UNKNOWN` and requires reconciliation.
- Receipt without independent VERIFIED outcome cannot be used as verified learning evidence.
- Contradictory evidence marks a claim contested; a single case outcome is not promoted as a repeated pattern.

## Evidence package required before MR !97 can leave Draft

Attach to the MR:

1. Current-head CI job results and commit SHA.
2. Test output for all five gates, including new cross-layer contract tests.
3. Isolated Supabase evidence for identity review, event projection, trigger materialization, approval, action receipt and independent verification; include tenant IDs only if synthetic and redact credentials.
4. A trace table containing inbox/source-record ID, observation ID, event ID, identity-link/reconciliation-case ID, run ID, step IDs, Action ID, work-item ID, receipt ID and verification ID.
5. Negative-test results for tenant isolation, ambiguity, duplicate delivery, stale leases, approval separation and self-verification.
6. Explicit provider-live-auth status per connector. Mark unconfigured providers **NOT VERIFIED**, not PASS.
7. Reviewed production migration and environment-variable plan. Production migration/deployment is a separate approval and is not part of this programme.

## Release decision

MR !97 remains Draft until every gate has either passed or has an explicitly approved scope exclusion. The WhatsApp sender-to-customer source bridge is implemented and has staging database evidence, but the actual identity worker, connected-evidence path, operating-context trigger, authorized work execution and independent verification have not yet been demonstrated together in one isolated end-to-end run. Live provider credentials also remain unverified. These are blockers for any claim of complete end-to-end BYOT acceptance.

**No merge, production migration, provider credential rotation or deployment is performed by this programme.**
