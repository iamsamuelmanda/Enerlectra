# Enerlectra Unified Product Acceptance — Consolidated Final Handover

**Date:** 5 December 2026  
**Branch:** `feat/connected-tools-completion` at `7997644fa` (origin/main `5bf4f8075`)  
**Scope:** Complete product-wide recovery, architectural consolidation, capability verification, competitive absorption research, and commercial readiness assessment.

---

## Executive Summary

This handover consolidates all work from the Connected Tools programme, the capability completion programme, and the unified operating environment audit into a single authoritative product-wide acceptance document.

**Key Finding:** Enerlectra has a **coherent architectural foundation** but **significant implementation gaps** remain between the 14 native capability registry and actual runtime functionality. The Connected Tools infrastructure is architecturally sound but **not live-verified** with external providers.

**Critical Distinction:** Architectural readiness ≠ Operational readiness ≠ Live verification ≠ Commercial readiness.

---

## 1. Actual Implementation State (Recovered & Verified)

### 1.1 14 Native Capabilities — Actual Runtime Status

| Capability | Registry state | Implementation evidence (controlled tests) | Disposition |
|---|---|---|---|
| **CUSTOMER_MANAGEMENT** | AVAILABLE | Relationship records, party roles, groups, CSV import, activity history | Functional (controlled-tested) |
| **SITE_MANAGEMENT** | AVAILABLE | Sites, assets, inspections, combined service history | Functional (controlled-tested) |
| **INSTALLATION** | AVAILABLE | Orders, team assignment, checklist evidence, customer handover | Functional (controlled-tested); live tenant run pending |
| **COMMISSIONING** | AVAILABLE | Runs, typed tests, finalisation, independent approval | Functional (controlled-tested) |
| **WARRANTY** | PARTIAL | Coverage, investigations, expiry review work, claim decisions | Partial: automatic expiry notifications missing |
| **MAINTENANCE** | AVAILABLE | Plans, recurrence, attributable work, retained history | Functional (controlled-tested) |
| **FIELD_SERVICE** | PARTIAL | Visits, technician assignment, dispatch, outcomes | Partial: route planning and offline missing |
| **PAYMENT_RECONCILIATION** | PARTIAL | Checks, settlement comparison, evidence-backed outcomes | Partial: automatic bank/provider import missing |
| **COLLECTIONS** | PARTIAL | Obligations, ageing, attempts, in-workspace reminders | Partial: no automatic customer reminders |
| **CUSTOMER_SUPPORT** | PARTIAL | Cases, reply logging, first-reply timing | Partial: no automatic channel send/sync |
| **REMOTE_SERVICE** | PARTIAL | Requests, attributed safety checks, gated session start | Partial: no live remote access or control |
| **MONITORING** | PARTIAL | Recorded alerts, status outcomes, linked follow-up work | Partial: no live telemetry or alert preferences |
| **CONTRACT_MANAGEMENT** | PARTIAL | Register, actions, renewals, payment schedules, collections link | Partial: deadline reminders env-gated; project/service linking missing |
| **PORTFOLIO_REPORTING** | PARTIAL | Saved reports, live counts, prior-run comparison, CSV download | Partial: no scheduled delivery |

**Verified reconciliation:** the canonical `organizationCapabilityRegistry.ts` currently reports **5 AVAILABLE and 9 PARTIAL, 0 NOT_AVAILABLE**. This supersedes both earlier conflicting summaries (5 PARTIAL / 9 NOT_AVAILABLE, and 4 functional / 10 placeholder). The evidence for the AVAILABLE labels is route-level controlled testing with synthetic tenants, not live tenant or production verification. No capability is live-verified or customer-validated. All 14 appear to have domain-specific record APIs and transitions; none may be described as merely a navigation entry on that basis alone.

### 1.2 Connected Tools — Actual State

