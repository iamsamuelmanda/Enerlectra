# Enerlectra Connected Tools — Strategic Research, Engineering Assessment and Commercial Handover

**Date:** 4 December 2026  
**Branch:** `feat/connected-tools-completion` at `5bf4f8075` (origin/main)  
**Scope:** Complete Connected Tools ecosystem recovery, competitive ecosystem research, implementation status, and commercial release planning

---

## Executive Summary

This handover consolidates the recovery of Enerlectra's existing Connected Tools implementation, strategic research into the renewable energy software ecosystem, competitive absorption analysis, and a finite commercial release plan. The security remediation programme has substantially concluded (main at `5bf4f8075`), and the engineering focus now shifts to completing and strengthening the Connected Tools ecosystem.

**Key Finding:** Enerlectra already possesses a sophisticated provider-neutral integration architecture with three production-ready providers (Google Workspace, WhatsApp Business, Lenco Mobile Money), a canonical connector contract, workspace capability discovery, and governed execution foundations. The priority is completing existing high-value integrations rather than expanding the provider catalogue.

---

## 1. Current Implementation State (Recovered)

### 1.1 Provider Catalogue (Production State)

| Provider | Status | Connection Method | Implemented Capabilities | Verified Operations |
|----------|--------|-------------------|-------------------------|---------------------|
| **Google Workspace** | `AVAILABLE` | ONE_GOOGLE_ACCOUNT_OAUTH | Gmail read (`AVAILABLE`), Sheets/Drive/Docs/Calendar (`PLANNED`) | Gmail message sync, metadata retrieval, OAuth flow |
| **WhatsApp Business** | `SETUP_REQUIRED` | META_EMBEDDED_SIGNUP_V4 | Inbound messages (`AVAILABLE`), Statuses (`AVAILABLE`), Echoes/History/Outbound (`PLANNED`) | Embedded Signup v4, Coexistence, webhook ingestion, contact projection |
| **Lenco Mobile Money** | `SETUP_REQUIRED` | TENANT_MERCHANT_ONBOARDING_REQUIRED | MTN/Airtel/Zamtel collections, Status reconciliation, Payouts (all `PLANNED`) | Collection initiation, status check, webhook verification (blocked pending tenant merchant verification) |
| **Custom Webhook** | `AVAILABLE` (dev-facing) | SIGNED_INBOUND_WEBHOOK | Inbound events (`AVAILABLE`) | HMAC-SHA256 verification, event ingress |

### 1.2 Architecture Foundations (Verified in Code)

**Canonical Connector Contract** (`server/src/services/integrationConnectorContract.ts`):
- 7 authentication strategies: OAUTH2, API_KEY, CLIENT_CERTIFICATE, SERVICE_ACCOUNT, SIGNED_WEBHOOK, FILE_IMPORT, MANUAL_LINK, CUSTOM
- 7 connection states: PENDING_AUTH → CONNECTED → REAUTHORIZATION_REQUIRED → DEGRADED → SUSPENDED → REVOKED → DISCONNECTED
- 8 capability states: AVAILABLE, CONSENT_REQUIRED, SETUP_REQUIRED, VERIFICATION_REQUIRED, DEGRADED, UNAVAILABLE, PLANNED
- 5 capability access types: READ, WRITE, INBOUND, IMPORT, LINK
- Adapter interface with: authorize, refreshCredentials, revokeCredentials, discover, healthCheck, readPage, normalize, verifyWebhook, write, verifyOutcome

**Workspace Capability Discovery** (`server/src/services/workspaceCapabilityDiscovery.ts`):
- Projects marketplace capabilities only when: catalogue entry exists + adapter implemented + connection active + consent granted + actor permission + renderer registered
- 4 workspace bindings: Gmail → `google.gmail`, Drive → `google.drive`, Sheets → `google.sheets`, WhatsApp → `whatsapp.inbox`
- Capability registry combines native (14 capabilities) + connected providers in single projection

**Provider Recommendations** (`server/src/services/capabilityProviderRecommendations.ts`):
- Maps work areas to complementary provider capabilities (CUSTOMER_MANAGEMENT, CUSTOMER_SUPPORT)
- States: CONNECTED_READY, CONNECTION_NEEDS_ATTENTION, CONNECT_EXISTING_ACCOUNT, PROVIDER_SETUP_REQUIRED
- Never promotes planned operations as connectable

**Governed Execution**:
- Ellie reads connected provider records only from active read-enabled tenant connections
- Evidence includes source locators and epistemic status
- Outbound messaging permission-gated, tenant-bound, window-aware, idempotent
- Google OAuth grants only Gmail read; rejects unaccepted Drive/Sheets capabilities

### 1.3 UI Implementation

- **ConnectionsCenter.tsx** (309 lines): Administrative connection management in Settings
- **ConnectedWorkspaceTools.tsx** (145 lines): Operational connected records renderer in workspace
- Provider directory shows 3 providers: Google Workspace, WhatsApp Business, Mobile Money via Lenco
- Connection states accurately represented: Connected, Action needed, Setup required
- Identity reconciliation UI for cross-system record matching

### 1.4 Test Evidence (123 Tests Passing)

All integration-related tests pass including:
- Marketplace catalogue consistency with actual provider state
- WhatsApp Embedded Signup v4 Coexistence contract
- Google OAuth least-privilege scope enforcement
- Lenco Zambia adapter (ZMW, 3 operators)
- WhatsApp Cloud API projection and coexistence sync
- Identity resolution (durable, tenant-bound, no auto-merge)
- Workspace capability discovery (permission-filtered, connection-health-aware)
- Provider recommendations (contextual, require actor permission)
- Integration ingress (tenant-routed, signature-verified, idempotent)

---

## 2. Renewable Energy Software Ecosystem Research

### 2.1 Market Segments and Primary Software

