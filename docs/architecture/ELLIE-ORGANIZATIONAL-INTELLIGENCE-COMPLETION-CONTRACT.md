# Ellie Organisational Intelligence — Completion Contract

**Status:** Implemented as a permission-scoped, explainable context projection. Production effectiveness remains subject to live evidence and end-to-end validation.

## Purpose

Ellie must learn what an organisation has demonstrated, not merely retain statements made by people. The organisational intelligence view combines canonical organisation configuration, permission-scoped operational posture, source observations, normalized events, action outcomes and governed knowledge claims.

## Epistemic model

- **Canonical configuration:** active organisation profile, enabled capabilities, capability configuration and policies. Configuration describes intended operation; it is not proof that a workflow is actually used.
- **Observations:** append-only source evidence received from people, devices or integrations, retaining source, observed time, received time and correlation.
- **Events:** normalized records of things Enerlectra recognizes as having happened, linked to source observations where available.
- **Operational posture:** permission-scoped aggregates of customers, sites, assets, situations, work and actions. Missing permission means unknown, not zero.
- **Knowledge claims:** tenant-scoped claims with evidence references, resource scope, confidence, evidence strength, occurrence count, validity and contradiction state.
- **Outcomes:** verified case-level learning. An outcome is not automatically a procedure or repeated organisational pattern.
- **Patterns:** promoted only through the existing controlled knowledge-promotion operation and its provenance, repetition, confidence and contradiction thresholds.

## Runtime behaviour

`GET /api/intelligence/ellie/organization` returns the compiled organisational intelligence view for the authenticated active organisation. The route requires `recommendation.read`; each source query is additionally gated by its own read permission. The same compiled view is included in the canonical context supplied to Ellie during inference.

The view reports organisation profile and capabilities, operational posture, observation/event/action-result coverage, knowledge claims by epistemic class, contested claims and explicit unknowns.

Observation/event payloads are not passed wholesale to the model. The digest includes bounded summaries, timestamps, source and correlation provenance. Resource identifiers are exposed only when the actor also has permission to read that resource class.

## Safety invariants

1. All data is scoped to the active organisation selected by the authenticated tenant resolver.
2. The service-role database client is never treated as an authorization boundary; every source query checks resolved actor permissions.
3. Missing permissions and empty evidence windows are disclosed as blind spots, not converted into negative facts.
4. Raw observations are evidence, not verified domain state.
5. Counter-evidence marks a claim contested; it is not silently discarded.
6. OUTCOME knowledge remains case-level; it is not presented as organisational doctrine.
7. Recommendations do not grant permissions or execute actions.
8. Existing controlled promotion and verified-outcome learning remain the only paths to durable organisational pattern learning.

## Acceptance scenarios

- Observations and events appear with source/time provenance.
- Actors without observation/event read permission receive an explicit blind spot and no source records from those tables.
- Actors without customer/site/asset read permission do not receive those resource identifiers from observation/event references.
- Memories with counter-evidence are surfaced as contested.
- OUTCOME remains distinct from PATTERN.
- Missing profile or source evidence is reported as unknown/incomplete, not interpreted as no business activity.
- Model evidence references must exist in the compiled canonical context.

## Verification boundary

This is a backend intelligence projection and inference-context enhancement. It does not claim every external system is connected, all unstructured files or communications are ingested, or every workflow is autonomously understood. Those require connector-specific intake and live end-to-end validation.


## Durable initiative register — first implementation slice

Migration 167 adds a tenant-scoped initiative register and append-only initiative history. Each detected situation or independent work item is represented by a stable, deduplicated initiative with source identity, evidence references, priority, current next action, review time and lifecycle state. Initiative detection runs from the existing operational analysis/planning worker and persists to the register. The tenant-scoped read API is `GET /api/intelligence/ellie/initiatives`, protected by the active tenant resolver and `recommendation.read`; source kinds and evidence are filtered by the caller's resource permissions.

This is a durable initiative queue foundation with a governed lifecycle and recurring-review entry point. `PATCH /api/intelligence/ellie/initiatives/:initiativeId` supports permission-gated assignment and constrained status transitions; assignees must be active members of the same organisation. Terminal transitions are audited by the append-only history trigger. `POST /api/intelligence/ellie/monitoring` enables, adjusts or disables one recurring organisation review schedule at 1-hour, 6-hour or 24-hour intervals. The schedule is bound to the authenticated actor and trusted operating-context snapshot; its fixed observe → analyse → plan → approval sequence is materialized by the durable scheduler. The schedule is tenant-scoped and idempotently identified by a partial unique index. These changes establish recurring detection and human-governed lifecycle control, but do not yet establish unrestricted dynamic decomposition, multi-agent delegation, broad external-system adapters, or independently verified automatic closure. The system still requires full authenticated end-to-end validation before production release.
