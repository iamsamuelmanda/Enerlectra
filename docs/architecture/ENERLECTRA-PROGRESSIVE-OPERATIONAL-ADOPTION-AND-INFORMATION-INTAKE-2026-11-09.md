# Enerlectra Progressive Operational Adoption and Information Intake Architecture

**Status:** Product principle established; staged implementation contract  
**Date:** 9 November 2026  
**Applies to:** Customer relationships, interactions, operational evidence, integrations, onboarding and Ellie

## 1. Decision

Enerlectra will use **Progressive Operational Adoption**: an organisation can start with the information and channels it already has, gain useful operational visibility quickly, and connect or improve the rest of its operating environment over time.

> Enerlectra must meet businesses where their operations currently are, connect the information they already have, and progressively improve how they coordinate and understand their work—without requiring them to reorganise everything first.

This is a platform principle, not a promise that every connector or intake path is already implemented.

The product must not make complete customer migration, a CSV file, a WhatsApp connection, or a fully configured operating model a prerequisite for value.

## 2. Problem framing

Operational fragmentation is not simply a missing customer database. Information about a single customer, site, asset, payment or commitment can be scattered across:
- WhatsApp and other messaging channels;
- employee-held contacts, messages and photographs;
- paper registers, job cards, receipts and contracts;
- spreadsheets and exported files;
- mobile-money, bank and payment-provider records;
- accounting, inventory, PAYGo and monitoring systems;
- verbal instructions and employee knowledge.

A one-off import may copy some records but does not establish identity, provenance, current truth, responsibility, verification or follow-through. Enerlectra's job is to connect information to operational context and make obligations visible—not to create another duplicate data-entry destination.

## 3. Separate the concepts

These concepts must remain distinct in both the data model and user experience:

| Concept | Meaning | What it does not imply |
|---|---|---|
| Source | Where information originated: person, file, channel, provider or system | That the source is authoritative |
| Interaction | A communication or encounter between parties | That a customer record or work item must be created |
| Identity / relationship | The organisation's relationship with a person or entity | That an incoming endpoint proves identity |
| Observation / evidence | Information observed, received or supplied about reality | That the claim has been independently verified |
| Event | A normalised fact recognised as having happened | That it is a complete conversation history |
| Transaction | A commercial or financial record with its own lifecycle | That a payment claim equals cleared/reconciled funds |
| Work | A responsibility requiring coordination or follow-through | That every message or routine activity is work |
| Outcome | The result of work, with an appropriate verification state | That an employee's completion statement proves success |

A customer is not required to exist before an interaction can be retained. Work can exist without a customer or situation. A prospect should not be represented by inventing a fully established customer relationship. Uncertain identity remains uncertain.

## 4. Intake paths: meet the business where it is

Enerlectra should progressively support multiple intake paths behind a consistent tenant-scoped information model.

### 4.1 Quick manual capture

- Keep a fast, mobile-usable path for adding a customer or prospect with minimal required fields.
- Permit partial records; name plus one useful contact method may be enough to begin.
- Allow an interaction or work item to be captured without first creating a customer.
- Preserve creator, organisation, time and source.
- Avoid forcing users through a long CRM-style form.

### 4.2 Existing contacts

- Support deliberate selection of business contacts from a device or an authorised contact source where platform permissions allow.
- Never upload an employee's entire personal address book by default.
- Show what will be transferred and to which organisation before confirmation.
- Preserve source/actor and import time.
- Treat phone numbers as contact endpoints, not globally unique proof of identity.
- Do not infer that a contact is a customer rather than a prospect, supplier, employee or unrelated personal contact.

Mobile OS contact access is platform-specific; a web application must not promise unrestricted access to native contacts. Provide a manual share/paste path where direct selection is unavailable.

### 4.3 Messaging and communication channels