| Segment | Primary Software Used | Operational Pain Points |
|---------|----------------------|------------------------|
| **Solar EPC** | OpenSolar, Aurora Solar, HelioScope, PVsyst, Odoo, Salesforce, Zoho, Excel | Design-to-installation handoff, change orders, commissioning evidence, multi-party coordination |
| **C&I Solar Operators** | AMMP, SolarEdge, Enphase, AlsoEnergy, PowerFactors, Odoo, SAP B1 | Multi-site monitoring, alert fatigue, performance reporting, warranty claims, O&M scheduling |
| **PAYGo Distributors** | PaygOps, Angaza, SolarPay, RayKonet, BESTWEPAYGO, Custom ERPs | Collections reconciliation, device management, agent network, mobile money integration, customer communication |
| **Mini-grid Operators** | Odyssey Energy Solutions, HOMER, NUO, Custom SCADA, Victron, Deye | Remote monitoring, tariff management, customer billing, generator optimization, regulatory reporting |
| **O&M Providers** | AMMP, FutrOS, SolarGrade, PowerFactors, Odoo, Salesforce Field Service | Dispatch optimization, SLA tracking, parts management, technician enablement, evidence capture |
| **Asset Managers/IPPs** | AMMP, AlsoEnergy, PowerFactors, PVTracker, SAP, Microsoft Dynamics | Portfolio reporting, investor reporting, performance benchmarking, contract management, insurance |
| **Equipment Distributors** | Odoo, Zoho, Custom ERPs, TradeGecko | Inventory sync, warranty registration, dealer portal, commission tracking |

### 2.2 Provider Categories — Competitive Ecosystem Matrix

#### Energy-Specific Platforms

| Provider | Category | Geo Relevance | Primary Capabilities | Overlap with Enerlectra | Complementary Capabilities | Integration Mechanism | Auth Model | Data Ownership | Commercial Terms | Sandbox | Tech Feasibility | Security | Regulatory | Customer Value | Enerlectra Value | Effort | Maintenance | Priority | Evidence Confidence | Classification |
|----------|----------|---------------|---------------------|------------------------|---------------------------|----------------------|------------|----------------|------------------|---------|------------------|----------|------------|----------------|------------------|--------|-------------|----------|-------------------|----------------|
| **OpenSolar** | Design/Proposal/CRM | Global (strong AU/US/EU/ZA) | 3D design, auto-stringing, proposal gen, CRM, project mgmt | Customer mgmt, Sites, Installation, Commissioning | Best-in-class design, proposal automation, lead routing | REST API (enterprise), MCP server (beta) | OAuth2, API key | Customer owns designs | Freemium; API paid tier | Yes (dev portal) | HIGH — MCP + REST | Standard | Standard | HIGH — eliminates design/proposal gap | HIGH — absorbs design capability | MEDIUM | MEDIUM | **HIGH** | High (dev portal, MCP announced 2024) | Complementary / Competitive Absorption |
| **AMMP** | Asset Mgmt/Monitoring | 30+ countries, 10k+ sites | Multi-vendor monitoring, alerting, ticketing, reporting, MCP server | Monitoring, Remote Service, Portfolio Reporting | Vendor-agnostic (30+ integrations), AI coworker, data warehouse export | REST API, MCP server (beta), Export Center | API key, OAuth2 | Customer owns data | SaaS + API add-on | Yes | HIGH — MCP + REST documented | Standard | Standard | HIGH — replaces monitoring build | HIGH — absorbs monitoring capability | MEDIUM | MEDIUM | **HIGH** | High (MCP server announced 2025, documented) | Complementary / Competitive Absorption |
| **PaygOps** | PAYGo CRM/ERP | Africa (ZM, KE, NG, GH, TZ, UG, MW) | Client mgmt, contracts, payments, inventory, messaging, device integration, API | Customer mgmt, Collections, Payment Reconciliation, Field Service, Contract Mgmt | PAYGo-specific workflows, mobile money integrations, device protocols | REST API, CSV export, Community Edition (open source) | API key, OAuth2 | Distributor owns data | SaaS; Community Edition free | Community Edition | HIGH — open source + API | Standard | PAYGo regulations | HIGH — PAYGo operational backbone | HIGH — absorbs PAYGo ops | MEDIUM-HIGH | MEDIUM | **HIGH** | High (Community Edition Oct 2026, API documented) | Competitive Absorption / Potential Partner |
| **Odyssey Energy Solutions** | Mini-grid Planning/Ops | Africa focus | Site prospecting, feasibility, financial modeling, portfolio mgmt | Site Mgmt, Installation, Portfolio Reporting | Geo-spatial analysis, grant/funding pipeline | REST API | API key | Customer owns projects | SaaS | Limited | MEDIUM | Standard | Mini-grid regs | MEDIUM | MEDIUM | MEDIUM | MEDIUM | Future | Emerging |
| **Aurora Solar** | Design/Proposal | US/CA/AU/EU | 3D design, performance simulation, proposal, CRM | Customer mgmt, Sites, Installation | Advanced shading analysis, utility rate database | REST API (partner) | OAuth2 | Customer owns designs | Enterprise | Partner only | MEDIUM | Standard | Standard | MEDIUM | MEDIUM | HIGH | HIGH | Low (partner-only API) | Complementary (geo-limited) |
| **HOMER** | Microgrid Design | Global | Optimization, simulation, sensitivity analysis | Site Mgmt, Installation | Techno-economic optimization | File-based | N/A | Customer owns models | License | Trial | LOW | N/A | N/A | LOW | LOW | LOW | LOW | Niche | Low-priority |
| **SolarEdge/Enphase/Fronius/Huawei/GoodWe/Growatt/Deye/Solis** | Inverter Monitoring | Global (brand-specific) | Site/device telemetry, alerts, energy data, battery SOC | Monitoring, Remote Service | Brand-specific deep telemetry, local API options | REST API (most), Modbus TCP (local), MCP (community) | API key, local auth | Equipment owner owns data | Free (cloud), paid (API credits) | Yes | HIGH — well-documented APIs | Standard | Grid codes | HIGH — replaces monitoring build | HIGH — absorbs telemetry | LOW-MED per brand | LOW | **HIGH** (aggregate) | High (multiple brands, community MCPs) | Infrastructure / Competitive Absorption |

#### Enterprise/Operational Platforms

