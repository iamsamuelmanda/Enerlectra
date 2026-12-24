# Enerlectra Agentic Energy Business Operating System — Architecture Review

**Review date:** 4 November 2026  
**Repository:** `iamsamuelmanda/Enerlectra`  
**Reviewed ref:** `main`  
**Review type:** Evidence-based architecture assessment; no production code or database changes  
**Product direction:** One Enerlectra. Multiple energy operating models. Continuous, governed operational agency.

---

## 1. Executive assessment

Enerlectra has a credible foundation for an organization-scoped operational platform. The current V2 implementation already contains important primitives for customers, sites, assets, observations, events, situations, work items, recommendations, actions, execution attempts, verification, operating-model configuration, tenant authorization and evidence-backed organizational learning.

However, the current implementation is **not yet an agentic operating system that continuously manages an energy business**.

The principal gap is not simply the absence of a cheaper language model. It is the missing operational connective tissue between fragmented business systems and the platform's existing operational kernel:

1. External business signals are not yet reliably ingested into the canonical V2 model.
2. Several interview-critical business processes are represented only as generic context or capability labels, not complete domain workflows.
3. Work and action records exist, but a persistent agent runtime does not continuously plan, coordinate, execute, recover and verify operational work.
4. Ellie is currently an on-demand recommendation generator, not a continuously operating organisation-level agent.
5. The PWA console is a useful operational foundation, but it is not yet the control plane for integrations, delegated work, exceptions, approvals and agent supervision.

**Overall judgement:** strong security and operational primitives; partial workflow execution; weak live integration coverage; no demonstrated continuous agent loop. The next phase should connect and extend the existing kernel rather than replace it.

## 2. Research basis: what the interviews require the architecture to solve

The interview findings describe operational fragmentation, not a lack of dashboards.

| Interviewed operator / context | Observed fragmentation and operational consequence | Architectural requirement |
|---|---|---|
| MK Energy Solutions | Sales arrive through referrals and online channels; customer communication spans WhatsApp, email and phone; instalments use bank/cash processes; inventory is tracked in Excel; sales are logged manually; monthly reconciliation and physical counts are required; exchanges/returns create extra work. | Customer and sales lifecycle, order/instalment evidence, inventory movements, returns/exchanges, communication history and reconciliation must connect to the same customer and operational case. |
| Renwasol | Payment → Primenet → PayGo token → delivery/access is a multi-party chain. Outages, invalid tokens and synchronisation/vendor communication failures create unresolved customer service. Support capacity is overloaded; customers may wait a long time for resolution. | Correlated payment/service events, provider hand-offs, idempotent exception handling, customer status visibility, escalation timers and verified restoration. |
| DS Solar | Battery faults, overloads and installation issues are diagnosed through WhatsApp, video calls and site visits. Staff manually coordinate diagnosis and field response. | Structured fault intake, asset/install/warranty context, technician triage, field work, evidence capture and verified resolution. |
| Solar Move Africa | Monitoring exists for production/consumption, but support intake and routing remain fragmented. Excel/manual inventory and payment follow-ups persist. A pump sizing/return case involved uncertain installation responsibility, warranty ambiguity, referral between staff, physical inspection, disputed responsibility and replacement. | Monitoring-to-case correlation, product/order/inventory lifecycle, warranty and installation provenance, responsibility assignment, field investigation and return/replacement workflows. |
| Switch ACDC | Enquiries, installations and after-sales support rely on phone, WhatsApp and manual records. | A connected customer journey from enquiry to installation and after-sales service, with channel history and accountable ownership. |
| Boarding-house/property managers | Payment visibility, reconciliation, disputes and accountability are recurring concerns. | Payment evidence, account/service linkage, reconciliation exceptions, dispute handling and auditable resolution. |

A reported example placed one failed-token investigation at approximately 20 minutes. This is an interview-derived example, not a validated platform-wide baseline. The earlier research did not establish reliable aggregate cost or time savings. Pilot instrumentation must measure those baselines before marketing quantified ROI.

### The common operating problem

The operator or support person currently acts as the integration layer:

