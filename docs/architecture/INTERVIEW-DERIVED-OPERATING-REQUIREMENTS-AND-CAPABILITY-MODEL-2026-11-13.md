# Interview-Derived Operating Requirements and Capability Model

**Status:** Evidence-derived product requirements; implementation baseline  
**Date:** 13 November 2026  
**Source:** IGNITE Design Lab Work Book 2026, B2B discovery log, iteration log and pricing notes  
**Scope:** Energy-business interviews and the separate shared-energy property interviews

## 1. Decision

Enerlectra must not model a solar company as a standard bundle of activities. It must model what a particular organisation actually does, the work it is responsible for, the systems it already uses, and the operational functions it chooses to coordinate through Enerlectra.

**Enerlectra owns the shared operating platform; each organisation owns its operating model.**

Business identity, operating model and product capabilities are separate concepts:

- **Business identity** describes the organisation and its market/context. It is descriptive; it must not route, gate or authorise work.
- **Operating model** describes actual activities, service responsibilities, counterparties, hand-offs, revenue/payment arrangements, people and existing systems.
- **Capabilities** are optional operational functions the organisation chooses to use in Enerlectra. A capability can be enabled, configured, available and operationally verified at different times; those states must not be conflated.

The platform must not require an organisation to select a fixed business-model template, activate all 14 current capability keys, adopt an installation-to-maintenance lifecycle, or replace systems that already work.

## 2. Evidence register

The following is a synthesis of the recorded interviews. It distinguishes what the workbook reports from product interpretation. It is not a claim that every workflow was independently observed or technically validated.

| Interview / context | Demonstrated activities and existing systems | Reported operational friction | Evidence-derived product implications |
|---|---|---|---|
| **Renwasol — mini-grid / PAYGo operator** (Boyd Nyondo, 9 June 2026) | Customer payment → Primenet → PayGo token generation → token delivery → electricity access. Existing Primenet, PayGo, USSD, office/walk-in, phone and email escalation processes. | Provider outages, shutdowns, invalid tokens, synchronisation/communication failures, payment verification and support overload. Some customers reportedly waited weeks or up to a month for valid codes after paying. | Trace a transaction across provider hand-offs; correlate customer/account, payment, token request, token status and delivery; surface exceptions and ownership; support customer status enquiries and escalation. Integrate with Primenet/PayGo where authorised rather than assuming Enerlectra replaces them. Validate provider access, event semantics, volumes and resolution economics before implementation. |
| **DS Solar Zambia — installer / EPC** (Eugene Muchanga, 9 June 2026) | System sales/installation, one-year warranty support, manual diagnosis, WhatsApp, video calls, physical site visits, cash/mobile-money payments. | Battery failures, overloads and post-installation faults; fault finding and warranty support require repeated manual communication and site visits. | Connect customer and installed-equipment identity to fault reports, warranty context, technician work, evidence, remedy and verified resolution. Installation/commissioning are relevant only where the organisation actually performs them. Do not assume monitoring telemetry is already available. |
| **Solar Move Africa — solar/energy services** (Mary Lengwe Katebe, 24 June 2026) | Already monitors installed solar assets using a separate monitoring system. Uses Excel for inventory and instalment/payment tracking; manual reminders and collections. Seasonal revenue affects cash flow. | Monitoring is not the gap. Inventory, payment tracking, reminders and collections are manual or fragmented. Stated willingness to pay was approximately K200–K300, conditional on reducing administration; quarterly billing was preferred. No payment or pilot commitment was recorded. | Prioritise the missing operational layer and integrate existing monitoring when useful. Inventory, customer balances, instalment schedules and collection follow-up may be relevant. Treat price and billing cadence as hypotheses until tested with revealed willingness to pay. |
| **MK Energy Solutions** (Alice Kafupi, 13 July 2026) | Customer communications across WhatsApp, email and calls; bank transfers and cash; Excel inventory with monthly reconciliation and physical counts; separate battery/energy monitoring. Product returns and exchanges occur. | Tools solve isolated tasks. No connected customer/payment/inventory/maintenance/support/exchange history. Pricing authority rested with the owner/boss, not the interviewee. | Connect customer and product history, stock movements, returns/exchanges, payment records and follow-up work. Keep saleable inventory distinct from installed assets. Validate pricing with the economic buyer. Monitoring remains an external integration unless a specific gap is demonstrated. |
| **Switch ACDC** (Brown Nkhoma, 14 July 2026) | Handles enquiries, installations and after-sales support through phone calls, WhatsApp and manual records; uses spreadsheets and monitoring tools. | Customer, job, payment and system information is scattered, making follow-up and coordination time-consuming. | A traceable enquiry-to-delivery-to-after-sales history may be useful. Validate the actual workflow, ownership, frequency and decision-maker before specifying a dedicated sales/project module. |
| **Goodlife Group Zambia** (Benjamin Ndhlovu, 27 May 2026) | Multi-business group; oil production activity and planned hostel development were discussed. | Oil production had not resumed due to power constraints during load shedding; project activity was prospective. | Evidence that energy constraints affect non-solar organisations too. Do not infer a confirmed solar-operator workflow or build a product capability from this interview alone. Further operational discovery is required. |
| **Private boarding houses — separate shared-energy context** (Rodah Ndambo and Phyllis Bune, 3 June 2026) | Electricity contributions collected from students through WhatsApp, cash and mobile money; student representatives sometimes purchase prepaid units. | Late/non-payment, perceived unfairness and, in one account, lack of transparency over collected funds versus units purchased. Existing workarounds partially reduce urgency. | This is a distinct shared-energy settlement problem, not evidence that solar companies need student contribution management. Keep it as a separate segment hypothesis. If pursued, it implies contribution obligations, payment evidence, reconciliation, transparency and dispute handling—not a solar installation workflow. |