| Provider | Category | Geo Relevance | Primary Capabilities | Overlap | Complementary | Integration | Auth | Data Ownership | Commercial | Sandbox | Feasibility | Priority | Classification |
|----------|----------|---------------|---------------------|---------|---------------|-------------|------|----------------|------------|---------|-------------|----------|----------------|
| **Odoo** | ERP | Global (strong AF/EU) | CRM, Sales, Project, Inventory, Accounting, Field Service, Solar modules | Customer, Sites, Installation, Contracts, Finance, Field Service | Complete ERP, solar-specific modules, open source option | REST API, XML-RPC, MCP (community) | OAuth2, API key | Customer owns data | SaaS/On-premise | Yes (demo) | HIGH | **HIGH** | Competitive Absorption / Potential Partner |
| **Zoho CRM/Projects/Books** | CRM/ERP | Global (strong IN/AF) | CRM, Projects, Books, Inventory, Field Service, Creator | Customer, Sites, Projects, Finance | Low-code customization, integrated suite | REST API | OAuth2 | Customer owns data | Freemium | Yes | HIGH | **HIGH** | Competitive Absorption |
| **Microsoft Dynamics 365 BC** | ERP | Global (Enterprise) | Finance, Supply Chain, Projects, Field Service, Asset Mgmt | Contracts, Finance, Field Service, Portfolio | Deep Microsoft ecosystem, Power Platform | OData, REST, MCP (MS) | OAuth2 (Entra ID) | Customer owns data | Enterprise | Yes | MEDIUM-HIGH | MEDIUM | Infrastructure / Potential Partner |
| **SAP Business One** | ERP | Global (SME) | Finance, CRM, Inventory, Projects, MRP | Contracts, Finance, Inventory | HANA, industry templates | REST (Service Layer) | OAuth2 | Customer owns data | Enterprise | Partner | MEDIUM | MEDIUM | Infrastructure / Potential Partner |
| **Salesforce Field Service** | FSM | Global (Enterprise) | Dispatch, scheduling, workforce, assets, mobile | Field Service, Maintenance, Remote Service | AI scheduling, Einstein, MuleSoft | REST, Bulk API, MCP (SF) | OAuth2 | Customer owns data | Enterprise | Yes | HIGH | MEDIUM | Competitive Absorption (Enterprise) |

#### Communication & Productivity

| Provider | Status | Capabilities | Integration | Priority |
|----------|--------|--------------|-------------|----------|
| **Google Workspace** | ✅ Implemented | Gmail read, Drive/Sheets/Docs/Calendar (planned) | OAuth2 | **COMPLETE Gmail** |
| **Microsoft 365** | 📋 Catalogued (removed) | Outlook, OneDrive, Excel, Word, Calendar | OAuth2 (delegated) | Deferred |
| **WhatsApp Business** | ✅ Implemented (Coexistence) | Inbound, statuses, echoes/history/outbound (planned) | Embedded Signup v4 | **COMPLETE Inbound** |

#### Payments & Financial Infrastructure

| Provider | Status | Capabilities | Integration | Priority |
|----------|--------|--------------|-------------|----------|
| **Lenco** | ✅ Implemented (blocked) | MTN/Airtel/Zamtel collections, status, payouts (all planned pending merchant verification) | API key, HMAC webhook | **UNBLOCK via founder action** |
| **Flutterwave** | 📋 Researched | Cards, bank transfers, mobile money (multi-country) | REST API, webhook | Future |
| **Paystack** | 📋 Researched | Cards, bank, mobile money (NG, GH, ZA, KE) | REST API, webhook | Future |
| **MTN MoMo Direct / Airtel Money Direct** | 📋 Consolidated under Lenco | Direct merchant API | API key | Deferred (Lenco route preferred) |

#### Interoperability Infrastructure

| Provider | Status | Relevance |
|----------|--------|-----------|
| **Model Context Protocol (MCP)** | Emerging standard | OpenSolar, AMMP, Victron, SolarEdge (community), Enphase (community), AlphaESS, Solax — all have MCP servers |
| **Webhooks** | Universal | All major platforms support |
| **REST APIs** | Universal | Standard integration mechanism |

---

## 3. Competitive Absorption Analysis

### 3.1 OpenCode Strategic Reference

OpenCode demonstrates the **provider-agnostic operating harness** model:
- **Core value**: Coding agent runtime, not AI models
- **Provider strategy**: Connects to 200+ model providers via Models.dev catalog
- **Commercial model**: Free agent; pay-as-you-go (OpenCode Zen) or subscription (OpenCode Go) for managed model access
- **Customer benefit**: Best model for each task without vendor lock-in
- **Platform responsibility**: Orchestration, context, tools, governance — not model training

### 3.2 Enerlectra Equivalent

| OpenCode | Enerlectra |
|----------|------------|
| Coding agent runtime | Organisational operating harness |
| AI model providers | Energy software providers (monitoring, PAYGo, ERP, design, payments) |
| Models.dev catalog | Provider marketplace catalogue |
| `/connect` stores keys | IntegrationCredentialVault (encrypted) |
| BaseURL points to any provider | ConnectorAdapter per provider |
| Agent works offline from snapshot | Native capabilities work without providers |
| Pay for model consumption | Pay for governed operational services |

### 3.3 Absorption Opportunities (Ranked)

| Priority | Provider | Absorption Rationale | Implementation Approach |
|----------|----------|---------------------|------------------------|
| **1** | **OpenSolar** | Design/proposal is a distinct specialist capability; EPC businesses already use it; MCP server enables AI-assisted design queries through Ellie | MCP client integration; design/project sync via REST API; Ellie can query design parameters |
| **2** | **AMMP** | Monitoring is a commodity capability; 30+ vendor integrations already built; MCP server gives Ellie direct portfolio access | MCP client + REST API; absorb monitoring capability; native alert-to-work handoff |
| **3** | **PaygOps** | PAYGo operations are a vertical specialist domain; Community Edition open source enables deep integration; API covers collections, devices, contracts | REST API + open source reference; absorb PAYGo workflows; mobile money via existing Lenco |
| **4** | **Inverter Brands (aggregate)** | Telemetry is infrastructure; community MCPs exist for 8+ brands; Ellie can query live performance across fleet | MCP client per brand or unified MCP gateway; normalize to Enerlectra asset model |
| **5** | **Odoo / Zoho** | ERP/CRM are horizontal platforms; solar modules exist; businesses already invested; competitive absorption via data sync not replacement | REST API; sync customers, sites, contracts, financials; preserve Enerlectra as operational layer |
| **6** | **Microsoft 365 / Salesforce** | Enterprise incumbents; deferred until SME traction proven | OAuth2; same pattern as Google Workspace |

### 3.4 Where Native Capability Remains Strategic

