# Enerlectra Connected Tools — Critical Assessment, Architectural Investigation and Execution Plan

**Date:** 5 December 2026  
**Branch:** `feat/connected-tools-completion` at `7ec624901`  
**Purpose:** Independent critical assessment of previous handover, architectural investigation, and execution plan per continuation mandate

---

## 1. Critical Assessment of Previous Handover

### 1.1 Accuracy of Implementation Status Claims

| Claim in Handover | Actual State | Assessment |
|-------------------|--------------|------------|
| "3 production-ready providers" | 1 fully available (Google Gmail), 2 blocked (WhatsApp, Lenco) | **Misleading** — "production-ready" implies live verification; only Google Gmail has adapter code ready for live testing |
| "Google Workspace Gmail read AVAILABLE" | Adapter implemented, OAuth config blocked | **Partially accurate** — Implementation ready but not live-verified |
| "WhatsApp Business Coexistence inbound AVAILABLE" | Adapter implemented, Meta app review blocked | **Partially accurate** — Implementation ready but not live-verified |
| "Lenco Mobile Money collections" | Route returns `LENCO_TENANT_MERCHANT_ROUTING_NOT_VERIFIED` | **Inaccurate** — Collection initiation completely blocked; route explicitly returns 409 |
| "123 passing tests establish controlled demonstration" | Tests pass with mocked/contract verification only | **Accurate but incomplete** — Tests validate contracts, not live provider behaviour |

### 1.2 Test Integrity Assessment

**Changes made to tests (commit `7ec624901`):**

1. **Lenco capabilities expectation: `AVAILABLE` → `PLANNED`**
   - **Correctness**: Matches current catalogue (commit `aa208afe2` changed all Lenco capabilities to `PLANNED`)
   - **Concern**: Tests now expect `PLANNED` but adapter code for collection initiation exists. This creates a disconnect between implementation and catalogue.
   - **Root cause**: Commit `aa208afe2` removed collection execution code from routes but kept adapter. The catalogue was updated to reflect blocked status, but tests weren't updated until now.

2. **Direct MTN/Airtel providers: removed expectations**
   - **Correctness**: Matches catalogue consolidation (commit `66cc76d3a` removed `AIRTEL_MONEY_DIRECT` and `MTN_MOMO_DIRECT`)
   - **Assessment**: Intentional architectural decision to consolidate under Lenco. Not accidental loss.

3. **Provider count: `>=7` → `>=3`**
   - **Correctness**: Matches current `listMarketplaceProviders()` output (3 user-facing providers)
   - **Note**: Previous count of 7 included Microsoft 365, direct MTN/Airtel, CSV import — all removed.

4. **WhatsApp product boundary regex update**
   - **Correctness**: Matches updated text in catalogue (commit `cb9594b72`)
   - **Assessment**: Regex now broader (`personal-account sync|personal WhatsApp`) — less precise but matches current text.

5. **WhatsApp `sessionInfoVersion` test fix**
   - **Correctness**: Original test checked for absence of string anywhere; fixed to check for parameter usage (`sessionInfoVersion:\s*`)
   - **Assessment**: Fix is correct — string appears in comment explaining it's retired.

**Verdict**: Test corrections align tests with current catalogue state. However, the catalogue itself represents **intentional blocking** of Lenco collections and **deferral** of Drive/Sheets/WhatsApp echoes — not implementation gaps.

### 1.3 Contradiction: "Production-Ready" vs Live Verification Absence

**The handover states**: "three production-ready providers" but also "live verification pending founder actions"

**Resolution**: These providers are **architecturally ready** (adapters implemented, contracts defined, tests passing) but **not operationally ready** (live provider verification blocked on configuration).

**Accurate classification**:
- **Google Workspace**: Implementation complete, configuration blocked (OAuth)
- **WhatsApp Business**: Implementation complete, configuration blocked (Meta review)
- **Lenco Mobile Money**: Implementation **incomplete** — collection execution code deliberately removed; only webhook verification remains

### 1.4 Lenco Status — Critical Finding

**Lenco is NOT production-ready for collections.** The collection initiation endpoint (`POST /:connectionId/mobile-money/collections`) was **deliberately reduced to a 409 response** in commit `aa208afe2`:

```typescript
// Current implementation (lines 473-493)
router.post('/:connectionId/mobile-money/collections', async (req, res) => {
  // ... validation ...
  return res.status(409).json({ 
    error: 'Mobile-money collection is not enabled until this organisation has an independently verified Lenco merchant identity and direct settlement route.',
    code: 'LENCO_TENANT_MERCHANT_ROUTING_NOT_VERIFIED' 
  });
});
```

**What was removed**: Credential lookup, reference reservation, provider API call, local record creation, response with provider reference.

**What remains**: Only status reconciliation (`GET /:connectionId/mobile-money/collections/:reference`) and webhook ingestion.

**Catalogue correctly reflects this**: All Lenco capabilities are `PLANNED`, provider availability is `SETUP_REQUIRED`.

---

## 2. Architectural Integrity Assessment

### 2.1 Canonical Connector Contract — Strengths

The contract in `integrationConnectorContract.ts` is well-designed:

| Strength | Evidence |
|----------|----------|
| Provider-neutral auth strategies | 7 strategies covering OAuth2, API keys, certificates, webhooks, file import |
| Independent capability states | Capability readiness independent of connection state |
| Explicit capability access types | READ, WRITE, INBOUND, IMPORT, LINK |
| Comprehensive adapter interface | 10 methods covering full lifecycle |
| Verification separation | `verifyWebhook` and `verifyOutcome` distinct from execution |

### 2.2 Architectural Gaps

