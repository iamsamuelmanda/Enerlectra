# Enerlectra Settings Completion Audit

**Date:** 13 November 2026  
**Baseline:** main branch during audit  
**Purpose:** Repository-backed inventory of organisation Settings, existing backend foundations, gaps, and a safe implementation sequence.

## Executive finding

The current Console Settings route exposes two sections: Operating Profile and Team Capabilities. The backend already has meaningful foundations that should be reused: tenant-resolved organisation context, atomic operating-context persistence, capability and policy records, membership/role authorization, server-only invitations, operational audit records, extensible work types, Ellie intelligence and approval boundaries, trusted connector registration, and durable integration-event intake.

The principal gap is not simply missing database tables. It is the missing administration experience and the lack of complete, typed configuration workflows connecting these foundations. Several capabilities exist only as backend primitives or server-only mechanisms; others are concepts requiring further design and validation. This audit does not treat a migration, route, table, or capability flag as proof of a complete user-facing workflow.

## Status definitions

- **Present:** directly visible in the current UI or implemented in the inspected backend.
- **Partial:** a foundation exists, but the user-facing or end-to-end configuration workflow is incomplete.
- **Not exposed:** backend foundation exists, but no corresponding Settings administration surface was found in the audited Console.
- **Not found:** no adequate implementation was identified in the inspected repository paths; confirm with a broader code/schema search before designing new primitives.
- **Needs validation:** implementation exists but production availability, provider compatibility, or customer usefulness is not established by repository inspection alone.

## Settings completion matrix

| Setting area | UI status | API / service status | Persistence / schema | Authorization / tests | Required work |
|---|---|---|---|---|---|
| Organisation identity and profile | Partial: workspace creation asks for business name; Settings has profile name and descriptive context | Onboarding exposes organization discovery/create, ownership transfer, invitation acceptance; organization context GET/PUT | organizations; operating_model_profiles | Tenant resolver and membership roles exist; onboarding and context tests exist | Add editable legal/trading identity, description, contact, location and regional settings only after mapping existing organization columns and validation rules |
| Operating model | Partial: profile name, free-text description, activities, customer segments, service responsibilities, payment models | GET/PUT organization-context; atomic server_update_organization_context | operating_model_profiles.configuration; capability and policy records | organization.manage enforced in route and RPC; organization-context-disabled-capability and related tests exist | Replace comma-separated strings with structured, extensible records where justified; support multiple activities/services, partners, hand-offs, terminology and revenue arrangements without imposing industry taxonomy |
| Capabilities | Partial: 14 hard-coded switches in Console.tsx | Context endpoint accepts capability key, status (ENABLED, DISABLED, CONFIGURED) and JSON configuration | organization_capabilities | Manage permission and payload validation exist; capability planner and disabled-capability tests exist | Add capability catalog metadata, configuration forms, dependency/availability distinction, owner/team responsibility and honest readiness state; avoid treating enabled as operational |
| Policies / operating rules | Not exposed | Context endpoint accepts keyed policy values; operating context includes policies | organization_policies | Atomic context RPC validates policies; inspect policy-specific runtime enforcement before exposing controls | Inventory actual policy keys and consumers; build typed controls only for enforced policies; add preview, validation and change-impact messaging |
| People and teams | Not exposed in Settings | Onboarding supports invitations/acceptance and ownership transfer; membership discovery lists roles | memberships, membership_roles, roles, role_permissions, organization_invitations | Server-only invitation boundary and canonical role-permission checks exist; onboarding tests exist | Add member directory, invite/resend/revoke lifecycle, team grouping and operational responsibility assignment; keep responsibilities separate from security roles |
| Security roles and permissions | Not exposed as administration UI | Tenant resolver calculates active membership permissions; ownership transfer route | Canonical membership-role and role-permission schema | Server-side permission enforcement and authorization tests exist | Add read-only role/permission visibility and carefully scoped role assignment/access review; do not let operating-model settings grant permissions |
| Work management configuration | Not exposed in Settings | Work creation/transitions and operating-model planner exist; planner uses a fixed internal routing map | Extensible work_items.work_type; independent work primitives | Independent-work and transition tests exist | Expose organisation-defined work-type metadata, default ownership, priorities, due rules, allowed transitions and optional typed links; map to stable internal semantics |
| Ellie and delegated authority | Not exposed as organisation configuration | Ellie context, learning, recommendations, action proposals, approvals and feedback routes exist | Ellie knowledge/learning, action/approval and notification records | Recommendation, knowledge, action authorization and separation-of-duties checks exist; focused tests exist | Add an explicit policy administration surface for observe/propose/execute boundaries, approval thresholds, approvers, external communication and escalation; preserve server-side authorization as authoritative |
| Integrations / BYOT | Not exposed as connection management | Generic signed event ingress and trusted connector lookup exist | integration_connections, durable inbox/projection/worker tables | Connector registry is service-role only; HMAC/timestamp/idempotency and tenant resolution tests exist | Build credential provisioning/rotation/revocation, provider adapters, scopes, connection health, sync history, retries and permitted actions. Current generic ingress is not a provider-native adapter or proof of a live provider connection |
| Notifications and communications | Not exposed as organisation preferences | Ellie verified-event notification routes and outbox exist | Notification/outbox migrations 115–117 | Focused notification/outbox tests exist | Inventory event types and delivery channels; add recipient preferences, routing, escalation and customer communication policy; distinguish internal alerts from external messages |
| Security and access administration | Partial backend only | Tenant and permission services; invitations and ownership transfer | Membership and role tables | Permission checks and server-only invitation controls exist | Add admin screens and audit-safe workflows for invitations, membership status, roles, ownership and access review |
| Audit and configuration history | Not exposed | Audit service and operational audit layer exist | audit_records plus domain-specific histories | Tenant-scoped audit access policy exists; audit writers/consumers need mapping | Verify which configuration mutations emit audit records; add history UI with actor, timestamp, before/after and correlation; do not invent historical values for changes not recorded |
| Regional preferences | Not found in inspected Settings flow | No dedicated settings endpoint identified | Requires schema inspection before conclusion | Not established | Inspect organization schema and date/currency/timezone usage before adding fields; establish safe defaults and data migration plan |
| Profile completeness and setup progress | Not exposed | No dedicated completion workflow identified | Not established | Not established | Define progressive setup requirements and completeness based on usable capabilities, not mandatory industry templates |