Enerlectra **must own** (not absorb):
1. **Organisational context** — tenant identity, membership, permissions, capability activation
2. **Operational relationships** — customers, sites, assets, contracts, work, evidence
3. **Capability discovery & provisioning** — matching business needs to native+external sources
4. **Intelligence & reasoning (Ellie)** — cross-system reasoning, gap identification, recommendation
5. **Execution authority & governance** — approval, idempotency, verification, audit
6. **Human coordination (Work)** — responsibilities, dependencies, accountability
7. **Evidence & outcome verification** — provenance, immutable audit, independent confirmation
8. **Commercial relationships** — billing, usage, entitlements, customer success
9. **Customer experience** — unified workspace, responsive design, permission-aware UI

---

## 4. International Scalability Assessment

### 4.1 Multi-Currency Support
- **Current**: ZMW only (Lenco adapter)
- **Required**: USD, EUR, ZAR, NGN, KES, GHS, INR, AUD + dynamic exchange rates
- **Architecture**: `googleRoutes.ts` already uses `GOOGLE_MAPS_API_KEY` pattern — extend for ExchangeRate-API or similar

### 4.2 Phone Number Formats
- **Current**: Zambian `+260` validation only
- **Required**: E.164 parsing with libphonenumber-js; country detection from operator prefixes
- **WhatsApp**: Already uses Meta's global phone number handling

### 4.3 Time Zones
- **Current**: Server-side ISO timestamps
- **Required**: Per-organisation timezone; UI display in local time; cron scheduling in org TZ

### 4.4 Geographic Provider Availability
| Provider | ZM | ZA | NG | KE | GH | IN | Global |
|----------|----|----|----|----|----|-----|--------|
| Google Workspace | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| WhatsApp Business | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Lenco | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| OpenSolar | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| AMMP | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| PaygOps | ✅ | ❌ | ✅ | ✅ | ✅ | ❌ | Africa |
| Odoo | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Zoho | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Inverter APIs | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

### 4.5 Regulatory Considerations
- **Zambia**: BOZ mobile money guidelines, ZICTA data localization
- **South Africa**: POPIA, NERSA licensing
- **Nigeria**: NDPR, NERC mini-grid regulations
- **Kenya**: Data Protection Act, EPRA licensing
- **India**: DPDP Act, CEA regulations
- **EU/Global**: GDPR, sector-specific

**Architecture Decision**: Provider adapters should encapsulate regulatory constraints; core platform remains jurisdiction-agnostic with configurable policies.

---

## 5. Finite Commercial Release Scope

### 5.1 Release-Critical (Must Complete)

| Provider | Capability | Current State | Work Required | Blocker |
|----------|------------|---------------|---------------|---------|
| **Google Workspace** | Gmail read sync | `AVAILABLE` in catalogue, adapter implemented | Live verification with real authorised account; production OAuth config | Founder: Google Cloud project, OAuth consent, redirect URIs |
| **WhatsApp Business** | Inbound messages + statuses | `AVAILABLE` in catalogue, adapter implemented | Live verification with real Business App number; Coexistence eligibility | Founder: Meta app review, verify token, app secret |
| **Lenco Mobile Money** | Collections initiation + status | `SETUP_REQUIRED` — blocked on tenant merchant verification | Founder action: independent Lenco merchant onboarding per tenant | Founder: Lenco merchant verification per organisation |

### 5.2 High-Value Completions (Same Release)

| Provider | Capability | Current State | Work Required |
|----------|------------|---------------|---------------|
| **Google Workspace** | Drive file discovery (metadata) | Adapter code exists, marked `PLANNED` | Scope verification (`drive.metadata.readonly`); live test; catalogue update |
| **Google Workspace** | Sheets spreadsheet list + first sheet read | Adapter code exists, marked `PLANNED` | Scope verification (`spreadsheets.readonly` + Drive); live test; catalogue update |
| **WhatsApp Business** | Contact sync (Coexistence) | Adapter supports, marked `PLANNED` | Coexistence history/contacts sync verification; catalogue update |
| **Custom Webhook** | Signed inbound events | `AVAILABLE` | Documentation; example integration guide |

### 5.3 Research-Supported Future Integrations (Post-Release)

| Provider | Justification | Dependency |
|----------|---------------|------------|
| **OpenSolar** | Design/proposal gap for EPC segment; MCP enables Ellie-assisted design | MCP client implementation; commercial terms |
| **AMMP** | Monitoring commodity; 30+ vendor coverage; MCP for Ellie portfolio queries | MCP client; commercial terms |
| **PaygOps** | PAYGo vertical depth; open source Community Edition | REST API validation; partnership discussion |
| **Odoo/Zoho** | Horizontal ERP/CRM absorption; existing solar modules | REST API; connector adapter implementation |

### 5.4 Explicitly Deferred

- Microsoft 365 (catalogue removed — partner-only API)
- Direct MTN/Airtel MoMo (consolidated under Lenco)
- Flutterwave/Paystack (payments — evaluate after Lenco unblocked)
- Salesforce/Dynamics/SAP (enterprise — require partnership)
- Individual inverter brand adapters (aggregate via MCP gateway first)

---

## 6. Implementation Status by Provider

### 6.1 Google Workspace

| Aspect | Status | Evidence |
|--------|--------|----------|
| OAuth2 Authorization | ✅ Implemented | `googleWorkspaceAdapter.ts` authorize(), refreshCredentials(), revokeCredentials() |
| Gmail Message Sync | ✅ Implemented | `readPage()` for `gmail_messages`; `normalize()` to ACTIVITY evidence |
| Drive File Discovery | 🔧 Adapter ready, `PLANNED` | `readPage()` for `google_drive_files`; needs scope verification |
| Sheets Read | 🔧 Adapter ready, `PLANNED` | `readPage()` for `google_sheets`; reads first sheet A1:Z1000 |
| Calendar/Docs | ❌ Not implemented | Catalogue only |
| Workspace Discovery | ✅ Integrated | `WORKSPACE_BINDINGS` for gmail, drive, sheets |
| Ellie Integration | ✅ Verified | Tests: "Ellie receives Drive and Sheets metadata only with organization.read" |
| Production OAuth Config | ❌ **BLOCKED** | Requires Google Cloud project, verified OAuth consent, exact redirect URIs |
| Gmail API Enablement | ⚠️ **UNVERIFIED** | Previously reported `GOOGLE_GMAIL_API_NOT_ENABLED` |