**signal arrives → staff locate the customer/system → search across tools → reconstruct context → decide responsibility → contact another person/provider → assign work → follow up → confirm outcome → update records.**

Enerlectra should progressively automate this coordination burden while preserving the source evidence and the authority of the organisation.

## 3. Current architecture observed in `main`

### 3.1 Platform and tenancy foundation — implemented foundation

Evidence inspected:
- `docs/v2/V2-Domain-and-Tenancy-Blueprint.md`
- `docs/v2/V2-Cross-Slice-Architecture-Review-and-Schema-Freeze.md`
- `server/src/platform/tenant/resolver.ts`
- `server/src/platform/tenant/context.ts`
- `supabase/v2/migrations/001_foundation.sql` onward

The architecture correctly treats an organisation as the tenant boundary; Actor, Customer and Organisation are distinct; business models are configuration rather than separate products; capabilities do not grant actor permissions; and tenant context must be trusted across API, integrations, background work and intelligence retrieval.

The migration history includes explicit work on RLS, actor/membership integrity, work, action execution, verification, operating-model capabilities, organisational learning and Ellie authorisation. This is a substantial foundation and should be preserved.

### 3.2 Operational domain kernel — implemented but incomplete for interview workflows

Evidence inspected:
- `supabase/v2/migrations/003_customer_site_asset_foundation.sql`
- `005_evidence_events_foundation.sql`
- `007_situation_foundation.sql`
- `009_work_item_foundation.sql`
- `015_action_execution_foundation.sql`
- `019_customer_operational_issue_transaction.sql`
- `server/src/services/customerOperationalIssues.ts`
- `server/src/routes/resources.ts`
- `server/src/routes/operations.ts`
- `server/src/routes/actions.ts`
- `server/src/routes/verifications.ts`

The core lifecycle is present:

`customer/site/asset → observation → event → situation → recommendation → authorised work/action → execution attempt → verification`

The customer operational issue service calls an atomic database function to create an observation, event, situation and work item. Action records have consequence classes, explicit authorisation, lifecycle transitions and idempotency controls. Verification is a distinct operation and does not equate to marking work complete.

This is the right kernel for many energy workflows. But it is not a substitute for the domain processes that generate and resolve the work. The reviewed resources API provides basic customer/site/asset CRUD; it does not demonstrate complete sales/order, inventory, installation/project, warranty/returns, payment reconciliation, provider support or field scheduling lifecycles.

### 3.3 Operating-model configuration — foundation present; capability semantics need validation

Evidence inspected:
- `docs/v2/V2-Domain-and-Tenancy-Blueprint.md`
- `supabase/v2/migrations/040_operating_model_capabilities_and_policies.sql`
- `server/src/routes/organizationContext.ts`
- `client/src/pages/Console.tsx`

The console exposes multiple business-model profiles and capability labels (including customer management, sites/assets, installation, commissioning, warranty, maintenance, field service, payment reconciliation, collections, support, monitoring, contracts and portfolio reporting).

This supports a multi-model product rather than separate EPC/PAYGo products. But a selectable capability label is not proof that the underlying business process, data model, API, integration and reporting are implemented. The review should treat every capability as **configured, partially supported, operational, or unavailable**, with evidence for each status.

### 3.4 Ellie — organisational intelligence foundation present; current interaction is recommendation-centric

Evidence inspected:
- `enerlectra-core/src/ai/ellie.ts`
- `server/src/routes/ellie.ts`
- `server/src/platform/intelligence/ellie-context-builder.ts`
- `server/src/platform/intelligence/ellie-learning.ts`
- `server/src/platform/intelligence/organization-snapshot.ts`
- `supabase/v2/migrations/050_ellie_learning_memory.sql` onward
- `test/ellie-inference-boundary.test.mjs`

Implemented foundations include tenant-scoped context construction, permission-filtered operational summaries, evidence-reference validation, target validation, time/resource-scoped organisational memory, confidence/evidence-strength ranking, controlled pattern promotion, feedback and verification-linked learning. Recommendation generation checks `recommendation.generate` before model inference and persistence.