## Direct code findings

### Current Settings UI

client/src/pages/Console.tsx currently:
- defines 14 capability keys in a static client-side array;
- loads profile name, capability state, and four comma-separated profile-configuration arrays plus operating_model_description;
- saves profile configuration and all 14 capability states through updateOrganizationContext;
- does not send any policies in the current Settings save payload;
- renders only Operating Profile and Team Capabilities in the Settings route;
- displays a notice that selecting a capability does not prove the workflow, external connection or service is configured or operational.

### Existing backend foundations

- server/src/routes/organizationContext.ts: tenant-resolved GET/PUT; organization.manage required for updates; capability and policy payloads accepted; writes delegated to an atomic server RPC.
- supabase/v2/migrations/040_operating_model_capabilities_and_policies.sql: operating profiles, business-model descriptors, capabilities and policies with RLS.
- supabase/v2/migrations/046_extensible_work_types.sql: removes the restrictive work-type enum/check constraint in favour of extensible text values.
- supabase/v2/migrations/045_operational_audit_layer.sql: tenant-scoped audit records.
- supabase/v2/migrations/060_canonical_membership_role_authorization.sql and related authorization migrations: canonical membership-role permission model.
- server/src/routes/onboarding.ts: organization discovery/creation, ownership transfer and invitation acceptance; invitation management itself is server-side.
- server/src/services/trustedConnectorRegistry.ts, server/src/routes/integrationIngress.ts, migration 070 and integration migrations 067–069: trusted connector resolution and durable event ingress foundations.
- server/src/routes/ellie.ts, server/src/routes/agentApprovals.ts, Ellie learning services and migrations: permission-scoped intelligence, governed knowledge, proposals and approval paths.
- Notification migrations 115–117 and their tests: verified-event notification/outbox foundations.

## Important limitations and risks discovered

