# Enerlectra Customer Relationship and Customer Experience Model

**Status:** Product direction established; implementation contract for the shared operating platform  
**Date:** 9 November 2026

## 1. Product boundary

Enerlectra has two distinct customer relationships:

1. **Enerlectra's customer:** the business/organisation that subscribes to and operates Enerlectra.
2. **The organisation's customers:** people or organisations that the Enerlectra customer serves.

The organisation is the primary product user and the owner of its customer relationships. Its customers are not automatically Enerlectra users, do not need Enerlectra accounts to receive service, and must never receive access to the organisation's internal workspace by virtue of being a customer record.

Enerlectra supplies operational infrastructure for the organisation to manage relationships and fulfil its commitments. Customer-facing experiences are separate surfaces/channels governed by the organisation, not a second unrestricted view of the internal console.

## 2. Core principles

- **Business-owned relationship:** customer records, relationship status, service history and business context are scoped to the owning organisation.
- **No global customer directory:** the same person may have separate relationships with different organisations. Enerlectra must not silently merge or disclose those relationships across tenants.
- **Progressive capture:** collect only what is needed for the next useful action. A name plus one useful contact method can be sufficient to start; optional fields remain optional.
- **No forced registration:** customers can contact a business through its existing channels. A portal/account is optional and must not be a prerequisite for service.
- **Continuity without duplication:** one customer record can connect to many interactions, work items, sites, assets, agreements and financial records. New interactions should be correlated to an existing record only when identity evidence is sufficient.
- **Uncertainty is explicit:** unknown sender, ambiguous match and unverified identity must remain unresolved states, not guessed customer links.
- **Work is independent:** work can be linked to a customer, but does not require one. Internal work remains first-class.
- **Permissioned visibility:** internal staff see records according to organisation and record permissions. External customers see only their own authorised information.
- **Evidence before claims:** an interaction, promise, payment notification or reported completion is not automatically a verified transaction or outcome.
- **Low-friction operations:** importing, adding, finding and following up customers must be fast, mobile-usable and avoid unnecessary mandatory fields.

## 3. Relationship lifecycle

Do not force every inbound contact into a permanent customer record.

| State / concept | Meaning | Expected handling |
|---|---|---|
| Unidentified interaction | A call/message/visit is known, but the sender is not reliably identified | Preserve interaction and provenance where useful; do not create a fictitious customer |
| Prospect / enquiry | A person or organisation has expressed interest and there is enough information to follow up | Create or link a prospect relationship using the organisation's configured terminology |
| Established customer | The organisation has an ongoing service, commercial, account or support relationship | Maintain a durable customer record and connect relevant activity |
| Inactive / former relationship | The organisation no longer considers the relationship active | Preserve history and audit; do not erase historical work or financial records |

These are relationship semantics, not a requirement to add a global CRM pipeline. The implementation must inspect current customer status constraints and operating configuration before introducing new values or fields. Prospect-to-customer conversion must preserve identifiers, interactions and history; it must not create a second identity.

A customer may be a person or an organisation. Avoid assuming that one customer always maps to one contact, one site or one asset. A future contact/party model may be required for organisations with multiple representatives; do not overload the current customer row with every contact person.

## 4. Bringing existing customers into Enerlectra

Businesses must be able to bring existing records from spreadsheets and supported systems. The intended experience is:

1. Import CSV/XLSX or connect an existing source when a supported integration exists.
2. Preview and map available columns to known fields.
3. Validate rows and show actionable errors before writing.
4. Detect likely duplicates within the importing organisation using stable external references and carefully normalised contact identifiers.
5. Never merge automatically on name alone. Shared phone numbers, family contacts, switchboard numbers and reused email addresses can create false matches.
6. Let an authorised operator resolve ambiguous matches.
7. Import valid rows with a clear result: created, matched/skipped, needs review, or rejected with reason.
8. Preserve source filename/import batch, source row/reference and timestamps for traceability.
9. Make retries safe; repeated submission of the same batch must not create duplicate customers.
10. Do not require a business to complete every optional field or import all its records before using other capabilities.

Manual add remains available for a new relationship. Customer creation may also be proposed from an interaction, but only after reliable identity resolution and applicable permission/policy checks.

**Initial import acceptance:** a business can import a realistic customer CSV, preview field mapping, see validation and duplicate warnings, confirm, and receive an auditable row-level result without exposing another organisation's records.

## 5. Customer as a first-class relationship record

A customer is not a field embedded in a work item. It is an organisation-owned record that can be connected to independently meaningful records.

Potential related records include:
- Contacts and communication endpoints
- Enquiries and interactions
- Sites and service locations
- Installed equipment/assets
- Projects, installations and service agreements
- Work items and situations (both optional links)
- Invoices, payments, instalments, collections and reconciliations
- Evidence, service reports and verified outcomes