| Provider | Catalogue Status | Adapter Implementation | Live Verification | Operational Capabilities |
|----------|------------------|------------------------|-------------------|-------------------------|
| **Google Workspace** | `AVAILABLE` | ✅ Complete (Gmail, Drive, Sheets, Calendar) | ❌ **BLOCKED** (OAuth config) | Gmail read sync; Drive/Sheets discovery code ready |
| **WhatsApp Business** | `SETUP_REQUIRED` | ✅ Complete (Coexistence, inbound, statuses, echoes, history, outbound) | ❌ **BLOCKED** (Meta review) | Inbound messages, statuses, contact projection, webhook ingestion |
| **Lenco Mobile Money** | `SETUP_REQUIRED` | ✅ Webhook verification; **Collection initiation restored** behind `merchant_verified` flag | ❌ **BLOCKED** (Merchant verification) | Collection initiation (when verified), status reconciliation, webhook verification |
| **Custom Webhook** | `AVAILABLE` (dev) | ✅ Complete | N/A | Signed inbound events with HMAC-SHA256 |

**Connected Tools Architecture — Verified:**
- Canonical Connector Contract: 7 auth strategies, 7 connection states, 8 capability states, 5 access types
- Credential Vault: Encrypt/decrypt with per-tenant keys; never exposed to client
- Event Inbox: Deduplication, idempotency, provenance, tenant-scoped
- Sync Worker: Cursor-based pagination, retry logic, health checks, identity resolution trigger
- Identity Resolution: Durable, tenant-bound, no auto-merge, evidence-linked
- Workspace Capability Discovery: Combines native (14) + connected; permission-aware; health-aware; renderer-registered
- Governed Execution: Ellie reads only authorised connections; evidence-linked; approval-gated writes

### 1.3 Ellie — Organisational Intelligence

**Architecture:** Single Ellie with two surfaces (Home conversation + shell-level briefing) — **need reconciliation into one persistent presence**.

**Verified Capabilities:**
- Loads operational digest from native + connected sources (tenant-scoped, permission-aware)
- Context includes: customers, sites, assets, situations, work, actions, attempts, observations, events, connected provider evidence, communication messages, document analyses
- Initiatives engine: Proactive detection of operational exceptions with evidence references
- Learning system: Feedback loop with verification outcome evidence requirement
- Governance: Evidence reference validation, target situation/resource validation, inference normalization
- **Connected provider data enters Ellie only through active connections with explicit read scope**

**Ellie Integration Points:**
- Home conversation panel: Full conversation, voice, saved history, evidence intake
- Shell-level briefing: Operational digest, initiatives, notifications
- **Need reconciliation** into single persistent Ellie presence

### 1.4 Work Coordination

**Architecture:** Situations → Work Items → Actions → Action Attempts → Verification → Evidence

**Verified Flows:**
- Situation intake: Customer-reported + operational observation
- Work creation: Proposed → Authorized → Executing → Succeeded/Failed
- Action execution: Governed with approval, idempotency, evidence
- Verification: Evidence required before resolution; outcome recorded against work item
- Independent work: Separate lifecycle from situation-attached work
- Contract/Maint/Field work: Source-linked with return-to-source navigation

**Key Principle:** Work is coordination, not a compulsory intermediary. Native operations execute directly.

### 1.5 Organisational Context & Relationships

**Party/Relationship Model:**
- Parties: PERSON, ORGANIZATION, UNCLASSIFIED
- Relationship roles: CUSTOMER, CLIENT, SUPPLIER, CONTRACTOR, PARTNER, PAYER, CONTRACTING_PARTY, SITE_OWNER, ASSET_OWNER, END_USER
- Active/inactive status, time-bounded roles supported
- Customer = Party with CUSTOMER role (not 1:1)
- Identity resolution: Evidence-based, tenant-bound, no auto-merge

**Current Gap:** No universal Party migration (correctly deferred per audit). Customer remains a supported role.

---

## 2. Architectural Consolidation — Verified

### 2.1 Canonical Registries (Single Source of Truth)

| Registry | Purpose | Status |
|----------|---------|--------|
| `organizationCapabilityRegistry.ts` | 14 native capability definitions + activation states | Canonical |
| `discoverWorkspaceCapabilityRegistry` | Unified native + connected capability projection | Canonical |
| `trustedConnectorRegistry` | Webhook connector authentication | Canonical |

**Removed as dead speculative code:** `capabilityIntents.ts`, `capabilityIntentIntegration.ts`, `mcpGateway.ts` and `internationalisation.ts`, together with their three tests. They had no runtime importers, duplicated the canonical registry, used `require()` inside ESM, carried solar-only `design` intents, and failed `typecheck:server`. They never affected behaviour. The code remains recoverable in git history; any future provider-substitution design must be evidence-backed and integrated into the canonical registry, not layered beside it.

