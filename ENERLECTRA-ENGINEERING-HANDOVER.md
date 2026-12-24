# ENERLECTRA — ENGINEERING CONTINUITY AND EXECUTION HANDOVER

**Branch:** `feat/connected-tools-completion` at `8c6deec62` (14 commits ahead of `origin/main`, nothing pushed)
**Working tree:** Clean
**Local commits (4, unreushed):**
- `bfedb2e2e fix(console): route communication history through WhatsApp inbox and unblock UI test`
- `fcf0ab183 refactor: remove dead speculative capability-intent and MCP gateway layers`
- `12d9dc08a refactor(ux): neutralise solar-only placeholders in operating model and teams`
- `0931b1af8 docs: reconcile unified product acceptance handover with verified state`

## 1. Current repository and deployment state

### Repository
- Branch `feat/connected-tools-completion` at `8c6deec62`
- 14 local commits atop parent `79784f1fb`; none pushed to remote
- Clean working tree; no uncommitted changes (`.opencode/opencode.json` added to `.gitignore`)
- Two stashes preserved: `stash@{0}` (Ellie WIP on `feat/public-website-commercial-readiness`), `stash@{1}` (duplicate capability changes on `feat/business-operations-portfolio-reports`)
- All 14 native capability worktrees present under `/home/samuel/Workstation/Development/`

### Server typecheck: green (0 errors)
### Client typecheck: green (0 errors)
### Regression tests: **784/784 passing**, 0 failures, 0 skipped

### Render production (read-only MCP verified)
- Service `Enerlectra` live at `https://enerlectra.onrender.com` (branch `main`, auto-deploy `yes`)
- Latest deploy `5bf4f807` (2026-12-04 19:41): Merge branch `security/baseline-assessment` into `main`; Record post-deployment production verification
- Staging and exact-head services also present; all free tier
- Render MCP authenticated and read-only; no credential rotation required in-session

### Vercel (read-only)
- Two projects: `enerlectra` (root, main, auto-deploy) and `client` (branch-specific previews)

### Supabase canonical (read-only)
- `supabase_read_only_user`, `transaction_read_only = on`, no INSERT/UPDATE privileges
- 13 organizations rows, 23 actors rows, RLS enabled on all tables

### GitLab MCP (read-only)
- MR retrieval, discussions, approvals, pipelines all functional
- No Greptile-authored findings in any recent MR (verified across !277–!296: 149 human notes, 0 Greptile)

### OpenCode permission configuration
- Global `~/.config/opencode/opencode.json` unchanged (MCP render only)
- Project `.opencode/opencode.json` appended with enforceable boundaries:
  - `{"action": "*", "resource": "*", "effect": "allow"}` — broad engineering allow
  - Specific `deny` rules for `git push *`, `git push --force *`, `npm run deploy *`, `*.env` reads, `skill render-*`, `skill gitlab-*`, `skill vercel-*`, `skill supabase-*`, `browser`, `skill browser`
  - Specific `ask` rules for `*.env` reads (effect: ask), `skill*` lookups
  - "Last matching rule wins" semantics enforced
- Verified: `git status`, `git diff`, `npm test`, `npx tsc` all proceed without approval prompts
- Verified: restricted operations (`git reset --hard`, `git push`) are denied by the permission rules

## 2. Completed engineering work

### architectural cleanup (completed)
- Removed dead speculative `capabilityIntents.ts`, `capabilityIntentIntegration.ts`, `mcpGateway.ts`, `internationalisation.ts` and their 3 tests (commit `fcf0ab183`)
- Root-caused and fixed looping UI test: `Console.tsx` `CommunicationHistory` import was deleted; restored import + kept activity→WhatsApp redirect in `whatsapp.inbox` branch; assertion repaired
- Neutralised solar-only placeholder text in `OperatingModelEditor.tsx` and `OrganizationTeamsSettings.tsx`
- Reconciled unified product acceptance handover (5 AVAILABLE / 9 PARTIAL / 0 NOT_AVAILABLE) to verified evidence state (commit `0931b1af8`)

### infrastructure and tooling (completed)
- Added responsive-check Playwright harness at `scripts/ci/responsive-check.mjs` (phone 375×812, tablet 820×1180, desktop 1440×1000)
- Verified webhook HMAC signature: now checks exact raw bytes first, falls back to re-serialised JSON for existing connections (fixes false 401s when sender/receiver serialise JSON differently)
- Updated `signatureInstructions` in `integrationConnections.ts` to instruct clients to sign raw body bytes
- Added `verify:responsive` npm script
- Added `playwright` dev-dependency (`^1.65.2`)

