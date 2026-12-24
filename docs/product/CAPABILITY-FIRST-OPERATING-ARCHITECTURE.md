# Capability-First Operating Architecture

**Status:** Proposed product and implementation contract  
**Date:** 28 November 2026  
**Scope:** Operations, capability discovery, provider recommendations, Connections and Ellie

## 1. Product decision

Enerlectra is a provider-neutral operating environment for renewable-energy businesses. Its primary organising principle is the work an organisation performs and the outcomes it needs, not the software vendors it happens to use.

The customer-facing question is: **What does your business need to do?**

Enerlectra then explains which functions it provides natively, which capabilities are incomplete or unavailable, and which connected providers can supply or extend the missing workflow.

This is a capability-first extension of the existing operating-model registry, provider marketplace, workspace capability projection, Connections Centre and Ellie runtime. It is not a replacement registry or a second integration marketplace.

## 2. Core vocabulary and boundaries

| Concept | Meaning | Example |
|---|---|---|
| Business activity | What the organisation does commercially or operationally | Commercial EPC, PAYGo distribution, O&M |
| Work area / operational capability | A coherent area of work the team performs | Relationships, Sites, Assets, Projects, Collections |
| Workflow | A task or outcome within a work area | Register a site, inspect an asset, reconcile a collection |
| Native capability | Functionality executed and governed by Enerlectra | Tenant-scoped site register |
| Provider | An external organisation or product supplying a service | Odoo, PaygOps, WhatsApp Business |
| Provider capability | A specific operation the provider supports | Read CRM contacts, receive WhatsApp messages |
| Connection | An organisation-owned authorised relationship with a provider | One organisation's Google Workspace connection |
| Provisioning | Determining and configuring how a capability is delivered | Native asset register plus connected inverter telemetry |
| Recommendation | A contextual suggestion for a missing or improved capability | Connect a compatible monitoring provider |

These concepts must not be collapsed. A provider is not a business capability. A connection is not proof that every provider operation is available. A capability flag is not proof of a complete workflow. A business-model label does not grant permissions.

## 3. Customer experience

### Operations — where the team works

The primary workspace is organised around the team's work areas. Initial groupings include Relationships; Sites and Assets; Projects and Delivery; Installation and Commissioning; Field Service; Maintenance and Warranty; Customer Support; Finance, Collections and Payment Reconciliation; Monitoring and Portfolio Reporting; and Contracts.

The platform-owned operational capability catalogue remains authoritative. These are product groupings, not permission to invent unsupported routes or workflows.

A user opens a work area to perform the native workflows that are actually available. Readiness and missing workflows must be stated accurately.

### Capability detail — how the work area is delivered

Selecting a work area should explain:

1. What the work area is for.
2. What Enerlectra currently provides natively.
3. Which workflows are available, partial, unavailable or restricted.
4. Which connected providers can extend or supply specific workflows.
5. What is required to enable each option.
6. Which organisation administrator can configure it.
7. How Ellie can help.

A disabled native capability must not simply lead to a generic settings page. It should explain what activation means, whether the underlying workflow exists, whether permission is missing, and what setup or dependency remains.

### Capabilities — organisation configuration and discovery

Administrators review work areas, activate supported capabilities where permitted, see readiness and workflow coverage, discover relevant provider extensions, review dependencies and permissions, and inspect configuration history.

This does not duplicate Connections. Capability configuration answers **what the organisation needs and how the need can be met**. Connections answers **which provider accounts are authorised and healthy**.

### Settings → Connections — provider administration

Connections remains authoritative for provider discovery and authorisation, provider identity and ownership, scopes and consent, credential lifecycle and revocation, synchronisation, health, errors and recovery.

The capability experience may deep-link into a guided connection flow, but connection lifecycle remains owned by the existing Connections platform.

### Home → Connected Tools — operational access

Connected Tools is an operational surface, not a duplicate settings page. It exposes only verified capabilities that the active organisation and actor can use, within the existing Console shell and permission boundaries.

## 4. Capability provisioning model

For each work area, the provisioning engine composes four independent dimensions:

1. **Native coverage:** workflows Enerlectra can execute.
2. **Provider coverage:** provider operations that could supply or extend workflows.
3. **Organisation configuration:** selected activities, enabled capabilities and approved connections.
4. **Runtime readiness:** provider identity, consent/scopes, adapter implementation, verification, sync health, renderer and actor permissions.

A capability may be delivered by multiple sources at once. For example, Enerlectra owns the canonical relationship record, WhatsApp supplies inbound conversations, Gmail supplies correspondence, and Odoo supplies an existing CRM record synchronised with provenance.

The engine must never force one provider to own an entire work area when different providers supply different sub-capabilities.

### Provider matching

A recommendation is eligible only when its mapping declares:

