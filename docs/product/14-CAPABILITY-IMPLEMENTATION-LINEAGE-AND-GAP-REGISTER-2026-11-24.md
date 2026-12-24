# 14-Capability Implementation Lineage and Gap Register

**Audit baseline:** `main` at `9fb9751918c58815669e7c1fa9a3b4a96436ec08`  
**Capability portfolio decision:** see `CONFIGURABLE-RENEWABLE-CAPABILITY-PORTFOLIO-2026-11-24.md`  
**Purpose:** Distinguish current bounded implementation from the complete business workflow each capability must eventually support.

## How to read this register

- **Current foundation** is based on the current capability activation registry, native workspace component and capability completion programme. It is not a production end-to-end certification.
- **Historical bot lineage** identifies relevant ideas from the old Telegram bot. “No direct lineage” does not mean a capability is unimportant; the 14-capability portfolio is broader than the old bot.
- **Missing work** describes the workflow gap to close, not an instruction to implement every possible feature immediately.
- **Disposition** applies to the historical function only. The native capability itself remains in the product portfolio.
- Every capability is independently selectable. Dependencies listed below apply only to workflows that actually need them.

## Portfolio register

| Capability | Historical bot lineage | Current bounded foundation | Missing to become a useful operational capability | Product disposition |
|---|---|---|---|---|
| CUSTOMER_MANAGEMENT | Organisation customer list, operator customer lookup, registration and support lookup | Party records and configurable relationship roles; customer list/create/import; customer detail | Joined customer context across interactions, sites, assets, relevant finance and work; relationship timeline; role-aware record lifecycle and identity review | Recover customer lookup/history as a unified relationship experience; do not restore legacy customer queries or duplicate CRM |
| SITE_MANAGEMENT | Installer installation lookup and organisation context | Site and asset list/create; links to customer and work | Site lifecycle, asset history, site inspections, asset provenance and service history | Preserve and extend current site/asset foundations; do not confuse saleable inventory with installed assets |
| INSTALLATION | Installer installation lookup and fault entry point | Installation work requests can be created, listed and transitioned | Project/work planning, scoped milestones, resource/crew scheduling where needed, installation evidence and handover | Recover installation visibility; complete the real installation lifecycle without reviving Telegram |
| COMMISSIONING | No complete commissioning workflow in the bot | Commissioning runs can be created, listed and transitioned; append-only test results record code/name, pass/fail/not-applicable, required flag, measured value, acceptance criteria and evidence; finalisation evaluates required failures | Configurable test plans/checklists, test templates, defect/rework workflow, approval/sign-off, signed handover and end-to-end acceptance | Retain as an independent capability; do not fold into installation notes |
| WARRANTY | Installer fault visibility and support hand-off | Warranty investigations can be created, listed and transitioned | Coverage/entitlement register, product provenance, claim assessment, decisions, expiry and remedy history | Recover fault/warranty context; complete warranty as its own domain |
| MAINTENANCE | Installer fault-reporting entry point, but no preventive service lifecycle | Maintenance work orders can be created, listed and transitioned | Corrective/preventive distinction, service plans, recurring schedules, asset service history, parts and outcome evidence | Recover fault-to-work idea; do not treat old support command as a maintenance system |
| FIELD_SERVICE | Installer fault visibility and reporting entry point | Field visits can be created, started and completed; linked customer/site/asset records | Dispatch, assignment model, crew scheduling, field evidence, parts/consumption, offline handling and verified closure | Recover field-work coordination; no bot runtime or assumption that all businesses need dispatch |
| PAYMENT_RECONCILIATION | Operator transaction dashboard, failed transaction lookup and transaction investigation | Reconciliation work tasks and Lenco mobile-money adapter foundation | Trusted transaction ingestion, reference correlation, explainable matching, settlement comparison, discrepancy queues and verified exception closure | Recover transaction visibility and investigation; do not restore PCU, wallet or payout economics |
| COLLECTIONS | Payment status and follow-up concepts, not a complete receivables lifecycle | Collection follow-up work can be created and tracked | Receivables register, due schedule, ageing, promises/disputes, payment allocation, reminders and collection outcome | Preserve follow-up concept; implement only with proper financial records and permission boundaries |
| CUSTOMER_SUPPORT | Support command, customer lookup, communications and fault-reporting hand-off | Support investigation work; communication history, contact identity and WhatsApp foundations | Case lifecycle, ownership, priority, service levels, escalation, linked records, channel-neutral history and customer outcome | Recover support coordination; keep communications separate from cases but link them |
| REMOTE_SERVICE | No reliable remote diagnostic session or controlled action workflow | Remote diagnostic investigations can be created and tracked | Trusted device/telemetry context, session lifecycle, explicit authorisation, safety controls, audit and outcome verification | Retain as an independent capability; do not invent remote control or infer device access |
| MONITORING | Organisation energy event feed and alerts; historical data visibility | Recorded situations can be reviewed and follow-up work created | Connector-neutral telemetry/event correlation, asset mapping, alert rules, alert acknowledgement and service hand-off | Recover event/exception visibility; integrate external monitoring rather than force replacement |
| CONTRACT_MANAGEMENT | No complete contract register or obligation workflow in the bot | Contract review tasks can be created and tracked | Contract records, parties, obligations, milestones, amendments, renewals, notices and controlled access | Retain as an independent capability; no historical bot feature needs restoring |
| PORTFOLIO_REPORTING | Operator dashboard and recent activity summary | Bounded live summary of customers, sites, assets and work | Defined metrics, source lineage, filters, time periods, trends, saved reports, export and scheduled distribution | Generalise useful operational visibility; do not revive the old dashboard UI or display unsupported metrics |