1. **The current Settings save operation does not expose policies.** The API accepts policy updates, but the Console save payload sends only profile configuration and capabilities. The policy inventory and enforcement map must precede any UI.
2. **Capability configuration is preserved but not meaningfully editable.** The current UI reuses existing configuration objects and sends them back; it does not provide capability-specific forms.
3. **The capability list is static and narrower than the extensible work model.** The product must distinguish capability catalog, organisation enablement, configuration readiness and actual operational evidence.
4. **The operating profile is structurally shallow.** Comma-separated values are not sufficient for relationships, ownership, service delivery steps, hand-offs or multiple distinct activities.
5. **The generic connector ingress is not BYOT completion.** The connector registry is server-only, and the protocol documentation explicitly says provider-specific adapters and credential issuance/rotation UI do not exist.
6. **Invitation acceptance is not a complete member-management UI.** The route inventory shows acceptance, discovery and ownership transfer, but a complete organisation-admin invitation lifecycle needs to be verified and surfaced.
7. **Ellie settings must not become a second authorization system.** Configuration can express preferences and delegation policy; the tenant resolver, permission checks, action authorization and approval controls remain authoritative.
8. **Audit schema does not prove configuration audit completeness.** Each settings mutation must be checked for a durable before/after record and actor/correlation provenance.
9. **Production state is not established by this repository audit.** This report describes code and migrations on main; it does not assert that every migration is applied to the canonical production database or that every integration is live.

## Recommended implementation sequence

### Phase 0 — Complete the inventory before schema changes
1. Inspect organization, operating profile, capability, policy, membership, invitation, work type, connector, notification and audit schemas on canonical main.
2. Enumerate every policy key and identify its runtime consumer, default, owner and enforcement test.
3. Map every Settings mutation to the atomic RPC, RLS, tenant resolver, audit record and test.
4. Confirm production migration state separately; do not apply migrations as part of this audit.

### Phase 1 — Complete organisation and operating context
1. Organisation identity and regional profile, reusing existing columns where possible.
2. Structured operating activities, services, customer relationships, partners and hand-offs.
3. Capability catalog, configuration and readiness model.
4. Typed policy controls only for policies with verified runtime enforcement.
5. Progressive setup/completeness view.

### Phase 2 — Accountability and work semantics
1. Member and invitation administration.
2. Teams and operational responsibility assignments.
3. Configurable work-type metadata, ownership, priority/due rules and lifecycle semantics.
4. Typed optional relationships to customers, sites, assets, payments, projects and suppliers.
5. Preserve the distinction between operating responsibility and security permission.

### Phase 3 — Ellie governance and connections
1. Delegated authority policy UI mapped to existing action/approval enforcement.
2. Approver routing, separation of duties and escalation.
3. Connector provisioning, scopes, credential lifecycle, provider adapters and health.
4. Notification preferences and internal/external communication boundaries.
5. End-to-end evidence for each connector and automated action before marking operational.

### Phase 4 — Auditability and administration
1. Member/role/access administration.
2. Configuration change history with before/after values and actor provenance.
3. Connection and notification event history.
4. Configuration impact review and owner confirmation for consequential changes.

## Acceptance gates for every Settings section

- Tenant-scoped reads and writes; no cross-organisation data access.
- Server-side permission checks; no UI-only authorization.
- Validation and safe defaults; unknown keys rejected or explicitly versioned.
- Atomic persistence where multiple records change together.
- Audit event with actor, organization, timestamp, correlation and meaningful change details.
- Tests for authorized, unauthorized, cross-tenant, malformed, partial and rollback cases.
- UI clearly distinguishes configured, enabled, unavailable, connected, degraded and verified states.
- Mobile usability and accessible labels/keyboard interaction.
- No production migration, merge or deployment without the established release gates and explicit approval.

## Immediate next engineering deliverable

Create a typed policy/capability inventory and Settings information architecture based on the actual schema and runtime consumers. Then implement the first vertical slice: Organisation profile + structured operating model, reusing the existing organization-context transaction and adding only the smallest schema/API extension proven necessary.

**Decision:** Settings should become the organisation's control plane for operating context, capabilities, accountability, policies, connections and governed intelligence. It must not become a monolithic form, a generic workflow builder, or a way to bypass security authorization.