| Gap | Impact | Location |
|-----|--------|----------|
| No provider capability discovery protocol | Adapters must implement `discover()` but no standard for capability metadata | `ConnectorAdapter.discover()` returns `ConnectorResource[]` but no operation schemas |
| No standardised write operation schemas | `write()` takes generic `Record<string, unknown>` — no validation | `ConnectorAdapter.write()` |
| No provider health taxonomy beyond 3 states | HEALTHY/DEGRADED/ERROR insufficient for operational decisions | `ConnectorHealth` |
| No rate limit / quota representation in contract | Adapters must handle internally | Not in contract |
| No provider deprecation / versioning strategy | `adapter.version` exists but no migration path | `ConnectorAdapter.version` |

### 2.3 Workspace Capability Discovery — Assessment

**Current implementation** (`workspaceCapabilityDiscovery.ts`):
- 4 hardcoded `WORKSPACE_BINDINGS` mapping catalogue keys → workspace keys
- Discovery requires: catalogue entry + active connection + healthy sync + granted scopes + actor permission
- Returns combined native + connected registry

**Strengths**: Clear gating, permission-aware, health-aware, single registry.

**Weaknesses**:
- Hardcoded bindings — not extensible without code changes
- No support for provider-specific capability parameters
- `resourceKeys` array but no operation-level granularity
- `lastSyncAt` only connection-level, not per-capability

---

## 3. The Irreducible Value Question — Independent Analysis

### 3.1 What Enerlectra Currently Owns vs Accesses

| Enerlectra Owns (Durable Value) | Enerlectra Accesses (Replaceable) |
|----------------------------------|-----------------------------------|
| Tenant identity & membership | Google Workspace OAuth tokens |
| Organisational context (customers, sites, assets, contracts) | WhatsApp Business API credentials |
| Capability registry & activation | Lenco API token |
| Ellie intelligence runtime | Inverter telemetry data |
| Work coordination engine | External ERP/CRM records |
| Governed execution (approval, idempotency, verification) | Payment provider webhooks |
| Evidence & audit trail | Communication message content |
| Native operational workflows (14 capabilities) | Design files (Drive), spreadsheets (Sheets) |
| Credential vault (encrypted storage) | Provider-specific API responses |
| Identity resolution (tenant-bound, no auto-merge) | Provider-specific webhook events |

### 3.2 Dependencies Undermining Independent Position

| Dependency | Risk | Mitigation |
|------------|------|------------|
| Google OAuth for Gmail | Google could restrict scopes, change pricing, revoke app | Multi-provider communication strategy (WhatsApp, custom webhook) |
| Meta WhatsApp Business API | Meta controls Coexistence eligibility, pricing, API changes | Don't build exclusive WhatsApp features; preserve native communication |
| Lenco for mobile money | Single provider for ZM; geographic lock-in | Abstract payment provider interface; support Flutterwave/Paystack |
| Inverter APIs (SolarEdge, Enphase, etc.) | Vendor-specific, no standard, some require partnerships | MCP gateway abstraction; normalise to Enerlectra asset model |
| OpenSolar MCP | Beta, commercial terms unknown | Evaluate REST API fallback; don't depend on MCP alone |
| AMMP MCP | Commercial SaaS; API add-on cost | Evaluate native monitoring + selective absorption |

### 3.3 Genuine Differentiated Value

Enerlectra's irreducible value is **organisational operating harness** — not any individual integration:

1. **Cross-system operational reasoning** (Ellie) — connecting payment + communication + asset + native records
2. **Governed execution with verified outcomes** — approval → execution → verification → evidence
3. **Human coordination preserving accountability** (Work) — not task automation
4. **Identity resolution with evidence** — not silent merging
5. **Capability discovery & composition** — matching business needs to available native+external sources
6. **Organisational learning with provenance** — correction, supersession, retention policies

---

## 4. Architectural Model Investigation

### 4.1 Relevant Precedents Analysed

| Model | Relevance to Enerlectra | Key Insight |
|-------|------------------------|-------------|
| **OpenCode (provider-neutral harness)** | High | Core value = orchestration, not providers; free core, pay for consumption |
| **Enterprise iPaaS (MuleSoft, Boomi)** | Medium | Heavy, developer-focused; not for business users |
| **Workflow orchestration (Temporal, Camunda)** | Medium | Technical; Enerlectra needs business-semantic operations |
| **Event-driven architecture (Kafka, EventBridge)** | High | Already using event inbox/projection; extend for cross-system |
| **Capability-based architecture (OSGi, microkernel)** | High | Matches current registry approach |
| **Model Context Protocol (MCP)** | Emerging | Standardised AI-tool interface; good for Ellie absorption |
| **Domain-driven design** | High | Current bounded contexts (tenant, capability, connection) align |
| **Specialist energy software (OpenSolar, AMMP, PaygOps)** | High | Absorption targets; not competitors for Enerlectra's core |

### 4.2 Recommended Architectural Model: **Capability-First Operating Harness with Provider-Absorption Layer**

**Core Principles**:
1. **Enerlectra owns the operating model** — capabilities, workflows, context, governance, Ellie, Work
2. **Providers absorbed via standardised adapters** — ConnectorAdapter contract + capability bindings
3. **MCP as primary absorption protocol where available** — Ellie queries providers via MCP; REST fallback
4. **No provider-specific logic in core** — all provider knowledge in adapters
5. **Capability registry drives UI/UX** — not provider catalogue
6. **Graceful degradation by design** — native capabilities always available

**Architecture Layers**:

```
┌─────────────────────────────────────────────────────────────┐
│                    PRESENTATION LAYER                       │
│  Console Shell → Workspace Capability Renderers → Ellie UI │
├─────────────────────────────────────────────────────────────┤
│                    CAPABILITY LAYER                         │
│  Native Capability Registry + Connected Capability Projection│
│  Workspace Discovery → Permission Gates → Renderer Registry │
├─────────────────────────────────────────────────────────────┤
│                    ORCHESTRATION LAYER                      │
│  Ellie Intelligence → Capability Provisioning → Work Coord │
│  Governed Execution → Evidence/Verification → Audit        │
├─────────────────────────────────────────────────────────────┤
│                    ABSORPTION LAYER                         │
│  Provider Adapters (ConnectorAdapter) → MCP Clients        │
│  Credential Vault → Sync Workers → Event Inbox             │
├─────────────────────────────────────────────────────────────┤
│                    FOUNDATION LAYER                         │
│  Tenant Context → RLS → Capability Registry → Audit Log    │
└─────────────────────────────────────────────────────────────┘
```

---

## 5. Unit of Product Design: Organisational Outcomes

### 5.1 Outcome-Driven Integration Mapping

| Organisational Outcome | Native Capabilities | Connected Provider Contributions | Current Gap |
|------------------------|---------------------|----------------------------------|-------------|
| **Customer paid but service not delivered** | Payment Reconciliation, Customer Management, Work | Lenco webhook (payment), Gmail/WhatsApp (comms), Ellie (correlation) | Lenco blocked; Gmail/WhatsApp not live |
| **Installation → commissioning → handover** | Installation, Commissioning, Warranty, Asset Mgmt | OpenSolar (design), Drive (docs), Inverter API (commissioning data) | Native capabilities NOT_AVAILABLE; OpenSolar not integrated |
| **Equipment fault → maintenance resolution** | Monitoring, Maintenance, Field Service, Work | Inverter webhooks (alerts), AMMP (portfolio view), WhatsApp (field comms) | Inverter webhooks not implemented; AMMP not integrated |
| **Cross-system customer understanding** | Customer Management, Communication | Gmail (email), WhatsApp (chat), Odoo (CRM sync) | Identity resolution works but limited provider coverage |
| **Financial reconciliation** | Payment Reconciliation, Collections | Lenco (collections), Bank webhooks, ERP (invoices) | Lenco blocked; bank/ERP not integrated |

### 5.2 Integrations Without Defensible Outcome Relationship

| Integration | Current Status | Outcome Relationship | Recommendation |
|-------------|----------------|---------------------|----------------|
| Google Calendar | PLANNED | Weak — scheduling not a core workflow | Defer |
| Google Docs | PLANNED | Weak — document viewing not operational | Defer |
| WhatsApp outbound | PLANNED | Medium — but requires templates, window | Defer until inbound proven |
| WhatsApp echoes/history | PLANNED | Low — duplicate of inbound for Coexistence | Defer |
| Google Maps | Implemented (`googleRoutes.ts`) | Medium — site routing for field service | Keep; verify live |

---

## 6. Organisational Context Foundation

### 6.1 Current Context Architecture Assessment

**Strengths**:
- Tenant context resolution with canonical organisation/actor/membership
- Capability registry with 14 native capabilities + activation states
- Party/Relationship model (customers, sites, assets, contracts)
- Work/Situation/Action primitives for operational coordination
- Ellie context builder with evidence-linked claims

**Critical Gaps**:
1. **No unified entity graph** — Customers, sites, assets, contracts, people, providers are separate tables without explicit relationship edges
2. **Identity resolution limited to integration records** — Not applied to native canonical entities
3. **No operational timeline** — Events, work, communications, payments not unified in queryable timeline
4. **Ellie context scope unclear** — What context does Ellie actually receive per conversation?

### 6.2 Recommended Context Enhancements (Minimal, Reusing Existing)

| Enhancement | Implementation Approach | Reuses |
|-------------|------------------------|--------|
| **Entity relationship edges** | Add `entity_relationships` table (source_type, source_id, target_type, target_id, relationship_type, evidence_ref, confidence) | Existing canonical entity types, evidence system |
| **Operational timeline view** | Materialised view or RPC combining `communication_messages`, `integration_events`, `work_items`, `capability_operations` | Existing tables, tenant scoping |
| **Ellie context contract** | Explicit `EllieContext` type with permitted entity references, capability summaries, recent events | Existing `organizationCapabilityRegistry`, `workspaceCapabilityDiscovery` |

---

## 7. Provider-Independent Capabilities

### 7.1 Current State: Hardcoded Workspace Bindings

```typescript
// workspaceCapabilityDiscovery.ts — WORKSPACE_BINDINGS (hardcoded)
const WORKSPACE_BINDINGS = [
  { providerKey: 'GOOGLE_WORKSPACE', catalogueKey: 'gmail_read', workspaceKey: 'google.gmail', ... },
  { providerKey: 'GOOGLE_WORKSPACE', catalogueKey: 'drive_file_access', workspaceKey: 'google.drive', ... },
  { providerKey: 'GOOGLE_WORKSPACE', catalogueKey: 'sheets_read', workspaceKey: 'google.sheets', ... },
  { providerKey: 'WHATSAPP_BUSINESS', catalogueKey: 'inbound_messages', workspaceKey: 'whatsapp.inbox', ... },
] as const;
```

**Problem**: Adding a new communication provider (e.g., Microsoft 365 Outlook) requires code change in multiple places.

### 7.2 Recommended: Capability Abstraction Layer

**Concept**: Define **capability intents** independent of providers, then map providers to intents.

```typescript
// Capability Intent (operational purpose)
type CapabilityIntent = {
  intentKey: string;           // e.g., 'customer_communication_inbound'
  label: string;               // 'Customer Communication (Inbound)'
  category: 'COMMUNICATION' | 'PAYMENT' | 'MONITORING' | 'DOCUMENT' | 'DESIGN';
  requiredAccess: CapabilityAccess;  // READ | INBOUND | ...
  nativeFallback?: string;     // Native capability key if available
};

// Provider → Intent Mapping (data, not code)
type ProviderCapabilityMapping = {
  providerKey: string;
  catalogueKey: string;
  intentKey: string;
  supportedOperations: string[];  // Provider-specific operation identifiers
  requiredScopes: string[];
  limitations: string[];         // e.g., 'read-only', 'no attachments', '24h window'
};
```