## Shared gaps across the portfolio

These are common enabling concerns, not new mandatory capabilities:

1. **Record correlation:** link trusted source events, parties, sites, assets, financial facts, communication records, work and evidence without flattening them into one record type.
2. **Operational history:** show the relevant chronology for the selected record and capability, with provenance and permission-aware visibility.
3. **Exception ownership:** make the responsible person, current state, next action and evidence visible for unresolved work.
4. **Evidence and verification:** distinguish a reported outcome from an outcome supported by evidence and reviewed where required.
5. **Integration reliability:** preserve source identity, idempotency, event order, retries, tenant binding and provider-specific semantics.
6. **Capability navigation and configuration:** ensure selected capabilities open their own truthful environments; disabled or unavailable capabilities are not misrepresented as functional.
7. **Mobile execution:** verify real mobile capture and work completion for relevant capabilities. A responsive CSS breakpoint alone is not proof of mobile usability.
8. **Ellie context:** use the active capability and record as context while retaining tenant permissions and the distinction between proposal, approval, execution and verified outcome.

## Capability dependency rules

The platform must not impose these false universal dependencies:

- Payment Reconciliation does not require Installation, Commissioning or Monitoring.
- Collections does not require Monitoring or Field Service.
- Customer Support does not require Warranty or Maintenance.
- Warranty does not require that Installation was performed or recorded inside Enerlectra; external provenance may be attached.
- Maintenance does not require Enerlectra's Installation or Commissioning capability to be enabled.
- Monitoring does not require Enerlectra to replace an existing monitoring platform.
- Contract Management does not require the tenant to activate Customer Management as a prerequisite for every contract workflow.
- Portfolio Reporting must support partial coverage and clearly disclose which domains are included.

Real dependencies must be declared by the workflow, not guessed from the business category.

## Historical bot functions to recover in the current architecture

| Recoverable idea | Destination in current product | Reimplementation boundary |
|---|---|---|
| Operator customer lookup | CUSTOMER_MANAGEMENT | Use canonical tenant-scoped customer/party APIs and current permissions |
| Operator transaction status and failure investigation | PAYMENT_RECONCILIATION | Use trusted provider events and financial records; no old transaction query reuse |
| Organisation customer and activity visibility | CUSTOMER_MANAGEMENT, MONITORING, PORTFOLIO_REPORTING | Use current source records and permission-aware projections |
| Installer installation/equipment lookup | INSTALLATION, SITE_MANAGEMENT | Use canonical site/asset records; no legacy table dependency |
| Fault reporting and support hand-off | CUSTOMER_SUPPORT, WARRANTY, MAINTENANCE, FIELD_SERVICE | Record one source report, then link the appropriate capability records; do not create duplicate tickets |
| Evidence/photo intake | Shared evidence platform | Preserve generic private intake; defer specialist meter OCR |
| Customer communication and follow-up | CUSTOMER_SUPPORT and communication platform | Use channel-neutral history and verified contact identity |
| Recent activity and operational exceptions | MONITORING, PAYMENT_RECONCILIATION, PORTFOLIO_REPORTING | Rebuild as permission-aware operational views, not a Telegram dashboard |

## Explicitly excluded lineage

Do not recover or reintroduce:
- PCU/CPU wallet, minting, balances, transfers or redemption.
- Blockchain energy certificates, tokenisation or P2P energy trading.
- PCO-related economic functionality.
- Property-owner/tenant contributions.
- Cluster settlement, staking or old payout economics.
- Telegram runtime, bot commands, keyboards, sessions or Telegraf dependencies.

These exclusions apply even if historical source, backups, seed data or migrations still contain references.

## Next engineering work

1. Reconcile the 14-key runtime registry and tenant settings against this register.
2. Inspect each capability's actual route, API, persistence, permission checks and tests; update this register when code evidence changes.
3. Build missing capability workflows as independently selectable increments. Shared infrastructure work may unblock several capabilities, but must not force activation dependencies.
4. Add configuration-combination tests proving that organisations can choose different subsets and unrelated capabilities remain functional.
5. Add end-to-end acceptance scenarios across more than one organisation type, while keeping company identity out of authorisation and routing.
6. Upgrade capability readiness only when workflow, security, evidence, failure handling and outcome verification are demonstrated.

**Completion rule:** a capability is complete only for the workflows it can actually execute and verify. A task form, route, database table or integration connection is not sufficient proof.


## 24 November implementation update

MR !214 adds the commissioning test-execution API and workspace controls on its feature branch. The workspace can record individual checks and request backend finalisation. This is a bounded increment, not completion: configurable test plans, defect/rework handling, approval/sign-off and formal handover remain open. The change is not merged or deployed; its CI pipeline and branch reconciliation remain release gates.
