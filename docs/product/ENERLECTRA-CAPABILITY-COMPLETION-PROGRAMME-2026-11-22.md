# Enerlectra Capability Completion Programme

**Status:** Proposed engineering programme  
**Baseline date:** 22 November 2026  
**Baseline branch:** `main` at `f4a1febc840d22e6920068f23c1376c70f36e10d`  
**Purpose:** Move the 14 native operational capabilities from bounded foundations to demonstrably complete, connected business workflows.

## 1. Product outcome

Enerlectra must enable a renewable-energy business to run its operations without reconstructing work across disconnected tools or maintaining shadow processes outside the platform. A capability is complete only when a user can perform its real business workflow from initiation through execution, evidence, exception handling and verified closure.

A capability card, route, registry entry, database table, API endpoint or successful unit test is not by itself proof of a complete capability.

This programme extends the existing unified operating environment. It does not introduce a second application shell, a competing capability catalogue, or a universal operating model that every organisation must adopt.

## 2. Scope and boundaries

### In scope

- The 14 stable native capability keys in `server/src/services/organizationCapabilityRegistry.ts`.
- Their business workflows, shared data dependencies, user experiences, permissions, evidence, auditability, integrations and end-to-end verification.
- Reuse and extension of the existing Party/Relationship, Work, Situation, Action, Evidence, Site, Asset and tenant-authorisation foundations where they are fit for purpose.
- Explicit capability coverage states and honest user-facing disclosure of unsupported operations.
- Dependency-aware delivery, acceptance criteria and production-readiness evidence.

### Explicitly out of scope for this programme

- Any change to Ellie prompts, memory, intelligence services, conversation APIs, orchestration, notifications, components or behaviour. Ellie is being developed separately and must remain untouched.
- A destructive rewrite of customer, party, relationship, site or asset data.
- Production schema changes or data migrations without a separately reviewed migration plan, tested rollback/recovery approach and explicit release approval.
- Treating provider connection as proof of provider capability. Provider scopes, tenant permissions and verified provider behaviour remain separate gates.
- Advertising incomplete specialist workflows as complete.

## 3. Capability baseline

The baseline below is taken from the current runtime coverage registry and the 22 November current-state audit. It is not a claim that all organisations have enabled every capability.

| Capability key | Verified bounded foundation | Completion target |
|---|---|---|
| CUSTOMER_MANAGEMENT | Customer list, create and import | Full relationship-aware customer lifecycle, history, segmentation and links to work, sites, assets, contracts, service and communications |
| SITE_MANAGEMENT | Site list and create | Site lifecycle, asset register, inspections, ownership/occupancy links, site service history and operational context |
| INSTALLATION | No complete installation workflow | Planning, scope, resource/crew allocation, schedule, milestones, dependencies, progress, exceptions and handover |
| COMMISSIONING | No complete commissioning workflow | Configurable checklists, test readings, pass/fail criteria, defects, evidence, approvals and signed handover |
| WARRANTY | No complete warranty workflow | Coverage records, asset/product linkage, terms, start/end dates, claims, eligibility, approvals, obligations and expiry alerts |
| MAINTENANCE | Maintenance-related work routing and human review | Asset-linked preventive/corrective plans, schedules, work orders, service history, parts/consumables and verification |
| FIELD_SERVICE | Field visit work items and evidence-linked work lifecycle | Dispatch, technician/crew assignment, availability, visit scheduling, location/site context, field evidence and completion |
| PAYMENT_RECONCILIATION | Reconciliation work routing and review | Import/payment intake, matching rules, settlement reconciliation, unmatched items, exception resolution and audit trail |
| COLLECTIONS | No complete collections workflow | Receivables ageing, collection cases, responsibility, follow-up schedules, promises to pay, disputes, escalation and settlement closure |
| CUSTOMER_SUPPORT | Customer-reported issues and support work routing | Case lifecycle, categorisation, ownership, priority, SLA policy, escalation, resolution, customer communication and case history |
| REMOTE_SERVICE | No complete remote-service workflow | Consent and eligibility, secure session initiation, operator controls, session audit, diagnostic evidence, approved actions and verified termination |
| MONITORING | Ingested operational events and issue projection | Asset/site telemetry views, configurable thresholds and alerts, event triage, acknowledgement, incident-to-work/service lifecycle and alert closure |
| CONTRACT_MANAGEMENT | No complete contract workflow | Contract register, parties and assets covered, terms, obligations, milestones, renewals, amendments, notices and expiry controls |
| PORTFOLIO_REPORTING | No complete reporting workflow | Defined portfolio metrics, governed report definitions, filters, scheduled delivery, export, access control and reproducible report provenance |

Coverage must continue to distinguish three separate questions: (1) does the workflow exist in the product, (2) is it enabled for this organisation, and (3) may this actor perform the operation? Do not collapse these into one AVAILABLE flag.

