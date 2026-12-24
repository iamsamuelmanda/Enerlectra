# Enerlectra Organisation Configuration Model — Domain Contract

**Date:** 9 November 2026. **Status:** Proposed contract for repository reconciliation; not a schema migration instruction.

## 1. Purpose

Organisation configuration describes how a business chooses to use Enerlectra and coordinate work. It must not substitute for authorisation or force the business into a fixed solar/EPC/mini-grid template. The platform supplies shared primitives; the organisation configures language, capabilities and operating rules.

## 2. Four distinct concerns

**Business context:** descriptive facts such as services, activities, operating model(s), sites, customer groups and external systems. Context helps Ellie interpret but does not grant permissions.

**Enabled capabilities:** product capabilities the organisation has chosen and is entitled/ready to use. A capability is enabled only when functionality, permissions and dependencies exist. A flag alone is not proof of a working capability.

**Operating definitions:** organisation-specific work types, terminology, lifecycle labels, defaults, routing and relevant relationships.

**Security and delegated authority:** who can see, assign, execute, approve, verify and administer. Enforced server-side; cannot be overridden by industry labels or Ellie suggestions.

## 3. Conceptual configuration entities

- Organisation profile: identity, description, operating locations and business context.
- Business activity/service: what the organisation sells, delivers, operates or supports.
- Capability enablement: platform capability key, state, activation date, dependencies and readiness/entitlement.
- Work type definition: organisation label, semantic category, defaults and lifecycle policy.
- Terminology preference: display labels; stable internal semantics remain unchanged.
- Team/responsibility mapping: team, member, responsibility and routing defaults.
- Operating policy: due-date, escalation, approval, verification and automation rules.
- Delegation grant: specific action, scope, limits, expiry and approver; distinct from role membership.
- Integration connection: provider, organisation binding, scopes, credential reference, health and permitted data/actions.
- Configuration revision: actor, change, time, reason, approval and effective version.

These are conceptual boundaries, not a mandate to create ten tables. Existing primitives may already implement them.

## 4. Capability catalogue

A platform-owned catalogue defines supported capability keys and dependencies. Organisations select from it; do not create arbitrary tenant keys the application cannot execute.

Illustrative areas: customer relationships/support; money/payment visibility/collections; inventory/resources; maintenance/service; projects/delivery; people/assignment/approvals; Ellie/organisational intelligence. This list is non-exhaustive and optional. A business can enable one area without adopting an industry template.

## 5. Work type configuration

An organisation can call work types “collection call”, “token investigation”, “site inspection”, “stock count” or use its own terminology. Each maps to a stable platform semantic category.

Configurable attributes may include label/description/category, allowed origins, default priority/due policy, default team/owner, allowed transitions, relevant linked-record types, required evidence/verification, approval requirements and permitted automation.

Validate transitions and references server-side. Hiding UI controls is not security.

## 6. Progressive setup

Start with identity, key activities and the first workflow the business wants to coordinate. Ask only what is required to operate that workflow safely. Offer editable examples, never mandatory templates. Add capabilities/work types/teams when needed. Show unavailable capabilities honestly. Ellie may draft a proposal but owner reviews and confirms consequential changes. Preserve versions and change history.

## 7. Invariants

1. Business model is descriptive, not authorisation.
2. Capability enablement is not permission.
3. Role membership is not unlimited delegated authority.
4. Labels cannot redefine lifecycle/security semantics.
5. Ellie cannot create executable actions by suggestion alone.
6. Integration credentials/scopes are secret and narrowly scoped.
7. Configuration changes are organisation-scoped, authorised and audited.
8. Routing, approval, financial action and external communication changes require appropriate confirmation.
9. Disabled capabilities do not block unrelated capabilities or existing records.
10. Removing a capability does not delete history; define read-only/archive behaviour.

## 8. Ellie-assisted configuration

Ellie may ask the owner to describe the business/tools, extract candidate services/capabilities/work types/teams/terminology/rules, identify gaps, explain effects, present assumptions and a reviewable proposal, apply only after authorised confirmation, then verify what is actually active.

Ellie must not infer authority from job titles, grant herself permissions, connect external accounts without consent or silently enable unavailable functionality.

## 9. Repository reconciliation

Inspect organisation profile/operating profile, business-model classifications, capability/feature flags, work-type definitions/status policies, memberships/roles/permissions/grants, approval/delegation, integration registry/credential storage/health, audit/config history and client setup/settings.

For each primitive record current semantics, owner, RLS, server enforcement, callers, UI usage, tests and gaps. Identify overlap before adding tables.

## 10. Acceptance tests

Two organisations can configure different capabilities and labels on one platform; changes remain isolated; business-model labels do not grant/remove permissions; capability flags do not bypass authorisation; disabled areas do not block unrelated work; work types can vary defaults/evidence without changing security semantics; Ellie cannot apply consequential changes without confirmation; changes are audited; removal preserves history; and a configured workflow works end-to-end rather than merely displaying a flag.