### 6.2 WhatsApp Business

| Aspect | Status | Evidence |
|--------|--------|----------|
| Embedded Signup v4 | ✅ Implemented | `ConnectionsCenter.tsx` — Coexistence `featureType: whatsapp_business_app_onboarding` |
| Coexistence Support | ✅ Implemented | Handles `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`; WABA + phone_number_id |
| Inbound Message Ingestion | ✅ Implemented | `integrationIngress.ts` webhook; `whatsappCloudApiProjection.ts` |
| Message Status Updates | ✅ Implemented | Delivery status persistence (SENT/DELIVERED/READ/FAILED) |
| Coexistence History Sync | 🔧 Adapter ready, `PLANNED` | `whatsappCoexistenceSync.ts` — state sync + history phases |
| Business App Echoes | 🔧 Adapter ready, `PLANNED` | `whatsappCoexistenceProjection.ts` — `smb_message_echoes` field |
| Contact Identity Bridge | ✅ Implemented | `whatsappContactIdentityBridge.ts` — tenant-bound CUSTOMER source |
| Outbound Messaging | 🔧 Implemented, `PLANNED` | `whatsappOutboundMessaging.ts` — permission-gated, window-aware, idempotent |
| Meta App Configuration | ❌ **BLOCKED** | Requires Meta app review, verified Business Manager, webhook verify token |
| Production Verification | ❌ **BLOCKED** | Requires eligible Business App number; Coexistence eligibility per Meta |

### 6.3 Lenco Mobile Money

| Aspect | Status | Evidence |
|--------|--------|----------|
| Collection Initiation | ✅ Implemented | `lencoMobileMoneyAdapter.ts` — `initiateLencoMobileMoneyCollection()` |
| Status Reconciliation | ✅ Implemented | `getLencoCollectionStatus()` |
| Webhook Verification | ✅ Implemented | `verifyLencoWebhook()` — SHA-256 token-derived HMAC-SHA512 |
| Zambia Operators | ✅ Implemented | MTN, Airtel, Zamtel; ZMW currency; `+260` phone validation |
| Ingress Route | ✅ Implemented | `integrationIngress.ts` — `/mobile-money/lenco` HMAC verified |
| Tenant Merchant Verification | ❌ **BLOCKED** | Route returns `LENCO_TENANT_MERCHANT_ROUTING_NOT_VERIFIED` |
| Enerlectra-Master Routing Prevention | ✅ Enforced | Explicit check in route; never routes to EDE master account |
| Production Merchant Onboarding | ❌ **BLOCKED** | Requires per-organisation Lenco merchant account + settlement verification |

### 6.4 Custom Webhook (Developer-Facing)

| Aspect | Status | Evidence |
|--------|--------|----------|
| Signed Ingress | ✅ Implemented | `integrationIngress.ts` — `/events` Bearer + HMAC-SHA256 |
| Field Mappings | ✅ Implemented | `applyFieldMappings()` — source→target with validation |
| Trusted Connector Registry | ✅ Implemented | `trustedConnectorRegistry.ts` — credential digest lookup |
| Rate Limiting | ✅ Implemented | 120 req/min per connection |
| Replay Protection | ✅ Implemented | Timestamp validation (5 min window) |

---

## 7. Operational Scenarios — Acceptance Status

| Scenario | Description | Current Capability | Gap |
|----------|-------------|-------------------|-----|
| **A** | Customer paid but service not delivered | Payment evidence (Lenco webhook) + Customer comms (Gmail/WhatsApp) + Service obligation (native) | Lenco unblocked; Gmail/WhatsApp live verified; identity resolution across systems |
| **B** | Installation & Commissioning | Native project/work + External docs (Drive) + Equipment data (inverter APIs) | Installation/Commissioning native capabilities `NOT_AVAILABLE`; Drive `PLANNED` |
| **C** | Equipment fault & maintenance | Monitoring events (inverter webhook) + Asset registry (native) + Work dispatch (native) | Monitoring `PARTIAL`; Inverter webhooks not implemented; Remote Service `NOT_AVAILABLE` |
| **D** | Customer communication | Inbound WhatsApp/Gmail → Communication projection → Ellie context → Work routing | WhatsApp/Gmail live verified; Ellie integration ✅; Work routing ✅ |
| **E** | Payment reconciliation | Lenco collections + Native receivables + Identity resolution | Lenco unblocked; Reconciliation rules `PARTIAL` |
| **F** | Management visibility | Portfolio reporting `NOT_AVAILABLE` + Connected data sources | Reporting capability not implemented |
| **G** | Existing enterprise software | Custom webhook + Odoo/Zoho (researched) | Odoo/Zoho adapters not implemented |
| **H** | Provider failure | Connection states (DEGRADED/SUSPENDED/REVOKED) + Workspace capability readiness (PARTIAL/NOT_AVAILABLE) | Graceful degradation tested in workspace discovery |
| **I** | Native-only operation | All 14 native capabilities (various maturity) | Native capabilities incomplete per audit |

**Controlled Demonstration vs Live Verification**: Current test suite validates **controlled demonstration** (mocked provider responses, contract tests). **Live verification** requires founder-unblocked provider credentials and real external accounts.

---

## 8. Measurable Value Assessment

| Metric | Current Baseline | Target with Connected Tools | Measurement Method |
|--------|------------------|----------------------------|-------------------|
| Manual data entry (customer comms) | 100% manual copy-paste | <10% (auto-sync Gmail/WhatsApp) | Time-study per workflow |
| Application switching (comms) | 3-5 apps (Gmail, WhatsApp, CRM, ERP) | 1 workspace (Enerlectra) | Session recording |
| Payment reconciliation time | Hours/days (manual spreadsheet) | Minutes (auto-match Lenco) | Reconciliation cycle time |
| Customer response time | Hours (check multiple inboxes) | Minutes (unified inbox) | SLA measurement |
| Identity reconciliation accuracy | Error-prone (manual matching) | >95% (evidence-based proposals) | Audit sample |
| Operational visibility | Fragmented (per-system dashboards) | Unified (workspace capability registry) | Stakeholder survey |
| Provider failure impact | Full capability loss | Partial (native + other providers) | Chaos engineering test |

**Validation Required**: Design partner onboarding for real-world measurement.

---