## 4. Delivery sequence and dependencies

The order below is based on shared business-data dependencies. It is a dependency sequence, not a promise that all work in one phase must finish before discovery or design of the next can begin.

### Phase 0 — Baseline, workflow evidence and shared contracts

- Reconcile the post-release source SHA and production deployment before using this programme to describe live product state.
- For each capability, map real user roles, triggers, inputs, records, state transitions, decisions, outputs, exceptions and closure conditions.
- Identify the authoritative data model and existing APIs before proposing new tables or services.
- Establish common contracts for assignment, scheduling, state transitions, evidence provenance, approvals, audit events, notifications and idempotent actions where required.
- Build a capability-to-workflow traceability matrix and label every item as existing and verified, existing but unverified, missing, or blocked by a dependency.

**Exit:** every capability has a source-backed workflow map, explicit baseline state, dependency map and acceptance scenarios. No implementation is called complete from a UI-only review.

### Phase 1 — Operational identity and physical-asset foundation

Prioritise CUSTOMER_MANAGEMENT and SITE_MANAGEMENT, while validating the shared Party/Relationship, site and asset model.

- Support parties with multiple concurrent and time-bounded roles; distinguish customer, supplier, contractor, partner, payer, contracting party, site owner and end user.
- Preserve customer compatibility and existing identifiers; avoid duplicate identities and destructive conversion.
- Establish site-to-party and asset-to-site relationships, asset identity, lifecycle, ownership/custody and traceable history.
- Make records usable as shared context for downstream delivery, service, warranty, finance and reporting.

**Exit:** a tenant-authorised user can create, update, find and link parties, roles, sites and assets; invalid, duplicate or cross-tenant associations are rejected; changes are auditable and usable by dependent workflows.

### Phase 2 — Project delivery and technical acceptance

Prioritise INSTALLATION followed by COMMISSIONING.

- Installation must connect a customer/contracting party, site, assets or bill of materials, scope, crew, schedule, milestones, work, blockers and handover.
- Commissioning must be linked to the installed system and assets; record test procedures and actual results, evidence, defects, rework, approvals and acceptance.
- Handover must create the durable operational record needed by warranty, maintenance, support and monitoring.
- Scheduling conflicts, unavailable resources, failed tests, incomplete evidence and cancelled/replanned work must be first-class states.

**Exit:** a test organisation can take a scoped installation from planning to completed handover, then commission it with evidence and approval; failed checks cannot be silently marked passed; the resulting asset and handover records are available to downstream service workflows.

### Phase 3 — Service, support and warranty lifecycle

Deliver MAINTENANCE, FIELD_SERVICE, WARRANTY and CUSTOMER_SUPPORT as one connected service lifecycle, while preserving distinct capability boundaries.

- Maintenance plans generate due work against eligible assets and retain service history.
- Field service supports assignment, dispatch, scheduling, visit execution, evidence, parts and outcome verification.
- Warranty eligibility is determined from coverage terms, dates, asset identity and claim evidence; claims progress through review, decision, work and closure.
- Support cases track ownership, SLA clocks, customer updates, escalation, linked work and verified resolution.
- A case, service visit, maintenance order and warranty claim must be linkable without creating duplicate representations of the same underlying issue.

**Exit:** a reported asset issue can be triaged, checked for warranty/contract context, assigned for service, completed with evidence, communicated to the relevant party and closed with a traceable outcome. SLA breaches and exceptions are visible.

### Phase 4 — Commercial and financial control

Deliver CONTRACT_MANAGEMENT, PAYMENT_RECONCILIATION and COLLECTIONS.

- Contracts connect parties, sites/assets, scope, pricing/terms, obligations, billing milestones, service coverage, renewals and amendments.
- Payment reconciliation imports or receives supported payment records, matches them to receivables using explainable rules, and routes unmatched or ambiguous items for review.
- Collections derives receivables ageing from authoritative financial records; supports cases, assigned ownership, follow-up schedules, disputes, promises to pay and settlement.
- Financial actions require explicit permissions, idempotency, audit evidence and reconciliation against authoritative provider/bank/payment records. Never infer settlement from a submitted request.

**Exit:** a contract obligation can be traced to a receivable, payment evidence can be matched or explicitly left unresolved, and overdue balances can be managed through a complete collections case lifecycle without silently changing financial truth.

### Phase 5 — Monitoring and controlled remote operations

Deliver MONITORING and REMOTE_SERVICE after asset identity and service lifecycle are reliable.

- Ingest telemetry with source, asset/site identity, timestamp, units, quality and provenance.
- Support configurable thresholds, alert deduplication, acknowledgement, suppression policy, incident triage and escalation.
- Link monitoring events to situations, cases and work without duplicating incidents.
- Remote sessions require explicit authorisation, asset eligibility, customer/organisation consent where applicable, operator identity, scoped controls, session evidence and a verified termination record.
- Remote actions must be individually governed; a connected device or live session is not blanket permission to control equipment.

