# Enerlectra Operating Model and Connective Platform Direction

**Status:** Agreed product direction; architecture and discovery baseline  
**Date:** 9 November 2026

## 1. Product thesis

**Enerlectra owns the platform; each organisation owns its operating model.**

Enerlectra is an operating platform for renewable-energy businesses. It makes the way each organisation already operates more visible, connected, accountable and easier to manage. It is not a solar ERP and must not prescribe one universal operating process.

The recurring problem identified in discovery is operational fragmentation. A business may already use accounting software, spreadsheets, mobile-money services, equipment-monitoring platforms, WhatsApp, email, calls and paper records. Information, decisions and follow-through are distributed across those tools.

Enerlectra should connect these systems and the work around them without assuming customers must abandon their existing tools or migrate every process into Enerlectra. The architecture can be sophisticated; everyday use should remain straightforward.

## 2. Interview evidence and limits

| Business / context | Evidence from discovery | Product implications |
|---|---|---|
| Renwasol — mini-grid operator | Payment, Primenet, PayGo token generation and delivery/access form a multi-party chain. Failures and communication gaps can leave customers without service and create manual investigation and support work. | Connect customer/account context, payment and token events, provider hand-offs, investigations, service ownership and verified restoration. Do not assume Enerlectra should replace existing payment or token platforms. |
| DS Solar Zambia — installer/EPC | Battery failures, overloads and post-installation faults are handled through WhatsApp, video calls and site visits; warranty support is manual. | Connect customer reports, installed equipment, warranty context where recorded, field work, technician evidence and verified resolution. |
| Solar Move Africa — installation / energy services | Technical monitoring exists, while inventory, instalment tracking, reminders and collections remain manual or spreadsheet-based. Seasonal cash flow influences preferred billing cadence. | Connect existing monitoring with customer, stock, balance and collection follow-up records. Do not build another monitoring dashboard by default. |
| MK Energy Solutions | WhatsApp, email, phone, bank transfers, cash and Excel are used across customer communication, inventory, sales and reconciliation. Returns/exchanges and physical stock counts create additional work. | Connect customer history, commercial records, stock movements, exchanges and assigned work. |
| Switch ACDC | Enquiries, installations and after-sales support depend on calls, WhatsApp and manual records. | Preserve a traceable path from enquiry through delivery and after-sales work. |

The wider discovery synthesis records eight completed B2B interviews at the end of that phase, with two further interviews outstanding at that point. This evidence does not mean every participant requested every capability.

**Evidence discipline**
- Distinguish direct interview statements, observed workflows, recurring patterns and our interpretations.
- Validate frequency, operational consequence, authority and willingness to pay before committing to specialised workflows.
- Private boarding-house interviews are a separate customer/problem context. Their shared-electricity contribution and student-collection evidence must not be counted as solar/energy-business ICP evidence.
- Do not turn one customer's workflow into a mandatory industry template.

## 3. Capabilities, not fixed industry modules

The platform should provide reusable capabilities that an organisation adopts as needed. This map is illustrative and non-exhaustive.

| Capability area | Examples |
|---|---|
| Customer relationships | Enquiries, accounts, communication, requests and support |
| Money | Payment records, collections, balances, payment promises, reconciliation and exceptions |
| Inventory and resources | Products, stock, equipment, locations, availability, movements and returns |
| Maintenance and service | Inspections, faults, repairs, service visits and follow-up |
| Projects and delivery | Projects, procurement, installations, contractors, milestones and handover |
| People and accountability | Responsibilities, assignment, approvals, delegation and follow-through |
| Ellie | Organisational understanding, evidence interpretation, coordination and learning |

A mini-grid operator may prioritise customer accounts, payments, metering, token events, service and maintenance. An EPC may prioritise projects, procurement, inventory, installations, contractors and after-sales support. An installer may prioritise enquiries, quotations, stock, installations, payments and maintenance.

These are examples, not mandatory templates. An organisation must be able to start with the work it needs to coordinate, enable capabilities progressively, use its own terminology and change its configuration as it evolves. A capability must not be represented as operational merely because a configuration flag or database label exists.

## 4. Five connected concepts

### 4.1 Organisation
The business identity and operating context: services, activities, enabled capabilities, people, teams, responsibilities, customers, resources, terminology, work types, operating rules, integrations and delegated authority.