Important limitations:
- `enerlectra-core/src/ai/ellie.ts` directly calls Anthropic Messages API, hard-codes `claude-haiku-4-5`, and requires `ANTHROPIC_API_KEY`.
- `POST /api/intelligence/ellie/ellie` is an on-demand inference request that loads a bounded snapshot and returns/persists a recommendation. It is not a continuously running agent.
- The system prompt explicitly prohibits Ellie from authorising, executing or verifying actions.
- The response contract is recommendation-shaped; it is not a multi-step plan, delegated task, tool call or durable agent run.
- No provider abstraction, model-independent agent planner, durable run state, wake-up/scheduling mechanism, task checkpointing or autonomous recovery loop was demonstrated in the reviewed paths.
- No live inference against a production provider was verified in this review.

Therefore the current Ellie is best described as **evidence-grounded organisational analysis and recommendation**, not continuous agentic operations.

### 3.5 Action execution — governance foundation present; system execution path not demonstrated end-to-end

Evidence inspected:
- `server/src/routes/actions.ts`
- `server/src/services/actions.ts`
- `supabase/v2/migrations/015_action_execution_foundation.sql` onward

The data model distinguishes proposed, authorised, executing, succeeded, failed, execution-unknown and cancelled states. It records attempts, idempotency keys, executor type, results and errors. The exposed route path inspected creates human attempts; the existence of a SYSTEM executor type in the schema does not itself prove a safe, production-ready system executor, tool registry or agent execution loop.

This is a critical gap: the platform has pieces of an action ledger, but not yet a complete agent operating runtime that safely invokes typed business capabilities and reconciles ambiguous external outcomes.

### 3.6 Integrations and event intake — major blocker

Evidence inspected:
- `server/src/index.ts`
- `enerlectra-core/src/adapters/whatsapp/webhook-handler.ts`
- `docs/v2/V2-Cross-Slice-Architecture-Review-and-Schema-Freeze.md`

The current runtime explicitly returns HTTP 503 for WhatsApp, MTN and Airtel webhooks. Payment callbacks are deliberately not acknowledged until provider-specific signature verification, transaction lookup and idempotent tenant-scoped processing are implemented. The WhatsApp handler is an inert compatibility boundary that throws because a verified identity adapter is not configured.

This is a correct fail-closed security posture, not a defect to bypass. But it means the system cannot yet bridge several of the fragmented channels described in the interviews. Legacy backup webhook snippets are not evidence of active V2 integrations and must not be counted as implemented functionality.

There is no evidence in the inspected runtime of a complete production integration layer for:
- WhatsApp/official business messaging and conversation ingestion;
- MTN/Airtel mobile-money callback verification and reconciliation;
- Renwasol/Primenet/PayGo token-provider status and delivery correlation;
- inverter/monitoring telemetry ingestion and alert correlation;
- email, spreadsheet or controlled CSV imports;
- inventory, accounting or CRM synchronisation.

Each connector needs identity binding, tenant resolution, signature/authentication, idempotency, correlation, retry/dead-letter handling, provenance and a visible health state.

### 3.7 Continuous operation and background orchestration — not demonstrated

The root dependency list includes `node-cron`, but the inspected production composition root does not register a persistent operational scheduler or agent worker. No durable queue/claim/lease/retry/dead-letter lifecycle was demonstrated in the reviewed paths.

An always-on agent cannot depend on a user opening the console and asking a question. It needs event-driven wake-ups, scheduled checks, durable run state, resumable steps, concurrency controls, idempotency, timeouts, escalation timers and observability.

### 3.8 PWA console — useful foundation, not yet the operating control plane

Evidence inspected:
- `client/src/pages/Console.tsx`
- `client/src/lib/operational-api.ts`

The current workspace provides an overview queue, situation intake, details, action authorisation/updates, verification, operating-model configuration and an Ellie question panel. This is a meaningful operational workspace.

It does not yet provide a complete control plane for:
- connected systems and integration health;
- unified customer conversation/timeline;
- order, inventory, installation, payment and service lifecycles;
- agent activity/run history and current delegated tasks;
- approval inbox and authority policies;
- retries, blocked work and escalations;
- business outcome and ROI reporting.

## 4. Architecture gap register