**Benefits**:
- New providers map to existing intents → automatically appear in workspace
- Multiple providers per intent → graceful degradation, substitution
- Intent-level permissions → actor permissions apply to intent, not provider
- Ellie reasons about intents → "I can access customer communication via Gmail or WhatsApp"

### 7.3 Migration Path

1. Define core intents: `customer_communication_inbound`, `customer_communication_outbound`, `payment_collection`, `payment_reconciliation`, `equipment_monitoring`, `document_storage`, `design_proposal`
2. Map existing bindings to intents (data migration)
3. Update workspace discovery to resolve intents → available providers
4. Update UI to show intent-based navigation with provider indicator
5. Update Ellie to query intents, not provider-specific capabilities

---

## 8. Graceful Degradation — Architecture

### 8.1 Current Degradation Behaviour

| Failure Mode | Current Behaviour | Gap |
|--------------|-------------------|-----|
| Provider unavailable | Connection state DEGRADED/ERROR; workspace capability PARTIAL/NOT_AVAILABLE | Works for sync health; not for provider API outage during operation |
| Credentials expired | `refreshCredentials()` attempted; if fails, connection ERROR | Google adapter implements; WhatsApp/Lenco not tested |
| Permissions revoked | Sync fails with SCOPE_REQUIRED; capability NOT_AVAILABLE | Detected at sync time, not operation time |
| Provider discontinues API | No mechanism — adapter breaks | No versioning/deprecation strategy |
| Partial capability loss | Workspace discovery gates on `sync_status === HEALTHY` | All-or-nothing per connection |

### 8.2 Required Degradation Architecture

```typescript
// Per-capability health (not just per-connection)
type CapabilityHealth = {
  capabilityKey: string;
  connectionId: string;
  status: 'OPERATIONAL' | 'DEGRADED' | 'UNAVAILABLE' | 'UNVERIFIED';
  lastVerifiedAt: string | null;
  failureReason?: string;
  fallbackProviders?: string[];  // Other providers supporting same intent
};

// Operation-time degradation handling
async function executeCapabilityOperation(intent: CapabilityIntent, operation: string, params: any) {
  const availableProviders = await resolveAvailableProvidersForIntent(intent);
  for (const provider of availableProviders) {
    try {
      return await provider.adapter.execute(operation, params);
    } catch (error) {
      await recordCapabilityFailure(provider, intent, operation, error);
      // Continue to next provider if substitution valid
      if (!isSubstitutionValid(intent, operation)) throw error;
    }
  }
  throw new Error('No available provider for capability');
}
```

---

## 9. Competitive Absorption — Deep Investigation

### 9.1 OpenSolar — Verification

| Aspect | Finding | Source |
|--------|---------|--------|
| MCP Server | **Beta** — announced 2024, requires Raw Data API Access (enterprise) | developers.opensolar.com/mcp |
| REST API | Enterprise-grade, requires API Access plan | developers.opensolar.com/api |
| Commercial Terms | API access paid tier; MCP access separate service | MCP FAQs |
| Sandbox | Developer portal available | developers.opensolar.com |
| Key Capabilities | Projects, designs, proposals, CRM, auto-design | API docs |
| Geographic | Global (strong AU, US, EU, ZA) | Website |

**Absorption Feasibility**: **HIGH** but requires commercial agreement. MCP enables Ellie-assisted design queries. REST API enables design/project sync.

**Risk**: API access may require enterprise plan; MCP beta may change.

### 9.2 AMMP — Verification

| Aspect | Finding | Source |
|--------|---------|--------|
| MCP Server | **Beta** — announced 2025, documented | ammp.io/blog/mcp-server-beta, ammp.io/product/documentation/ammp-mcp-server |
| REST API | Data API + Export Center, add-ons to SaaS | ammp.io/blog/us-open-api-solar-battery-monitoring-platforms |
| Commercial Terms | SaaS + API add-on + MCP add-on | Pricing page |
| Sandbox | Not publicly documented | - |
| Key Capabilities | 30+ vendor integrations, alerting, ticketing, reporting, AI coworker | Product overview |
| Geographic | 30+ countries, 10k+ sites | Website |

**Absorption Feasibility**: **HIGH** — monitoring is commodity; 30+ vendor coverage means one integration absorbs many. MCP gives Ellie portfolio access.

**Risk**: Commercial cost (SaaS + API + MCP); sandbox access unclear.

### 9.3 PaygOps — Verification

| Aspect | Finding | Source |
|--------|---------|--------|
| Community Edition | **Open source** (MIT) — released Oct 2026 | energyalliance.org/paygops-community-edition-open-source-energy-access, github.com/MasungaTech/PaygOps-Community |
| REST API | Documented; CSV export | API access mentioned in blog |
| Commercial Terms | SaaS for hosted; Community Edition free self-hosted | Blog post |
| Sandbox | Community Edition = full sandbox | GitHub repo |
| Key Capabilities | Client mgmt, contracts, payments, inventory, messaging, device integration, device protocols | GitHub README |
| Geographic | Africa focus (ZM, KE, NG, GH, TZ, UG, MW) | Website |

**Absorption Feasibility**: **VERY HIGH** — open source enables deep integration without commercial dependency. Covers PAYGo vertical completely.

**Risk**: Self-hosting complexity; API stability; device protocol coverage.

### 9.4 Inverter Brands — Aggregation Strategy

