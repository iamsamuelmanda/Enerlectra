# Enerlectra Configurable Renewable-Energy Capability Portfolio

**Decision date:** 24 November 2026  
**Applies to:** Product architecture, capability configuration, workspace experience, operational workflows and capability completion  
**Baseline:** GitLab `main` at `9fb9751918c58815669e7c1fa9a3b4a96436ec08`

## 1. Product decision

Enerlectra is a configurable operating platform for renewable-energy businesses. It is not a product designed around one solar business, one business model or one fixed operational lifecycle.

The 14 native capabilities are an intentional product portfolio. They represent functions that renewable-energy organisations may choose to use. Organisations must be able to select the combination that reflects their actual activities, responsibilities, systems and operating arrangements.

A solar installer, EPC contractor, distributor, mini-grid operator, PAYGo provider, energy-as-a-service business, commercial-and-industrial provider or maintenance company may select different combinations. Two businesses with the same market identity may also operate differently and configure different capabilities.

**The product must adapt to each organisation. The organisation must not be forced into Enerlectra's assumptions.**

The portfolio is intended to let Enerlectra serve a broad renewable-energy market while preserving the integrity and distinct requirements of each capability.

## 2. The 14 native capabilities are a first-class product commitment

The stable native capability keys are:

1. CUSTOMER_MANAGEMENT
2. SITE_MANAGEMENT
3. INSTALLATION
4. COMMISSIONING
5. WARRANTY
6. MAINTENANCE
7. FIELD_SERVICE
8. PAYMENT_RECONCILIATION
9. COLLECTIONS
10. CUSTOMER_SUPPORT
11. REMOTE_SERVICE
12. MONITORING
13. CONTRACT_MANAGEMENT
14. PORTFOLIO_REPORTING

These keys are not a list of mandatory features every tenant must activate. They are not a business-type classification. They must not be removed or treated as obsolete merely because a particular interviewee does not need them.

Each capability must have:
- A clear business purpose and bounded domain.
- Explicit supported workflows and unsupported operations.
- Its own permissions and relevant data access.
- Tenant-level selection and configuration.
- Relevant dependencies, declared at workflow level rather than inferred from industry identity.
- A capability-specific user experience when there is a supported workflow.
- Honest readiness and operational status.
- Acceptance scenarios demonstrating real business outcomes.

## 3. Separate organisation identity, operating model and capabilities

These concepts must remain distinct.

- **Organisation identity** describes who the business is and the market in which it operates. It must not determine which workflows the organisation is allowed to use.
- **Operating model** describes the organisation's actual activities, teams, responsibilities, counterparties, systems, hand-offs and commercial arrangements.
- **Capabilities** are optional functions the organisation selects to operate through Enerlectra.
- **Configuration** supplies the organisation-specific rules, settings, people, connector scopes and workflow choices needed by a selected capability.

Do not create fixed templates such as "installer mode", "PAYGo mode" or "distributor mode" as mandatory routing or authorisation mechanisms. Templates may be optional onboarding accelerators in the future, but must never constrain capability selection or replace the organisation's own operating model.

## 4. Capability selection and readiness are independent dimensions

The product must not conflate these states:

| Dimension | Meaning |
|---|---|
| Selected | The organisation has chosen to use the capability |
| Configured | Required tenant-specific settings, people, rules or connectors have been supplied |
| Product availability | The product implements the relevant workflow and its dependencies |
| Actor authorisation | The current user has permission to perform the operation |
| Operational | The organisation has completed the setup required to use the workflow |
| Verified | An end-to-end scenario has demonstrated the intended result with evidence |

A capability may be selected while some workflows remain unavailable. A capability may be implemented but not selected by a tenant. A tenant may have a selected and configured capability while an individual user lacks permission.

Do not mark a capability fully available merely because its key is enabled. Do not hide a capability's remaining gaps because one bounded task form exists.

## 5. Independence and composition

Capabilities must be independently selectable and usable wherever their own workflow requirements are met.

Examples of required independence:

- Collections must not require Monitoring.
- Payment Reconciliation must not require Installation or Commissioning.
- Customer Support must not require Warranty.
- Maintenance must not require that the organisation uses Enerlectra for Installation.
- Monitoring must not require Enerlectra to replace an existing monitoring platform.
- Contract Management must not require Customer Management to be enabled if the relevant counterparty and contract records are available through an authorised supported relationship.
- Portfolio Reporting must report only on the domains the organisation uses and the actor may access.