- WhatsApp, email, SMS, voice/call records and in-person capture are adapters into a channel-neutral interaction model.
- Preserve provider, account/receiving organisation, sender endpoint, provider message/thread identifier, timestamps, attachments or references, delivery state and provenance according to retention rules.
- Authenticate the provider and resolve the receiving organisation from trusted connector configuration. Never trust a tenant identifier supplied in an untrusted payload.
- Resolve customer identity conservatively. Unknown or ambiguous senders remain unmatched or pending review.
- Connecting a WhatsApp Business number does not imply access to all historical personal or business chats. Availability depends on the supported provider APIs, account ownership/configuration, permissions, consent and policy.
- Do not treat a signed ingress endpoint, connector registry entry or durable inbox as proof of an end-to-end live integration.
- An interaction may be acknowledged, retained as context, matched, turned into a follow-up, escalated or linked to existing work. It should not automatically become a ticket.

### 4.4 Paper, photographs and documents

- Allow authorised users to upload or capture registers, receipts, contracts, job cards and service reports.
- OCR/document extraction produces candidate fields and evidence references, not authoritative records.
- Present extracted fields with confidence/uncertainty and a human review step before creating or updating customer, payment or asset records.
- Preserve the source document, page/region references where available, reviewer and corrections.
- Never silently merge a person or mark a payment/work outcome verified from uncertain extraction.

### 4.5 Spreadsheet and file import

A guided import must hide technical mapping complexity from the user:
1. Accept supported CSV/XLSX files and explain unsupported formats clearly.
2. Detect likely headers and propose mappings; allow correction in plain language.
3. Preview representative rows and show the destination field for each column.
4. Validate rows before writing; distinguish warnings from blocking errors.
5. Show likely duplicates with reasons and allow operator resolution.
6. Do not merge on name alone. Shared phones, family numbers, switchboards, reused emails and inconsistent formatting can create false matches.
7. Permit valid partial records and row-level outcomes.
8. Preserve file/batch identifier, source row, external reference, importer, timestamp and mapping version.
9. Make retries idempotent and expose created, matched/skipped, needs-review and rejected counts with actionable reasons.
10. Scope all matching and writes to the importing organisation.

A user should not need to know what CSV, column mapping or deduplication means. The interface should explain the decision in ordinary language.

### 4.6 Existing business systems

- Prefer supported integrations and synchronisation over asking staff to re-enter the same facts.
- Integrations should declare which records/fields they are authoritative for, read/write direction, freshness, conflict policy and revocation behaviour.
- Preserve external identifiers and provenance; do not make a provider ID the Enerlectra identity.
- Financial claims, provider confirmations, ledger postings and reconciled balances are distinct states.
- Start with systems that solve a validated customer problem; do not build connectors speculatively for every vendor.

### 4.7 Capture during work

- Let employees and field staff add evidence, observations, outcomes and customer context while doing the work.
- Do not require a second migration exercise after an inspection or installation.
- Support intermittent connectivity through safe local draft/retry behaviour where the client architecture permits it; never silently discard an offline submission.
- Capture actor, time, target customer/site/asset where known, source and verification state.
- A technician's report of completion is not automatically an independently verified outcome.

### 4.8 Assisted onboarding

Some organisations will have neither clean files nor staff comfortable with digital tools. Offer a guided/assisted setup path: a person can help them identify sources, digitise a small initial subset and configure the first operational problem. Any access to customer data must be explicitly authorised, scoped, time-limited and auditable. Assisted onboarding must not become an unbounded support-user backdoor.

## 5. Canonical information flow

The intended flow is:

**Source → intake/connector → provenance-preserving record → identity resolution → operational context → optional coordination/work → execution → evidence/verification → customer follow-through → organisational learning.**

Important controls:
- Preserve raw/source references where retention and privacy policy allow.
- Keep original source facts distinct from normalised interpretations.
- Record who or what performed identity matching and at what confidence.
- Make corrections and merges auditable and reversible where feasible.
- Do not allow one tenant's identifiers or search results to reveal another tenant's records.
- Enforce permissions on every related read; an unavailable section is not necessarily an empty section.
- Keep customer-facing projections separate from internal status, notes, costs, evidence and Ellie reasoning.

