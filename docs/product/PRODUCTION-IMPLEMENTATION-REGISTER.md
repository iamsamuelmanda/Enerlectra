# Enerlectra production implementation register

**Baseline: 13 December 2026, GitLab main `e62b286f9c64e1bafabeaf8c3d6c2f3d33f92813`.** Record new evidence here as each increment ships. Older audits are decision ancestry, not release status: [capability portfolio](CONFIGURABLE-RENEWABLE-CAPABILITY-PORTFOLIO-2026-11-24.md), [capability-first architecture](CAPABILITY-FIRST-OPERATING-ARCHITECTURE.md), [first meaningful operation](FIRST-MEANINGFUL-OPERATION.md), [Home](HOME-FACELIFT-ACCEPTANCE.md), [UI states](CORE-UI-STATE-ACCEPTANCE.md), [BYOT acceptance](../architecture/BYOT-END-TO-END-ACCEPTANCE-PROGRAMME.md), [Ellie](ELLIE-INTELLIGENCE-ACCEPTANCE.md).

## What is established

- The Render production backend is live on the baseline commit. The Vercel production alias for the signed-in app is ready. Neither observation is an operational sign-off.
- Canonical and Peekaboo both list the main application migration bodies by name through 231 at the head of the release sequence. Hosted timestamps differ; matching names alone do not prove schema equivalence. Peekaboo additionally carries test-only Inventory fixtures and 232 (Market contributor submission); do not mirror either entry automatically.
- [!400](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/400) shipped truthful Home coverage labels. [!389](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/389) has ordinary CI green after fixture cleanup correction; require fresh protected evidence before calling the candidate ready. [!385](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/385) is the Inventory candidate; verify with separate roles before integrating. [!399](https://gitlab.com/iamsamuelmanda/Enerlectra/-/merge_requests/399) proved signed-in private author/editor/outsider behaviour on Peekaboo, not publication or production readiness.
- At baseline there are 25 open merge requests, 23 targeting main. Some are stacked or historical; review content and intent before closing. Never remove unique work or skip branch protection. Prefer one existing candidate per change.

## Design and product decisions

**Enerlectra owns the platform. Each organisation owns its operating model.** Connected Precision is one design language: Dispatch Console's visual foundation, Field Companion's mobile ergonomics and evidence chronology, and Signal Desk's prioritisation and restraint. This is not dispatch as a product model. Keep evergreen/lime branding restrained; use distinct accessible status cues, intentional type, real icons, compact work-first layouts and no decorative card grids. Preserve superior production Search, notifications, org switcher and Home / Ellie / More. The approved experience informs the actual implementation; private preview state toggles, fake tenants and canned answers never ship.

Ask what the business does and what it wants to accomplish; no sector classification, mandatory tool connection, invitation, Ellie chat, or long questionnaire. Support skip, resume and later extension. Consequential configuration needs confirmation. On Home, distinguish owns / can help / may see / may decide and show ordinary work alongside relevant exceptions. A site, warehouse, device or installation belongs only to a job that needs it. Account, organisation membership, relationship, assignment and authority are separate. A Situation is coordination when justified, not the parent record for routine operations. Use Settings to configure, operational surfaces to work; do supported tool operations inside the app, and return to the same context after provider consent. No inference expands permissions.

## Evidence vocabulary and release gates

- **Implemented and verified** is bounded to the named operation, exact source, environment, roles and evidence. A fresh authorised client must read back the original persisted result; attach evidence identifiers without customer data.
- **Implemented, not verified** includes code, fixture browser behaviour and green ordinary CI without corresponding hosted proof. **Partial** means a material step is still unavailable or unproven. **Missing** means the domain operation does not exist. **Externally blocked** names the dependency; distinguish permission or provider limitations from unfinished engineering.
- Each row below inherits a common acceptance matrix: native records and relationships; lifecycle and valid transitions; create/read/change/archive where applicable; separate responsibilities, permissions and decisions; surviving evidence/history; appropriate cross-capability/provider relationships; verified Ellie awareness or execution where supported; Search and relevant notifications/insights; phone/tablet/desktop; safe error, duplicate, session and connectivity recovery; exact CI, signed-in readback, runtime and real provider proof as applicable. Mark non-applicable checks explicitly with reason rather than requiring needless features.
- Keep evidence types distinct: source review, automated local/fixtures, protected signed-in synthetic, deployed runtime, authorised provider and real-world outcomes. Never retry an uncertain financial, communication or device action without checking its original receipt. Use isolated data and reject unrelated tenant access. No unapproved paid commitment, external action or production migration.

## Capability completion matrix

The earlier signed-in sample suite is evidence for bounded saved operations only, not complete current-production or live-provider evidence. Start each row as **partial** until its material operations and readback are established.

| Native capability | First operational proof and material gaps to distinguish |
| --- | --- |
| Customer Management | Create/import, resolve duplicates and establish payer, beneficiary or contact as a relationship, not a login. Confirm scoped timeline, edit/archive and cross-session access. |
| Site Management | Create a permitted site, confirm a movable map pin or a shared location, retrieve older sites and link actual equipment. Distinguish an area from a confirmed entrance; test searching before save, denied location access and low connectivity. |
| Installation | Move an installation through authorised milestones, evidence and handover to its exact recipient. No installation prerequisite outside jobs that need it. |
| Commissioning | Persist checks and measured readings, reject failed required checks, retain corrections and confirm independent acceptance on the run itself. |
| Warranty | Determine actual coverage, record inspection and approve a remedy. Verify the customer outcome; any inventory movement is a separate native event with independent authority. |
| Maintenance | Schedule and complete preventive maintenance and handle a corrective event; prove schedule/replay and independently verify the asset history. |
| Field Service | Assign an exact visit, progress with admissible evidence, save the report once despite lost response, read back with another authorised role. A completed report is not proof of physical recovery. |
| Payment Reconciliation | Identify the correct payer, match a receipt and allocation, handle a discrepancy, independently verify settlement where required. Prove scoped routine finance access without org admin; separate PaygOps record, credit, settlement and power restoration. |
| Collections | Read the actual obligation and schedule, record a promise, dispute or authorised allocation, and derive correct outstanding amount. Verify duplicate input safety and only send approved communications. |
| Customer Support | Open the original case, use governed evidence from a message, verify the outcome through a separate role and review the history. Linking a report never proves resolution. |
| Remote Service | Confirm exact device and context, governed approval and safe attempt, then independently verify outcome. Local receipts cannot prove physical execution; no real device write in ordinary acceptance. |
| Monitoring | Record a genuine authorised test event, assign and verify on the alert, distinguish acknowledged/closed from independently restored. Prove later learning does not inherit approval. |
| Contract Management | Persist counterparties, milestones, obligations, revisions and the exact schedule; verify delegated access and change history. Producer performance requires measured data, contract window and governed decision, not an assumed breach. |
| Portfolio Reporting | Reconcile defined metrics against authorised original records, retain time ranges and provenance, explain incomplete coverage, separately verify scheduled delivery. |

Inventory is a bounded dependency where a verified return must affect saleable stock; prove disposition and a separate sales readback. Installed assets and stock remain different. For procurement, supply chain, project work and producer performance, add the smallest native dependency supported by actual workflows; do not create a generic ERP or speculative capability catalogue.

## Implementation queue and acceptance levels

| Workstream | Baseline and next evidence required |
| --- | --- |
| A · Consolidation | Reconcile overlapping candidates by exact tree and intent, verify migration dependencies on baseline, obtain protected proof and verify deployment after merge. Do not reopen already integrated changes. |
| B · Production journey | Account/access, organisation, optional eligible work, scoped invite and Home exist as foundations. Prove a real first-use continuation with graceful skip/resume; then extend progressive business activities, imports and tool consent. PWA installation, independent Android/iPhone, exact sign-in/invite return and same-device account handoff need evidence; no offline financial or equipment operations. |
| C · Native outcomes | Use the matrix above. Prove different roles and data from distribution, energy-as-a-service, PAYGo/mini-grid, producer, installation, maintenance/support and hybrids. Include ordinary successful jobs, not only exceptions. |
| D · Tools | Gmail has a bounded read foundation and Support linkage; verify consent return, record linkage and recovery. WhatsApp has inbound foundations; verify authorised in-app history/replies and provider restrictions separately. Sheets and Drive are not verified full workspaces. PaygOps case evidence is not settlement or activation proof. No new Lenco onboarding or merchant dependency; preserve historical records. Keep discovery, connection, enablement and actor authority distinct. |
| E · Intelligence | Extend existing Home, Search, notifications and Ellie; shared original records, no parallel queue. Require authority, provenance, actionable insights, exact assignment, safe execution, verified outcome and governed learning. Observability gaps are not all-clear. Prove Monitoring and payment evidence separately. |
| F · Commercial | Guided demonstrations, controlled design-partner onboarding and general availability each require their own evidence. Controlled synthetic scope is not permission to process partner data. Confirm operational, privacy and provider readiness before real onboarding; general availability is not signed off. |

On each increment update the relevant row with MR, exact head, affected operation, whether it is live, verification links and next unproved dependency. Keep this register in the application repository; do not publish operational secrets, private test identifiers or customer records in it.

### B · First-use implementation evidence

On the first-use continuation candidate `f7e349ad0d21bb256ccf00548bc19936a6f92c54` based on `e62b286f`, a newly created company workspace keeps an optional first-job choice on Home even if its owner selected “Decide later” before creation. The owner can choose, pause, resume after reloading the same tab, or dismiss. An existing workspace or invitation does not start this guide. Choosing a job does not configure a capability; only the existing authorised “Turn on and start” action can do that, and it opens the native work area after confirming the save.

Verification on the candidate: both TypeScript checks passed, six local preference/auth policy cases passed, and six Chromium first-use cases passed against fixture-backed auth and workspace APIs. The 390 px first-use case created a workspace, deferred, reloaded, chose, paused, resumed and observed exactly one capability activation only after explicit confirmation. It did not trigger an invite or integration request. Desktop and 390 px checks also retained the existing connected-inbox, Field Service, missing-access, returning-viewer, and signup paths.

This is app implementation and isolated browser proof, not live account, email-delivery or hosted proof. Resume is a preference for the current browser tab (up to two hours in session storage), not an account-level cross-device feature. The job choices remain Customer Support and Field Service. Progressive business activities, expanded first-job options, broader operating models, and real device/PWA and signed-in runtime acceptance remain open.
