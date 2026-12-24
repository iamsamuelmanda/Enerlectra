# Unified Workspace and Organisational Intelligence — Implementation Contract

**Status:** Implementation baseline  
**Scope:** Unified workspace, governed capability environment, canonical work/evidence/event flow and Ellie.

## Product invariant

Enerlectra has one application shell and one organisation context. Native business capabilities and connected-provider capabilities are presented inside the same workspace. Connections Centre administers provider relationships; it is not a separate place where operational work happens.

One intelligence engine interprets multiple organisation-specific operating models. An operating model describes how an organisation works; it does not grant capability, permission or execution authority.

## Runtime relationship

1. Organisation and operating model — declared activities, services, responsibilities, partners, dependencies, commercial arrangements and policies.
2. Unified workspace — the shared application shell and working surface for people and Ellie.
3. Connections and native capabilities — provider relationships plus implemented Enerlectra operations. A connection is not a capability; a selected capability is not proof of implementation.
4. Governed capability runtime — tenant identity, actor permissions, consent/scopes, capability readiness, provider adapters, native handlers, approvals and audit.
5. Work and operational records — durable work items, owners, status, dependencies, deadlines, customer/site/asset links and action attempts.
6. Evidence and events — append-only source observations, normalized events, provider provenance, native work history and execution receipts.
7. Ellie — permission-scoped perception and organisational reasoning over the operating model, enabled capabilities, work, events, evidence, blind spots and verified outcomes.
8. Orchestration — recommendations and authorised work through the same capability runtime, followed by execution receipts and independent verification.

## Activity sources

| Source | Canonical source record | Example |
|---|---|---|
| Workspace-initiated work | Native work/action history and execution records | An employee assigns a field visit or Ellie creates an approved follow-up |
| External provider activity | Authenticated integration inbox and provider source records | A customer message, payment status or monitored fault |
| Native Enerlectra operations | Work history and native domain state transitions | Work is assigned, started, completed or cancelled |
| Derived operational signals | Scheduled/rule evaluation over existing records | A deadline passes without a required response |

All sources preserve source identity, organisation, actor where known, occurrence/recording time, correlation, causation and evidence references. They must not be relabelled as provider events when they originate inside Enerlectra.

## Evidence semantics

- Connection: authenticated provider relationship and granted scopes.
- Capability: a specific implemented operation with an explicit access mode, readiness state, consent, permission and execution boundary.
- Work: an accountable unit of organisational activity.
- Observation: source evidence of something observed or received.
- Event: a normalized representation of a meaningful occurrence or state change.
- Execution receipt: durable record of an attempted action and its reported outcome.
- Verification: independent evidence that the intended outcome actually occurred.

A configured operating model is not evidence that a capability exists. A successful API call is not necessarily proof of the business outcome. Missing permission or missing ingestion is a blind spot, not evidence that nothing happened.

## Current implementation coverage

- Connected provider records are surfaced in the existing Console workspace under tenant, permission, consent, provider-scope and marketplace-readiness gates.
- External webhook activity is persisted through the trusted integration inbox and projected into observations/events.
- Native work lifecycle history is projected into observations/events by migration 140. New work creation, assignment, start, completion and cancellation can therefore enter the same event-trigger path.
- Ellie validates provider inbox provenance and native work-history provenance separately, and only loads linked work details when the actor has work.read.
- The default event-awareness plan remains observational and uses existing approval controls. This does not grant new provider write permissions.
- Historical work history is not backfilled by migration 140. Projection begins with new work-history rows after migration application.

## Explicit remaining boundaries

The current slice does not claim that every native capability is implemented, that every provider supports all operations, or that all external activity is ingested. Google Drive/Sheets and Microsoft 365 remain subject to their catalogue readiness. WhatsApp inbound visibility does not imply outbound messaging or complete history sync.

Migration 141 already materializes overdue-work signals into canonical observations/events and enqueues Ellie. It also projects action history, execution receipts, work-item evidence and independent verifications into the same evidence/event chain. The current derived-signal catalogue is deliberately limited to overdue work; customer-response SLAs, payment aging, asset telemetry thresholds and service-level breaches still require canonical source data and organisation-defined policies before they can be enabled.

The release gate remains code review, complete CI, migration validation on an isolated test database, tenant-isolation checks and explicit production release authorization.


## Execution, verification and derived-event closure (migration 141)

- New action-history rows are projected into canonical observations/events, including proposal, authorization and attempt outcomes. Attempt details are reloaded from the tenant-scoped action ledger.
- Immutable agent execution receipts become distinct execution-receipt events. A receipt is an executor report, not proof of the business outcome.
- Work-item evidence and independent verifications become separate evidence/event records. Verification detail remains protected by verification.read and the existing independent-verification contract.
- A durable operational-signal occurrence ledger records overdue work once per work-item/deadline pair. The existing agent worker materializes these signals under row locks and sends them through the same governed Ellie event-trigger plan.
- Ellie validates source-record type, source-record identity, event/observation linkage and tenant scope. Work/action details require work.read; verification details require verification.read.
- This first derived-signal materializer covers overdue work-item deadlines. Payment aging, SLA breaches, telemetry thresholds and customer-response windows require their own authoritative domain records and rules; they are not inferred from missing data.
- Provider write operations remain unavailable unless a concrete scope-checked adapter is implemented and registered. A provider connection alone never grants an execution capability.