Where two capabilities cooperate, their integration must be explicit and additive. For example, a warranty investigation may link to an installed asset and field-service work when those records exist. It must still be possible to record and investigate a warranty matter when installation history is held externally or is unavailable.

A shared platform primitive may support several capabilities. That does not make every capability dependent on every other capability.

## 6. Shared operating foundation

The common platform should provide reusable primitives without collapsing distinct business domains into a universal record:

- Organisation, membership, actors, permissions and audit.
- Parties, customers, contacts and relationship roles.
- Sites and installed assets.
- Products and saleable inventory, kept distinct from installed assets.
- Financial transactions, receivables, payments and reconciliation evidence.
- Communications, interactions and trusted source events.
- Work, assignments, ownership, due dates and state transitions.
- Evidence, approvals, verification and outcomes.
- Integrations, identity resolution, provenance, idempotency and retry.
- Ellie context and evidence-grounded organisational learning.

A capability should reuse these primitives where they fit. It must not create a parallel CRM, ticketing system, work engine, evidence store or integration platform.

The shared foundation must also preserve domain distinctions. A payment is a financial fact; a collection follow-up is accountable work. A provider callback is source evidence until correlated and reconciled. Saleable stock is not an installed asset. A customer interaction does not automatically become a situation or work item.

## 7. The 14 capabilities: scope and completion direction

The following is a portfolio-level completion direction, not a claim that all listed workflows are currently implemented.

| Capability | Business scope to support | Important boundary |
|---|---|---|
| Customer Management | Customer and counterparty records, relationship roles, relevant history and customer lifecycle | Do not force every party into the customer role |
| Site Management | Operating locations, site details, site relationships and site history | Sites are not installed assets |
| Installation | Installation requests/projects, planning, execution, milestones and handover | Do not assume every tenant installs equipment |
| Commissioning | Structured tests, results, evidence, acceptance and handover | Do not collapse commissioning into installation task notes |
| Warranty | Coverage, entitlement, claims, investigation, decisions and expiry | Warranty rules must be explicit and evidence-backed |
| Maintenance | Corrective and preventive maintenance, service plans and service history | Do not require Enerlectra to own telemetry |
| Field Service | Visits, technician work, assignments, findings, parts/evidence and closure | Dispatch/route planning are separate capabilities to implement only when supported |
| Payment Reconciliation | Payment ingestion, explainable matching, discrepancies and settlement review | Do not recreate provider wallets or token economics |
| Collections | Receivables, due amounts, ageing, collection cases, promises and follow-up | Keep financial facts separate from follow-up work |
| Customer Support | Customer-reported cases, ownership, communication, escalation and resolution | A message history alone is not a complete case lifecycle |
| Remote Service | Remote diagnostic context, authorised sessions and controlled actions where supported | No device control without explicit provider, safety and permission boundaries |
| Monitoring | External or native signals, asset association, alert review and operational follow-through | Integrate existing monitoring systems; do not duplicate them by default |
| Contract Management | Contract records, parties, obligations, milestones, renewals and amendments | Contract data needs its own permissions and lifecycle |
| Portfolio Reporting | Permission-aware operational and commercial reporting across selected domains | Never fabricate metrics or imply unconfigured domains are measured |

The exact workflow breadth within each capability should be developed from market evidence and domain requirements. The portfolio must not be reduced to the workflows represented by the historical bot.

## 8. Recover useful historical bot functions without restoring its product model

The historical Telegram bot is a source of product evidence, not a runtime or architecture to restore.

Recover or generalise these useful ideas into the current capability portfolio:

- Operator visibility into important operational exceptions, mapped to the relevant financial, service, customer or monitoring capability.
- Customer and account lookup, mapped to Customer Management and relevant capability records.
- Fault reporting and follow-through, mapped to Customer Support, Warranty, Maintenance and Field Service as selected by the organisation.
- Transaction investigation, mapped to Payment Reconciliation and Collections where appropriate.
- Installation and equipment history, mapped to Installation, Site Management, Commissioning and Maintenance.
- Evidence capture and review, using the current generic evidence platform.
- Communication and customer follow-up, using channel-neutral communication and interaction foundations.