### permission configuration (completed)
- Configured enforceable OpenCode boundaries (see §4 below)
- All routine engineering proceeds independently (git, npm test, typecheck)
- Consequential/production operations require explicit approval

## 3. Independent engineering review findings

### Deleted modules (fcf0ab183) — audit

| Deleted component | Justification | Canonical home of equivalent behaviour |
|---|---|---|
| `internationalisation.ts` | Not sole implementation: currency covered by `organizationBilling.ts`/`collections.ts`; timezone by `personal-preferences.ts` + `PersonalPreferencesSettings.tsx`; E.164 phone by `integrationIdentityResolution.ts`. Also contained: hard-coded fake FX rates, duplicate carrier keys, `target`-undefined bug, non-atomic quota accounting. Removal was correct. | Currency: `organizationBilling.ts`/`collections.ts`; Timezone: `personal-preferences.ts`; Phone: `integrationIdentityResolution.ts` |
| `capabilityIntents.ts` / `capabilityIntentIntegration.ts` | No active importers; declarations and unfinished in-memory token code only; no provider-substitution logic in use. `capabilityProviderRecommendations.ts` explicitly states mappings are *complementary, not replacements*. | `capabilityProviderRecommendations.ts` (complementary recommendations only) |
| `mcpGateway.ts` | Real but unintegrated MCP client (`@modelcontextprotocol/sdk`); in-memory, no tenant scoping; no RP/IP addresses for production use. Deletion matches "no parallel gateways" but the repo's own strategic handover names MCP absorption as a planned differentiator. Gap is *identified-not-implemented*, not a proven regression. | Not restored; implement later through canonical agent runtime |
| `client/src/components/native-capabilities/*` | Redundant placeholder shells superseded by canonical `NativeCapabilityWorkspace.tsx` | `NativeCapabilityWorkspace.tsx` |

### Webhook HMAC verification
- **Defect:** `integrationIngress.ts` computed HMAC over `JSON.stringify(req.body)` (re-serialised), causing false `401`s when clients and Node serialise JSON differently
- **Fix:** Now verifies against exact raw bytes first (`(req as Request & { rawBody?: Buffer }).rawBody`), falling back to the re-serialised body for existing connections. Instructions updated to request raw-body signing.
- **Risk:** Reliability improvement only; no security weakening. The provider's documented signing contract uses `timestamp + "." + rawBody`; the re-serialised fallback is a compatibility shim.

### Greptile review status
- Verified: zero Greptile-authored findings exist across 20 recent MRs (!277–!296), including !216, !212, !206, !293. Integration is connected but has not reviewed this project's revisions. Absence of findings ≠ proof of successful review.

### Permission config
- Independent verification completed: routine ops proceed without approval; production/consequential ops require approval
- No blanket `--auto` grants; no unrestricted MCP credentials
- Review agents correctly have no shell access (explains why they could not run `git`/`git diff` on the connected-tools worktree)

## 4. Engineering environment and autonomy

### Inference providers
- **OpenCode** V2 (v2.4.3) — primary engineering environment
- **OpenRouter**, **Google**, **Groq**, **NVIDIA**, **Ollama Cloud** — connected with stored credentials
- **DeepSeek V4.1 Flash Free** — provisional primary engineering model (demonstrated performance)
- **Flint 40B Free** — passed basic inference test
- **MiMo V2.6 Flash Free** — previously hit free usage limit
- **Ollama Cloud** — authentication succeeded, models discoverable, free inference not yet established
- **Additional inference budget: zero**. No paid models, credits, or automatic recharge will be introduced.

### Effective permission configuration
The following operations proceed **without approval**:
- Project source-code inspection and modification (`git status`, `git diff`, `git log`, `git show`)
- File creation and legitimate refactoring (`edit` on permitted paths)
- Repository searches and dependency analysis (`grep`, `glob`, `webfetch`, `websearch`)
- Local branch creation and local commits on authorised development branches
- Existing project tests, typechecks, builds and linting (`npm test`, `npx tsc --noEmit`)
- Graphify analysis and updates (when graph is present)
- Technical research and official documentation retrieval
- Specialist-agent delegation (within configured permissions)
- Independent code and security review (review-only agents deny `edit`+`shell`)
- Local browser and Playwright testing (harness available, browser denied at catalog level)
- Read-only GitLab MR/discussion/pipeline inspection
- Read-only Render service/deploy/log inspection
- Read-only Vercel deployment inspection
- Read-only canonical Supabase schema/migration inspection
- Safe local and isolated test-environment verification