- Target work area and workflow.
- Provider and exact provider product.
- Specific provider capability/operation.
- Supported region and account eligibility, when applicable.
- Authentication and consent strategy.
- Required scopes and organisation permissions.
- Adapter implementation state.
- Verification state and supported renderer or workflow.
- Known limitations, commercial prerequisites and provider terms.
- Evidence strength and date of validation.

Recommendations should be ranked by relevance to declared activities and actual workflow gaps, regional availability, compatibility, verification, operational fit and user preference. Popularity or marketing claims alone are insufficient.

### Recommendation states

Use explicit states:

- **Native and available:** Enerlectra can execute the declared workflow.
- **Native, partial:** only the listed subset is available; missing workflows are visible.
- **Connect existing account:** an implemented provider adapter exists, but this organisation has not connected or authorised it.
- **Additional permission required:** the connection exists but a specific scope or actor permission is missing.
- **Provider setup required:** the provider requires an organisation-specific merchant account, device registration or other prerequisite.
- **Verification required:** authorisation exists but the operation has not been independently verified.
- **Degraded:** a previously available operation is impaired.
- **Planned / candidate:** no customer-facing Connect promise; the provider is not production-capable.
- **Not suitable:** compatibility, geography, policy or business requirements do not match.

A recommendation is not a claim of a working integration. Do not show Connect for a planned adapter. Offer an honest explanation or an expression-of-interest mechanism instead.

## 5. Native-first, provider-neutral operating rules

1. Enerlectra provides foundational business records and workflows natively where that creates durable product value.
2. Existing external tools remain first-class options. Organisations are not forced to migrate or use a preferred vendor.
3. A provider may extend a native capability without replacing its canonical records.
4. A provider may remain authoritative for a specialist domain, such as an external PAYGo repayment ledger or ERP accounting ledger.
5. Data ownership, system of record and conflict policy are explicit per resource and operation.
6. Synchronized records retain provider identity, source identifiers, timestamps and provenance.
7. A provider read capability does not imply write capability. A connection does not grant every organisation member access.
8. Financial, customer communication, device-control and other consequential operations require their own authorization, approval and verified outcome contracts.
9. If an operation is unavailable through an API, label it as import, manual capture or external hand-off; do not imply embedded operation.
10. Organisations may enable unrelated capabilities independently. Do not impose industry-wide dependencies that the actual workflow does not require.

## 6. Ellie — capability discovery and configuration assistant

Ellie operates across Operations, capability configuration and Connections.

Ellie may explain work areas and actual workflow coverage; identify gaps between declared needs and enabled capabilities; recommend providers based on verified compatibility; explain data access, scopes, costs and prerequisites when known; guide authorised administrators through consent and configuration; help map external records to canonical parties, sites and assets; run safe health checks; explain errors and recovery; and prepare reviewable configuration proposals.

Ellie must not invent provider support, API operations or customer adoption; treat a request as consent; collect ordinary provider passwords; expose secrets; grant permissions or enable consequential operations without authorised confirmation; treat OAuth as proof of working functionality; fabricate or silently reconcile financial records; or confuse inference, user statement, imported source record, verified event and executed action.

Configuration changes use existing tenant context, permissions, approval and audit contracts. Ellie proposes; an authorised human confirms; the platform applies; the platform verifies and records the result.

## 7. Existing implementation to reuse

The repository already contains relevant foundations. Extend and reconcile them:

- Organization capability registry: native operational definitions, workflow coverage and readiness.
- Workspace capability discovery: tenant- and actor-aware composition of native and connected entries.
- Integration marketplace catalogue: provider identity and declared provider capabilities.
- Integration connector contract: provider-neutral authentication, lifecycle, access and verification.
- Workspace capabilities route: tenant-resolved discovery endpoint.
- Connections Centre: provider account and permission administration.
- Connected Workspace Tools: connected operational records renderer.
- Native Capability Workspace: native work-area environment.
- Home Experience: current “What your team does” discovery and connected-tools summary.
- Ellie routes and workspace context: organisationally grounded assistance.

Do not create a second operational capability registry, provider catalogue, connection lifecycle, tenant resolver or Ellie implementation.

## 8. Known gaps to address

1. Native work areas are shown in Home, but contextual provider recommendations are not composed into each work-area detail.
2. The native inventory describes supported and missing workflows but does not yet provide a complete provisioning plan for every workflow.
3. Provider catalogue metadata can drift from adapter implementation and must be reconciled operation by operation.
4. Provider discovery, capability readiness, organisation activation and actor authorization must remain separate.
5. Some native work areas are partial. A form or task queue must not be represented as a complete CRM, ERP, asset-management, PAYGo or field-service system.
6. Odoo and PaygOps require exact API, commercial and account-eligibility validation before a customer-facing Connect action is offered.
7. Ellie needs a safe configuration workflow to prepare, explain, confirm, apply and verify supported setup changes.
8. Phone, tablet and desktop layouts must be designed and verified separately.