Do not transplant old handlers, queries, schemas or session logic. Reimplement only the validated business function through current tenant-scoped APIs, permission checks, evidence provenance and audit controls.

## 9. Explicit product exclusions

The following are outside the current Enerlectra product scope and must not be reintroduced through historical code, migration replay, UI navigation, Core handlers or background workers:

- Contribution Power Units (CPU/PCU) and related wallets, balances, minting, transfers and redemption.
- Blockchain energy functionality and tokenisation.
- Peer-to-peer energy trading and marketplace.
- PCO-related functionality.
- Property-owner and tenant contribution-management workflows.
- Cluster settlement, cluster economics and staking.
- The standalone Telegram bot, commands, keyboards, Telegraf dependency and bot runtime.

The existing runtime-boundary tests that assert the absence of retired code are product protections. Do not weaken them to make historical functionality compile or pass.

Meter-reading OCR and the old specialist tariff engine are deferred, not implicitly restored. Generic evidence intake remains valuable independently of those specialist features.

## 10. Market coverage without forced uniformity

Market coverage comes from making the portfolio sufficiently complete and composable for different organisations—not from making every organisation use every capability.

Examples of valid configurations include, but are not limited to:

- An installer selecting Customer Management, Site Management, Installation, Commissioning, Warranty, Field Service and Customer Support.
- A mini-grid/PAYGo operator selecting Customer Management, Payment Reconciliation, Collections, Customer Support, Monitoring and Portfolio Reporting.
- A distributor selecting Customer Management, Collections, Contract Management and Portfolio Reporting, with inventory/product operations integrated or added through the appropriate supported domain.
- A service company selecting Customer Management, Site Management, Maintenance, Field Service, Warranty and Remote Service.
- An organisation using an external monitoring, accounting, payment or inventory platform while using Enerlectra for the operational coordination it lacks.

These are illustrations, not prescribed templates. Two organisations in the same category must be free to choose different capabilities.

## 11. Engineering and product acceptance requirements

The capability portfolio is not ready merely because 14 cards or routes exist. Each capability needs a traceable completion record.

For every capability, maintain:
- Stable key and business purpose.
- Tenant selection/configuration contract.
- Supported and missing workflows.
- Domain records, APIs, routes and UI surfaces.
- Permissions and tenant-isolation rules.
- Explicit dependencies and external-system boundaries.
- State transitions, evidence and closure requirements.
- Unit, contract, integration and security tests.
- End-to-end acceptance scenarios.
- Production verification status.

Cross-capability acceptance must demonstrate:
1. Two organisations in the same market can select different combinations.
2. An organisation can operate with any supported subset; irrelevant capabilities remain optional.
3. Disabling one capability does not break unrelated capabilities.
4. Missing optional data does not block unrelated workflows.
5. Shared records are reused without losing domain semantics.
6. External systems remain authoritative where Enerlectra is not intended to replace them.
7. Permissions are enforced for every linked record and action.
8. Ellie distinguishes declared operating context from observed and verified activity.
9. Every capability's readiness state is truthful.
10. Retired functionality remains absent.

## 12. Delivery approach

Do not use one customer as the architecture for the entire product. Do not make one vertical slice a prerequisite for the rest of the capability portfolio.

Work should proceed across the portfolio in controlled increments:
- Reconcile the current 14-capability registry, Settings selection and workspace routing against this product decision.
- Build and maintain a capability-to-workflow traceability register for all 14.
- Identify shared foundations that unblock several capabilities without creating artificial dependencies.
- Complete capability workflows in independently releasable increments.
- Use multiple organisations and different capability configurations in acceptance testing.
- Validate domain-specific workflows with relevant businesses without granting any one business authority over the overall product architecture.
- Keep integrations optional and provider-specific; do not require a tenant to replace working external systems.
- Release only after relevant tenant-isolation, permission, migration, end-to-end and production gates pass.

A focused customer pilot can validate a workflow, but it must not redefine the product around that customer's business model.

## 13. Governing product rule

**Enerlectra is a configurable operating platform for the renewable-energy market. Its 14 native capabilities are independently selectable business functions. The shared platform connects them where an organisation's actual operations require it. No organisation is forced into a fixed vertical, workflow sequence or technology stack.**