### 4.2 Interactions
A durable record of communication or observed activity: WhatsApp messages, calls, email, customer/supplier visits, payment/provider notifications, website enquiries and internal instructions. Preserve source, time, channel, identity where known, organisation binding, correlation identifiers and provenance. An interaction is not itself a payment, work item or customer account.

### 4.3 Work
A record of something the organisation needs to do, coordinate or complete. Work is independent; it must not require a situation, incident or fault first.

Valid origins include customer interaction/request, collection reminder, payment exception, stock shortage, scheduled maintenance, project milestone, employee instruction, system/provider event, approval or management decision, and enquiry/quotation follow-up.

A work item may have no linked business record, one linked record or several linked records. Typed optional relationships may include customer, site, asset, project, payment, contract, supplier, interaction or another relevant entity. Avoid a mandatory incident parent or one overloaded foreign key.

### 4.4 Evidence and outcomes
Records what actually happened: updates, notes, decisions, files, photographs, customer responses, payment confirmations, provider acknowledgements, technician reports, inspection results, completion reports and independent verification.

Preserve provenance. Distinguish a claim, an observed event, a provider-confirmed fact and an independently verified outcome. A status transition or employee statement is not automatically proof of successful completion.

### 4.5 Organisational intelligence
Learns from demonstrated organisational behaviour and evidence: recurring customer problems, delays, hand-off failures, unresolved balances, equipment faults, response/resolution patterns, workload and verified outcomes.

Ellie must distinguish established facts, attributed claims, inferences and hypotheses, with evidence and confidence. Learning must be revisable when later evidence contradicts an earlier conclusion.

## 5. Independent work model

A collection follow-up is work even when nothing is broken. A scheduled inspection is work even when no fault has been reported. A quotation request can create commercial follow-up without creating a support incident.

The Work Centre should answer:
1. What needs attention?
2. What is in progress, blocked, overdue or complete?
3. Who is accountable for the next step?
4. When is it due?
5. What context and evidence are relevant?
6. What outcome has actually been established?

Suggested common lifecycle, to be reconciled with existing implementation:
- Open / needs assignment
- Assigned
- In progress
- Waiting / blocked, with reason and next review
- Reported complete, with available evidence
- Verified complete, when the required evidence/check confirms the outcome
- Cancelled / not proceeding, with reason and authorisation

Not every work type needs every state. Organisation-specific labels and transitions may vary, but semantics must remain clear. Reported completion is not the same as verified completion.

Conceptual minimum: stable identifier and organisation ownership; work type; title/description; origin/source reference; status/priority; accountable owner and optional team; relevant timestamps and due date; typed links to zero or more records; interaction/context references; updates/evidence/outcome references; audit history and actor provenance.

This is a conceptual contract, not a direction to add fields blindly. Map it to the actual schema, audit/event model and permissions before proposing migrations.

**Keep financial facts separate.** A payment is a financial fact/transaction. A collection follow-up is work. A payment promise is an attributed interaction/update. A provider notification is source evidence until verified and reconciled. These records may be linked but must not be collapsed into one mutable work item.

## 6. Interaction-to-work interpretation

An interaction does not automatically create work. Ellie interprets its meaning against the organisation's configuration, available evidence and authority.

- “Please remind me next Friday about my instalment.” Retain the interaction and create/schedule collection follow-up if the organisation's rules and the customer's request warrant it.
- “I paid yesterday but my electricity token has not come through.” Match the sender carefully, retrieve authorised payment/token evidence, correlate any existing matter, and create/update support work only when appropriate.
- “Do you have five 5kVA inverters available?” Treat it as an inventory/sales enquiry according to configured operations, not as a technical incident.

The original interaction remains available. Work, payment facts and outcomes remain separate records linked by explicit relationships. Deduplication and correlation must prevent repeated webhook deliveries or forwarded messages creating duplicate work.

## 7. WhatsApp and other channels

WhatsApp is an operational data source and a likely high-value entry point because businesses and customers already use it. It is not merely a messaging feature or a reason to build another chat application.

