# Security control baseline — 20 November 2026

## Scope and evidence

This assessment was performed against the canonical Supabase project `enerlectra-v2` and the GitLab `main` branch. It is an engineering baseline, not a penetration test, independent audit, or SOC 2 attestation.

## Confirmed production controls

- Seven roles, thirty permissions, and ninety-six role-permission assignments are present.
- The canonical multi-role membership model uses `membership_roles`.
- Every inspected public base table has Row-Level Security enabled.
- Core operational, customer, integration, and agent-runtime tables have FORCE ROW LEVEL SECURITY enabled.
- Tenant identity is carried through `organization_id`, active membership checks, tenant-scoped queries, and composite tenant foreign keys.
- The audit table records organization, actor, action, resource, outcome, reason, correlation identifier, metadata, and event time.

## Gaps confirmed in production

- There is no dedicated `teams` table or team-membership authorization dimension.
- There is no dedicated data-classification catalogue or classification-aware policy dimension.
- The live `audit_records` SELECT policy permits any active organization member; it does not enforce the existing `audit.read` permission.
- Audit records have no mutation trigger. The `service_role` has UPDATE, DELETE, and TRUNCATE privileges on the table.
- Audit rows do not have first-class source, request ID, source IP, or user-agent columns.
- Eleven RLS-enabled public tables were not configured with FORCE ROW LEVEL SECURITY at the time of inspection. Some are authorization/catalogue or identity tables; each requires an explicit owner/bypass review rather than blanket alteration.
- The live migration history reports migration 150 while `main` contains migrations 151–155. These later migrations must be reconciled through the release pipeline before migration 156 is applied.

## Changes in this workstream

Migration 156 tightens audit reads to require both active membership and `audit.read`, makes audit rows append-only, and permits deletion only through the existing transaction-local tenant aggregate purge marker. It also adds first-class request provenance fields. The API tenant context carries source IP and user-agent values where the request handler can safely obtain them; system-originated records may leave them null.

## Remaining work

1. Implement team/department scope only after approving the model in [Team and data-classification authorization design](TEAM_AND_DATA_CLASSIFICATION_AUTHORIZATION_DESIGN.md).
2. Implement data classification and policy evaluation only after approving labels, inheritance, defaults, and downgrade rules.
3. Expand audit event coverage: current application instrumentation does not yet prove that every sensitive read, denied request, export, or privileged operation is recorded.
4. Review every non-FORCE-RLS table and every SECURITY DEFINER/service-role path individually.
5. Expand live cross-tenant tests to cover reads, writes, exports, integrations, storage objects, audit records, and privileged worker paths.
6. Define audit retention, export, legal hold, and tenant-erasure policy. The tenant aggregate purge exception must be consistent with those decisions.
7. Run production acceptance tests after migrations 151–155 and this migration are reconciled. Do not describe the platform as SOC 2 compliant based on these engineering controls alone.