## 6. Existing repository foundations — inspection baseline, 9 November 2026

The current MR !68 branch already contains useful primitives. They should be reused deliberately rather than duplicated:

| Existing foundation | What it provides | What it does not yet prove |
|---|---|---|
| `customers` (migration 003) | Tenant-owned customer records, external reference, name, one phone/email, status | Multiple verified contact endpoints, prospect lifecycle, import batches or identity resolution |
| `observations` and `events` (migration 005) | Tenant-scoped evidence/observation and normalised event records, provenance and correlation references | A complete user-facing interaction/conversation/thread lifecycle or channel history |
| `channel_identities` (migration 022 hardening) | Channel identity storage with writes restricted to trusted server provisioning | Self-service provider ownership verification or a customer identity proofing flow |
| Durable integration inbox (migrations 067–070) | Trusted connector-neutral ingress, idempotency, retry/claim lifecycle, event projection and connector registry foundations | A configured live WhatsApp/email provider, historical message import, safe customer matching or end-to-end delivery |
| Customer resources routes | Tenant/permission-gated customer list/create, permission-aware overview; latest branch commit adds tenant-scoped server-side name/email/phone search and bounded pagination | Import, deduplication and full interaction history remain unimplemented; the pagination change is awaiting its own CI run |
| Console customer experience | Directory, search over currently loaded results, manual creation and internal profile | Customer portal, external identity, contact import, document OCR or channel connection |

The existing `observations` table is explicitly evidence about reality, while `events` represent normalised facts. Neither should casually be renamed or overloaded as a complete messaging inbox. Before introducing a new interaction table, inspect the complete schema, policies, event semantics and provider requirements, then define whether an interaction is a distinct durable domain record or a projection over existing records.

The existing durable integration inbox is an ingestion/processing primitive, not a customer conversation store. Its service-only access is appropriate for trusted adapters; employee/customer-facing reads should go through authorised application services and projections.

The customer table currently constrains status to `ACTIVE`, `INACTIVE`, `ARCHIVED`; do not start writing `PROSPECT` without a deliberate migration and lifecycle design. The current phone/email columns are insufficient to assume one customer equals one endpoint.

This repository inspection is not evidence of production deployment. MR !68 remains an unmerged draft; the latest pipeline at the time of this decision, 3046943795 on commit `039cd4fb`, passed. No production migration or deployment is authorised by this document.

## 7. Progressive onboarding experience

Onboarding should establish a useful first operational loop, not complete a migration project.

1. **Understand the organisation:** services, capabilities, operating locations, people and existing tools.
2. **Identify one costly fragmentation point:** for example missed fault follow-up, installation handover, payment/token support, collections or stock enquiries.
3. **Choose the lowest-friction source:** quick-add, selected contacts, existing file, document capture, supported connector or assisted setup.
4. **Start with a small, useful subset:** do not require all customers or all history.
5. **Show truthful visibility:** only real records, with explicit indication of what is connected, incomplete, unavailable or awaiting review.
6. **Coordinate one end-to-end workflow:** identify owner, due date, execution evidence, verification and customer follow-through.
7. **Expand progressively:** connect additional channels and systems when the next operational problem justifies them.

The onboarding UI should ask what the organisation already uses and what problem it wants to solve first. It should not force a fixed module catalogue or long configuration wizard before the first useful outcome.

## 8. Ellie responsibilities and limits

Ellie should interpret incoming information in organisational context and decide whether to:
- retain useful context;
- match a known customer/site/asset with sufficient evidence;
- ask for clarification;
- identify an existing open obligation;
- propose or create follow-up work within delegated authority;
- escalate ambiguity or consequential decisions;
- track execution, evidence, verification and customer follow-through.

Ellie must distinguish a customer statement, employee assertion, imported row, provider event, independently verified fact and reconciled financial record. Confidence must not be presented as proof. External communication, financial actions, promises, identity merges and consequential commitments require configured authority and, where appropriate, human approval.