These are typed relationships, not a reason to place all data in a customer JSON blob or create every record type at customer creation. Keep financial facts distinct from work and interactions. A customer overview aggregates only record types the current user is authorised to read. Missing permissions must not be interpreted as evidence that no records exist; the UI should distinguish unavailable sections from genuinely empty sections where necessary.

## 6. Customer profile and internal workspace

The internal customer profile should provide a useful, permission-aware summary:
- Identity and contact methods
- Relationship status and source
- Recent interactions and requests
- Open, overdue and completed work
- Sites and assets, when those capabilities/permissions exist
- Relevant commercial and financial records, when implemented and authorised
- Documents, evidence and verified service outcomes, when implemented and authorised
- Clear next action and responsible employee, where applicable

The profile must not claim a complete history when only a subset of record types is available. Avoid duplicating customer details on work records; link to the canonical customer record and show a contextual summary.

A work item can have zero or more relevant relationships. An internal work item may have no customer. A customer interaction may be retained without creating work. A customer may have multiple sites, installations and contacts.

## 7. Customer experience: separate from the business workspace

The business workspace and customer experience are separate security surfaces.

**Business workspace:** for owners, managers, operations staff, technicians and support employees. It contains internal work, assignments, internal notes, approval decisions, evidence, costs, business rules and organisational intelligence, subject to permissions.

**Customer-facing experience:** for the organisation's customers. It may be delivered through WhatsApp, SMS, phone, email, a secure web link or an optional portal. It may support:
- Enquiries and service requests
- Fault reports and maintenance requests
- Appointment and progress updates
- Customer-visible work status
- Invoices, payment records and receipts where supported
- Relevant agreements, installation information and service documents
- Replies, feedback and follow-up

The customer experience is controlled by the organisation's configured services, communication preferences, consent, channel availability and delegated authority. It must never expose internal notes, employee-only evidence, other customers, internal costs, risk assessments, approval queues, or private Ellie reasoning.

A status shown to a customer must be a deliberately defined customer-facing projection, not a direct rendering of every internal work status. Internal reported completion does not automatically mean that the customer should be told the issue is resolved if verification is pending.

## 8. Channels and identity

Customers should not need an Enerlectra account to contact a business. Existing channels should be supported progressively.

For an inbound interaction:
1. Authenticate the channel/provider and resolve the trusted receiving organisation. Never trust an organisation ID supplied by an untrusted message body.
2. Preserve provider, sender endpoint, message/thread ID, timestamp, attachments and provenance under retention policy.
3. Match sender to an organisation-owned customer/contact only with sufficient confidence.
4. If ambiguous, preserve the interaction as unidentified or pending resolution.
5. Retrieve related records only with organisation scope and per-record permissions.
6. Decide whether to retain context, ask a question, create/update work, or escalate.
7. Send an external response only under the organisation's communication policy and explicit delegated authority.
8. Record delivery/failure and downstream outcome.

Do not claim a channel is live because a connector registry, signed ingress endpoint or durable inbox exists. End-to-end provider setup, delivery, identity resolution, work correlation, retries and customer-safe responses must all be verified.

## 9. Ellie and customer relationships

Ellie should understand the organisation's customer relationships and the work around them, but must not treat every message as a new customer or every customer message as a ticket.

Examples:
- “My battery is not holding charge” may match an existing customer and installation, correlate existing open work, and propose an inspection.
- “I paid yesterday but did not receive my token” requires payment/token evidence and careful correlation before claiming payment or creating duplicate support work.
- “Remind me next Friday about my instalment” may create a scheduled collection follow-up when supported by the organisation's configured capability and rules.
- “Do you have five 5kVA inverters?” is an enquiry, not automatically a support incident.

Ellie must distinguish unknown identity, probable match, verified identity, customer claim, provider confirmation and independently verified outcome. Consequential external messages, financial actions, promises and commitments require appropriate configured authority/approval. Ellie must not expose other customers' data or internal context.

## 10. Security and privacy contract

- Every customer and relationship record is tenant-scoped.
- All joins and related-record lookups enforce the same organisation boundary.
- Customer-facing identities are separately authenticated/verified; possession of a phone number or customer ID is not sufficient authorisation.
- Customer access is least-privilege and record-specific. A customer can only access records explicitly linked to their verified identity and intended for external viewing.
- Internal employee permissions remain independent from customer-facing access.
- Consent, communication preferences, data minimisation, retention, export and correction/deletion requirements must be addressed before broad customer messaging or portal release.
- Avoid leaking whether a customer exists in another organisation.
- Audit customer creation, import, matching, merges, access grants, external disclosures and material changes.
- Do not use service-role database access as a substitute for explicit authorisation.