### Evidence limits

- The workbook recorded eight completed B2B interviews at the end of the discovery phase, with two further interviews outstanding at that point. The rows above do not constitute a statistically representative market survey.
- The boarding-house interviews are B2C/property-context discovery and must not be counted as evidence for the solar/energy-business ICP.
- A stated pain point is not proof of willingness to pay, purchase authority, technical integration access or pilot commitment.
- Solar Move Africa's stated price range and quarterly preference are not revealed demand; the workbook records no payment or pilot commitment.
- MK Energy's interviewee was not the pricing decision-maker.
- Do not generalise one respondent's tools, scale, workflow or pain into a universal requirement.

## 3. Cross-interview patterns — and what they do not mean

### Repeated pattern: operational fragmentation

Customer, payment, product/asset, support and work information is distributed across WhatsApp, calls, email, spreadsheets, payment channels and specialist platforms. The opportunity is a connective operational layer with traceable records and accountable follow-through.

This does **not** mean Enerlectra must replace every system or own every data domain.

### Repeated pattern: exception handling and follow-through

The evidence repeatedly describes manual investigation, reconciliation, customer communication, escalation and follow-up. These can share a common work/evidence/ownership foundation while retaining domain-specific records and rules.

This does **not** mean every exception is the same kind of ticket or must be forced into a situation/incident.

### Non-uniform capability needs

- Renwasol needs transaction/provider/token exception visibility.
- DS Solar needs post-installation equipment, warranty and fault-resolution coordination.
- Solar Move Africa needs stock and instalment/collections operations alongside an existing monitoring system.
- MK Energy needs inventory, returns/exchanges and customer/product history.
- Switch ACDC may need enquiry, installation and after-sales coordination, subject to further validation.
- Shared-property operators may need contribution settlement and accountability, but that is a separate segment.

No single organisation demonstrates a need for all these functions.

## 4. Capability architecture

### 4.1 Shared platform primitives

Build shared, reusable foundations rather than one application/module/schema per business type:

- Organisation, actor, membership, permissions and audit.
- Customer/contact and relevant organisation relationships.
- Products and inventory items, separately from installed assets.
- Sites and installed assets where relevant.
- Financial facts/transactions and reconciliation evidence.
- Interactions and source events with channel/provider provenance.
- Independent work, ownership, assignments, due dates and updates.
- Evidence, approvals, verification and outcomes.
- Trusted connectors, durable event intake, idempotency and retry.
- Ellie context and evidence-grounded organisational learning.

These are shared primitives, not a checklist that every tenant must populate. A work item may link to zero, one or several relevant records. A payment remains a financial fact; collection follow-up is work; a provider callback is source evidence until reconciled.

