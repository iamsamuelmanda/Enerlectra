# Enerlectra — Unified Operating Environment
## Product Direction and Architecture Baseline

**Status:** Initial baseline for implementation audit  
**Date:** 18 November 2026  
**Purpose:** Establish the approved product direction against which the existing Enerlectra implementation will be audited and subsequent development governed.

---

## 1. Product definition

Enerlectra is the unified operating environment for renewable-energy businesses. It brings together an organisation's operations, information, people, connected tools and business capabilities in one governed environment.

**Product principle: One Enerlectra. One workspace. Multiple capabilities.**

Enerlectra is not simply a solar ERP, CRM, integration catalogue or standalone AI assistant. It must support different renewable-energy business models without imposing one universal operating model on all organisations.

## 2. Core product principles

1. **One application shell:** one identity, navigation system and consistent interaction model.
2. **One shared working area:** operational and connected capabilities are presented within the same environment.
3. **Capability-driven experience:** enabled capabilities determine what users can access and perform.
4. **Organisation-specific operating models:** each business describes how it operates; Enerlectra must not force a fixed business-model taxonomy.
5. **Flexible party relationships:** people and organisations are represented independently of the roles they occupy.
6. **Contextual organisational intelligence:** Ellie learns from demonstrated organisational activity and evidence, not merely declared information.
7. **Governed execution:** permissions, approvals, evidence, execution and verification apply to operational and external actions.
8. **Provider-aware functionality:** a connection does not imply that every provider feature is available.
9. **Consistent responsive experience:** desktop and mobile use the same underlying operating environment.

## 3. Application experience

### 3.1 Application shell

The application has one persistent shell containing organisation and user context, dynamic navigation, a shared working area, contextual Ellie access, and Settings/connection administration.

The standalone Work destination and independent provider application experiences are not part of the target architecture.

### 3.2 Operational overview

Home becomes the operational overview: a useful view of the organisation's work, priorities, activity, exceptions and relevant intelligence.

### 3.3 Shared working area

The shared working area renders the selected operational or connected capability. It must support consistent loading, empty, error, disconnected, permission-denied and success states. Switching capabilities must not create a separate application experience.

### 3.4 Ellie

Ellie is available contextually throughout the environment. It should be compact by default and expandable when needed.

Ellie must use the same tenant-scoped, permission-aware capability layer as the rest of the application. It must not bypass authorisation or execute unauthorised external writes.

### 3.5 Connections Centre

Connections Centre remains in Settings as the place to administer provider authorisation, scopes, connection health and disconnection.

Connected capabilities become available in the shared working area according to provider support, organisation configuration, user permissions and granted scopes.

## 4. Operating-model and relationship foundation

Enerlectra must not assume that every renewable-energy business has a conventional customer lifecycle.

The foundational concepts are:

- **Party:** a person or legal/business organisation.
- **Relationship:** the role or relationship a party has with an organisation, including its validity over time.
- **Engagement:** a specific commercial or operational interaction.
- **Operational record:** the work and evidence produced by that engagement.
- **Site and asset:** the physical locations and equipment associated with parties and work.

Roles such as customer, client, prospect, supplier, partner, subscriber, site owner, payer and end user must not be treated as mutually exclusive identities. A party may have multiple roles, and the payer, owner, contracting party and end user may be different parties.

One-off engagements must be supported without requiring an ongoing customer relationship. An identifiable party record should be created when needed for contractual obligations, payment, installation ownership, warranty, traceability or future service. Anonymous transactions should not be forced into artificial customer profiles.

The organisation's operating model determines the terminology and relationship types presented in its interface. It must not dictate a rigid universal taxonomy.

## 5. Capability architecture

The target architecture consists of:

1. **Application shell** — identity, navigation and common interaction framework.
2. **Workspace runtime** — shared rendering, context switching and state management.
3. **Operational capabilities** — organisation-specific work such as sites, assets, installations, projects, service and commercial activity.
4. **Connected capabilities** — provider-backed functions such as WhatsApp, Gmail, Drive, Sheets, Microsoft 365 and payments.
5. **Capability registry** — availability, requirements, permissions and supported operations.
6. **Provider adapters** — provider-specific authentication, API operations, webhooks and synchronisation.
7. **Enerlectra Core** — tenant identity, authorisation, policy enforcement, evidence and governed execution.
8. **Ellie intelligence layer** — organisational learning and contextual assistance through authorised capabilities.

A provider connection must never be treated as proof that a capability is authorised or operational.

## 6. Security and execution requirements

- Tenant isolation must be enforced server-side.
- Actor identity and active organisation membership must be verified.
- Permissions must be derived from the organisation's role and policy model.
- Provider scopes must constrain available operations.
- External writes must use governed execution, including approval where required.
- Evidence provenance and execution receipts must be retained where applicable.
- Revoked or expired connections must not remain usable.
- Ellie must not gain privileges through its service identity or bypass user-level authorisation.
- Tests must distinguish mocked provider behaviour from actual provider verification.

## 7. Prototype deliverables

The same approved product direction must be represented across three design tools.

### Miro
- Product architecture.
- Operating-model, party, relationship and engagement concepts.
- Unified workspace information architecture.
- Capability and provider relationships.

### MagicPath
- Clickable interactive product prototype.
- Navigation and shared workspace behaviour.
- Contextual Ellie.
- Dynamic capabilities and representative operational scenarios.

### Figma
- Editable high-fidelity interface.
- Application shell and responsive layouts.
- Shared components and interaction states.
- Consistent design system.

The prototype must account for installation/EPC, distribution, maintenance, PAYGo and mini-grid scenarios.

## 8. Audit scope

The existing implementation must be inspected before development begins.

The audit will cover:

- Current application routes, navigation and page hierarchy.
- Home, Work, Customers, Ellie and Connections Centre.
- Frontend component and state architecture.
- Capability discovery and rendering.
- Party, customer, client and relationship data structures.
- Operating-model configuration.
- Backend APIs and provider adapters.
- Authentication, tenant isolation and permission enforcement.
- Ellie context retrieval and governed execution.
- Provider scopes, connection states and actual integration behaviour.
- Database schema, migrations and data compatibility.
- Automated tests, CI, deployment configuration and runtime health.
- Mobile responsiveness and accessibility.

Each finding must identify its evidence, severity, affected component, target-state implication and recommended action.

## 9. Development principles

Development follows the audit and prototype review.

- Preserve verified working functionality.
- Avoid parallel or duplicate application shells.
- Prefer incremental changes over unnecessary rewrites.
- Introduce architecture changes behind explicit, testable contracts.
- Maintain tenant isolation and existing security guarantees.
- Do not remove existing functionality until dependencies and migration implications are understood.
- Require automated verification and relevant live-provider tests.
- Use merge requests and release gates.
- Do not deploy to production until the relevant verification and approval requirements are satisfied.

## 10. Acceptance criteria

1. One application shell serves all operational and connected capabilities.
2. The shared working area supports consistent navigation and state.
3. Enabled capabilities appear according to organisation configuration and user authorisation.
4. Different renewable-energy operating models can be represented without forced universal classifications.
5. Parties, relationships and engagements are modelled independently.
6. One-off and recurring engagements are both supported.
7. Ellie is contextual and respects the same permissions as other capabilities.
8. Provider limitations and connection states are accurately represented.
9. Tenant isolation and governed execution are verified.
10. The experience works responsively across desktop and mobile.

---

**Decision:** This document is the proposed product and architecture baseline for the implementation audit. Existing code is not presumed to conform. The audit must establish the actual state before implementation decisions are made.