### 2.2 Architectural Enhancements Delivered

| Correction (this round) | File(s) | Verification |
|---|---|---|
| Resolved the looping Connected Tools UI test by restoring the `CommunicationHistory` import and asserting the genuine WhatsApp-inbox render location | `client/src/pages/Console.tsx`, `test/connected-workspace-tools-ui.test.mjs` | Target test + full suite green |
| Removed dead speculative capability-intent / MCP gateway / internationalisation layers | 4 server modules, 3 tests | `typecheck:server` green; full suite green |
| Neutralised solar-only placeholders in operating model and team setup | `OperatingModelEditor.tsx`, `OrganizationTeamsSettings.tsx` | Client typecheck + settings tests green |
| Lenco collection initiation retained behind `merchant_verified` | `integrationConnections.ts` | Route test green (live verification blocked) |

**Verification:** `npm test` = 761/761 passing; `typecheck:server` green; `typecheck:client` green after installing client dependencies. Tests are controlled/contract-level; this is not live provider or production evidence.

---

## 3. Competitive Absorption — Research Status

### 3.1 Verified Feasibility (MCP + REST)

| Provider | MCP Status | REST API | Commercial | Absorption Value | Verification |
|----------|------------|----------|------------|------------------|--------------|
| **OpenSolar** | Production `https://mcp.opensolar.com/mcp` (OAuth 2.1, beta) | Enterprise tier | API paid + MCP service | Eliminates design/proposal build; Ellie queries designs | MCP endpoint verified (401 without auth) |
| **AMMP** | Production `https://mcp.ammp.io/mcp` (OAuth 2.1, documented) | Data API + Export Center | SaaS + API + MCP add-ons | 30+ vendor integrations; Ellie portfolio access | MCP endpoint verified (OAuth 2.1 flow works) |
| **PaygOps** | Community Edition open source (MIT, Oct 2026) | Documented REST + CSV | Free self-hosted | Complete PAYGo vertical (clients, contracts, payments, devices) | GitHub repo accessible; API docs require login |
| **Inverter Brands** | Community MCPs (SolarEdge, Enphase, Victron, etc.) | Vendor REST APIs | Various | MCP Gateway aggregates community MCPs + REST fallback | Multiple community MCPs catalogued |

**Status:** Research complete; implementation pending founder approval for commercial terms and access.

---

## 4. Founder-Dependent Actions Register (7 Actions)

| # | Provider | Exact Problem | Required Action | Verification |
|---|----------|---------------|-----------------|--------------|
| 1 | **Google Workspace** | OAuth consent screen not configured; Gmail API not enabled; redirect URIs not registered | Configure Google Cloud OAuth: enable Gmail API, configure consent screen (internal/test), add redirect URIs (`https://app.enerlectra.com/api/integrations/connections/{id}/oauth/google/callback`) | Test OAuth flow with real account; verify Gmail message retrieval |
| 2 | **WhatsApp Business** | Meta app not reviewed; Business Manager not verified; verify token not set; Embedded Signup not configured for Coexistence | Submit Meta app for Business Messaging review; verify Business Manager; configure Embedded Signup v4 with `whatsapp_business_app_onboarding` featureType; set verify token | Test Embedded Signup with eligible Business App number; verify Coexistence; test inbound webhook |
| 3 | **Lenco Mobile Money** | Tenant merchant onboarding not completed; settlement routing not verified per organisation | Guide pilot organisation through independent Lenco merchant onboarding; verify settlement destination is organisation's own account (not EDE master) | Test collection initiation with real merchant account; verify webhook delivery; confirm settlement |
| 4 | **Production Migration 203** | Requires controlled runner with write access; founder approval | Approve and execute migration 203 via controlled runner | Run `203_post_deploy_verify.sql` — 11/11 test assertions; 7/11 prod preservation |
| 5 | **Credential Rotation** | Historical credentials exposed in Git history; Render API key invalid | Rotate all exposed credentials; purge Git history (coordinated); update Render MCP credential | Gitleaks scan on new branches passes; Render CLI works |
| 6 | **Render Verification** | Render reported restored (local MCP v0.3.0, six servers connected; REST 200). Do not reinstall or rotate without new evidence | Independently verify authenticated MCP service inspection and deployment visibility in-session | MCP `list_services()` returns this account's services (evidence not captured this session) |
| 7 | **Authenticated Live Gates** | Protected manual job blocks main pipeline | Coordinate operational verification; approve gate | Pipeline completes with gate approval |

