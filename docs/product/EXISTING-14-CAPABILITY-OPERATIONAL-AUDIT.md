# Existing 14 Capabilities — Operationalisation Audit

**Baseline:** `main` at `80fb8192526253ff0de8028ed431a7b279ad2158` (17 November 2026)  
**Working branch:** `work/operationalize-existing-capabilities`  
**Purpose:** Establish the truth about the existing capability catalogue before implementation. This is an audit of the 14 existing keys, not a proposal to add capabilities or organization-specific products.

## Operating constraints

- Preserve the existing 14 capability keys. Do not add, rename, duplicate or split capability keys as part of this work without an explicit architectural decision.
- Capability implementations must be platform-owned, reusable business services. Organization-specific variation belongs in tenant configuration, records, policies, terminology, roles and integrations—not conditional business logic keyed to a named customer or business type.
- Industry and business-model context is descriptive. It must not grant permissions, silently select workflows or authorize actions.
- Capability enablement is not proof of operational readiness. UI visibility, a configuration flag, an Ellie prompt or a database row is not an executable capability.
- Tenant identity, permissions, approval, idempotency, transaction integrity and evidence must be enforced server-side.
- Preserve existing records and APIs. Prefer extending the shared operational kernel over creating parallel domain silos.
- No production migration, production data change, provider activation or external side effect is authorized by this audit.

## Maturity definitions

| Maturity | Acceptance meaning |
|---|---|
| Defined | Outcome, scope, triggers, actors, inputs, rules, dependencies and exceptions are specified. |
| Configured | Tenant-specific policies, responsibilities, terminology and dependencies are validated and versioned. |
| Executable | Authorized users/services can perform the real business operations with valid state transitions. |
| Evidenced | Transactions, actor, time, source, correlation, outcomes and exceptions are durably recorded and queryable. |
| Intelligent | Ellie observes verified evidence, produces traceable recommendations and verifies authorized execution results. |

The existing registry uses `AVAILABLE`, `PARTIAL` and `NOT_AVAILABLE`. Those are coverage labels, not the full maturity model. Until richer acceptance evidence exists, do not promote a capability beyond what its code and tests prove.

## Initial catalogue audit

This table records the current registry's declared runtime coverage, cross-checked against the repository surfaces inspected in this baseline. It is intentionally conservative.

| Existing capability key | Current evidence in repository | Initial operational assessment | Principal work required |
|---|---|---|---|
| `CUSTOMER_MANAGEMENT` | Tenant-scoped customer list/create, CSV import preview/import and duplicate handling in Resources routes; customer operational issue linkage | PARTIAL — customer records and import are real operations, but not a complete relationship lifecycle | Update/archive and merge policy; interaction/history; relationship ownership; customer-linked commercial/service lifecycle; audit and end-to-end tests |
| `SITE_MANAGEMENT` | Tenant-scoped site list/create surfaces are declared in registry | PARTIAL — basic records only | Site lifecycle, location/asset relationships, inspection and service history, access controls and evidence |
| `INSTALLATION` | Registry declares no complete installation workflow | NOT AVAILABLE | Reusable project/job planning, resource/crew assignment, milestones, materials, execution evidence, testing and handover |
| `COMMISSIONING` | Registry declares no commissioning workflow | NOT AVAILABLE | Configurable test plans, measured results, defects/rework, acceptance and verified handover |
| `WARRANTY` | Registry declares no warranty workflow | NOT AVAILABLE | Coverage/obligation records, eligibility rules, claims, evidence, supplier hand-off, outcomes and expiry |
| `MAINTENANCE` | Maintenance-related work routing and human review through shared work/situation kernel | PARTIAL — work can be routed, not a maintenance programme | Asset/service history, preventive schedules, inspections, maintenance plans, parts and verified closure |
| `FIELD_SERVICE` | Customer operational issue → observation/event/situation/work transaction; independent work lifecycle and evidence; field visit work types | PARTIAL — work and evidence lifecycle exist; dispatch/scheduling are absent | Skills/availability/location-aware assignment, scheduling, dispatch, visit execution, parts consumption, customer verification |
| `PAYMENT_RECONCILIATION` | Payment reconciliation work routing/review; payment/provider integration foundations exist | PARTIAL — exceptions can be represented as work, not full reconciliation | Import/provider settlement ingestion, matching rules, allocations, unmatched/duplicate handling, approval, ledger/evidence and reconciliation reporting |
| `COLLECTIONS` | No collections lifecycle in registry | NOT AVAILABLE | Receivables/instalment obligations, ageing, contact plans, promises, allocations, disputes and escalation; integrate with payment evidence |
| `CUSTOMER_SUPPORT` | Customer-reported operational issue intake and support work routing | PARTIAL — issue intake and work coordination exist, not a full support case lifecycle | Case ownership, channels/conversation linkage, SLA policy, escalation, response tracking and customer-confirmed closure |
| `REMOTE_SERVICE` | No remote service workflow in registry | NOT AVAILABLE | Consent and authorization boundary, diagnostic sessions, command allowlist, safety checks, execution receipts, rollback/stop and verification; keep remote control disabled until safety contract is proven |
| `MONITORING` | Connector event inbox/projection and operational issue projection foundations | PARTIAL — event ingestion is not a complete monitoring service | Asset/telemetry model, source health, configurable thresholds, alert lifecycle, deduplication, alert-to-case/work and signal quality |
| `CONTRACT_MANAGEMENT` | No contract lifecycle in registry | NOT AVAILABLE | Contract records, parties, versions, obligations, effective dates, renewals, amendments, approvals and evidence |
| `PORTFOLIO_REPORTING` | No portfolio reporting workflow in registry | NOT AVAILABLE | Tenant-scoped metric definitions, source lineage, aggregation, access control, schedules, freshness and reconciliation to operational records |