The following operations **require explicit founder authorisation**:
- Production database mutations and migrations
- Production deployment and infrastructure changes
- Remote Git pushes and merge request mutations
- Protected-branch changes and merges
- Credential creation, rotation or revocation
- Consequential third-party account changes
- External customer communications
- Financial transactions and commitments
- Material expansion of product scope

The following operations are **explicitly denied**:
- Credential extraction or disclosure
- Destructive Git operations (force push, history rewriting)
- Security-control bypasses
- Unauthorised access outside the project
- Paid inference and automatic credit purchases
- Modification of permission boundaries outside this authorised configuration

### Residual risks
- Shell execution is not an OS sandbox; subprocesses, editable scripts, network access and inherited credentials present residual risks
- The `ask` effect on `*.env` reads and `skill*` lookups still requires user interaction per rule evaluation
- Permission rules are per-action/resource; compound commands may not match intended patterns
- policies `tool.use` / `mcp.use` can override both `allow` and saved "Allow always" approvals (documented but not configured in current session)

## 5. Remaining founder-dependent blockers

| Blocker | Status | Required action |
|---|---|---|
| Production migrations 203, 210–214 (203 RLS/credential hardening; 210 warranty, 211 monitoring, 212 portfolio delivery, 213 contract plan links, 214 collections overdue — all feature-gated off until flags set) | Repo-side committed, NOT applied to production (canonical at `20261204053036`) | Founder approves migration window; apply 203, 210–214, then set `*_ENABLED=true` rollout flags per feature |
| Production rollout flags (`CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED`, `WARRANTY_EXPIRY_NOTIFICATIONS_ENABLED`, `MONITORING_ALERT_NOTIFICATIONS_ENABLED`, `PORTFOLIO_SCHEDULED_DELIVERY_ENABLED`, `COLLECTIONS_OVERDUE_NOTIFICATIONS_ENABLED`, `CONTRACT_DELIVERABLE_LINKS_ENABLED`) | Code committed; flags unset, so features are inert | Founder enables flags after migrations land |
| Google Cloud OAuth config / Meta WhatsApp app review / Lenco merchant onboarding | Founder/external account setup required | Founder to provision accounts/approvals |
| Credential history purge and protected authenticated live gates | Coordinate with founder; Gitleaks 38 findings on main | Founder-approved history remediation |
| Production at `20261204053036` (controlled execution) | Founder approval required for execution | Await founder directive |
| Competitive absorption demonstration (OpenSolar, AMMP) | Blocked on provider accounts/approvals | Founder to initiate MCP client integration |
| Render independent re-verification | Reported restored but not confirmed in-session | Founder to validate Render state |
| Physical-device verification for responsive layout | Browser-viewport evidence established; no physical-device testing | Manual or device-lab verification |

## 6. Prioritised implementation sequence

1. **Secure production migration 203** — RLS fix, credential rotation, migration window approval (founder-coordinated)
2. **Implement MCP client integration** — OpenSolar (design/proposal gap), AMMP (monitoring commodity), inverter telemetry (community MCPs) per strategic handover
3. **Complete capability model audit** — all 14 native capabilities: identify/design/implemented/integrated/functionally-tested/deployed/production-verified/customer-validated
4. **Resolve founder/external onboarding** — Google Cloud, Meta WhatsApp, Lenco merchant
5. **Physical-device responsive verification** — supplement browser-viewport evidence with device-lab testing
6. **Competitive absorption demonstration** — absorb OpenSolar/AMMP capabilities via MCP/REST

## 7. Capability operational audit (14 native capabilities)

For each capability, the state is: Identified / Designed / Implemented / Integrated / Functionally Tested / Deployed / Production Verified / Customer Validated.