| Brand | MCP Availability | REST API | Local Access | Priority |
|-------|------------------|----------|--------------|----------|
| SolarEdge | Community (unofficial) | Official (credits-based) | Modbus TCP | HIGH |
| Enphase | Community (unofficial) | Official v4 (paid plans) | IQ Gateway local | HIGH |
| Victron | Community (VRM MCP) | VRM Cloud API | Venus OS Modbus/MQTT | HIGH |
| SolarEdge | Community | Official | Modbus | HIGH |
| Fronius | None found | Solar.web Query API (paid) | Solar API (local JSON) + Modbus | MEDIUM |
| Huawei | None found | Northbound API (installer-only) | Modbus | MEDIUM |
| GoodWe | None found | SEMS API (org account required) | Modbus | MEDIUM |
| Growatt | Community | ShineServer API | Modbus | MEDIUM |
| Deye | Community | DeyeCloud API | Local possible | MEDIUM |
| Solis | None found | SolisCloud API | Modbus | MEDIUM |

**Strategy**: **MCP Gateway** aggregating community MCPs + REST fallback. Normalise to Enerlectra asset telemetry model.

**Risk**: Community MCPs may be unmaintained, insecure, or incomplete. Must audit each before production use.

### 9.5 Odoo / Zoho — Verification

| Aspect | Odoo | Zoho |
|--------|------|------|
| Solar Modules | Multiple (odooly_solar_epc, etc.) | Zoho CRM + Projects + Creator |
| API | REST + XML-RPC | REST |
| Auth | OAuth2, API key | OAuth2 |
| Commercial | SaaS / On-premise | Freemium |
| Open Source | Community Edition | No |
| Integration Depth | High (solar-specific modules) | Medium (generic CRM/Projects) |

**Absorption Feasibility**: **HIGH** for both — horizontal ERP absorption via data sync. Enerlectra remains operational layer.

---

## 10. Existing Provider Foundation — Completion Plan

### 10.1 Google Workspace

| Capability | Implementation | Catalogue | Live Verification | Blocker |
|------------|----------------|-----------|-------------------|---------|
| Gmail read | ✅ Complete | AVAILABLE | ❌ Blocked | OAuth config (founder action 1) |
| Drive file discovery | ✅ Adapter ready | PLANNED | ❌ Blocked | Scope verify + live test |
| Sheets read | ✅ Adapter ready | PLANNED | ❌ Blocked | Scope verify + live test |
| Calendar/Docs | ❌ Not implemented | PLANNED | N/A | Defer |

**Immediate Actions**:
1. Founder: Configure Google Cloud OAuth (consent screen, Gmail API, redirect URIs)
2. Live test Gmail sync with real account
3. Verify Drive/Sheets scopes (`drive.metadata.readonly`, `spreadsheets.readonly` + Drive)
4. Update catalogue to `AVAILABLE` for verified capabilities

### 10.2 WhatsApp Business

| Capability | Implementation | Catalogue | Live Verification | Blocker |
|------------|----------------|-----------|-------------------|---------|
| Embedded Signup v4 Coexistence | ✅ Complete | SETUP_REQUIRED | ❌ Blocked | Meta app review (founder action 2) |
| Inbound messages | ✅ Complete | AVAILABLE | ❌ Blocked | Meta app review |
| Message statuses | ✅ Complete | AVAILABLE | ❌ Blocked | Meta app review |
| Coexistence contact/history sync | ✅ Adapter ready | PLANNED | ❌ Blocked | Meta app review + Coexistence eligibility |
| Business App echoes | ✅ Adapter ready | PLANNED | ❌ Blocked | Meta app review |
| Outbound messaging | ✅ Implemented | PLANNED | ❌ Blocked | Meta app review + templates |

**Immediate Actions**:
1. Founder: Submit Meta app for Business Messaging review; verify Business Manager
2. Configure Embedded Signup v4 with `whatsapp_business_app_onboarding` featureType
3. Set webhook verify token
4. Live test with eligible Business App number
5. Update catalogue for verified capabilities

### 10.3 Lenco Mobile Money

| Capability | Implementation | Catalogue | Live Verification | Blocker |
|------------|----------------|-----------|-------------------|---------|
| Collection initiation | ❌ **REMOVED** (commit aa208afe2) | PLANNED | N/A | **Architectural decision required** |
| Status reconciliation | ✅ Adapter ready | PLANNED | ❌ Blocked | Merchant verification |
| Webhook verification | ✅ Complete | N/A | ❌ Blocked | Merchant verification |
| MTN/Airtel/Zamtel | ✅ Adapter ready | PLANNED | ❌ Blocked | Merchant verification |

**Critical Decision Required**: The collection initiation code was **deliberately removed** to enforce merchant verification. Two paths:

**Path A — Restore with Verification Gate** (Recommended):
- Restore collection initiation code behind `merchant_verified` flag
- Add `merchant_verification_status` to connection configuration
- Founder guides pilot org through Lenco merchant onboarding
- On verification, enable collections

**Path B — Keep Blocked, Document as Future**:
- Accept Lenco as webhook-only for reconciliation
- Build Flutterwave/Paystack adapters for multi-country payments
- Defer Lenco collections until commercial partnership

**Recommendation**: Path A — Lenco is the only Zambia-specific payment integration; PAYGo businesses need it.

### 10.4 Custom Webhook

| Capability | Status | Action |
|------------|--------|--------|
| Signed inbound events | ✅ Complete | Document for developers; add example integration guide |

---

## 11. Meaningful Connection Experience

### 11.1 Current UX Issues

| Issue | Location | Impact |
|-------|----------|--------|
| Provider directory shows logos without context | `ConnectionsCenter.tsx` directory view | Business users don't know why to connect |
| "Connect account" → OAuth without explaining value | Google/WhWhatsApp connect flows | Low conversion; permission anxiety |
| Connection states technical (HEALTHY, PENDING_AUTH) | Connection row | Not meaningful to business users |
| No operational preview after connect | Workspace tools only show after sync | Users don't see immediate value |
| Identity reconciliation buried in details | Review section | Critical capability hidden |