| ID | Gap | Current evidence/status | Priority |
|---|---|---|---|
| G1 | Canonical business lifecycle coverage | Customer/site/asset and generic operational records exist; interview-critical sales, inventory, installation, warranty/returns, payment exception and provider hand-off lifecycles are incomplete or unverified. | P0 |
| G2 | Integration/event ingestion | Key WhatsApp and payment webhooks explicitly return 503; monitoring and provider adapters not demonstrated. | P0 |
| G3 | Durable operational orchestration | No demonstrated persistent queue/worker lifecycle for continuous monitoring, scheduled checks, timers, retries and recovery. | P0 |
| G4 | Agent runtime and tool registry | Ellie produces recommendations; no durable plan/step/task runtime or typed capability invocation loop demonstrated. | P0 |
| G5 | Governed system execution | Action lifecycle and human attempts exist; safe system executor and end-to-end agent execution not demonstrated. | P0 |
| G6 | Operating-model capability truth | Console capability labels exist; need capability-to-domain/API/integration acceptance matrix. | P1 |
| G7 | Unified operational timeline | Correlation primitives exist; a coherent timeline across customer, asset, payment, message, work and provider events is not demonstrated. | P1 |
| G8 | PWA supervision/control plane | Queue and Ellie panel exist; integration, delegated-task, approval, retry and outcome supervision are missing or unverified. | P1 |
| G9 | Business-value instrumentation | Existing metrics include queue counts and service observability; investigation-time, resolution-time, repeat-case, leakage and cost outcomes are not demonstrated. | P1 |
| G10 | Model independence and cost safety | Ellie is hard-wired to Anthropic; zero-spend provider abstraction and deterministic degraded mode are not implemented. | P1 |
| G11 | Production proof | Current CI and authenticated tenant tests provide security evidence, but do not prove the missing live integration/agent workflows. | P1 |

## 5. Target architecture

Enerlectra should be organised around a connected business operating model and a governed operational agent, not around a chatbot.

```mermaid
flowchart TB
  subgraph Channels["Business signals and connected systems"]
    C1["WhatsApp / phone / email"]
    C2["Mobile money / payment providers"]
    C3["Monitoring / telemetry"]
    C4["Spreadsheets / imports / APIs"]
    C5["Operator and field-team input"]
  end

  subgraph Intake["Trusted integration and event layer"]
    I1["Identity, signature and tenant binding"]
    I2["Normalize, correlate and deduplicate"]
    I3["Durable event inbox / retry / dead-letter"]
  end

  subgraph Kernel["Enerlectra operating kernel"]
    D1["Customers, contracts and commercial records"]
    D2["Sites, assets and installations"]
    D3["Payments, inventory and service obligations"]
    D4["Observations, events and situations"]
    D5["Work, actions, evidence and verification"]
  end

  subgraph Agent["Ellie — continuous operational agent"]
    A1["Observe and detect"]
    A2["Build organisational state"]
    A3["Prioritise and plan"]
    A4["Invoke typed capabilities"]
    A5["Monitor, recover and verify"]
    A6["Learn from verified outcomes"]
  end

  subgraph Governance["Organisation authority and controls"]
    G1["Membership and tenant scope"]
    G2["Capabilities and operating policies"]
    G3["Read / prepare / approve / execute / verify"]
    G4["Audit, limits and human escalation"]
  end

  UI["Enerlectra PWA — operator control plane"]

  Channels --> Intake --> Kernel
  Kernel <--> Agent
  Governance --> Intake
  Governance --> Kernel
  Governance --> Agent
  Agent <--> UI
  Kernel <--> UI
```

### Key architectural rules

1. **Enerlectra owns the operational truth.** The model interprets and communicates; it is not the system of record.
2. **One kernel, multiple operating models.** EPC, PAYGo, mini-grid, C&I, distributor and maintenance businesses configure workflows and capabilities; they do not become separate products or tenant security boundaries.
3. **Events are not commands.** An external event may create an observation or situation; it cannot silently authorize a consequential action.
4. **Recommendations are not execution.** Ellie proposes a plan; the runtime checks policy and authority before each action.
5. **Every action is durable and recoverable.** Persist intent, preconditions, approval, idempotency key, attempt, external reference, result and verification.
6. **Unknown outcomes are first-class.** A timeout after an external request must not be treated as failure or retried blindly; reconcile external state before retry.
7. **Evidence precedes learning.** Only appropriately verified outcomes can strengthen organisational knowledge.
8. **Degraded mode is safe.** If an LLM provider is unavailable or over quota, deterministic rules and human workflows continue. No paid fallback or surprise spend.
9. **Offline and low-connectivity conditions are considered.** Field capture should be resumable and sync safely without duplicating work or losing provenance.