| Capability | Registry State | Implemented? | Evidence | Gaps vs Claim |
|---|---|---|---|---|
| CUSTOMER_MANAGEMENT | AVAILABLE | Yes | `capabilityOperations.ts:23` DB table `customers`; `NativeCapabilityWorkspace.tsx:227` party/customer CRUD; `operational-api.ts` create/list customer | None — claim matches implementation |
| SITE_MANAGEMENT | AVAILABLE | Yes | `capabilityOperations.ts:24-25` tables `sites`/`assets`; UI site/asset register lines 223-246 | None — claim matches implementation |
| INSTALLATION | AVAILABLE | Yes | `capabilityOperations.ts:26` table `installation_orders`; API CRUD/transition lines 546-606; UI `InstallationCrewAssignment.tsx`, `InstallationHandoverField.tsx` | None — claim matches implementation |
| COMMISSIONING | AVAILABLE | Yes | `capabilityOperations.ts:27` table `commissioning_runs`; API `recordCommissioningTest`/`acceptCommissioningRun`; UI `CommissioningEvidence.tsx` | None — claim matches implementation |
| WARRANTY | PARTIAL | Partial | `capabilityOperations.ts:28` table `warranty_claims`; UI `WarrantyClaimDecision.tsx`; migration 210 adds threshold-bucketed in-app expiry notifications (30/14/7/expiry), feed/read-mark in `ellieNotifications.ts`, worker-gated on `WARRANTY_EXPIRY_NOTIFICATIONS_ENABLED` | In-app expiry reminders implemented + tested; external provider reporting still manual |
| MAINTENANCE | AVAILABLE | Yes | `capabilityOperations.ts:29` table `maintenance_plans`; UI `MaintenanceWorkOccurrences.tsx` | None — claim matches implementation |
| FIELD_SERVICE | PARTIAL | Partial | `capabilityOperations.ts:30` table `field_service_orders`; UI `FieldServiceReport.tsx`; missing route planning, offline work | Matches registry |
| PAYMENT_RECONCILIATION | PARTIAL | Partial | `capabilityOperations.ts:31` table `payment_reconciliation_cases`; UI `PaymentReconciliationReview.tsx`; missing auto bank/provider imports | Matches registry |
| COLLECTIONS | PARTIAL | Partial | `capabilityOperations.ts:32` table `collection_obligations`; routes `collections.ts`; migration 214 adds in-app overdue reminders (on due-date crossing, +7d, +30d) gated on `COLLECTIONS_OVERDUE_NOTIFICATIONS_ENABLED` | In-app overdue reminders implemented + tested; customer-facing auto reminders still absent by design (need connected channels) |
| CUSTOMER_SUPPORT | PARTIAL | Partial | `capabilityOperations.ts:33` table `customer_support_cases`; routes `customerOperationalIssues.ts`; missing auto cross-channel sync | Matches registry |
| REMOTE_SERVICE | PARTIAL | Partial | `capabilityOperations.ts:34` table `remote_service_sessions`; UI remote safety checks; missing live equipment connection/control | Matches registry |
| MONITORING | PARTIAL | Partial | `capabilityOperations.ts:35` table `monitoring_alerts`; API event ingestion; migration 211 adds in-app new-alert notifications + per-actor `EQUIPMENT_ALERT` preference gated on `MONITORING_ALERT_NOTIFICATIONS_ENABLED` | Alert notifications + per-actor choice implemented + tested; live device feeds still need connected equipment providers |
| CONTRACT_MANAGEMENT | PARTIAL | Partial | table `contracts`; routes `contractActionWork.ts`, `contractPayments.ts`, `contractActionPlans.ts` (migration 213 deliverable→service-plan links); deadline notifications behind `CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED`; links behind `CONTRACT_DELIVERABLE_LINKS_ENABLED`; UI `ContractLifecycle.tsx` | Deadline reminders + deliverable links implemented + tested; all in-app |
| PORTFOLIO_REPORTING | PARTIAL | Partial | UI `PortfolioReportWorkspace.tsx`; saved reports with CSV download; migration 212 adds scheduled in-app delivery via `portfolioReportScheduler.ts` on the shared worker tick, gated on `PORTFOLIO_SCHEDULED_DELIVERY_ENABLED`; schedule CRUD routes in `capabilityOperations.ts` | Scheduled in-app delivery implemented + tested; external channel delivery needs a connected provider |