### 4.2 Optional capability domains

The following are candidate domains derived from the interviews, not mandatory product bundles or a frozen taxonomy:

| Domain | Example functions | Evidence / validation |
|---|---|---|
| Customer and relationship operations | Enquiries, customer records, communications, requests and support | Multiple interviews; scope differs by organisation |
| Transaction and service fulfilment | Payment status, provider hand-offs, prepaid credit/token lifecycle, delivery status, exceptions | Strongly evidenced at Renwasol; provider integration not yet proven |
| Finance operations | Payment capture/import, reconciliation, balances, instalments, collections, reminders | Renwasol, Solar Move Africa, MK Energy; validate accounting boundaries |
| Inventory and product lifecycle | Product catalogue, stock locations, movements, counts, returns, exchanges | Solar Move Africa and MK Energy; no complete inventory lifecycle established in current product |
| Projects and installations | Enquiry/quotation, project, procurement, installation milestones, commissioning, handover | DS Solar and Switch ACDC indicate installation activity; detailed lifecycle still needs discovery |
| Asset service and warranty | Equipment identity, warranty terms, faults, diagnosis, repair/replacement, field visits, resolution evidence | Strongly evidenced at DS Solar; warranty entitlement lifecycle remains to be designed |
| Monitoring and telemetry integration | External telemetry ingestion, alert correlation, asset/customer association | Existing monitoring at Solar Move Africa and MK Energy; integrate rather than duplicate by default |
| Shared-energy settlement | Allocation/contribution obligations, payment collection, reconciliation, transparency, disputes | Boarding-house context only; separate segment validation required |
| People, responsibility and governance | Ownership, assignment, approvals, delegated authority, audit | Cross-cutting platform concern; not a solar-specific capability |

The current 14 capability keys are a legacy configuration surface, not proof that the product's domain model is complete. Preserve existing keys and data compatibly while mapping them to validated functions. Do not add new keys solely to make the Settings list look comprehensive. Do not claim that a selected key activates a complete workflow.

### 4.3 Configuration semantics

For each organisation, store or derive distinct states:

1. **Described:** the organisation says this activity/function is part of its operating model.
2. **Selected:** the organisation has chosen to use a capability in Enerlectra.
3. **Configured:** required organisation-specific settings, people, rules or connector details exist.
4. **Available:** the required product workflow and dependencies are implemented and accessible.
5. **Operational:** the organisation has completed the setup needed to use it.
6. **Verified:** an end-to-end scenario has demonstrated the intended outcome with evidence.

These are not interchangeable status labels. A company may describe an activity but use an external system for it; it may select a capability before it is configured; a capability may be available in the product but not enabled for that tenant.

### 4.4 Dependencies are contextual, not universal

A dependency should be declared only where a specific workflow genuinely requires it. For example:

- Warranty case handling may need an identifiable product/asset and purchase/installation provenance, but it must not require the tenant to enable every installation workflow.
- Collection follow-up may need a customer/account and an amount/due basis, but it must not require asset monitoring.
- PAYGo token exception handling may need a customer/account, payment reference and provider/token event correlation, but it must not require installation, commissioning or warranty.
- Monitoring alerts may need an external connector and an asset mapping, but must not require Enerlectra to provide the monitoring platform itself.

A missing optional capability must not block unrelated work. Dependencies must not be inferred from industry identity or a preconfigured business-model template.

## 5. Workflow design: compose from the organisation's real activities

Workflows should be organisation-configured compositions of domain records, events, work, evidence and accountable hand-offs. They are not one universal lifecycle.

### Renwasol: payment-to-access exception

Payment recorded → provider hand-off → token generation → delivery/access confirmation. If a step fails or times out, correlate the original transaction, preserve provider evidence, assign investigation, communicate status and record verified restoration.

### DS Solar: post-installation fault

Customer report → identify installed equipment → retrieve available warranty/installation context → diagnose remotely or assign site visit → record repair/replacement evidence → confirm customer outcome.

### Solar Move Africa: inventory and instalment follow-up

Customer/product or asset context → stock/instalment records → due balance or stock discrepancy → accountable follow-up → reconciliation. Existing monitoring remains connected where valuable, not reimplemented by default.