**Exit:** a simulated and then provider-verified telemetry event can be traced from source through alert, triage, service work and closure. Remote sessions are auditable, permissioned and fail closed.

### Phase 6 — Portfolio reporting and operational assurance

Deliver PORTFOLIO_REPORTING after underlying operational, service, commercial and financial data have reliable semantics.

- Define each metric, source, aggregation, time basis, exclusions and freshness.
- Support organisation-specific portfolio views without changing underlying metric definitions silently.
- Provide report definitions, filters, access controls, reproducible exports and scheduled delivery.
- Display data freshness, coverage limitations and failed/incomplete source synchronisation.
- Do not report a guessed value where the source data is absent or stale.

**Exit:** a report can be reproduced from documented source records, permissions are enforced, scheduled delivery is verified, and missing/stale data is visibly disclosed.

## 5. Cross-capability acceptance contract

Every capability must pass all applicable gates before its runtime coverage is upgraded.

1. **Real workflow:** an identified business role can complete the intended workflow from start to verified outcome.
2. **Persistence:** created and changed records survive reload and are visible through the authoritative read path.
3. **State integrity:** invalid transitions, missing prerequisites and duplicate submissions are rejected safely.
4. **Tenant isolation:** unauthenticated access, cross-organisation reads, writes, associations and indirect references are tested and denied.
5. **Permission enforcement:** read, create, assign, execute, approve, administer and external-write permissions are checked server-side at the operation boundary.
6. **Evidence and audit:** consequential outcomes retain actor, organisation, time, source, relevant evidence and an immutable or tamper-evident audit trail as appropriate.
7. **Exception handling:** failure, cancellation, retry, timeout, stale data, conflict and partial completion have explicit behaviour and recovery.
8. **Integration truthfulness:** mocked, sandbox-tested and production-provider-verified behaviour are labelled separately; granted scopes and provider restrictions are enforced.
9. **Usability:** a business user can understand the next action and complete the workflow without technical support for routine operations.
10. **End-to-end proof:** automated API and UI tests exercise the real lifecycle, plus a role-based acceptance scenario against an isolated test organisation.
11. **Operational readiness:** observability, safe retries, support diagnostics, rollback/recovery and data migration plans exist where applicable.
12. **Honest coverage:** registry state, UI language and documentation match the tested operations and explicitly disclose remaining gaps.

A capability is not COMPLETE if any mandatory gate fails. PARTIAL must list exactly what is supported and missing. NOT_AVAILABLE must not masquerade as an operational module.

## 6. Release and engineering controls

- Deliver each capability increment through a focused merge request with a workflow contract, data/API changes, UI, tests, migration plan where needed and evidence of acceptance.
- Run unit, integration, type, build, security and authenticated tenant/role tests on the exact candidate SHA.
- Keep production migrations separate from code merge. Review ordering, compatibility, backup/rollback and live verification before applying any migration.
- Do not combine unrelated capability increments merely to reduce merge-request count.
- Reconcile Render and other production targets to the intended main SHA; report deployment only after the provider confirms the live revision and health.
- Update the runtime capability registry only when the evidence supports the new state.
- Maintain a programme ledger showing capability, workflow, dependencies, owner, implementation MR, test evidence, production status and remaining gaps.

## 7. First execution backlog

The first implementation sequence should be:

1. Validate the post-release Party/Relationship, Site and Asset contracts against real tenant data and existing work links.
2. Complete the shared asset lifecycle and site history needed by every downstream capability.
3. Specify and implement Installation planning, scheduling, resource assignment and milestone lifecycle.
4. Implement Commissioning checklists, test evidence, defects, approvals and handover.
5. Connect handover to Warranty, Maintenance, Field Service and Customer Support.
6. Complete Contract Management and the financial source-of-truth model before implementing Collections and Payment Reconciliation.
7. Implement telemetry/alert lifecycle before controlled Remote Service.
8. Build Portfolio Reporting only on verified operational and financial data.

This sequence may be adjusted only when repository evidence or a validated customer workflow demonstrates a dependency or risk that justifies the change.

## 8. Current release relationship

This programme is planning and governance work; it does not itself declare MR !180 released or deployed. The capability work in that merge request remains bounded and must be described according to its verified behaviour. The programme baseline must be reconciled to the actual merged commit and production deployment after release.

## 9. Non-negotiable product test

Enerlectra must reduce operational pain, not create another administrative burden. Each increment must remove a measurable workaround, duplicate entry, missed handoff, delayed decision or untraceable outcome. If it merely adds another screen or configuration burden without completing a business operation, it does not meet the product standard.
