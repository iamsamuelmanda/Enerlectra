> **Superseding decision — 9 November 2026:** Migration 106 retires business-model classification as an active operating-context dependency. Do not reintroduce the `businessModels` field or `operating_model_business_models` relation into tenant context, recommendation planning, runtime authorization or onboarding. Capture actual activities, customer segments, service responsibilities, payment arrangements and other descriptive information in `operating_model_profiles.configuration`. Capabilities describe available product functions; permissions govern actor authority. The historical 7 November analysis below is retained for context, but any recommendation to keep business-model classifications is superseded by this decision.

---

# Enerlectra — Customer Evidence to V2 Implementation Reconciliation

**Review date:** 7 November 2026  
**Repository:** `iamsamuelmanda/Enerlectra`  
**Reviewed ref:** `main`  
**Scope:** Customer discovery evidence, V2 domain contracts, migrations, API routes, PWA workspace, integration intake and agent runtime.  
**Change status:** This document records a reconciliation and implementation decision. It does not authorize production schema changes, deployment, or new business-domain modules.

---

## 1. Product decision

Enerlectra is one operating software product for renewable-energy businesses. Solar companies are the beachhead, not a constraint on the product's operating model.

The product problem is operational fragmentation:

- Communication and customer context are spread across channels and people.
- Business records are split across spreadsheets, payment systems, monitoring tools and manual documents.
- Work is difficult to assign, follow through and verify.
- Managers cannot reliably see the state of customer matters, work, exceptions and responsibilities.
- Staff repeatedly reconstruct the same context by asking colleagues, searching messages and checking separate systems.

The product must connect those activities without requiring a company to adopt a prescribed business model or a large pre-built workflow.

**Architecture rule:** one shared operational foundation; optional capabilities; organization-specific terminology, responsibilities and policies; workflows composed from the work the customer actually performs.

Business-model labels are descriptive context. They must not be mandatory setup, security boundaries, workflow prerequisites or substitutes for implemented functionality.

## 2. Evidence reviewed

### 2.1 B2B discovery

The IGNITE Design Lab workbook records the following customer evidence:

| Interview | Observed operating reality | Implication for Enerlectra |
|---|---|---|
| Goodlife Group Zambia | Power constraints delayed oil production and affected planned business activity. | Capture operational disruptions, impact, responsible parties and follow-up; do not assume the company is a solar installer. |
| Rodah Ndambo / private boarding house | Electricity contributions moved to students and were coordinated through WhatsApp, cash and mobile money. Timeliness and fairness were difficult. | Traceable communication, responsibilities and payment-related evidence can matter; this is not proof every energy company needs shared-meter settlement. |
| Phyllis Bune / private boarding house | Student collections created a trust and accountability problem; an example involved K400 collected but only K200 of units purchased. | Records, evidence and accountability matter where money changes hands. |
| DS Solar Zambia | Battery failures, overloads and post-installation faults are handled through WhatsApp, video calls and site visits; one-year warranty support is manual. | Link customer reports, installed equipment, warranty context, field work, technician evidence and verified resolution. |
| Renwasol | Payment → Primenet → PayGo token generation → delivery/access is a multi-party chain. Failures and vendor communication gaps leave customers without service and overload support. | Correlate external events and customer matters, show status, assign ownership, escalate and verify the actual outcome. Do not replace its payment/token platforms by assumption. |
| Solar Move Africa | Technical monitoring already exists. Inventory, instalment tracking, reminders and collections remain manual or spreadsheet-based. Seasonal cash flow affects subscription preference. | Do not build another monitoring dashboard as the primary answer. Connect the operational records and follow-up that its monitoring product does not cover. |
| MK Energy Solutions | WhatsApp, email, phone, bank transfers, cash and Excel are used across customer communication, inventory, sales and reconciliation. Returns/exchanges and physical stock counts add work. | Connect customer history, commercial records, stock movements, exchanges and assigned work rather than building isolated tools. |
| Switch ACDC | Enquiries, installations and after-sales support depend on calls, WhatsApp and manual records. | Preserve a connected history from customer enquiry through ongoing work and after-sales support. |

The workbook records eight completed B2B interviews in its end-of-phase checklist, with two further interviews still outstanding at that point. Its pricing evidence is also incomplete: Solar Move Africa expressed conditional stated willingness around K200–K300 and preferred quarterly billing; MK Energy's pricing discussion was inconclusive because the respondent was not the economic buyer. Neither is a paid conversion or a committed pilot.