## 9. Delivery sequence and measurable gates

### Stage 0 — Reuse and close the known baseline gaps
- Keep quick manual customer creation.
- Replace the 100-record customer directory cap with server-side search and pagination; do not merely load ever-larger lists into the browser.
- Clarify empty versus unavailable versus not-yet-supported customer profile sections.
- Confirm customer lifecycle semantics and preserve tenant isolation.

**Gate:** staff can add and find any customer in a realistically sized organisation, including on a phone, without relying on the first 100 records.

### Stage 1 — Guided import and safe identity matching
- Add import batch/row tracking and idempotency.
- Support guided CSV/XLSX mapping, preview, validation and duplicate review.
- Preserve provenance and provide actionable row outcomes.
- Add tests for shared phone numbers, family contacts, duplicate names, missing fields, malformed rows, retry, cross-tenant references and partial failure.

**Gate:** a non-technical operator can import a representative file with understandable review steps and no silent merges or cross-tenant leakage.

### Stage 2 — Channel-neutral interaction contract
- Inspect and document current observation/event/channel identity/inbox semantics.
- Define interaction lifecycle, message/thread identity, attachments, delivery, sender endpoints, provenance, retention and identity-resolution states.
- Build authenticated tenant-scoped read/write services and permission model; keep provider ingress trusted/server-only.
- Correlate interactions to customer/work only when evidence and permissions permit.
- Do not duplicate existing event/evidence facts or expose service-role access to clients.

**Gate:** an employee can trace an interaction from its source to a customer (if safely matched), work (if follow-through is required), evidence and outcome.

### Stage 3 — First channel integration
- Select a provider and business cohort based on validated demand and feasible account ownership/setup.
- Complete provider verification, webhook signature checks, tenant routing, idempotency, retries, identity review, delivery receipts and opt-outs.
- Test inbound and outbound journeys end to end with consent and human handoff.
- Clearly label unsupported historical data.

**Gate:** live test messages can be received, safely correlated or left unmatched, converted to appropriate work, replied to under authority, and traced through delivery.

### Stage 4 — Document capture and system connectors
- Add OCR with human review and source-document retention controls.
- Add only validated connectors; define source-of-truth and conflict handling per field/domain.
- Add assisted onboarding with scoped and audited access.

**Gate:** extracted/synchronised information is reviewable, attributable and cannot silently overwrite authoritative records.

### Stage 5 — Customer-facing experience
- Define safe status projections and external identity separately from employee membership.
- Start with the channels customers already use; optional web self-service only where it materially reduces friction.
- Verify recipient identity and restrict all disclosures to explicitly authorised customer-owned information.

**Gate:** customers can request service and receive accurate updates without access to internal workspace or a mandatory Enerlectra account.

## 10. Adoption and product measures

Measure outcomes, not migration volume alone:
- Time from organisation signup to first useful operational outcome.
- Percentage of organisations completing a first work/evidence/follow-through loop.
- Share of captured information with usable provenance.
- Duplicate-match precision and rate of human-reviewed ambiguous matches.
- Import completion, rejected-row reasons and safe retry rate.
- Customer follow-up latency and unresolved obligation age.
- Percentage of relevant work with verified outcomes.
- Connector delivery/retry failure rates and stale-source indicators.
- Staff effort required to capture and retrieve information.

Do not use raw customer count or number of connected channels as the primary measure of value.

## 11. Non-goals and guardrails

- No mandatory CSV literacy or complete data migration.
- No automatic upload of personal address books.
- No assumption that WhatsApp connection grants historic chat access.
- No automatic customer merge on name or phone number alone.
- No global customer directory shared across organisations.
- No requirement that every interaction creates a customer, situation or work item.
- No forced replacement of accounting, payment, inventory, PAYGo or monitoring systems.
- No automatic promotion of OCR output, payment claims or reported completion to verified truth.
- No customer portal before a separate external identity and disclosure model exists.
- No claim of live integration or autonomous execution without end-to-end evidence.