## 6. Target authority model for continuous agency

Organisation administrators should configure Ellie’s authority by capability, consequence and scope. A single global “autonomous” toggle is insufficient.

| Authority | Ellie may do | Control |
|---|---|---|
| Observe | Read permitted business state and subscribed events. | Tenant and data permissions. |
| Analyse | Correlate evidence, detect exceptions and prioritise. | Evidence provenance, confidence and uncertainty. |
| Prepare | Draft communications, work orders, plans and reconciliations. | No external side effect until authorised. |
| Execute low-risk | Perform explicitly pre-authorised, reversible, bounded actions. | Policy, allowlist, limits, idempotency and audit. |
| Request approval | Submit consequential actions to the right human. | Approval inbox, expiry and escalation. |
| Execute consequential | Perform only after required approval and precondition checks. | Explicit permission, approval record and execution policy. |
| Verify | Check independent evidence that the intended result occurred. | Verification policy; separate from merely marking work complete. |
| Learn | Update organisational knowledge from valid evidence and verified outcomes. | Provenance, contradiction handling, validity and controlled promotion. |

Safety-critical physical control, remote customer disconnection/reconnection, high-value financial movement and legally consequential decisions should remain outside autonomous execution until independently validated, explicitly authorised and protected by domain-specific controls.

## 7. Interview-derived acceptance scenarios

These scenarios should become architecture and end-to-end test contracts. They must use synthetic or consented test data until integrations and data-processing terms are approved.

### Scenario A — Renwasol: payment recorded, token/access unresolved
1. Receive an authenticated payment/provider event.
2. Bind it to the correct organisation and customer using trusted provider references.
3. Correlate payment, account, token request, delivery status and service state.
4. Detect the mismatch and open/update one situation rather than create duplicate cases.
5. Ellie identifies the failing hand-off and proposes the next responsible action.
6. Assign or escalate to the appropriate finance/support/provider role.
7. Reconcile provider state before any retry; never assume payment means access was restored.
8. Confirm delivery/access outcome and record customer communication.
9. Verify resolution and measure elapsed investigation and restoration time.

### Scenario B — Solar Move: pump sizing, return and warranty dispute
1. Link the enquiry/quote, product, customer, site, installation responsibility and warranty terms.
2. Capture the customer report and previous sizing/installation evidence.
3. Identify missing or contradictory evidence without assuming liability.
4. Coordinate technical inspection and responsible-person assignment.
5. Track return, inspection, replacement decision and inventory movement.
6. Require approval for commercial replacement/refund or other financial commitment.
7. Verify delivery/installation outcome and preserve the case history.

### Scenario C — DS Solar: battery fault and field diagnosis
1. Accept a customer message, photo/video or technician observation through a verified channel.
2. Match the report to customer, site, installed system, asset and warranty.
3. Check prior faults, installation/commissioning and telemetry if available.
4. Recommend safe triage and determine whether remote diagnosis is sufficient.
5. Assign a technician where a site visit is required.
6. Capture diagnosis, parts used, work and evidence.
7. Verify restored operation and monitor for recurrence.

### Scenario D — MK Energy: instalment, stock and exchange
1. Connect enquiry/customer, quote/order, payment instalments and stock reservation.
2. Record each payment as source evidence and reconcile against the order without treating an unverified message as settled funds.
3. Track delivery, sale, stock movement and physical count variance.
4. Handle exchange/return with product condition, reason, warranty and stock disposition.
5. Surface overdue instalments, stock discrepancies and unresolved exchanges to the right owner.
6. Measure time spent reconciling and number of manual touches.

