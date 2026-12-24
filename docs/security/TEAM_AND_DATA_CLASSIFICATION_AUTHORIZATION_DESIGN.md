# Team and data-classification authorization design

**Status:** Proposed design — not implemented in production.

## Existing authorization contract

Enerlectra already has an organization boundary, active actor and membership checks, multi-role assignments through `membership_roles`, and action permissions such as `customer.read`, `work.execute`, and `audit.read`.

These controls remain the mandatory first gates. Team membership or data classification must never independently grant access.

## Authorization decision

For a human request, the intended decision is:

1. Verify the authenticated identity and active actor.
2. Resolve exactly one active organization membership.
3. Resolve the membership's canonical role assignments.
4. Require the permission for the requested action and resource type.
5. If the resource is team-scoped, require active membership in its owning team or a separately granted cross-team permission.
6. Enforce the resource's data classification against the actor's effective classification clearance.
7. Apply the resource's tenant boundary and return only rows permitted by the same rules.

A failed or missing authorization dimension must fail closed for resources explicitly marked as team-scoped or classified. Team membership must not bypass the action permission; an OWNER role must not silently bypass a restricted classification unless an explicit, audited break-glass policy is approved.

## Team scope

Proposed organization-scoped entities:

- `teams`: organization ID, stable key, name, status, parent team (optional), timestamps.
- `team_memberships`: team ID, organization membership ID, status, effective dates, assigned-by actor.
- Resource ownership: explicit team assignment on supported operational resources, beginning with work items and then expanding only where the product requires it.

Rules:

- A person must have an active organization membership before they can be a team member.
- A team and its membership must belong to the same organization.
- A resource's `team_id` must resolve inside the same organization.
- Team membership narrows access to team-scoped records; it does not add role permissions.
- Cross-team visibility and team administration require explicit permissions.
- Unassigned legacy resources retain the existing organization-scoped policy until a reviewed migration assigns team ownership. New team-scoped resource types must define their unassigned-record behavior before release.

## Data classification

Proposed baseline labels, subject to product/legal review:

- `PUBLIC`: approved for public disclosure.
- `INTERNAL`: ordinary organization operational information.
- `CONFIDENTIAL`: customer, commercial, personnel, or business-sensitive information.
- `RESTRICTED`: credentials, regulated personal information, financial account data, or other exceptionally sensitive records.

The classification policy must define:

- A default classification for every resource type.
- Whether classification inherits from a parent record and how overrides are approved.
- Role-based classification clearance.
- Whether classification can be downgraded, by whom, and with what evidence.
- Export, integration, search, notification, analytics, and Ellie retrieval behavior.
- Retention, legal hold, and deletion requirements.

Unknown classification must not be treated as PUBLIC. The final default and inheritance rules require an explicit product/security decision before schema rollout.

## Implementation sequence

1. Approve the classification vocabulary, defaults, and inheritance model.
2. Add tenant-scoped team and team-membership tables with same-tenant constraints and RLS.
3. Add team administration and membership lifecycle RPCs; prohibit direct privilege-escalating writes.
4. Add team scope to one resource family (recommended: work items) and prove cross-team denial/authorized sharing.
5. Add classification metadata and role-clearance policy for the same resource family.
6. Centralize policy evaluation so REST endpoints, database RPCs, exports, integrations, search, and Ellie use the same decision contract.
7. Expand live tests for same-tenant/different-team, cross-tenant, inactive membership, unknown classification, downgraded classification, export, and service-role paths.

## Release gates

- No team or classification check may be skipped by a service-role route without a documented machine-principal scope.
- No client-supplied organization/team ID is trusted as authorization evidence.
- Every policy change has negative tests proving denial as well as positive tests proving intended access.
- Migrations are applied to the isolated test project first, then reconciled with canonical production migration history.
- Team and classification support is not advertised as implemented until the live acceptance suite passes.