## 11. Current implementation baseline and gaps (9 November 2026)

The current MR !68 branch already contains a starting point, not a complete customer relationship product:

- Customer list and create API under server resources routes, tenant-scoped through the tenant resolver and gated by customer read/write permissions.
- Customer overview API aggregates sites, assets, situations, work and observations, applying separate permission checks for each related record type.
- Console has a Customers directory, search, manual add and a customer profile view.
- Work creation supports an optional customer relationship; independent work can exist without a situation.
- Customer profile currently shows a partial activity timeline plus sites, assets and work.
- The current customer record status is set to ACTIVE on creation. Prospect lifecycle, contact/person modelling, import, deduplication, interactions as a first-class channel-neutral record, customer portal and external customer identity/access are not established by these routes/UI.
- The current customer overview is an internal authenticated employee view. It does not establish customer-visible access.
- The customer timeline is assembled from observations, situations and work. It is not a complete communication, payment, agreement or outcome history.
- The original customer list was limited to 100 records with client-side search. The current MR !68 head (`f710d6d8`) adds tenant-scoped server-side search and pagination (50 records per page by default, bounded to 100); this change is awaiting CI and browser QA, so it is not yet accepted as verified.
- No complete WhatsApp Business Platform customer journey is established by this baseline.

This baseline is repository inspection, not a claim that the feature branch is merged or deployed. MR !68 pipeline 3046943795 passed root tests, core checks, client checks and security audit on documentation commit `039cd4fb`. A subsequent customer directory pagination change is on commit `f710d6d8`; its pipeline 3047045748 is pending at the time of this update. The MR remains unmerged; no production migration or deployment is authorised by this document.

## 12. Delivery sequence and acceptance gates

### Phase 1 — Reliable business-owned customer records
- Confirm schema, RLS, unique constraints, permissions and current customer status semantics.
- Improve server-side customer search/pagination and avoid silently truncating the directory.
- Support safe CSV import with preview, column mapping, row validation, duplicate review, idempotent batches and auditable outcomes.
- Preserve fast manual creation with minimal required information.
- Ensure customer profiles distinguish empty, unavailable and not-yet-supported information.

**Gate:** a business can find, add and import its own customers without duplicates, excessive mandatory fields or cross-tenant exposure.

### Phase 2 — Relationship continuity
- Define prospect/enquiry/established/inactive semantics against actual schema and customer operating needs.
- Define contact endpoints and multiple contacts for business customers only where validated.
- Introduce channel-neutral interactions with provenance, tenant ownership, idempotency and safe identity resolution.
- Connect interactions to customer and work records without forcing either relationship.
- Add relevant payment/agreement/project links only with actual domain records and permissions.

**Gate:** an employee can trace a customer's relevant history across channels and work without duplicate customer creation or unauthorised joins.

### Phase 3 — Customer communication
- Define customer-safe status projections and templates.
- Configure channel, consent, recipient identity and send authority.
- Support delivery receipts, retries, opt-outs and human handoff.
- Ensure no internal notes, private evidence or other customers' data are exposed.

**Gate:** a customer receives accurate, authorised updates, and the business can prove what was sent and delivered.

### Phase 4 — Optional customer self-service
- Design a responsive, accessible, lightweight web experience before considering a native app.
- Support verified access through secure invitations or links, then optional accounts where justified.
- Expose only explicitly approved customer-owned requests, appointments, invoices, receipts and documents.
- Support account recovery, revocation, privacy and access audit.

**Gate:** customer identity is verified; cross-tenant and cross-customer access tests pass; customer tasks are easier than contacting the business manually.

## 13. Product acceptance questions

Before adding a customer feature, verify:
1. Does this help the organisation serve a customer or fulfil a real obligation?
2. Can the customer still get help without registering for Enerlectra?
3. Does the feature reduce repeated entry or make useful context available at the point of work?
4. Is identity sufficiently established to link this interaction to this customer?
5. Is the record owned by the correct organisation?
6. Does every related read enforce its own permission?
7. Is the information safe and appropriate for an external customer to see?
8. Does the feature work well on a phone and avoid unnecessary steps?
9. Can the business start with a small subset and configure more later?
10. Are we claiming only what is actually implemented and tested?

## 14. Explicit non-goals

- A global Enerlectra-owned directory of all end customers.
- Mandatory customer accounts or app installation.
- Mandatory customer records for every caller, visitor or interaction.
- Treating every interaction as a work item or situation.
- Exposing the internal Console to external customers.
- Automatically merging identities based only on names.
- Building a full CRM pipeline or customer portal before the basic business-owned relationship and channel requirements are validated.
- Replacing the organisation's accounting, payment, monitoring or messaging systems by default.