---

## 4. Commercial Release Criteria — Honest Assessment

| Criterion | Status | Gap |
|-----------|--------|-----|
| Google Gmail live verified | ❌ | Founder action 1 |
| WhatsApp inbound live verified | ❌ | Founder action 2 |
| Lenco collections operational | ❌ | Founder action 3 (code restored ✅) |
| Drive/Sheets live verified | ❌ | Founder action 1 + test |
| WhatsApp Coexistence sync verified | ❌ | Founder action 2 + test |
| Migration 203 applied to production | ❌ | Founder action 4 |
| Credential rotation complete | ❌ | Founder action 5 |
| Render access restored | ⚠️ Reported; not independently re-verified | Founder action 6 |
| Authenticated live gates passed | ❌ | Founder action 7 |
| Competitive absorption demonstrated | ❌ | Phase 2 feasibility only |
| Multi-currency/timezone/phone | ❌ | Phase 3 |
| Durable org-scoped quota | ❌ | Phase 3 |
| Operational scenarios demonstrated | ❌ (controlled only) | Phase 5 |

---

## 5. Product-Wide Coherence — Current State

| Area | Status | Notes |
|------|--------|-------|
| 14 Native Capabilities | 5 AVAILABLE, 9 PARTIAL (controlled-tested) | 0 live-verified; no placeholders remaining |
| Work Coordination | Operational | — |
| Ellie Intelligence | Core runtime working | Connected-provider context present; two surfaces still need reconciliation |
| Settings/Connections | Working | UX improvements needed (Phase 4) |
| Organisation Switching | Working | — |
| Responsive Layout | Partial | Mobile/tablet testing needed |
| Authentication | Working | MFA/step-up not implemented |
| Billing/Usage | Foundations only | Quota profiles implemented; not connected to billing |
| Tenant Isolation | Verified | RLS; cross-tenant reads denied |
| Security | Hardened | Live gates, credential rotation pending |

---

## 6. Model-of-Operation Neutrality — Assessment

**Verified state after this round:** a code search found no structural solar/EPC assumption in capability definitions or required fields. The only solar-specific wording was in two UI placeholders (operating-model activity name and team name), which are now neutralised. Ellie's runtime explicitly instructs reasoning not to assume a standard solar, energy, sales, finance or service workflow. Capability keys are technology-agnostic domain operations (relationships, sites/assets, installation, commissioning, warranty, maintenance, field/remote service, reconciliation, collections, support, monitoring, contracts, reporting); installation and commissioning are common renewable-energy service operations, not an enforced lifecycle.

**Residual neutrality risk (unvalidated, not asserted):**
- Home grouping labels and the work-type taxonomy may still lean toward field delivery.
- No controlled scenario yet exercises distribution/wholesale, PAYGo instalments, mini-grid, IPP, O&M-contract or consultancy models end to end.
- Relationship roles are organisation-defined through the API, so PAYGo/mini-grid/distribution parties can be represented without schema change; this has not been validated with design partners.

**Required next step:** validate these models with design partners rather than expanding the schema speculatively.

---

## 6. Customer-Centricity & Simplicity — Assessment

### Friction Sources (corrected status):
1. **Home capability cards** — resolved: all native cards route to `/workspace/capabilities/:key` → `NativeCapabilityWorkspace` domain operations, not a generic Work inbox.
2. **Communication History** — resolved: the legacy `/workspace/activity` route redirects to `/workspace/tools/whatsapp.inbox`, where `CommunicationHistory` renders.
3. **WhatsApp** — communication history and the connected tool now share one screen.
4. **Settings** — still repeats section labels; cosmetic, deferred to redesign.
5. **Capability availability wording** — registry now states 5 AVAILABLE / 9 PARTIAL with missing-workflow explanations; Home card wording still needs review.
6. **Onboarding** — Operating Model selection still precedes value delivery; progressive onboarding not yet implemented.
7. **Ellie** — still two surfaces (Home chat + shell briefing); reconciliation not implemented.
8. **Loading-state encoding** — reported mojibake not independently reproduced this session.