The workbook's iteration log is especially important. It records the move toward a unified operational assistant and lower-friction WhatsApp/mobile workflows after discovery and user testing. It also records that the original shared-electricity settlement framing did not capture all of the recurring B2B pain.

### 2.2 Additional architecture review

The repository contains `docs/architecture/AGENTIC-ENERGY-OPERATING-SYSTEM-REVIEW-2026-11-04.md`. Its interview synthesis adds useful detail, including Solar Move Africa's pump sizing/return case, unclear installation responsibility, warranty ambiguity, referrals between staff, physical inspection and replacement.

That evidence strengthens the case for connected records and accountable follow-through. It does not justify building a complete ERP or making a single vertical workflow mandatory.

## 3. What V2 already provides

The current V2 repository contains a substantial shared foundation. The correct response is to preserve and use it.

| Shared requirement | Existing implementation evidence | Assessment |
|---|---|---|
| Organization tenancy and access | Actor, membership, role and permission resolution; tenant-scoped APIs and RLS migrations. | Implemented foundation. |
| Customer, site and asset references | Migrations 003/004; `GET/POST /resources/customers`, `/sites`, `/assets`. | Basic records and create/list APIs exist. Full customer lifecycle and usable customer-management experience are not demonstrated. |
| Capture what happened | Observations and events in migrations 005/006; generic operational issue route and atomic creation service. | Implemented foundation. |
| Interpret related evidence | Situations and event links in migrations 007/008 and related services. | Implemented foundation. |
| Assign and track work | Work items, history, assignment, extensible work types and operations queue. | Implemented foundation; the PWA workflow remains limited. |
| Authorize consequential work | Action lifecycle, approval and execution-attempt records. | Governance foundation exists. |
| Verify outcomes | Verification route and schema, plus independent receipt verification in migration 090. | Implemented foundation. |
| Organization-specific configuration | Operating-model profile, business-model classifications, capabilities and policies in migration 040 and later hardening; organization context API. | Configuration foundation exists. |
| Ellie analysis and learning | Tenant-scoped context, recommendations, organizational memories, verification-linked learning and feedback. | Implemented foundation; Ellie must remain subordinate to evidence and organizational authority. |
| Durable agent orchestration | Agent runs, steps, leases, wakeups, schedules, event triggers and a polling worker are present in migrations 071 onward and current server composition. | Durable runtime foundation exists. This corrects the 4 November review's earlier statement that no persistent worker/runtime was demonstrated. |
| Trusted external event intake | Trusted connector registry, signed integration ingress and durable inbox in migrations 067–070. | Secure intake foundation exists. It is not yet a complete live connector ecosystem. |

### Important distinction

The presence of a table, API route, capability label, trigger rule or agent worker is not proof that a customer-facing workflow is complete.

For example:
- A `WARRANTY` capability label does not provide a warranty lifecycle.
- A `MONITORING` capability label does not establish a working inverter or monitoring connector.
- An integration inbox does not prove that an event is consumed and translated into useful customer work.
- A durable agent worker does not mean that Ellie can safely execute every business operation.
- A customer create/list endpoint does not amount to a complete customer history or CRM experience.

## 4. The gaps that matter to the interviewed companies