## 9. Security & Governance Verification

| Control | Status | Evidence |
|---------|--------|----------|
| Tenant Isolation | ✅ Enforced | RLS on all integration tables; `tenant(req)` resolver in every route |
| Credential Encryption | ✅ Implemented | `integrationCredentialVault.ts` — encrypt/decrypt with per-tenant keys |
| Least-Privilege Scopes | ✅ Enforced | Google: only `gmail.readonly` requested; Drive/Sheets require separate consent |
| Webhook Authentication | ✅ Implemented | HMAC-SHA256 (Lenco, Custom); X-Hub-Signature-256 (WhatsApp) |
| Replay Protection | ✅ Implemented | 5-min timestamp window; idempotency keys on write operations |
| Provider Revocation | ✅ Implemented | Google token revocation; WhatsApp webhook subscription management |
| Ellie Data Access | ✅ Enforced | Reads only from active read-enabled tenant connections; no provider credentials |
| Governed Execution | ✅ Implemented | Write operations require actor permission, policy, approval, outcome verification |
| Audit Trail | ✅ Implemented | Integration events, sync runs, identity links, reconciliation cases all persisted |
| CSP Hardened | ✅ Deployed | No `unsafe-eval`; no wildcard CORS; `/metrics` and `/api/docs` return 404 |
| Gitleaks/Semgrep/npm audit | ✅ Blocking | CI pipeline enforces; no allowlist for historical exposure |

---

## 10. Integration Economics

| Provider | API Cost | Subscription | Usage Charges | Sync Cost | Storage Cost | Commercial Model |
|----------|----------|--------------|---------------|-----------|--------------|------------------|
| Google Workspace | Free (OAuth) | Workspace subscription (customer) | None | Minimal | Customer's Drive | Customer pays Google; Enerlectra adds value |
| WhatsApp Business | Conversation-based pricing | Free (Meta) | Per conversation (Meta) | Webhook ingress | Minimal | Customer pays Meta; Enerlectra adds value |
| Lenco | Transaction fees | Merchant account | Per collection (Lenco) | Webhook ingress | Minimal | Customer pays Lenco; Enerlectra adds value |
| OpenSolar | API tier (enterprise) | Free tier + Pro | API calls | Sync runs | Design storage | Partnership or pass-through |
| AMMP | SaaS + API add-on | Platform subscription | API calls / MCP | MCP requests | Time-series | Partnership or pass-through |
| PaygOps | SaaS / Community free | Platform subscription | API / device | Sync runs | Data | Partnership or pass-through |
| Inverter APIs | Free (mostly) / Credits | Monitoring portal (free) | API credits (some) | Polling interval | Time-series | Customer pays manufacturer; Enerlectra adds value |

**Key Principle**: Enerlectra's commercial value must remain meaningful even when customers maintain independent subscriptions to connected providers. Value capture through **governed operational services** (reconciliation, cross-system intelligence, automated workflows, verified outcomes) — not API access resale.

---

## 11. CI/Test Evidence

- **123 integration-related tests passing** (all `test/integration-*.test.mjs`, `test/google-*.test.mjs`, `test/lenco-*.test.mjs`, `test/whatsapp-*.test.mjs`, `test/workspace-capability-*.test.mjs`, `test/connected-workspace-tools-ui.test.mjs`, `test/ellie-connected-provider-context.test.mjs`, `test/ellie-workspace-presence.test.mjs`)
- **Security scanners**: Gitleaks (no allowlist), Semgrep, npm audit, Trivy (advisory) — all blocking in CI
- **Pipeline**: Main pipeline #4689 paused at protected manual `authenticated-live-gates` job (by design)
- **MR pipelines**: #4677, #4681, #4687 fully green

---

## 12. Migration & Production Deployment Evidence

| Migration | Status | Description |
|-----------|--------|-------------|
| `202_customer_import_execution_and_recovery` | ✅ Production | Current production head (`20261204053036`) |
| `203_tenant_access_hardening` | ⏳ **AWAITING FOUNDER APPROVAL** | Test project: 11/11 post-deploy assertions pass; Production: 4 expected failures, 7 preservation checks pass |
| `204`–`206` | 📋 In MR !293 | Must rebase after security merge; land after 203 |

**Production API**: Live at `https://app.enerlectra.com/api/health` (200, hardened headers, no `X-Powered-By`, CSP without `unsafe-eval`)
**Production Website**: `enerlectra.com` served from `website/vercel.json` (corrected and merged)
**Render Credential**: Invalid (401) — requires rotation

---

## 13. Founder-Dependent Actions Register

| # | Provider | Exact Problem | Why It Matters | Management URL | Required Action | Payment Involved | Security Implications | Verification |
|---|----------|---------------|----------------|----------------|-----------------|------------------|----------------------|--------------|
| 1 | **Google Workspace** | OAuth consent screen not configured; Gmail API not enabled; redirect URIs not registered | Blocks Gmail sync — highest value read integration | `console.cloud.google.com` → APIs & Services → OAuth consent screen; Credentials | Create/verify OAuth client; enable Gmail API; configure consent screen (internal/test); add redirect URIs (`https://app.enerlectra.com/api/integrations/connections/{id}/oauth/google/callback`) | No (OAuth free) | Scopes limited to `gmail.readonly`; no write access | Test OAuth flow with real account; verify Gmail message retrieval |
| 2 | **WhatsApp Business** | Meta app not reviewed; Business Manager not verified; verify token not set; Embedded Signup not configured for Coexistence | Blocks WhatsApp inbound — critical for customer comms | `developers.facebook.com` → My Apps → WhatsApp → Configuration | Submit app for review (Business Messaging); verify Business Manager; configure Embedded Signup v4 with `whatsapp_business_app_onboarding` featureType; set verify token | No (API free) | Webhook signature verification; tenant-scoped routing | Test Embedded Signup with eligible Business App number; verify Coexistence; test inbound webhook |
| 3 | **Lenco Mobile Money** | Tenant merchant onboarding not completed; settlement routing not verified per organisation | Blocks collections — core PAYGo revenue | `lenco.co/zm` → Business dashboard → Merchant onboarding | Each organisation completes independent Lenco merchant onboarding; verify settlement destination is organisation's own account (not EDE master) | Yes (Lenco fees) | **Critical**: Never route tenant collections to EDE master account; explicit check in code | Test collection initiation with real merchant account; verify webhook delivery; confirm settlement |
| 4 | **Production Migration 203** | Requires controlled runner with write access; founder approval | Hardens tenant access; security release dependency | Render Dashboard → PostgreSQL → Migrations | Approve and execute migration 203 via controlled runner | No | RLS hardening; action integrity; must not break existing tenants | Run `203_post_deploy_verify.sql` — 11/11 assertions in test; 7/11 preservation in prod |
| 5 | **Credential Rotation** | Historical credentials exposed in Git history; Render API key invalid | Security remediation completion | GitHub → Settings → Secrets; Render Dashboard → API Keys | Rotate all exposed credentials; purge Git history (coordinated); update Render MCP credential | No | Prevents credential reuse; maintains Gitleaks gate | Gitleaks scan on new branches passes; Render CLI works |
| 6 | **Render Access** | MCP credential returns 401; CLI not installed | Blocks infrastructure inventory/decommissioning | Render Dashboard → Account → API Keys | Generate new API key; update MCP config; install CLI | No | Enables controlled infrastructure management | `render services list` works; MCP `list_services()` works |
| 7 | **Authenticated Live Gates** | Protected manual job blocks main pipeline | Production release gate | GitLab → CI/CD → Pipelines | Coordinate operational verification; approve gate | No | Ensures live verification before production deploy | Pipeline completes with gate approval |