## 9. Data and security constraints

Prefer extending existing typed registries and provider metadata before adding persistent schema. First establish whether operating-model profiles, capability activation, connection records, provider capability metadata, audit history and configuration revisions already cover the requirement.

Any new persistent recommendation/configuration data must be tenant-scoped, protected by RLS and server-side authorization, auditable, versioned where changes affect operations, and safe under partial failure. Provider secrets remain in the credential vault and never enter client capability projections.

Discovery responses may expose safe metadata only: provider name, product, supported workflow, recommendation reason, readiness, missing non-secret requirements and safe help text. Never expose tokens, client secrets, webhook secrets, private payloads or unredacted diagnostics.

## 10. Responsive and interaction acceptance

Every capability discovery and configuration workflow is reviewed on:

- **Phone:** field-first access, concise cards, touch-friendly actions, no horizontal overflow, safe-area support and clear recovery.
- **Tablet/iPad:** adaptive navigation, readable split views where useful, touch-friendly controls and usable field/office layouts.
- **Desktop:** efficient administration, clear hierarchy, comparison and configuration views, keyboard support.

Every visible control must work. Relevant states include loading, empty, restricted, disabled, setup required, verification pending, connected, degraded, failed and recovered. State must not be conveyed by colour alone.

Apply the repository's eight design principles: Purpose, Agency, Responsibility, Familiarity, Flexibility, Simplicity, Craft and Delight.

## 11. Delivery sequence

### Increment 1 — Reconcile the current capability surface
- Audit Home work-area groups, native registry, capability detail route, organisation activation and permissions.
- Produce a stable capability-to-workflow descriptor using existing definitions.
- Make the detail experience explain native coverage, gaps, provider extensions and setup requirements.
- Add contextual recommendations only for providers whose product, operation and eligibility metadata are grounded.
- Keep unverified providers as planned/candidate information, never working Connect actions.

### Increment 2 — Provider-to-workflow mapping
- Extend provider metadata with explicit mappings from provider operation to work area/workflow.
- Reconcile catalogue availability with adapter implementation and operation-level verification.
- Add recommendation ranking and explanation.
- Test multiple providers serving one work area and one provider serving multiple work areas.

### Increment 3 — Guided provisioning
- Let an authorised administrator start the appropriate existing connection flow from a capability gap.
- Keep Connections as connection lifecycle owner.
- Return to the originating work area after connection and refresh runtime discovery.
- Explain and remediate missing scopes, permissions, setup and verification independently.

### Increment 4 — Ellie-assisted configuration
- Supply Ellie with active work area, missing workflows, approved providers, safe provider metadata and actor permissions.
- Support reviewable configuration proposals.
- Require explicit confirmation for consent, permission, policy and consequential changes.
- Verify outcomes and record audit evidence.

### Increment 5 — Capability expansion
Complete native workflows in independently releasable increments, prioritising Relationships, Sites and Assets, Projects/Delivery, Finance/Collections and Monitoring based on verified business needs. Do not mark a capability complete until its declared workflows, authorization, evidence, error handling and outcomes are tested.

## 12. Acceptance tests

Automated and end-to-end tests must prove:

1. Users discover work areas without knowing provider names.
2. Each work area reports native workflows and missing workflows accurately.
3. A provider recommendation appears only when its exact operation is supported and eligible.
4. A planned provider cannot be connected through a misleading action.
5. Multiple providers can support different workflows within one work area.
6. One provider can support workflows in multiple work areas.
7. Existing native functionality remains usable when no external provider is connected.
8. A provider connection does not grant unrelated actor permissions.
9. Organisations cannot discover or use one another's connections or records.
10. Missing scopes, inactive connections, degraded sync and failed verification produce distinct remediation states.
11. Successful authorization without operation verification is not presented as ready.
12. Ellie cannot connect, enable or grant access without correct human authorization and confirmation.
13. Configuration proposals are reviewable and application is audited.
14. Phone, tablet and desktop users can complete relevant discovery/configuration workflows.
15. Existing native workspaces, Connections, Connected Tools, Google and WhatsApp flows do not regress.

## 13. Release and production boundary

This architecture increment is product and implementation guidance. It does not certify any provider, change production configuration, apply database migrations or deploy the application.

All code changes are made on a feature branch, tested, reviewed in a merge request and released through the existing deployment process. Production database changes and provider credentials remain separately governed.

**Completion rule:** Enerlectra is capability-first only when an organisation can discover a real business need, understand its native coverage, receive truthful provider options, configure a supported option safely and perform the resulting workflow with verified outcomes.