## Governed capability invocation contract (v1)

- User and agent requests that name a capability operation are resolved by the server-side `capabilityInvocationRegistry`; callers cannot supply an arbitrary adapter, provider URL or handler.
- The initial registered operation is `enerlectra.work / create_follow_up`. It maps to the existing `CREATE_FOLLOW_UP_WORK_ITEM` Action with the `OPERATIONAL` consequence class and requires `work.execute` in addition to the route's existing `action.create` permission. Its target payload is validated against a bounded server-owned schema, and the exact capability/operation/version binding is persisted in Action metadata. Direct Action-type requests cannot bypass that binding; Ellie validates the same binding before invoking the registered adapter.
- The resulting Action remains attached to an organisation-scoped work item and continues through the existing authorization, approval, lease-fenced attempt, immutable receipt, canonical event and independent verification lifecycle.
- The worker adapter registry resolves the same canonical Action type. An unregistered Action type or consequence-class mismatch fails closed.
- This is a deliberately narrow first contract, not a claim that provider writes are implemented. Google Drive/Sheets writes, WhatsApp outbound messaging and Microsoft 365 writes remain unavailable until a concrete provider adapter, granted provider scope, tenant authorization, idempotency strategy and live provider verification are registered.
- The legacy Action API shape remains compatible. New capability-aware callers should submit `capabilityKey` and `operationKey`; the server derives the Action type and consequence class rather than trusting client-supplied values.


- Migration 143 keeps native and derived events compatible with organisation-authored exact event plans (1–30 bounded steps), while requiring a preceding REQUEST_APPROVAL step before any EXECUTE_ACTION. The default observational rule is not an execution grant.


## Connected-provider operational activity (migration 144)

- Provider-backed communication messages, mobile-money collection status, reconciliation-case status and integration sync lifecycle now produce append-only connected-activity occurrences.
- Each occurrence preserves tenant, connection, connector key, provider key, source table, source record, state transition, correlation and occurrence time. It projects to an observation/event and uses connector-specific event rules before global exact/wildcard defaults.
- Message bodies are not copied into the event payload; Ellie reloads the underlying message only with communication.read. Mobile-money, reconciliation and sync details are limited to organization.read. Provider connection history is tenant-checked and credentials are never selected.
- Webhook inbox events remain a separate trusted ingress source. This new projection covers operational records created or updated by provider synchronisation and internal integration workflows, avoiding the assumption that every provider change arrives as a webhook.


- Migration 145 also projects provider source-record creation and payload-hash changes produced by polling/synchronisation. This covers provider data changes that do not arrive as webhooks. Specialised WhatsApp message and mobile-money collection tables remain the authoritative event sources for those records, avoiding duplicate projections.


## Workspace presentation and access boundaries

- The Console Home surface presents native capabilities and connected-provider capabilities in one inventory. Each entry distinguishes configuration enabled state, implementation readiness, actor authorization and supported/missing workflows.
- Provider connections are listed separately from provider capabilities. A connection can exist while no supported capability is usable; this is represented as a readiness gap rather than fabricated availability.
- Connection status is visible only with `organization.read` or `communication.read`. Without those permissions, the inventory marks connection visibility as restricted instead of implying that no connections exist.
- Connected-provider entries currently expose read capabilities only. They do not imply outbound messaging, write scopes, full history sync or unsupported Drive/Sheets operations.

## Governed execution contract

- Native and Ellie-initiated actions use the existing `actions` ledger, approval controls, `action_attempts`, durable `agent_execution_receipts` and `verifications` records. The adapter registry is the dispatcher; action type alone does not grant authority.
- An execution receipt records the executor-reported result. A separate verification record is required to establish the business outcome. Cancellation before execution does not fabricate a start timestamp.
- Provider writes are not exposed merely because a provider connection or read capability exists. A provider write operation must have an implemented adapter, granted provider scope, tenant/actor permission, approval where required, a durable attempt/receipt and outcome verification.

## Current derived-signal coverage

- `WORK_ITEM_DEADLINE_OVERDUE` is materialized from active, overdue work items with a stable idempotency key that includes the due-time version.
- Other derived signals (customer response SLAs, payment aging, asset telemetry thresholds and service-level breaches) are not fabricated. They require a canonical source record and an organisation-defined policy/threshold before they can be materialized.


- Migration 149 corrects tenant aggregate purge semantics for append-only execution and schedule evidence. The organization delete trigger's transaction-local tenant marker is the authority for cascade deletion; direct updates/deletes remain rejected. This is required for deterministic isolated-test cleanup without weakening the evidence immutability contract.

- Migration 150 removes the function-level `search_path` override from the security-definer tenant-purge marker trigger. The marker must remain transaction-local after the BEFORE DELETE trigger returns so append-only evidence cascades can recognise an explicit organization aggregate purge. All referenced functions remain schema-qualified.