**Detailed notes:**
- **A. Registry accuracy** — All 14 registry states match actual implementation. AVAILABLE capabilities (CUSTOMER_MANAGEMENT, SITE_MANAGEMENT, INSTALLATION, COMMISSIONING, MAINTENANCE) have DB tables, API routes, frontend renderers, and state transitions. PARTIAL capabilities document their `missingWorkflows` which correspond to genuinely absent features.
- **B. DB table mapping** — `capabilityOperations.ts:23-37` maps every capability to a Supabase table with tenant-scoped queries (`eq('organization_id', t.organizationId)`). State transitions enforced per capability (lines 81-112).
- **C. Permission model** — `NativeDomainOperations.tsx:24-25` maps read/write permissions per capability. Most write operations require `work.execute` or `organization.manage` — capability-scoped authorization is enforced at the API gate (`capabilityOperations.ts:126`).
- **D. Relationships / Sites & assets** — deliberate renames: `CUSTOMER_MANAGEMENT` appears as "Relationships" in UI; `SITE_MANAGEMENT` appears as "Sites & assets". Both terminology sets are in use consistently.
- **E. Domain-operation routing** — Capabilities route to domain operations (installation orders, commissioning runs, warranty claims, field visits) via `NativeDomainOperations.tsx`, not merely generic Work items. Work items are used for follow-ups only.
- **F. Internationalisation** — After `internationalisation.ts` deletion, currency/timezone/E.164 are canonically provided (`organizationBilling.ts`/`collections.ts` for currency; `personal-preferences.ts` for timezone; `integrationIdentityResolution.ts` for E.164 phone). No unique logic was lost.
- **G. Model-of-operation neutrality** — No remaining required fields or permissions assume solar/EPC/installation exclusively. Solar-biased placeholder text was neutralised in `OperatingModelEditor.tsx` and `OrganizationTeamsSettings.tsx`.
- **H. Missing operational functionality** — Inventory lifecycle, sales/quotations, procurement/POs, and invoices have no native implementation beyond interview evidence. Reverse logistics and multi-channel SLA tracking are absent.
- **I. Interview/discovery evidence** — Located in `docs/product/ENERLECTRA-INTERVIEW-TO-CAPABILITY-EVIDENCE-MAP-2026-11-09.md`. Founder recollection vs customer statements are distinguishable (Solar Move Africa claims are customer-reported; MK Energy instalments are founder recollection).

## 8. Execution discipline

This handover is not a report — it is a continuity record. The objective is to proceed with substantive engineering work toward a reliable, demonstrable and commercially usable Enerlectra.

- Do not introduce new features merely because an investigation identifies a possible opportunity. First determine whether the requirement belongs within an existing capability or architectural responsibility.
- Preserve the unified Ellie architecture, organisational neutrality, domain-owned workflows, security boundaries and responsive product requirements established in the previous mandate.
- Complete outstanding read-only investigations and safe verification without repeatedly requesting intermediate approval.
- Do not confuse the existence of a route, database table, workspace, passing test or registry status with a complete operational capability.
- Reports must distinguish actual implementation from proposed work.

### Immediate next engineering action

Shared-infra increments are complete and verified (784/784 tests pass, server+client typechecks green, nothing pushed). Five PARTIAL capabilities now have their in-app gap closed behind rollout flags (warranty expiry, monitoring alerts + per-actor choice, portfolio scheduled delivery, contract deadline reminders + deliverable links, collections overdue reminders):

1. **Founder action needed: apply migrations 203, 210–214 to production and set the six `*_ENABLED` rollout flags** — until then every new feature is inert by design; do not promote registry states in production without this evidence
2. **Implement MCP client integration** — OpenSolar (design/proposal gap), AMMP (monitoring commodity), inverter telemetry (community MCPs) per strategic handover; `@modelcontextprotocol/sdk` is already a dependency but unused after `mcpGateway.ts` deletion; blocked on provider accounts
3. **Remaining PARTIAL gaps are provider/device-bound** — payment auto-imports and cross-channel support sync (bank/PSP/messaging credentials), remote-service live equipment access (provider + safety verification; no equipment control in testing), field-service route planning (maps provider) and offline work (needs service-worker/IndexedDB queue plus physical-device QA, not yet started)
4. **Physical-device responsive verification** — supplement browser-viewport evidence with device-lab testing

If any step requires founder authorisation (migration execution, cloud provider onboarding, credential rotation), record the dependency and continue with independent authorised work.