### Scenario E — Solar Move / monitoring: asset signal without a support case
1. Receive telemetry/monitoring alert with authenticated source and asset identity.
2. Correlate with customer/site, expected operating conditions and existing cases.
3. Distinguish telemetry anomaly from confirmed customer-impacting fault.
4. Open or update a situation only when policy and evidence justify it.
5. Notify/assign through the organisation's chosen workflow and verify follow-up.

## 8. Business outcomes and measurement

Do not market savings as proven until measured. Establish a baseline during pilots and compare like-for-like cases.

| Outcome | Measurement |
|---|---|
| Faster investigation | Median time from first signal to sufficient diagnosis; number of manual system lookups. |
| Faster resolution | Median time from report to verified restoration/closure. |
| Lower support workload | Staff touches, repeat contacts, escalations and cases per support person. |
| Less revenue leakage | Unmatched payments, unresolved instalments, duplicate refunds/credits and aged exceptions. |
| Better inventory control | Stock variance, unrecorded movements, return cycle time and unavailable-stock incidents. |
| Better field productivity | Time to assign, travel/visit count, first-time fix rate and overdue work. |
| Better reliability | Repeat faults, asset downtime and service interruptions. |
| Trustworthy agency | Percentage of agent actions with valid authority, idempotency, audit and verified outcome; blocked/failed/unknown action rates. |

The approximately 20-minute failed-token investigation is a useful pilot hypothesis, not a generalised ROI claim.

## 9. Sequenced engineering roadmap

### Phase 0 — close architecture and evidence gaps
- Build a capability truth matrix: capability → domain records → API → UI → integration → permissions → tests → operational owner.
- Map every current route, table, migration and worker to the canonical operating lifecycle.
- Confirm all current CI gates and live test evidence; retain Peekaboo as the non-production integration environment.
- Identify orphaned/legacy paths without deleting historical migrations or valid energy-industry terminology.
- Freeze a single canonical architecture contract.

### Phase 1 — operational continuity kernel
- Establish a canonical organisation-wide operational timeline with correlation IDs and source provenance.
- Define domain contracts for customer/commercial relationship, orders/instalments, inventory movements, installations/service obligations, payment/service exceptions, communications and field work.
- Implement only the smallest interview-validated workflows first; avoid building a full ERP.
- Ensure every workflow produces or links to canonical observations, events, situations, work, actions and verifications.
- Add import paths for controlled spreadsheets/CSV and verified manual channel capture before expensive integrations.

### Phase 2 — trusted integrations
- Implement one provider adapter at a time, beginning with the highest-value pilot workflow.
- Each adapter must include signature/authentication, tenant binding, deduplication/idempotency, correlation, retry/dead-letter, replay protection, observability and reconciliation.
- Prioritise payment/token status correlation for the Renwasol scenario, and customer/field communication plus asset/installation context for EPC/service operators.
- Keep unsupported callbacks fail-closed; never return success for events that have not been durably accepted.

### Phase 3 — durable agent runtime
- Add an organisation-scoped event inbox and durable job/agent-run state.
- Define a typed, permission-aware capability registry; Ellie must not receive arbitrary database or unrestricted HTTP access.
- Add plan/step/task state, preconditions, policy checks, approval requests, idempotent execution, checkpointing, timeout handling, retries, unknown-outcome reconciliation and cancellation.
- Support event-driven and scheduled monitoring with bounded resource usage and tenant fairness.
- Add operator-visible run history and human takeover.

### Phase 4 — model-independent Ellie
- Separate intelligence orchestration from model providers.
- Keep deterministic rules, prioritisation and state analysis available without an LLM.
- Add optional provider adapters behind explicit configuration, with strict zero-spend mode, hard quotas, timeouts and no paid fallback.
- Use sanitised test evidence until provider data terms and customer disclosures are approved.
- Evaluate groundedness, evidence references, uncertainty, action-plan validity and refusal of unsafe or unauthorised actions.

### Phase 5 — PWA control plane and measurable pilots
- Build integration health, unified timeline, agent activity, approvals, blocked/retry queues and operational outcomes into the workspace.
- Pilot one end-to-end workflow with an energy operator.
- Compare measured baseline against assisted/agentic performance before expanding autonomy.
- Expand business-model coverage based on demonstrated workflows, not a checklist of labels.