## Cross-cutting platform surfaces already present

- Tenant context resolution and permission derivation.
- Organization context and operating-model configuration.
- Shared customer/site/asset → observation/event/situation → work/action → execution/verification primitives.
- Work item lifecycle, evidence and history.
- Durable agent runtime, approval and execution receipt foundations.
- Connector event intake and projection foundations.
- Customer import and an Excel inventory-to-asset-observation bridge.

These are reusable foundations, not proof that all 14 capabilities are operational. In particular, an Excel inventory import bridge that normalizes source rows into asset observations is not an inventory transaction ledger: it does not by itself implement receiving, reservation, issue, transfer, return, stock valuation, reorder or physical reconciliation.

## Required implementation contract for each existing capability

Every existing capability must be reconciled to the following contract before its maturity is raised:

1. **Outcome:** measurable business result and scope.
2. **Triggers:** user, event, schedule or integration triggers; deduplication/idempotency.
3. **Inputs:** validated records, evidence, resources and dependencies.
4. **Rules:** tenant-configurable policy with platform-enforced invariants.
5. **Workflow:** explicit state machine, valid transitions and terminal conditions.
6. **Actors:** authenticated people, teams, services and delegated agents.
7. **Actions:** concrete operations with authorization, approval and side-effect boundaries.
8. **State:** durable transaction state and concurrency behaviour.
9. **Evidence:** actor, timestamp, source, correlation, before/after state, outcome and verification.
10. **Exceptions:** validation failures, conflicts, unavailable dependencies, retries, unknown outcomes and recovery.
11. **Integration:** typed contracts, scoped credentials, idempotency and reconciliation.
12. **Measurement:** operational metrics tied to source records and defined denominators.

## Cross-organization acceptance suite

For each capability, tests must demonstrate:

- Two organizations can use the same implementation with different valid configuration and data.
- No named organization, interview participant, customer, country-specific workflow or business-model label is hardcoded into capability execution.
- Cross-tenant reads and writes are denied, including linked-record references.
- Capability enablement never substitutes for actor permission or delegated authority.
- Invalid transitions, duplicate requests and concurrent requests are handled deterministically.
- Failed and unknown external outcomes are not reported as completed.
- Evidence is durable, attributable and queryable.
- Removing/pausing a capability preserves historical records and does not disable unrelated operations.
- Ellie distinguishes observation, recommendation, authorized execution and verified completion.

## Implementation order

Do not attempt a broad UI pass. First map each capability key to its actual routes, services, tables/RPCs, permissions, tests and integration dependencies. Then implement the shared transactional domain services that close the largest reusable gaps, with inventory and commercial operations treated as first-class business transactions—not spreadsheet-only imports. Integrate capabilities through explicit contracts and test a complete cross-capability workflow only after each constituent operation has trustworthy semantics.

**Audit status:** Baseline established from source inspection. This is not a claim that the listed capabilities have passed end-to-end acceptance.