### Simplicity Requirements:
- **One Ellie**: Reconcile Home chat + shell briefing into single persistent presence
- **One Communication capability**: Merge WhatsApp read tool + Communication History
- **Truthful capability states**: PARTIAL capabilities must show the bounded workflows that exist and the missing steps that do not
- **Progressive onboarding**: Value before configuration; sensible defaults
- **Responsive mobile-first**: Grouped capability disclosure, not 14-card wall

---

## 6. Operational Continuity — Gaps

| Journey | Current State | Gap |
|---------|---------------|-----|
| Customer communication | Communication history + WhatsApp tool share one screen | Contact linking still manual |
| Payment reconciliation | Manual entry only | No auto-import from Lenco/bank |
| Equipment monitoring | Recorded events only | No live telemetry, no alert config |
| Installation/commissioning | Native domain operations (controlled-tested) | Live tenant run pending |
| Contract lifecycle | Register + actions only | No obligations, renewals, amendments |
| Portfolio reporting | Manual CSV export | No scheduled delivery |

---

## 7. Verification & Test Integrity

### Test Evidence
- **761/761 passing** via `npm test` (canonical suite)
- `typecheck:server` and `typecheck:client` green
- All tests are **contract/route/mock verification** — zero live provider or live tenant verification
- Security scanners: Gitleaks (no allowlist), Semgrep, npm audit blocking in CI
- Trivy advisory on constrained runners

### Test Integrity Preserved:
- The previously looping assertion was not weakened: it now verifies `CommunicationHistory` inside the WhatsApp connected-tool screen (`'whatsapp.inbox' ? <><CommunicationHistory … />`) and asserts the dead `activity` render is gone.
- A second protected test in `native-capability-workspaces.test.mjs` verifies the same behaviour and passes unchanged.
- Dead-code tests for the removed speculative layers were deleted with the code they covered, not disabled to hide failures.
- Lenco expectations remain `PLANNED`; direct MTN/Airtel providers remain removed; WhatsApp boundary disclosures remain asserted.

---

## 8. Deployment & Infrastructure Status

| Component | Status |
|-----------|--------|
| Production API | Live at `https://app.enerlectra.com/api/health` (200, hardened) |
| Production Website | `enerlectra.com` from `website/vercel.json` (CSP hardened) |
| Production DB | Migration `20261204053036` = `202_customer_import_execution_and_recovery` |
| Migration 203 | ⏳ **AWAITING FOUNDER APPROVAL** (test 11/11 pass; prod 7/11 preservation) |
| Render API | Reported restored (HTTP 200) per founder; credentialed REST access not independently re-verified this session |
| Render MCP | Reported restored (local Render MCP v0.3.0, six servers connected); authenticated service inspection not independently re-verified this session |
| Vercel | `website/vercel.json` serves `enerlectra.com`; `client/vercel.json` serves `app.enerlectra.com` |

---

## 9. Remaining Work — Prioritised by Customer Value

### Phase 0: Unblock Live Verification (Founder Actions 1-7)
1. Google OAuth configuration (Action 1)
2. Meta WhatsApp app review + Coexistence setup (Action 2)
3. Lenco merchant onboarding (Action 3)
4. Migration 203 execution (Action 4)
5. Credential rotation + Git purge (Action 5)
6. Verify authenticated Render MCP service inspection (Action 6) — do not reinstall or rotate unless new evidence
7. Live gates coordination (Action 7)

### Phase 1: Live Verification & Truthful Capability States (Week 1-2)
- Live test Google Gmail, Drive, Sheets → update catalogue from PLANNED → AVAILABLE
- Live test WhatsApp inbound, Coexistence sync → update catalogue
- Live test Lenco collections with verified merchant → update catalogue
- Fix Home capability cards: PARTIAL capabilities show bounded workflows and missing steps, not an implied full workflow