| Evidence-backed need | Current state | What is actually missing |
|---|---|---|
| One place to see customer communication and history | No V2 `communication_messages` table or equivalent unified conversation API was found. The V2 architecture documents describe this concept, but the current schema does not implement it. WhatsApp webhook currently returns HTTP 503. | A tenant-scoped interaction history and channel adapter strategy, connected to customers and operational matters. Do not build a proprietary chat platform or promise WhatsApp integration before provider setup and identity binding work. |
| A shared operational inbox and case timeline | Situations, events and work exist, but the queue is situation-centric and the console does not show a coherent customer interaction timeline. | Connect reports, conversations, documents, events, assigned work, decisions and outcomes in a single traceable view. Avoid creating a second ticket/case entity if Situation/Work already covers the lifecycle. |
| Management reporting | The operations API returns queue counts such as open, critical, unassigned and overdue work. | Useful reports on response time, time-to-assignment, resolution time, aged work, repeat matters, ownership and verified outcomes. Start with metrics derived from existing records. |
| Inventory and stock accountability | No V2 inventory, stock-movement, product, returns or exchange lifecycle was found. | Only implement when validated by pilot. Model stock movement and item identity carefully; do not treat an installed asset as interchangeable with a saleable stock item. |
| Sales, quotations and instalments | No complete sales, quotation, order or instalment lifecycle was found in the reviewed V2 routes/migrations. | A bounded commercial record lifecycle if a design partner confirms the minimum fields and statuses needed. Do not import a full accounting or ERP model. |
| Warranty and after-sales service | Asset and work foundations can support parts of a warranty case, but no warranty entitlement/claim lifecycle was demonstrated. | Link equipment identity, sale/installation provenance, warranty terms, reported fault, responsibility, inspection, remedy and outcome where a pilot requires it. |
| Payment and provider exceptions | Payment evidence can be represented through observations/events; signed generic connector intake exists. MTN and Airtel webhook endpoints deliberately return 503 pending provider-specific verification and processing. | Provider-specific verified connectors and a customer/account/service correlation workflow. Renwasol's Primenet/PayGo hand-off must be validated before implementation. |
| Monitoring and equipment signals | Generic trusted event intake and event projection primitives exist; no production solar monitoring/inverter adapter was demonstrated. | A real adapter for a named provider, with mapping, deduplication, tenant binding, correlation and useful exception handling. Monitoring must remain optional. |
| Field work and after-sales coordination | Work items and action/verification primitives exist. | A practical mobile-first way to receive, assign, update and verify field work, with photos/notes and low-connectivity resilience. |
| Ellie assistance | Evidence-grounded analysis, durable runs, scheduled/event triggers and governed approval paths exist. The production worker is composed with an empty action-adapter registry. | Better operational context and tested, narrow integrations. Ellie can assist with retrieval, triage, preparation and escalation; unregistered external actions must remain unavailable. |

## 5. Specific implementation findings

### 5.1 Operating-model configuration is conceptually suitable, but must not become a gate

Migration 040 stores:
- one operating profile per organization;
- zero or more business-model classifications;
- organization capability records with status and configuration;
- organization policies.

The tenant resolver loads enabled capabilities and policies into the trusted operating context. The organization context API can update that configuration.

This is consistent with one product and multiple ways of operating. However, the current Console presents a list of predefined business models and capability checkboxes as a prominent setup activity. That risks making the customer feel that Enerlectra requires them to classify their business before they can get work done.

**Decision:** remove industry business-model classification from the operating context and planner. A company must be able to start with the work it wants to coordinate. Capabilities, responsibilities, policies and evidence describe the organisation's actual operating reality. No industry taxonomy or dependency graph may be required to route, sequence or block work.

The planner routes only from demonstrated capabilities and evidence. Missing capability goes to accountable human review; industry labels never silently block unrelated work.

### 5.2 The durable agent runtime exists; the external event path is incomplete

The current server composition starts the durable agent worker and registers the fixed handlers for observation, analysis, operating-model planning and approval. Migrations 091 and 096 connect trusted integration events to preconfigured agent runs while retaining creator and operating-context provenance.

However, the repository contains the integration inbox claim/retry helpers and the projection function without a composed integration-event polling loop that claims inbox records, invokes `projectIntegrationEvent`, and handles retry/dead-letter outcomes. The current `index.ts` starts the agent worker, but does not start an integration inbox worker.

This is a concrete gap: a connector may durably accept an event, but acceptance alone does not prove it will be projected into canonical observations/events and trigger useful work.

**Decision:** finish and test the integration inbox worker before adding more provider connectors. It must be tenant-safe, lease-fenced, idempotent, observable and recoverable.

### 5.3 The console is not yet the everyday product experience

The PWA currently centers on:
- an organization operational queue;
- manual situation capture;
- situation detail and proposed work;
- action authorization and state transitions;
- verification evidence;
- operating-model settings;
- Ellie analysis;
- an automation center for agent schedules, triggers and run history.

The resource APIs expose basic customer/site/asset creation and listing, but those records are not yet surfaced as a complete customer-facing operational workspace.

**Decision:** the next product experience should reduce daily coordination work, not expose more architecture settings. The operator should be able to find a customer or matter, see its history, know who owns the next step, update it quickly and understand whether it was resolved.

## 6. Product architecture to preserve

Do not create a new architecture or separate application for each customer segment.

Preserve the existing shared primitives:

- Organization, Actor, Membership and permissions
- Customer, Site and Asset where relevant
- Observation and Event
- Situation and Work Item
- Action, approval and Verification
- Audit and evidence provenance
- Organization capabilities and policies
- Trusted connector registry and integration inbox
- Ellie context, learning and durable agent runtime

The product experience should compose around a **shared operational matter**: a customer request, reported fault, payment exception, stock discrepancy, quotation follow-up, return, warranty claim or other piece of work. Not every matter requires every primitive or every specialized capability.

The shared matter should make it easy to answer:
1. What happened, and what is the source evidence?
2. Which customer, site, asset, transaction or record is involved, if any?
3. Who owns the next step?
4. What has already been communicated or attempted?
5. What is outstanding, blocked or overdue?
6. What evidence proves the outcome?
7. What should management know?

A common timeline can present the related records without flattening them into one mutable text blob or duplicating the source of truth.

## 7. Prioritized implementation sequence

### P0 — Make the existing foundation useful every day

1. Complete the integration inbox worker and prove accepted events are projected, retried and dead-lettered correctly.
2. Build the operational matter experience on existing Situation/Work primitives: customer context, activity history, owner, status, priority, due date, notes/evidence and resolution.
3. Make customer/site/asset records accessible from the workspace, with search and links to their related matters and work.
4. Improve the queue into an actionable work inbox: ownership, next action, age, due/overdue state and quick update.
5. Ensure capability settings do not advertise unavailable functionality as enabled product features.

### P1 — Close the most valuable interview-specific loops with design partners

Select one workflow at a time with a named design partner and agreed success measure:
- DS Solar: warranty/fault intake → equipment history → technician follow-up → verified resolution.
- Solar Move Africa: customer/product record → inventory and instalment follow-up → assigned next action.
- MK Energy: customer/sale record → stock movement → return/exchange → reconciliation.
- Renwasol: payment/service evidence → provider hand-off → customer status → verified access restoration.

These are pilot-specific workflows using the same kernel, not separate products. Do not implement all four before validating one.

### P2 — Integrate external systems only when a customer and provider are confirmed

Prioritize the channel or provider that removes the largest repeated manual task for the selected design partner. For each integration, require:
- trusted tenant binding and provider authentication;
- idempotency and replay protection;
- source provenance and correlation;
- durable retry and dead-letter handling;
- visible connector health;
- reconciliation against provider state;
- tests for failure, duplicate delivery and delayed callbacks.

### P3 — Measure product value and price

Instrument:
- time from report to first owner;
- time to first response;
- time to verified resolution;
- overdue and reopened matters;
- repeat customer contacts;
- staff time spent reconstructing context;
- spreadsheet/manual work displaced;
- provider exceptions resolved;
- customer retention or revenue leakage where a partner can measure it.

The K200–K300 stated price signal and quarterly billing preference from Solar Move Africa should be tested again with the economic buyer and an actual pilot. The $12 monthly price point is a pricing hypothesis, not yet validated demand. Do not use feature count as the proxy for willingness to pay.

## 8. Explicit non-goals

Do not:
- turn Enerlectra into a solar-only ERP or EPC suite;
- force every customer through installation-to-commissioning;
- make PayGo, inventory, quotations, warranties, monitoring or collections mandatory;
- create a separate schema or product for each business model;
- build a full accounting, CRM, inventory or project-management suite before pilot evidence;
- build a generic no-code workflow builder;
- build AI features that do not remove a measured operational burden;
- let Ellie infer authority or execute unregistered actions;
- claim integrations are live when endpoints or workers are not configured;
- add a migration merely to represent a capability label.

## 9. Acceptance criteria for the next implementation increment

The next increment is complete only when a real design-partner scenario can be demonstrated end-to-end:

- An operator can capture or receive a real customer/business signal.
- The record is linked to the relevant customer and other known context without requiring irrelevant fields.
- The source and conversation/history are traceable.
- One accountable person owns the next step.
- The work can be updated from a practical mobile interface.
- Management can see the current status, age and blocker.
- Resolution is supported by evidence, not just a status change.
- Duplicate or delayed external events do not create duplicate matters.
- Missing optional capabilities do not prevent unrelated workflows.
- Tenant and permission boundaries remain enforced.
- The customer can complete the workflow without configuring a business-model dependency graph.

**No production schema or deployment change is authorized by this reconciliation.** The first code implementation should address the missing integration inbox worker and the everyday operational matter experience, after confirming the existing tests and current main-branch state.