### MK Energy: return/exchange

Customer and product history → return/exchange request → inspect and record item condition → update stock movement and customer/commercial records → resolve and retain evidence.

### Shared property: contribution accountability (separate segment)

Define contribution obligations → record payments and purchases of electricity units → reconcile collected funds to purchase evidence → expose participant-level accountability → handle disputes. Do not fold this into the solar-business default.

## 6. Product and engineering requirements

1. No fixed business-model taxonomy may be required to configure an organisation or route work.
2. Capability selection is optional and tenant-specific.
3. Capabilities represent functions, not company identities.
4. Existing external systems are first-class integration candidates; do not duplicate monitoring, payment, accounting or token services without evidence.
5. Work is independent of incidents/situations and may originate from an interaction, transaction exception, stock movement, scheduled task, project milestone, customer request or management decision.
6. Financial facts, inventory movements, installed assets, interactions, work, evidence and outcomes remain distinct linked records.
7. Every external event retains source/provider identity, timestamps, correlation identifiers and provenance; ingestion is authenticated, tenant-bound, idempotent and retryable.
8. Permissions are enforced per linked record type and tenant. Access to a customer does not automatically grant access to payments, assets or employee records.
9. Ellie distinguishes organisation statements, source events, observed activity, inference and verified outcomes. It must not infer a capability is operational from a selection flag.
10. Workspace home remains focused on Ellie and operational work. Capability configuration remains in Settings; no capability catalogue or setup tiles on workspace home.
11. Start with one validated design-partner workflow and prove it end-to-end before broadening the domain.
12. No production migration, deployment or merge is authorised by this requirements document.

## 7. Required repository and implementation reconciliation

Before changing schema or implementing a new capability:

- Map the current main-branch tables, constraints, RLS, routes, services, UI and tests for the relevant domain.
- Identify whether existing customer, site, asset, observation, event, situation, work, action, verification, integration and audit primitives already satisfy part of the workflow.
- Record the precise semantic gap; do not create a parallel entity or generic workflow engine to avoid understanding the existing model.
- Preserve existing tenant data and capability keys compatibly during any later migration.
- Add contract tests for optionality: a tenant without monitoring must still process collections; a tenant without installation must still process PAYGo exceptions; a tenant without inventory must still handle customer support; a tenant with external monitoring must not be forced to replace it.
- Test duplicate, delayed, out-of-order and failed provider events.
- Demonstrate one real design-partner scenario with source evidence, tenant-safe correlation, accountable work, communication/history, and verified outcome.

## 8. Recommended delivery order

1. Complete the evidence-to-requirements map (this document) and reconcile it with the current operating-model and customer-evidence architecture documents.
2. Audit the capability registry and Settings presentation. Do not treat the 14 keys as universal requirements or equate AVAILABLE/PARTIAL/NOT_AVAILABLE with a tenant's need. Evaluate availability against selected, configured and relevant workflows.
3. Select one design-partner workflow. Renwasol's transaction-to-token exception path and DS Solar's warranty/fault path are distinct candidates. Confirm current access, partner commitment, provider integration feasibility and measurable success criteria before choosing.
4. Map existing domain support for that workflow and write a smallest-safe implementation plan.
5. Implement one vertical slice across persistence, API, permissions, UI/mobile interaction, evidence, Ellie context and tests.
6. Prove it with the design partner and only then prioritise the next workflow.

## 9. Acceptance criteria for the capability model

The model is acceptable only when tests and a design-partner demonstration establish that:

- Two organisations in the same industry can configure materially different operating activities and capabilities.
- An organisation can use Enerlectra without enabling irrelevant capabilities.
- Existing external systems can remain the source of truth for functions they already perform.
- A workflow can be composed from only its relevant records and hand-offs.
- Dependencies are explicit and scoped to the workflow that needs them.
- Enabling a capability does not falsely claim its workflow is operational.
- Disabling or not selecting one capability does not break unrelated workflows.
- Every tenant's data and permissions remain isolated.
- Ellie bases organisational conclusions on demonstrated activity and evidence, not merely declarations.

**Final product rule:** Enerlectra adapts to the organisation's demonstrated operating reality. It does not make the organisation adapt to Enerlectra's assumptions.