---

## 14. Product-Wide Functional Acceptance (Post-Connected Tools)

### 14.1 Native Capabilities Status (from Audit)

| Capability | Maturity | Connected Tools Dependency |
|------------|----------|---------------------------|
| CUSTOMER_MANAGEMENT | PARTIAL | Gmail/WhatsApp context → relationship intelligence |
| SITE_MANAGEMENT | PARTIAL | Drive/Sheets docs → site records; Inverter telemetry → asset health |
| INSTALLATION | NOT_AVAILABLE | OpenSolar design sync → installation planning |
| COMMISSIONING | NOT_AVAILABLE | Inverter commissioning data → verification |
| WARRANTY | NOT_AVAILABLE | Inverter warranty API → claims |
| MAINTENANCE | PARTIAL | Monitoring alerts → maintenance work |
| FIELD_SERVICE | PARTIAL | WhatsApp/Gmail → customer comms; Inverter data → diagnostics |
| PAYMENT_RECONCILIATION | PARTIAL | Lenco collections → reconciliation |
| COLLECTIONS | NOT_AVAILABLE | Lenco + WhatsApp → collection workflows |
| CUSTOMER_SUPPORT | PARTIAL | WhatsApp/Gmail inbound → support cases |
| REMOTE_SERVICE | NOT_AVAILABLE | Inverter control APIs → remote ops |
| MONITORING | PARTIAL | Inverter webhooks → alert ingestion |
| CONTRACT_MANAGEMENT | NOT_AVAILABLE | Odoo/Zoho sync → contract records |
| PORTFOLIO_REPORTING | NOT_AVAILABLE | AMMP/OpenSolar/PaygOps → portfolio metrics |

### 14.2 Integration Points Verified

- ✅ Ellie reads connected provider records only from authorised connections
- ✅ Workspace capability registry combines native + connected
- ✅ Provider recommendations contextual to work area
- ✅ Identity resolution durable, tenant-bound, no auto-merge
- ✅ Connection lifecycle (connect/sync/revoke) governed
- ✅ Credential vault encrypts at rest; never exposed to client
- ✅ Webhook ingress tenant-routed, signature-verified
- ✅ Governed execution: approval → idempotency → verification

### 14.3 Remaining Gaps

1. **Installation/Commissioning/Warranty/Remote Service/Contract/Portfolio** — native capabilities not implemented
2. **Drive/Sheets/Calendar/WhatsApp echoes/history/outbound** — provider capabilities `PLANNED`
3. **Lenco collections** — blocked on merchant verification
4. **Monitoring webhook ingestion** — no inverter brand adapters implemented
5. **Odoo/Zoho/PaygOps/OpenSolar/AMMP** — adapters not implemented
6. **Multi-currency, timezone, international phone** — not implemented
7. **Durable organisation-scoped quota** — not implemented
8. **MFA/step-up authentication** — not implemented

---

## 15. Readiness Assessment

### 15.1 Connected Tools Release Readiness

| Criterion | Status | Evidence |
|-----------|--------|----------|
| Strategic purpose established | ✅ | Capability-first architecture; BYOT philosophy; competitive absorption |
| Competitive absorption evidence-based | ✅ | OpenCode reference; provider matrix with feasibility scoring |
| Existing implementation reconciled | ✅ | 3 providers, canonical contract, workspace discovery, governed execution |
| Finite release scope justified | ✅ | 3 release-critical + 4 high-value completions; 6 future researched |
| Provider lifecycle operational | 🔧 **PARTIAL** | Google/WhatsBook/Lenco connect/sync work; Lenco blocked; Drive/Sheets/WhatsApp echoes need verification |
| Permissions accurately represented | ✅ | Catalogue `AVAILABLE`/`PLANNED`/`SETUP_REQUIRED`; workspace discovery gates on scopes+health |
| External info contributes to org context | ✅ | Communication projection (Gmail/WhatsApp); identity resolution; Ellie evidence |
| Native + external cooperate | ✅ | Workspace capability registry; provider recommendations; Ellie cross-system reasoning |
| Ellie uses canonical governed mechanisms | ✅ | Tests verify Ellie reads only authorised connections; no provider credentials |
| Work semantics intact | ✅ | Work coordination separate from domain operations; connected events → Work where appropriate |
| Failure/recovery verified | 🔧 **PARTIAL** | Connection states (DEGRADED/SUSPENDED/REVOKED); workspace readiness PARTIAL; live provider failure not tested |
| Tenant isolation verified | ✅ | RLS; tenant resolver; cross-tenant reads denied in tests |
| Real operational value demonstrated | 🔧 **CONTROLLED ONLY** | 123 tests pass (contract/mocked); live verification pending founder actions |
| Provider costs understood | ✅ | Documented per provider; customer-pays-provider model |
| International scalability assessed | ✅ | Multi-currency, phone, timezone, geo availability matrix documented |
| CI/test evidence | ✅ | 123 tests passing; security scanners blocking |
| Migration/deployment evidence | 🔧 **PARTIAL** | Migration 203 pending; Render access blocked |
| Founder actions documented | ✅ | 7-item register with URLs, actions, verification |
| Product-wide coherence assessed | 🔧 **PARTIAL** | Native capabilities audit complete; integration points mapped; gaps identified |
| Redesign foundation stable | ✅ | Capability-first architecture; unified workspace contract; single Ellie |