A future inbound flow should:
1. Authenticate the provider and resolve the trusted connector and receiving organisation. Never trust a tenant identifier supplied in the message body.
2. Validate signatures/timestamps where supported; enforce payload limits and rate limits; persist the original event durably.
3. Apply provider-message idempotency and replay protection.
4. Match sender to customer/contact only when confidence and identifiers justify it; preserve ambiguity for human resolution.
5. Preserve message/thread identity, timestamps, attachments and provenance subject to privacy/retention rules.
6. Retrieve related context only through authorised organisation-scoped access.
7. Classify the interaction and decide whether to retain context, create work, update existing work, request clarification or escalate.
8. Assign responsibility and record the next step.
9. Send external responses only under explicit organisation policy and delegated authority.
10. Reconcile delivery and downstream outcomes; expose failures/retries to authorised operators.

The same interaction abstraction should eventually support calls, email, web requests and other channels, without assuming identical provider semantics.

**Current-state caution:** trusted connector registration, signed integration ingress and durable event intake foundations do not establish a complete live WhatsApp Business integration or a fully operating WhatsApp-to-work workflow. Product claims must reflect that distinction.

## 8. Ellie: understanding, coordination and learning

**Understand:** interpret communications/events; understand configured capabilities, terminology, responsibilities and rules; retrieve authorised context and identify uncertainty.

**Coordinate:** connect customers, money, resources, people, interactions and work; identify gaps and next steps; prepare work and route it; execute only registered, authorised actions within delegated limits.

**Learn:** evaluate outcomes/evidence; identify repeated patterns and organisational constraints; distinguish what the organisation says from what it has demonstrated; retain evidence-linked, revisable learning.

Authority is explicit and bounded. Low-risk internal actions may be automated only when configured and permitted. External commitments, financial actions, spending, irreversible changes and promises outside delegated authority require appropriate approval. Missing evidence, ambiguous identity, cross-organisation context or unavailable capabilities must fail safely. Unregistered actions must not be presented as executable.

Ellie is not a chatbot bolted onto the product. The interface should make her a coherent, present intelligence experience while keeping normal work, records and accountability accessible without requiring conversation.

## 9. Organisation configuration

Configuration should progressively describe how this organisation works, without a long mandatory setup wizard or fixed industry template.

Organisations should be able to configure:
- Capabilities they want to use now; enablement must reflect available functionality.
- Activities and services they provide.
- Work types, descriptions, default ownership, priority/due rules and permitted transitions.
- Terminology that matches their language while preserving stable internal semantics.
- People/teams and who can see, own, assign, approve and verify work.
- Rules and delegated authority, including which actions are automatic or approval-gated.
- Relevant relationships between work types and business records, without making every relationship mandatory.
- External connections, scopes, health, provenance and permitted data/actions.

A company should be able to start with one useful workflow and configure more later. Ellie may propose configuration from a plain-language description, but the owner reviews and confirms consequential changes. Suggested configurations are editable starting points only.

## 10. Architectural guardrails

1. One shared platform/domain foundation; no separate schema or product for each energy business model.
2. Keep organisation configuration separate from business data and runtime authorisation.
3. Keep interactions, work, financial facts, evidence and outcomes distinct.
4. Work has independent origins and optional typed relationships; no mandatory situation/incident parent.
5. Preserve provenance, auditability, idempotency and tenant isolation at every integration boundary.
6. Enforce permissions for each related record read; permission to read one record type does not authorise another.
7. Keep service-role access behind trusted server boundaries and narrowly scoped operations.
8. Do not add tables/migrations until current schema, RLS, routes, services and tests have been mapped.
9. Do not duplicate existing Situation, Work Item, Observation, Event, Action, Verification or audit primitives without proving a semantic gap.
10. A table, API, capability flag, route or UI label is not proof of a complete customer workflow.
11. Do not displace accounting, payment, monitoring or other systems by default; integrate when customer value and provider access are demonstrated.
12. Keep production schema changes, merges and deployments behind explicit approval and passing release gates.

## 11. Work programme and acceptance gates

### A. Interview-to-capability map
Reconcile each energy-business interview with original notes/workbook. Separate direct statements, observed workflows, recurring patterns and interpretations. Record frequency, consequence, workaround, existing tools and confidence. Keep non-energy contexts separate. Identify unvalidated assumptions and the design partner who can validate each one.

### B. Universal work model
Inspect current work items, situations, observations, events, actions, approvals, verifications, audit and RLS. Map origins, lifecycle transitions, links, evidence, ownership and permissions. Identify the exact situation_id constraint and every code path/test that assumes it. Define a backward-compatible transition and test strategy before any schema change. Include non-incident origins and zero/multiple linked records.

