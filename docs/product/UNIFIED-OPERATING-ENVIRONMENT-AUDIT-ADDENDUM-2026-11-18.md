# Enerlectra Implementation Audit — Evidence Addendum
## Reconciliation with existing architecture contracts and later mainline migrations

**Date:** 18 November 2026  
**Applies to:** `UNIFIED-OPERATING-ENVIRONMENT-IMPLEMENTATION-AUDIT-2026-11-18.md`  
**Audited ref:** `main` at `80fb8192526253ff0de8028ed431a7b279ad2158`

This addendum records additional source inspection after the first-pass audit. Where this addendum refines an earlier preliminary finding, this addendum is authoritative.

---

## 1. Existing product contracts already establish important parts of the direction

The following existing architecture documents were inspected:

- `docs/architecture/ENERLECTRA-CUSTOMER-RELATIONSHIP-AND-EXPERIENCE-MODEL-2026-11-09.md`
- `docs/architecture/ENERLECTRA-OPERATING-MODEL-AND-CONNECTIVE-PLATFORM-2026-11-09.md`
- `docs/architecture/ENERLECTRA-UNIVERSAL-WORK-MODEL-2026-11-09.md`

These documents already establish:

- Enerlectra owns the platform; each organisation owns its operating model.
- The product addresses operational fragmentation and must connect existing tools rather than force every business to replace them.
- Capabilities are progressively adopted; business-model examples are illustrative, not mandatory templates.
- Interactions, work, evidence/outcomes and organisational intelligence are distinct concepts.
- Work can be independent of a situation, and may link to zero, one or multiple business records.
- A customer record is organisation-owned, tenant-scoped and distinct from an Enerlectra subscriber/customer.
- Not every inbound interaction must create a customer record or work item.
- Unknown identities and ambiguous matches must remain unresolved rather than guessed.
- Customer-facing experiences are separate security surfaces from the internal business workspace.
- Customers do not need Enerlectra accounts to contact or receive service from a business.
- A customer record can have multiple sites, installations and contacts; one customer is not assumed to map to one site or asset.
- Work can exist without a customer; internal work remains first-class.

The new baseline should be read together with these contracts. It does not replace them. In particular, the proposed Party/Relationship/Engagement concepts require reconciliation with the existing customer relationship contract before any schema decision.

## 2. Important correction: independent work is implemented in current main

The first-pass audit noted the older migration 009 situation constraint and the November 9 universal work-model document's schema checkpoint. Current main has subsequently addressed the core database constraint:

- Migration 111, `supabase/v2/migrations/111_independent_work_creation.sql`, drops NOT NULL from `work_items.situation_id` and adds a tenant/actor/permission-governed `create_independent_work_item` function with idempotency.
- Migration 112, `supabase/v2/migrations/112_independent_work_lifecycle_and_evidence.sql`, adds append-only completion evidence and a governed independent-work transition function.
- Migration 113 adds a tenant-scoped, resumable customer import ledger and import function.
- `server/src/routes/operations.ts` exposes work listing and creation through the tenant resolver and checks `work.read` / `work.execute`.
- The independent-work test contracts assert that situation-free work is included in the operational queue and Ellie context/agent observation.
- `test/independent-work-contract.test.mjs` and `test/independent-work-transition.test.mjs` are source-contract tests (they inspect migration and source text). They do not, by themselves, prove live database behaviour.

**Revised conclusion:** independent work is now represented in current main at the schema, API and context-contract levels. Do not reopen the old `situation_id NOT NULL` gap as if it remains unresolved. The next audit task is to validate the complete live migration and end-to-end lifecycle, including UI, concurrency, evidence, authorisation and tenant isolation.

The universal work-model document's section 11 should be treated as a historical checkpoint requiring update against migration 111/112, not as a description of the current mainline state.

## 3. Operating-model taxonomy: current main aligns with the flexible direction

Migration 106, `supabase/v2/migrations/106_capability_led_operating_context.sql`, explicitly removes the industry business-model taxonomy dependency. It defines operating context through capabilities, responsibilities, policies and observed work.

The organisation settings test also confirms structured operating activities can retain services, accountable team, delivery partners, handoffs and revenue model while preserving legacy activity names.

**Conclusion:** do not add a fixed solar-business-model selector as a prerequisite for onboarding or capability activation. Build on the current capability-led operating context and the organisation's own activity/operating descriptions.

## 4. Capability registry: real runtime-backed coverage, but currently a fixed catalogue

`server/src/services/organizationCapabilityRegistry.ts` describes itself as runtime-backed capability coverage rather than a marketing feature list. It exposes three states: AVAILABLE, PARTIAL and NOT_AVAILABLE, together with supported and missing workflows.

The current definitions are nevertheless a fixed code-level map of 14 capability keys. Examples in the current map:

- Customer management: PARTIAL — list, create and import; relationship history and segmented operations are missing.
- Site management: PARTIAL — list/create; lifecycle and inspection workflows are missing.
- Installation, commissioning, warranty, collections, remote service, contract management and portfolio reporting: NOT_AVAILABLE.
- Maintenance, field service, payment reconciliation, customer support and monitoring: PARTIAL with bounded workflows.

The registry is useful and should be preserved, but it is not yet proof of a fully dynamic capability plugin architecture. It currently describes known platform capabilities and their implementation coverage. The audit must trace whether the UI uses this registry as the source of truth, and how enabled state, organisation configuration, permissions, provider scopes and actual runtime health combine.

**Required distinction:** a capability can be configured/enabled while its runtime coverage remains PARTIAL or NOT_AVAILABLE. The UI must not present such a capability as fully operational merely because it is enabled.

## 5. Relationship model: do not prematurely replace customer records with a new Party table

The inspected customer relationship contract is more nuanced than a conventional CRM:

- customer records are owned by the organisation;
- a prospect/enquiry can be captured progressively;
- unidentified interactions need not create a customer;
- work can have no customer;
- identity matching must be evidence-based;
- contact/person modelling for multi-contact organisations is explicitly not established in the November 9 baseline.

Current main's migration 003 establishes `customers`, `sites` and `assets`; site and asset records can refer to customers. The inspected client API types also model `Customer`, `Site` and `Asset` directly. Repository path search found no general Party/Relationship/Engagement domain or migration; the only contact-specific bridge found is WhatsApp contact identity resolution.

**Revised recommendation:** retain existing customer records and semantics as a supported organisation-facing relationship capability. Do not introduce a global party rewrite or remove the Customers capability at this stage. First model the actual relationship requirements across business scenarios and map the current customer/site/asset/contact/provider identity graph. Then determine whether an additive Party/Relationship abstraction is necessary, and how it can preserve customer IDs, imports, work history, tenant constraints and existing APIs.

For the interface, “Relationships” may be a better configurable umbrella label than “Customers”, but this is a prototype decision. It must not erase the existing customer workflow or force every organisation to use a universal customer lifecycle.

## 6. Revised audit priority

The immediate priority is not to rebuild work or operating-model foundations. Those now exist in main.

The highest-value next work is:

1. Map the complete Console UI and current route/screen behaviour to capability contracts.
2. Trace the static 14-key capability coverage catalogue through tenant resolver, API and frontend.
3. Reconcile existing customer relationship semantics with the proposed multi-role party model; identify where current schema actually blocks real scenarios.
4. Verify migrations 111–136 against the canonical live database and test independent work end-to-end.
5. Inspect the complete provider capability lifecycle and Ellie context boundaries.
6. Produce the shared workspace information architecture and capability visibility rules before refactoring the Console.

No schema rewrite, destructive customer migration, removal of operational work or production deployment is authorised by this addendum.