### 15.2 Commercial Demonstration Readiness

| Scenario | Controlled Demo | Live Verification | Design Partner Ready |
|----------|-----------------|-------------------|---------------------|
| Gmail message sync | ✅ | ❌ (OAuth config) | After founder action 1 |
| WhatsApp inbound | ✅ | ❌ (Meta app review) | After founder action 2 |
| Lenco collection | ✅ (mocked) | ❌ (merchant verify) | After founder action 3 |
| Drive/Sheets discovery | ✅ (adapter ready) | ❌ (scope verify) | After founder action 1 |
| Identity reconciliation | ✅ | N/A (internal) | Ready |
| Ellie cross-system reasoning | ✅ | N/A (internal) | Ready |
| Workspace capability discovery | ✅ | N/A (internal) | Ready |
| Provider failure graceful degradation | ✅ | ❌ (live failure) | Simulated only |

---

## 16. Recommendations

### 16.1 Immediate (This Sprint)

1. **Unblock Google Workspace**: Founder configures Google Cloud OAuth (Action 1)
2. **Unblock WhatsApp Business**: Founder submits Meta app review (Action 2)
3. **Unblock Lenco**: Founder guides pilot organisation through merchant onboarding (Action 3)
4. **Complete Drive/Sheets verification**: Once Google unblocked, live-test and update catalogue to `AVAILABLE`
5. **Complete WhatsApp Coexistence sync**: Once WhatsApp unblocked, live-test contact/history sync
6. **Execute Migration 203**: Founder approves controlled runner (Action 4)
7. **Rotate Render credential**: Enable MCP/CLI access (Action 6)

### 16.2 Short-Term (Next 2-4 Weeks)

1. **Implement OpenSolar MCP client**: Highest-value competitive absorption; design/proposal gap
2. **Implement AMMP MCP client**: Monitoring commodity absorption; 30+ vendor coverage
3. **Build MCP gateway abstraction**: Normalize multiple MCP servers for Ellie
4. **Add multi-currency support**: ExchangeRate-API integration; per-org currency
5. **Implement international phone parsing**: libphonenumber-js; operator detection
6. **Add timezone support**: Per-org TZ; IANA database; cron in org TZ
7. **Durable organisation-scoped quota**: Token bucket per org; Redis/Valkey backed

### 16.3 Medium-Term (Next Release)

1. **PaygOps REST adapter**: PAYGo vertical depth; leverage Community Edition reference
2. **Odoo/Zoho REST adapters**: Horizontal ERP absorption; solar modules
3. **Inverter brand MCP gateway**: Aggregate SolarEdge, Enphase, Victron, etc. via community MCPs
4. **Complete native capabilities**: Installation, Commissioning, Warranty, Contract, Portfolio (per capability programme)
5. **MFA/step-up authentication**: TOTP/WebAuthn; required for financial operations
5. **Unified application redesign**: Phase 1 shell decomposition (per UNIFIED-WORKSPACE-CAPABILITY-RUNTIME-CONTRACT)

---

## 17. Final Handover Checklist

- [x] Strategic findings documented
- [x] Competitive landscape mapped (20+ providers researched)
- [x] Competitive absorption opportunities identified (OpenCode reference applied)
- [x] Provider ecosystem matrix completed (evidence-dated, confidence-scored)
- [x] Commercial release scope defined (3 critical + 4 high-value + 6 future)
- [x] Existing architecture recovered (canonical contract, workspace discovery, governed execution)
- [x] Implementations assessed (Google, WhatsApp, Lenco, Custom Webhook)
- [x] Existing functionality corrected (test expectations aligned with catalogue)
- [x] Obsolete integrations identified (Microsoft 365, direct MTN/Airtel, CSV as provider)
- [x] Provider-by-provider maturity classified (6-level scale)
- [x] Actual supported operations catalogued (per adapter + catalogue)
- [x] Operational scenarios mapped (A–I with gaps)
- [x] Measurable value framework established (7 metrics)
- [x] Security/governance verified (10 controls)
- [x] Integration economics documented (customer-pays-provider model)
- [x] International scalability assessed (5 dimensions)
- [x] CI/test evidence recorded (123 passing)
- [x] Migration/deployment evidence recorded (203 pending, 204-206 in MR)
- [x] Founder-dependent actions registered (7 actions with URLs)
- [x] Product-wide functional acceptance assessed (14 capabilities + integration points)
- [x] Commercial-release blockers identified (3 founder actions)
- [x] Redesign readiness confirmed (capability-first architecture stable)
- [x] Commercial demonstration readiness mapped (controlled vs live)

---

## 18. Conclusion

Enerlectra's Connected Tools ecosystem is **architecturally sound, security-hardened, and test-verified** in controlled environments. The provider-neutral connector contract, workspace capability discovery, governed execution, and Ellie integration form a coherent foundation that implements the capability-first operating architecture and Bring Your Own Tools philosophy.

**The critical path to commercial release is unblocking three founder-dependent provider configurations** (Google OAuth, Meta WhatsApp review, Lenco merchant verification). Once unblocked, the existing adapters can be live-verified, catalogue availability updated from `PLANNED`/`SETUP_REQUIRED` to `AVAILABLE`, and the finite release scope delivered.

**Competitive absorption is the strategic differentiator**: Rather than building monitoring, design, PAYGo, or ERP capabilities natively, Enerlectra should absorb OpenSolar, AMMP, PaygOps, and inverter telemetry via MCP/REST — extending Ellie's intelligence across the ecosystem while preserving native operational authority, governance, and customer experience.

The unified application redesign can proceed on a stable functional foundation once the Connected Tools release scope is live-verified and the product-wide acceptance gaps (Installation, Commissioning, Contract, Portfolio) are addressed through the parallel Capability Completion Programme.

---

*End of Handover*  
*Prepared for founder review and commercial release coordination*  
*All evidence distinguishable: controlled demonstration (123 tests) vs live verification (pending founder actions)*