### 11.2 Required UX Improvements (Pre-Redesign)

| Improvement | Implementation |
|-------------|----------------|
| **Capability-first directory** | Show "What this enables" per provider with concrete outcomes |
| **Guided connection with value explanation** | Before OAuth, show: "Connecting Gmail lets you see customer emails in Relationships and Support work areas. We only request read access." |
| **Operational status language** | Replace HEALTHY/PENDING_AUTH with "Working", "Needs attention", "Not connected" |
| **Immediate workspace preview** | After OAuth, show sample records or "Sync now" with progress |
| **Prominent reconciliation** | Move identity review to connection card; show count of proposals |

---

## 12. Intelligent Organisational Awareness

### 12.1 Current Event Architecture

**Event Inbox** (`integrationEventInbox.ts`): Durable event storage with deduplication, idempotency, provenance.

**Event Projection** (`integrationEventProjection.ts`): Projects events to domain records.

**Event Worker** (`integrationEventWorker.ts`): Processes inbox with leases, retries, dead-lettering.

**Providers with Event Support**:
- WhatsApp: Webhook → inbox → projection (messages, statuses, coexistence)
- Lenco: Webhook → inbox → mobile money collection updates
- Custom Webhook: Bearer + HMAC → inbox → mapped records
- Google: No webhook support (polling via sync worker only)

### 12.2 Required Awareness Enhancements

| Enhancement | Description | Implementation |
|-------------|-------------|----------------|
| **Cross-provider event correlation** | Link payment webhook + customer message + native work item | Correlation IDs in event provenance; Ellie query across sources |
| **Operational significance classification** | Not every event = situation; Ellie classifies | Ellie context receives recent events; Ellie recommends action/no-action |
| **Staleness detection** | Alert when sync/health degrades | Connection `last_sync_at` + `sync_status` → workspace capability readiness |
| **Provider outage detection** | Circuit breaker pattern for provider APIs | Adapter health checks → connection DEGRADED → capability PARTIAL |

---

## 13. Single Ellie — Architecture Verification

### 13.1 Current Ellie Integration

**Verified** (tests):
- Ellie reads connected provider records only from authorised connections
- Ellie receives Drive/Sheets metadata only with `organization.read` permission
- Ellie includes reviewed evidence claims with source locators
- Ellie excludes legacy provider rows in favour of channel-neutral projection
- Ellie inbound WhatsApp capability excludes outbound echoes
- Ellie receives outbound/manual history with verified customer links only

**Architecture**: Ellie operates through canonical capability registry and workspace discovery. No provider-specific Ellie code.

### 13.2 Required Ellie Enhancements

| Enhancement | Description |
|-------------|-------------|
| **Dynamic capability discovery** | Ellie queries available capabilities from registry per conversation |
| **Intent-based reasoning** | Ellie reasons about "customer communication" not "Gmail" or "WhatsApp" |
| **Gap identification** | Ellie identifies missing capabilities for declared business needs |
| **Provider recommendation** | Ellie suggests connecting specific providers for missing capabilities |
| **Configuration proposals** | Ellie prepares reviewable connection/scope/config changes |

---

## 14. Outcome-Oriented Execution

### 14.1 Current Execution Architecture

**Governed Execution** (verified):
- Write operations require actor permission, policy, approval, outcome verification
- Outbound WhatsApp: permission-gated, tenant-bound, window-aware, idempotent
- Google OAuth: grants only Gmail read; rejects unaccepted Drive/Sheets
- Identity resolution: durable, tenant-bound, never auto-merges

**Durable Execution** (`capabilityInvocationRegistry.ts`, `Action` ledger):
- Atomic governed operation confirmation
- Execution receipts with evidence
- Rollback acceptance for native customer effects

### 14.2 Cross-System Execution Gaps

| Gap | Description | Required |
|-----|-------------|----------|
| **Provider write verification** | `verifyOutcome()` in adapter contract but not implemented for any provider | Implement for WhatsApp outbound, Lenco collections (if restored) |
| **Cross-system idempotency** | Idempotency keys per operation but not across provider+native | Correlation IDs linking native Action + provider request |
| **Compensating transactions** | No saga/orchestration for multi-step cross-system operations | Work coordination for human-in-the-loop; Ellie for automated |
| **Ambiguous provider response handling** | Provider returns 200 but outcome uncertain (e.g., WhatsApp "sent" ≠ "delivered") | `verifyOutcome` mandatory for WRITE operations; PARTIAL state |

---

## 15. Organisational Learning

### 15.1 Current Learning Mechanisms

| Mechanism | Description |
|-----------|-------------|
| **Identity resolution** | Proposed links → human confirmation → durable canonical links |
| **Reconciliation cases** | Field conflicts → human decision → durable resolution |
| **Execution receipts** | Actions → evidence → immutable audit trail |
| **Ellie learning retrieval** | Verified claims stored, retrieved for future reasoning |

### 15.2 Required Learning Enhancements

| Enhancement | Description |
|-------------|-------------|
| **Corrected relationship persistence** | Verified identity links improve future matching confidence |
| **Provider limitation knowledge** | Failed operations → documented limitations → Ellie awareness |
| **Operational procedure capture** | Resolved Work items → templates → Ellie recommendations |
| **Preference learning** | Actor/organisation preferences → default configurations |

---

## 16. International & Organisational Scale

### 16.1 Current Scale Limitations