### C. Organisation configuration model
Inspect operating profiles, capabilities, policies, business-model classifications, membership roles and permissions. Distinguish descriptive context, enabled product capabilities, configurable work semantics and security authority. Ensure business-model labels do not gate unrelated work. Define safe defaults, progressive setup, change history and owner confirmation.

### D. Interaction and channel model
Map observations, events, connector registry, inbox, projection and worker lifecycle. Define a channel-neutral interaction contract without assuming providers share semantics. Prove ingestion, deduplication, identity matching, authorised context retrieval, work correlation, retries and failure visibility before claiming a channel is live.

### E. Implementation reconciliation
Map the agreed model against current repository and production schema. Identify reuse, gaps, duplication and unsafe assumptions. Propose the smallest safe sequence with migration, RLS, API, UI and test implications. Keep implementation on a non-production branch until relevant gates pass.

### End-to-end acceptance
A real design-partner scenario must demonstrate: a real interaction/trigger with provenance; safe organisation/customer resolution; work created without a situation; zero/one/multiple relevant links; accountable owner and next step; traceable updates/evidence; reported completion distinct from verified outcome; safe duplicate/delayed/failure handling; permission enforcement; optional capabilities not blocking unrelated work; and practical mobile completion.

## 12. Explicit non-goals

Enerlectra will not prescribe one universal solar-company workflow, become a solar-only ERP, require every capability, force abandonment of existing systems, turn every interaction into a ticket, require a situation for every work item, merge payments/communications/work/outcomes into one record, build a generic no-code workflow builder before validated need, automate consequential actions without authority, or claim integrations/agent capabilities are live without end-to-end evidence.

## 13. Immediate engineering sequence

1. Use this document as the product and architecture review baseline.
2. Re-audit the current feature branch and main; do not assume recent Console code is correct merely because it exists.
3. Fix and verify current MR !68 CI failures before expanding UI work. Its current implementation still surfaces situation-linked metrics and adds a work endpoint; confirm backend/schema semantics before accepting it.
4. Complete Deliverables A–C as repository-backed evidence and architecture notes.
5. Audit the interaction/connector path and verify the durable integration event worker end to end.
6. Only then prepare the smallest safe schema/API/UI plan for independent work and interaction history.
7. This documentation step does not authorise merge, production migration or deployment.

**Decision:** Enerlectra is the connective operating layer for energy-facing businesses. Its value is not the number of modules it contains; it is the visibility, continuity, accountability and verified follow-through it creates across the systems and work each organisation already has.


## 14. First schema reconciliation checkpoint (9 November 2026)

The initial repository inspection confirms that independent work is not yet supported by the canonical V2 work schema:

- Migration 009 creates work_items with situation_id declared NOT NULL and a composite foreign key to situations(organization_id,id).
- The same migration defines the initial work status lifecycle and organisation-scoped RLS policies.
- Migration 046 makes work_type extensible, but does not remove the required situation relationship.
- The current operations work-list route returns work_items and can read a nullable situation_id in its TypeScript shape, but the database constraint still requires a situation. The route is therefore a list over the existing situation-centred model, not proof of independent work.
- The current Console Work Centre renders work rows, but its row action only navigates when a situation_id and matching queue situation are present. A work item without a situation cannot yet be opened and managed there.
- Verification logic in migrations 056/060 resolves a work item back to its situation and requires a situation for outcome verification. This means independent work needs an outcome/evidence path that does not silently force it into an incident lifecycle.

**Conclusion:** do not treat the current Work Centre endpoint/UI as completion of the independent work model. The database, service/API contracts, lifecycle, verification semantics, UI navigation and tests all need coordinated review.

The smallest safe design is not automatically “make situation_id nullable”. Before changing that constraint, trace:
- every insert/update path and RPC that creates or mutates work;
- all foreign keys, indexes, triggers, policies and grants involving work_items;
- action and verification constraints that assume work always belongs to a situation;
- Ellie context construction, learning, planner and worker handlers that traverse work through situations;
- reporting, queue metrics, customer history and event projection;
- test fixtures and live-gate scenarios.

Then decide whether the existing work_items record can be generalised with optional typed relationships and independent provenance, or whether a distinct relationship/link structure is required. Preserve existing situation-based workflows during migration. The target must support independent work without weakening tenant isolation, authorisation, evidence requirements or the existing verified-resolution path for situations.

This checkpoint is based on repository migration and route inspection only. It does not establish the current production database's applied migration state.
