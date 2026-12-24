# Settings policy and capability inventory

**Date:** 13 November 2026  
**Repository baseline:** `main`  
**Purpose:** Record verified runtime contracts before expanding the Settings UI.

## Executive finding

The organisation-context persistence contract already exists. Settings should extend that contract and its consumers, not create another configuration API or table family.

The current Settings screen is materially incomplete:
- It saves profile configuration and 14 hard-coded capability switches.
- It does not send `policies`, although the API and database RPC accept them.
- Its operating activities, customer segments, service responsibilities and payment models are represented as comma-separated strings in profile JSON.
- It cannot express capability-specific configuration, ownership, workflow readiness, connector health or policy controls.
- The screen's own warning correctly distinguishes a selected capability from an operational workflow or service.

## Verified persistence and authorization contract

| Layer | Verified behaviour | Consequence for Settings |
|---|---|---|
| UI | `client/src/pages/Console.tsx` loads profile name, profile JSON, enabled capabilities and capability configuration. Save sends profile name/configuration and capability rows. | Add UI incrementally against this existing API. Preserve unknown profile JSON keys when editing. |
| API | `server/src/routes/organizationContext.ts` resolves tenant context from the bearer token and organization header; checks `organization.manage`; validates capability keys/status and policy keys; calls the server RPC. | Keep tenant resolution and permission checks server-side. Do not expose direct table writes. |
| Tenant context | `server/src/platform/tenant/resolver.ts` reads active profile, capabilities and active policies for the resolved organization. Only capability rows with status `ENABLED` enter the planner-facing enabled-capability list. | Treat `ENABLED`, `CONFIGURED` and operational health as distinct states. The current resolver does not expose CONFIGURED rows as enabled capabilities. |
| Database | Migration 106 defines the current RPC signature: organization, actor, profile name, profile configuration, capabilities, policies, correlation ID. The RPC validates active membership and `organization.manage`, writes context and inserts an audit record in one transaction. | Reuse this atomic contract. Do not add a second persistence path. |
| Audit | The RPC inserts `ORGANIZATION_CONTEXT_UPDATED` with actor, correlation ID, profile resource, capabilities and policy key names. It does not record a before/after diff; policy values are not included in metadata. | Audit visibility exists, but change-level before/after history and safe value redaction remain a gap to evaluate. |
| RLS | Migration 040 grants member reads and `organization.manage` mutation policies. Migration 048 separates insert/update/delete policies to avoid duplicate permissive SELECT policy evaluation. RPC execution is revoked from public/anon/authenticated and granted to service_role. | UI configuration must never imply actor authority. Keep service-role RPC behind the authenticated API. |

## Capability inventory

The Settings UI hard-codes these 14 keys:

| Capability key | UI label | Current planner/runtime evidence |
|---|---|---|
| `CUSTOMER_MANAGEMENT` | Customer management | Present in UI capability list; no capability-specific settings form in this screen. |
| `SITE_MANAGEMENT` | Sites & assets | Present in UI capability list; no capability-specific settings form in this screen. |
| `INSTALLATION` | Installation | Present in UI capability list; no capability-specific settings form in this screen. |
| `COMMISSIONING` | Commissioning | Present in UI capability list; no capability-specific settings form in this screen. |
| `WARRANTY` | Warranty | Present in UI capability list; no capability-specific settings form in this screen. |
| `MAINTENANCE` | Maintenance | Explicit planner route for INSPECT and REPAIR work. |
| `FIELD_SERVICE` | Field service | Explicit planner route for VISIT_SITE work. |
| `PAYMENT_RECONCILIATION` | Payment reconciliation | Explicit planner route for RECONCILE_PAYMENT work. |
| `COLLECTIONS` | Collections | Present in UI capability list; no capability-specific settings form in this screen. |
| `CUSTOMER_SUPPORT` | Customer support | Explicit planner route for CONTACT_CUSTOMER work. |
| `REMOTE_SERVICE` | Remote service | Present in UI capability list; no capability-specific settings form in this screen. |
| `MONITORING` | Monitoring | Present in UI capability list; no capability-specific settings form in this screen. |
| `CONTRACT_MANAGEMENT` | Contract management | Present in UI capability list; no capability-specific settings form in this screen. |
| `PORTFOLIO_REPORTING` | Portfolio reporting | Present in UI capability list; no capability-specific settings form in this screen. |

The planner in `server/src/services/operatingModelPlanner.ts` currently has explicit routes for `FIELD_SERVICE`, `MAINTENANCE`, `CUSTOMER_SUPPORT`, `PAYMENT_RECONCILIATION` and `EXTERNAL_ESCALATION`. The last key is not one of the 14 visible switches. Unknown work types fail to a human-review task. A missing required capability also routes to organisational review; the planner does not authorise execution.