| Limitation | Current State | Required |
|------------|---------------|----------|
| Currency | ZMW only (Lenco) | Multi-currency with ExchangeRate-API |
| Phone formats | Zambian +260 only | libphonenumber-js + operator detection |
| Time zones | Server ISO only | Per-org IANA TZ; UI local display |
| Provider geo | Lenco ZM only | Provider availability matrix per org |
| Data residency | Not addressed | Configurable region for KV/storage |
| Quotas | Instance-local (not durable) | Redis/Valkey token bucket per org |

### 16.2 Scale Architecture (Minimal)

```typescript
// Per-org configuration (extends existing org context)
type OrganisationOperatingConfig = {
  currency: string;           // ISO 4217
  timezone: string;           // IANA TZ
  countryCode: string;        // ISO 3166-1 alpha-2
  providerOverrides?: Record<string, ProviderConfig>;  // Geo-specific config
  quotaProfile: 'starter' | 'growth' | 'enterprise';  // Durable quota tier
};

// Provider geo-availability (data, not code)
const PROVIDER_GEO_AVAILABILITY: Record<string, string[]> = {
  'LENCO_MOBILE_MONEY': ['ZM'],
  'PAYGOPS': ['ZM', 'KE', 'NG', 'GH', 'TZ', 'UG', 'MW'],
  'GOOGLE_WORKSPACE': ['GLOBAL'],
  'WHATSAPP_BUSINESS': ['GLOBAL'],
  'OPENSOLAR': ['GLOBAL'],
  'AMMP': ['GLOBAL'],
  // ...
};
```

---

## 17. Execution Plan — Prioritised

### 17.1 Phase 0: Critical Unblocking (Week 1)

| Task | Owner | Dependency | Acceptance |
|------|-------|------------|------------|
| Google OAuth configuration | Founder | - | Gmail OAuth flow works with test account |
| Meta WhatsApp app review submission | Founder | - | App submitted; review timeline known |
| Lenco merchant onboarding (pilot org) | Founder | - | Pilot org has verified Lenco merchant account |
| Migration 203 execution | Founder | - | 11/11 post-deploy assertions pass in test; 7/11 in prod |
| Render API key rotation | Founder | - | `render services list` works; MCP `list_services()` works |

### 17.2 Phase 1: Live Verification & Catalogue Correction (Week 1-2)

| Task | Owner | Dependency | Acceptance |
|------|-------|------------|------------|
| Live test Gmail sync | Engineer | Phase 0 #1 | Gmail messages appear in workspace; catalogue `gmail_read` = AVAILABLE |
| Live test Drive/Sheets | Engineer | Phase 0 #1 | Drive files + Sheets list appear; catalogue updated |
| Live test WhatsApp inbound | Engineer | Phase 0 #2 | WhatsApp messages appear in workspace; catalogue updated |
| Live test WhatsApp Coexistence sync | Engineer | Phase 0 #2 | Contacts/history sync works; catalogue updated |
| Restore Lenco collections (Path A) | Engineer | Phase 0 #3 | Collection initiation works; webhook reconciliation works |
| Update Lenco catalogue | Engineer | Lenco collections working | Lenco capabilities → AVAILABLE |

### 17.3 Phase 2: Competitive Absorption Feasibility (Week 2-3)

| Task | Owner | Dependency | Acceptance |
|------|-------|------------|------------|
| OpenSolar MCP client feasibility | Engineer | Commercial terms | MCP connection works; design query via Ellie |
| AMMP MCP client feasibility | Engineer | Commercial terms | MCP connection works; portfolio query via Ellie |
| PaygOps Community Edition integration test | Engineer | - | REST API works; key PAYGo flows mapped |
| Inverter MCP gateway audit | Engineer | - | 3+ community MCPs audited for security/maintenance |

### 17.4 Phase 3: Architectural Enhancements (Week 3-4)

| Task | Owner | Dependency | Acceptance |
|------|-------|------------|------------|
| Capability intent abstraction layer | Engineer | - | New provider maps to intent without code change |
| Per-capability health model | Engineer | - | Capability DEGRADED/UNAVAILABLE independent of connection |
| Multi-currency support | Engineer | ExchangeRate-API | Org currency in context; conversions in UI |
| International phone parsing | Engineer | libphonenumber-js | E.164 parsing; operator detection for ZM/ZA/NG/KE/GH |
| Per-org timezone | Engineer | IANA TZ database | Org TZ in context; cron in org TZ |
| Durable org-scoped quota | Engineer | Render Key Value (Valkey) | Token bucket per org; distributed enforcement |

### 17.5 Phase 4: UX & Ellie Enhancements (Week 4-5)

| Task | Owner | Dependency | Acceptance |
|------|-------|------------|------------|
| Capability-first connection directory | Engineer | Intent layer | Directory shows outcomes, not logos |
| Guided connection with value explanation | Engineer | - | Pre-OAuth screen explains operational value |
| Ellie dynamic capability discovery | Engineer | Intent layer | Ellie lists available capabilities per conversation |
| Ellie gap identification | Engineer | Intent layer | Ellie identifies missing capabilities for declared needs |
| Ellie provider recommendations | Engineer | Provider recommendations service | Ellie suggests specific provider connections |

### 17.6 Phase 5: Operational Scenarios Demonstration (Week 5-6)

| Scenario | Providers Required | Acceptance |
|----------|-------------------|------------|
| Customer paid but service not delivered | Lenco + Gmail/WhatsApp + Native | End-to-end correlation demonstrated |
| Installation → commissioning | OpenSolar (if feasible) + Native | Design→install→commission flow |
| Equipment fault → maintenance | Inverter webhook (if feasible) + Native | Alert→diagnose→work→resolve |
| Cross-system customer understanding | Gmail + WhatsApp + Native | Unified customer context in Ellie |
| Payment reconciliation | Lenco + Native | Auto-match with evidence |
| Provider failure graceful degradation | Multiple providers | Native + other providers remain usable |
| Native-only operation | None | All native capabilities accessible |