## 10. Risks and decisions

| Risk | Required treatment |
|---|---|
| Building a generic ERP | Implement only the domain lifecycle needed to solve validated fragmentation; connect existing systems rather than replace every specialist platform. |
| Over-automation | Use scoped authority, consequence classes, approvals, limits, human escalation and verification. |
| False or duplicate external actions | Idempotency, durable state, external reconciliation and explicit unknown outcomes. |
| Poor source data | Preserve provenance, confidence and missing-data states; never turn assumptions into facts. |
| Integration costs | Prioritise one pilot integration at a time; use controlled import/manual capture as interim intake. |
| AI provider cost/privacy | Deterministic degraded mode, hard zero-spend configuration, no paid fallback and data-protection review. |
| Cross-tenant leakage | Continue tenant-scoped context, RLS, request-scoped access and adversarial integration tests. |
| Offline connectivity | Durable client capture, safe sync, idempotency and visible sync status. |
| Unproven ROI | Establish pilot baselines and report measured outcomes, not illustrative estimates. |

### Decisions retained
- One Enerlectra platform with multiple configurable energy operating models.
- Organisation is the tenant and operational boundary.
- Ellie learns from demonstrated organisational evidence and verified outcomes.
- Recommendations do not grant permissions.
- Historical migrations remain for reproducibility.
- Retired prototype economic surfaces and Telegram runtime are not revived.
- No B2C portal, no tokenisation/economic model, no separate product silos.
- No production database migration or production provider activation is authorised by this review.

## 11. Review conclusion

Enerlectra already has the beginnings of a trustworthy operational kernel. Its strongest assets are tenant isolation, evidence and event primitives, situations, work, action governance, verification and organisational learning.

Its most important weakness is that the fragmented operational systems described by the interviews are not yet connected to that kernel, and Ellie is not yet able to manage durable operational work over time.

The strategic priority is therefore:

**Connect the business first. Make workflows executable second. Give Ellie governed, durable agency third. Measure the business outcome throughout.**

The target is not an AI chatbot sitting beside an energy dashboard. It is one operating environment that reduces the human effort required to connect information, coordinate people and systems, resolve exceptions and protect business outcomes.

---

## Appendix A — inspected repository evidence

The following files were directly inspected on `main` during this review:

- `README.md`
- `package.json`
- `.gitlab-ci.yml`
- `render.yaml`
- `docs/v2/V2-Domain-and-Tenancy-Blueprint.md`
- `docs/v2/V2-Cross-Slice-Architecture-Review-and-Schema-Freeze.md`
- `docs/v2/V2-Vertical-Slice-EPC.md`
- `docs/v2/V2-Vertical-Slice-PAYGo.md`
- `enerlectra-core/src/ai/ellie.ts`
- `enerlectra-core/src/domain/intelligence/intelligence-service.ts`
- `enerlectra-core/src/domain/intelligence/workers/ellie-worker.ts`
- `server/src/index.ts`
- `server/src/routes/ellie.ts`
- `server/src/routes/operations.ts`
- `server/src/routes/actions.ts`
- `server/src/routes/customerOperationalIssues.ts`
- `server/src/routes/resources.ts`
- `server/src/routes/verifications.ts`
- `server/src/platform/intelligence/ellie-context-builder.ts`
- `server/src/platform/intelligence/ellie-learning.ts`
- `server/src/platform/intelligence/organization-snapshot.ts`
- `server/src/services/customerOperationalIssues.ts`
- `server/src/services/actions.ts`
- `client/src/pages/Console.tsx`
- `client/src/lib/operational-api.ts`
- `test/ellie-inference-boundary.test.mjs`
- V2 migrations 003, 005, 007, 009, 015, 019 and 040; the repository tree also confirms migrations through 066.

**Evidence boundary:** this is a repository architecture review, not a live production penetration test, provider integration test, complete migration-by-migration audit, or validation of every feature in the deployed environment. Items marked incomplete or unverified require targeted implementation inspection and end-to-end tests before being treated as production capabilities.