### Phase 2: Competitive Absorption Feasibility (Week 2-3)
- OpenSolar MCP client test (commercial terms)
- AMMP MCP client test (commercial terms)
- PaygOps Community Edition local test
- Inverter MCP gateway audit (3+ community MCPs)

### Phase 3: Architectural Truthfulness & Neutrality (Week 3-4)
- Keep one canonical capability registry; do not reintroduce parallel intent/provider registries without approval
- Per-capability health model in workspace capability registry
- Multi-currency/timezone/phone handling in organisation context (only if evidence-backed)
- Durable org-scoped quota via Render Key Value
- Continue neutralising capability definitions, party roles and work types for model-of-operation neutrality

### Phase 4: UX Consolidation & Ellie Reconciliation (Week 4-5)
- Capability-first Home: grouped disclosure, not 14-card wall
- Merge WhatsApp read tool + Communication History → single Communication capability
- Reconcile Ellie surfaces (Home chat + shell briefing) → single persistent Ellie
- Fix loading state text encoding ("Preparing your workspace...")
- Progressive onboarding: value before configuration; sensible defaults

### Phase 5: Operational Scenario Demonstration (Week 5-6)
- Scenario A: Customer paid but service not delivered (Lenco + Gmail/WhatsApp + Native)
- Scenario D: Cross-system customer understanding (Gmail + WhatsApp + Native)
- Scenario E: Payment reconciliation (Lenco + Native)
- Scenario H: Provider failure graceful degradation (intent substitution)
- Scenario I: Native-only operation

---

## 10. Final Consolidated Handover

### What's Genuinely Complete
✅ Canonical integration architecture (ConnectorAdapter, credential vault, event inbox, sync worker, identity resolution)
✅ Three adapters implemented in code (Google, WhatsApp, Lenco) — live verification still blocked
✅ Workspace capability discovery combining native + connected, permission- and health-aware
✅ Governed execution with Ellie integration (permission-gated, evidence-based)
✅ 5 native capabilities AVAILABLE and 9 PARTIAL, with truthful missing-workflow notes
✅ Communication history consolidated into the WhatsApp connected-tool screen; legacy activity route redirects there
✅ Dead speculative intent/MCP/internationalisation layers removed; single canonical registry retained
✅ 761/761 controlled tests passing; server and client typecheck green
✅ Security hardened: Gitleaks/Semgrep/npm audit blocking; CSP without `unsafe-eval`  

### What's NOT Complete (Honest Assessment)
❌ **Live provider verification** for Google, WhatsApp, Lenco (founder actions)
❌ **No native capability is live-verified or customer-validated**; 9 are PARTIAL
❌ **Competitive absorption** not proven (research only)
❌ **Ellie surface reconciliation** needed (two surfaces)
❌ **Home capability cards** still need review for truthful PARTIAL/AVAILABLE wording
❌ **Model-of-operation neutrality** improved but not exhaustively validated across all models
❌ **Production deployment** blocked (Migration 203, Render re-verification, live gates)
❌ **MFA/step-up**, durable org-scoped quota, billing integration  

### Commercial Release Path
**Minimum viable release** requires: All 7 founder actions + 1 competitive absorption proven + 4 operational scenarios demonstrated + Home capability truthfulness + Ellie reconciliation.

---

## 11. Final Assessment

**Enerlectra has a coherent, secure, and tested architectural foundation** that implements the capability-first operating harness with competitive absorption. The canonical integration architecture, workspace capability discovery, and governed execution are production-quality.

**However, the product is not commercially ready.** The gap between architectural readiness and customer-facing operational reality remains material: 9 of 14 native capabilities are PARTIAL (bounded subsets, not placeholders), no capability is live-verified, live provider verification is blocked on founder actions, and some customer surfaces still fragment.

**The path to commercial readiness is clear but requires founder unblocking.** Once the 7 founder actions are resolved, the remaining work is engineering execution: live verification, truthful capability states, UX consolidation, and operational scenario demonstration.

**This is not a product that needs more architecture — it needs execution against the existing architecture.**

---

*End of Consolidated Handover*  
*Prepared for founder review, commercial release coordination, and subsequent unified application redesign*  
*All evidence distinguishable: controlled demonstration (761 tests) vs live verification (pending founder actions)*