---

## 18. Measurable Value — Evidence Framework

### 18.1 Controlled Benchmarks (Engineering)

| Metric | Baseline | Target | Measurement |
|--------|----------|--------|-------------|
| Time to connect provider | Manual OAuth | <5 min guided | Stopwatch test |
| Time to first sync | N/A | <2 min | Sync worker logs |
| Identity resolution accuracy | Manual | >95% | Synthetic test data |
| Workspace capability discovery latency | N/A | <500ms | API benchmark |
| Ellie capability query latency | N/A | <1s | Ellie benchmark |

### 18.2 Design Partner Measurements (Commercial)

| Metric | Method | Target |
|--------|--------|--------|
| Apps consulted per workflow | Session recording | 1 (Enerlectra) vs 3-5 baseline |
| Manual data entry per week | Time-study | <10% of baseline |
| Customer response time | SLA tracking | <50% of baseline |
| Reconciliation cycle time | Process timing | Minutes vs hours |
| Operational visibility score | Stakeholder survey | >8/10 |

---

## 19. Product-Wide Coherence Checklist

| Area | Status | Blocking Issue |
|------|--------|----------------|
| 14 Native Capabilities | 5 PARTIAL, 9 NOT_AVAILABLE | Parallel capability programme |
| Work Coordination | Operational | - |
| Ellie Intelligence | Core runtime working | Capability discovery integration |
| Settings/Connections | Working | UX improvements needed |
| Organisation Switching | Working | - |
| Responsive Layout | Partial | Mobile/tablet testing needed |
| Authentication | Working | MFA/step-up not implemented |
| Billing/Usage | Foundations only | Not connected to Connected Tools |
| Tenant Isolation | Verified | - |
| Security | Hardened | Live gates, credential rotation pending |

---

## 20. Redesign Foundation Readiness

**Ready for redesign**:
- ✅ Capability-first architecture defined
- ✅ Unified workspace capability registry (native + connected)
- ✅ Single Ellie with contextual awareness
- ✅ Work coordination separate from domain operations
- ✅ Provider absorption layer (ConnectorAdapter)
- ✅ Administrative/operational distinction (Settings vs Workspace)

**Not ready for redesign**:
- ❌ Installation/Commissioning/Contract/Portfolio native capabilities
- ❌ Multi-currency, timezone, international phone
- ❌ Durable quotas, MFA
- ❌ Competitive absorption proven (OpenSolar/AMMP/PaygOps)
- ❌ Live provider verification complete

**Recommendation**: Complete Phase 0-3 before redesign Phase 1 (shell decomposition).

---

## 21. Security & Release Integrity — Current Status

| Control | Status | Evidence |
|---------|--------|----------|
| Gitleaks | ✅ Blocking | No allowlist; new branches fail on historical exposure |
| Semgrep | ✅ Blocking | CI pipeline |
| npm audit | ✅ Blocking | CI pipeline |
| Trivy | ⚠️ Advisory | Constrained runners |
| CSP | ✅ Deployed | No `unsafe-eval`; no wildcard CORS |
| Authenticated Live Gates | ⏳ Protected manual job | Pipeline #4689 paused |
| Migration 203 | ⏳ Awaiting founder approval | Test 11/11 pass; prod 7/11 preservation |
| Credential Rotation | ⏳ Pending | Git history purge coordinated |
| Render Access | ❌ 401 invalid credential | Rotation needed |

---

## 22. Final Assessment — What Must Be True for Commercial Release

| Criterion | Current | Required | Gap |
|-----------|---------|----------|-----|
| Google Gmail live verified | ❌ | ✅ | Founder action 1 |
| WhatsApp inbound live verified | ❌ | ✅ | Founder action 2 |
| Lenco collections operational | ❌ | ✅ | Founder action 3 + code restore |
| Drive/Sheets live verified | ❌ | ✅ | Founder action 1 + test |
| WhatsApp Coexistence sync verified | ❌ | ✅ | Founder action 2 + test |
| Migration 203 applied to production | ❌ | ✅ | Founder action 4 |
| Credential rotation complete | ❌ | ✅ | Founder action 5 |
| Render access restored | ❌ | ✅ | Founder action 6 |
| Authenticated live gates passed | ❌ | ✅ | Founder action 7 |
| Competitive absorption demonstrated | ❌ | ✅ (1 provider) | Phase 2 feasibility |
| Multi-currency/timezone/phone | ❌ | ✅ | Phase 3 |
| Durable org-scoped quota | ❌ | ✅ | Phase 3 |
| Operational scenarios demonstrated | ❌ (controlled only) | ✅ | Phase 5 |

---

## 23. Execution Discipline Commitments

1. **No new strategic documents** — this assessment replaces handover; subsequent checkpoints are concise engineering updates
2. **Research → Decision → Implementation → Evidence → Acceptance** — strict cycle
3. **Unblocked work continues** — Phases 2-3 proceed while Phase 0 founder actions resolve
4. **Root cause analysis for failures** — if live verification fails, investigate and adapt
5. **Consolidated founder register** — single actionable register maintained
4. **No scope expansion without approval** — Phases 0-5 are committed scope

---

## 24. Next Immediate Actions

1. **Present this assessment** to founder with consolidated action register
2. **Begin Phase 2 competitive absorption feasibility** in parallel (OpenSolar/AMMP/PaygOps MCP/REST tests)
3. **Implement Lenco collection restoration** (Path A) behind merchant verification flag
4. **Design capability intent abstraction layer** — data model and workspace discovery changes
5. **Prepare multi-currency/timezone/phone infrastructure** — ExchangeRate-API, libphonenumber-js, IANA TZ

---

*End of Critical Assessment*  
*Prepared for immediate execution — research, decision, implementation, evidence, acceptance cycle begins now*