Do not present the remaining visible switches as fully operational merely because they can be enabled. Each requires a capability-specific readiness contract and a real workflow/connection test before the UI can claim configured or operational.

## Policy inventory

The database schema defines generic `organization_policies(policy_key, value, status, effective_from, effective_to)`. Migration 106's RPC accepts policy rows and writes active policy values. The tenant resolver loads active, non-expired policies into `operatingContext.policies`.

Repository-wide search for `policy_key` and `operatingContext.policies` found these uses:

| Consumer | Observed use | Is it enforcement? |
|---|---|---|
| `server/src/platform/tenant/resolver.ts` | Loads active policy key/value pairs into tenant context. | No; context hydration only. |
| `server/src/platform/intelligence/ellie-context-builder.ts` | Includes policy values in Ellie's organisational context. | Not itself. Any policy-specific decision must be verified in downstream logic. |
| `server/src/routes/agentEventTriggers.ts` | Snapshots policies into the operating context stored with event-trigger rules. | No general policy enforcement demonstrated by this snapshot. |
| `server/src/routes/agentScheduleTriggers.ts` | Snapshots policies into scheduled-trigger rules. | No general policy enforcement demonstrated by this snapshot. |
| `server/src/services/operationalRecommendation.ts` | Records policy key names as recommendation context metadata. | No; the observed use records keys, not policy-driven enforcement. |

The tenant-context test uses `fault_escalation_hours: 24` as a fixture. This proves generic policy transport through the resolver, not a verified runtime consumer that applies that threshold.

**Conclusion:** no production policy key should be exposed as a user-configurable control until its value schema, default, consumer, enforcement point, authorization implications and tests have been traced end to end. Do not invent policy keys or expose arbitrary JSON editing.

## Operating profile

Migration 106 explicitly retires the business-model taxonomy and drops `operating_model_business_models`. The platform direction is capability-led and organisation-specific: each organisation owns its operating model. Do not reintroduce fixed industry/business-model categories as required setup.

Current profile JSON keys populated by Settings:
- `operating_model_description`
- `business_activities`
- `customer_segments`
- `service_responsibilities`
- `payment_models`

The four list fields are arrays in persistence but comma-separated text in the UI. They are a first increment only, not a complete operating model. A future structured operating model should support multiple activities, services, responsibilities, accountable owners, hand-offs and custom terminology without forcing a universal template.

## Confirmed defects and implementation implications

1. **Policies are silently omitted by the current Settings save.** The API accepts them, but the UI does not submit any. Keep the policy section hidden until concrete, enforced policies are proven.
2. **Capability readiness is under-modelled in the UI.** The schema supports `ENABLED`, `DISABLED` and `CONFIGURED`, but the UI toggles only ENABLED/DISABLED. Do not conflate CONFIGURED with operational verification.
3. **Disabled capability timestamp integrity required a repair.** Migration 114 records that `enabled_at` is NOT NULL and corrects the migration-106 RPC's disabled-state write. Preserve this invariant in future changes.
4. **Audit is atomic but not a before/after diff.** Current audit metadata captures capability payload and policy key names; it does not provide a complete configuration-change history.
5. **The RPC upserts submitted capabilities but does not delete omitted capability rows.** The current UI submits the complete 14-key list. New clients must preserve that contract or explicitly define patch semantics before changing it.
6. **Policy upsert updates the active value or inserts a new row.** It does not define a typed schema, policy retirement workflow or per-policy enforcement contract.
7. **Profile JSON is flexible but weakly typed.** Avoid a schema migration until the organisation profile and structured operating-model requirements are reconciled with existing consumers.

## Next implementation sequence

1. Complete exact consumer tracing for capability keys and any policy-specific branches; add focused tests where enforcement exists but is undocumented.
2. Define a typed, versioned Settings contract over the existing profile/capability API. Keep security permissions outside it.
3. Implement the Organisation profile and structured operating-model editing as the first UI slice, preserving custom/hybrid models and existing JSON keys.
4. Add tests for tenant isolation, `organization.manage`, preservation of unedited configuration, capability status semantics, atomic audit and backward compatibility.
5. Implement People & Teams only after invitation lifecycle and role/permission administration contracts are verified.
6. Implement work-management rules only where the existing runtime has enforceable semantics.
7. Add Ellie delegation controls only when each control maps to a server-enforced limit/approval path.
8. Add BYOT connections only with provider-native credential lifecycle, scopes, health, event provenance and revocation—not merely connector registry rows.

No production migration, production deployment or merge is authorised by this inventory.
