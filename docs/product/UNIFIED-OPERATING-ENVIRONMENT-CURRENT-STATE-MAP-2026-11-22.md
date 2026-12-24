# Enerlectra Unified Operating Environment — Current-State Route, Capability and Component Map

**Audit date:** 22 November 2026  
**Repository:** `iamsamuelmanda/Enerlectra` (GitLab project 87976774)  
**Audited branch:** `main`  
**Audited commit:** `7468ae5d9a6ed428e0aaf02cc1c7dcccc1b4f788`  
**Scope:** Existing frontend shell, route/screen resolution, Home experience, operational capability catalogue, connected capability discovery, communication surfaces, relationship/customer surfaces, Ellie presence and loading states.  
**Purpose:** Establish a source-backed implementation map before changing production-facing behaviour. This is an audit artifact, not an authorization for schema changes or production deployment.

---

## 1. Executive conclusion

The screenshots accurately expose an information-architecture and capability-routing defect. The repository confirms that the current application has one authenticated Console shell, but its navigation and Home experience still present several independent destinations and implementation concepts.

The most consequential defect is not visual: **the 14 native capability cards do not resolve to 14 functional capability environments.** The Home card handler sends most native capabilities to the generic Work inbox. The backend registry has route hints, but the Home renderer does not use those hints to resolve native capability modules.

The repository also contains useful foundations that should be retained:

- A single authenticated application shell and organisation context.
- A 14-key operational capability coverage registry with AVAILABLE, PARTIAL and NOT_AVAILABLE states.
- A connected-capability discovery service that evaluates provider, connection, read scope and actor permission.
- A read-only connected-record renderer.
- A Connections Centre for provider administration.
- A communication history component and tenant-scoped communication API.
- Existing customer, site and asset records, imports and operational links.
- Independent work, situations, actions, evidence and verification workflows.
- Two existing Ellie experiences: the Home conversation/voice experience and the shell-level briefing/notification launcher.

The correct next step is an incremental decomposition of the existing Console and the introduction of real native capability renderers. A second application shell, a new parallel capability catalogue, or a destructive customer/party schema rewrite would be counterproductive.

## 2. Repository and baseline identity

The populated repository is `iamsamuelmanda/Enerlectra`, project ID `87976774`, default branch `main`. Its audited HEAD is commit `7468ae5d`, a merge of MR !173 (Ellie conversations, voice capture and evidence workspace).

A second project named `eight-digits-enterprises/Enerlectra` (project ID `87975674`) was returned by the project search, but its repository is empty. This audit therefore uses the populated repository and does not write to the empty project.

The audit does not assert that audited HEAD is already the live Render revision. Production deployment SHA and live browser behaviour must be reconciled separately before release.

## 3. Current application route and screen map

### 3.1 Route boundary

- `client/src/routes/router.tsx` sends `/` to `/workspace`.
- `/workspace/*` is protected by `AuthGate` and renders `Workspace`.
- `client/src/pages/Workspace.tsx` is a thin wrapper around `Console`.
- `Console.tsx` owns route-to-screen classification, organisation/session state, navigation, API loading, mutations and most page rendering.

This is one shell today; the issue is how that shell divides the product and how much responsibility is concentrated in Console.

### 3.2 Existing workspace URLs and screen behaviour

| URL / route pattern | Current screen | Current component or behaviour | Target disposition |
|---|---|---|---|
| `/workspace` | overview | `HomeExperience` | Retain as Home / operating overview |
| `/workspace/inbox` | inbox | Work Centre: situations metrics, independent work creation and work list | Retire as a primary destination; preserve queue and work functions in Home overview and relevant capability contexts |
| `/workspace/activity` | activity | `CommunicationHistory` | Relocate into the relevant connected communication capability; retain manual interaction recording where appropriate |
| `/workspace/customers` | customers | Customer directory, create form and CSV import | Preserve workflow; expose under configurable Relationships capability/area |
| `/workspace/customers/:id` | customer-detail | `CustomerExperience` | Preserve record/detail route and data compatibility; make it a relationship context |
| `/workspace/new` | new | Create operational situation form | Preserve as an overview-level intake action and deep link; do not make it a permanent primary destination |
| `/workspace/situation/:id` | detail | Situation, recommendations, work/actions and evidence context | Preserve as a contextual record/detail route |
| `/workspace/work/:id` | work | Independent work detail, lifecycle, evidence and history | Preserve as a contextual work record; work can exist without a situation or customer |
| `/workspace/verify/:id` | verify | Situation verification evidence form | Preserve as a governed workflow reached from the relevant operational context |
| `/workspace/settings` | settings | Operating profile, activities, capability scope, people/teams and connection entry point | Retain under Settings; separate administrative configuration from day-to-day operations |
| `/workspace/settings/connections` | settings | `ConnectionsCenter` | Retain under Settings as connection administration |
| `/workspace/connections` | connections | `ConnectionsCenter` rendered outside the Settings layout | Operational connected-tools screen reached from Home; configuration entered from an operational task returns to that task (Product Correction 01, 2026-12-06) |
| `/workspace/automation` | automation | `AutomationCenter` | Decide whether this is an organisation setting or an operational capability surface; preserve existing routes during transition |
| `/workspace/tools/:key` | tools | `ConnectedWorkspaceTools` read-only renderer | Retain as shared-workspace connected capability route, not a separate app or fixed sidebar destination |
| `/workspace/intake` | redirect | Redirects to Home | Preserve compatibility; implement intake as an overview action/flow when its target is ready |

The current `Screen` union also includes `customer-detail`, `detail`, `work` and `verify`. These are record/workflow states, not appropriate top-level navigation destinations.

### 3.3 Current primary navigation

The current Console renders Home, Work, conditional Activity, Customers, conditional Connected Tools and Settings. It also repeats “WORKSPACE” as a sidebar label, “Company workspace” under the organisation switcher, “YOUR WORKSPACE” on Home, “SECURE WORKSPACE” in the top bar and workspace terminology in page labels.

This repetition creates visual noise and makes the product sound like a set of workspace administration screens. Keep organisation identity and a single concise product context label; remove redundant workspace labels as part of the shell redesign.

The Home icon currently uses `Gauge`, and Customers uses `Activity`. The iconography is semantically inaccurate. Use a home icon for Home and meaningful relationship/customer iconography for the relationship area. Do not use decorative icons as substitutes for domain semantics.

## 4. Home implementation map

File: `client/src/components/HomeExperience.tsx`

Current sections:

1. Welcome block: “YOUR WORKSPACE”, organisation greeting, “Your customers, team and daily operations—together in one place”, Create menu.
2. Ellie presence: greeting, voice entry and “Work with Ellie” chat launch.
3. Operating picture: Open items, Needs attention, Work items and Customers.
4. Governed capabilities: renders every entry in the supplied capability inventory as a card.
5. Provider connection health: renders provider display name, raw provider key/sync status and readiness.
6. Daily operations: “Work in motion” list.
7. Relationships: currently headed “Customers” and shows customer list/empty state.

### 4.1 Home capability click defect

The current handler is effectively:

- Connected capability + AVAILABLE → navigate to `tools`.
- Connected capability + not AVAILABLE → navigate to `connections`.
- Native capability with route key `customers` → navigate to Customers.
- Native capability with route key `settings` → navigate to Settings.
- Every other native capability → navigate to Work inbox.

The backend has a `NATIVE_CAPABILITY_ROUTES` map, but Home does not resolve those native routes to capability renderers. The user-visible result is that Installation, Commissioning, Warranty, Maintenance, Field Service, Payment Reconciliation, Collections, Customer Support, Remote Service and Monitoring do not open their own environments from Home. Some are sent to generic Work; Contract Management is sent to Settings; Portfolio Reporting returns to overview. Site Management is also routed to Customers.

**This is the primary functional defect to correct.** Do not create empty pages for every key and label them functional. A native capability may only open a functional module when a renderer and supported operations actually exist. For a partial or unavailable capability, the destination must accurately show supported workflows, gaps and the permitted next step.

### 4.2 Home content hierarchy

The Home page should be restructured around the business operator's tasks:

- A concise organisation greeting and global create/intake action.
- A single compact Ellie presence, with contextual entry into the existing conversation experience.
- A prioritised operational overview: needs attention, active work, activity and relationship signals, each backed by real records.
- Grouped capability navigation with progressive disclosure (category → capability → workspace), not a 14-card wall.
- A small connected-tool summary or recent connected activity, not a technical provider-health inventory.
- Contextual activity and recent records, with empty states that explain what the user can do next.

Metrics must remain permission-aware and data-backed. Do not invent values or display empty metrics as if they were measured.

## 5. Operational capability catalogue and current coverage

The 14 keys are defined in `server/src/services/organizationCapabilityRegistry.ts`. This registry is explicitly described as runtime-backed workflow coverage, not a marketing feature list. It reports AVAILABLE, PARTIAL or NOT_AVAILABLE, plus supported and missing workflows. Organisation enablement is a separate dimension.

| Capability key | Current code-level coverage | Current Home route hint | Audit disposition |
|---|---|---|---|
| CUSTOMER_MANAGEMENT | PARTIAL: customer list, create and import; no full lifecycle, relationship history or segmentation | customers | Preserve customer functions; broaden presentation to Relationships without erasing customer semantics |
| SITE_MANAGEMENT | PARTIAL: site list/create; no asset lifecycle, inspections or site service history | customers | Needs a real site/asset module; do not route to Customers |
| INSTALLATION | NOT_AVAILABLE: no complete planning, crew scheduling, milestones or handover | work | Do not claim operational; future installation renderer must be separately implemented |
| COMMISSIONING | NOT_AVAILABLE: checklist, test evidence and handover approval missing | work | Do not claim operational |
| WARRANTY | NOT_AVAILABLE: coverage, claims and expiry tracking missing | work | Do not claim operational |
| MAINTENANCE | PARTIAL: maintenance-related work routing and human review; no plans/schedules/service history | work | May expose only its supported work/review functions with explicit partial state |
| FIELD_SERVICE | PARTIAL: field visit work items and evidence-linked lifecycle; no dispatch, crew scheduling or route planning | work | May expose bounded field-work functions; do not imply dispatch is available |
| PAYMENT_RECONCILIATION | PARTIAL: work routing and review; no matching, settlement reconciliation or exception resolution | work | May expose bounded review functions only |
| COLLECTIONS | NOT_AVAILABLE: receivables ageing, cases and follow-up schedules missing | work | Do not claim operational |
| CUSTOMER_SUPPORT | PARTIAL: customer-reported issues and support work routing; no case lifecycle, SLA tracking or omnichannel history | inbox | May expose bounded intake/triage functions; not a complete support desk |
| REMOTE_SERVICE | NOT_AVAILABLE: diagnostics, sessions and controlled remote actions missing | work | Do not claim operational |
| MONITORING | PARTIAL: ingested events and issue projection; no telemetry views, alert configuration or monitoring-to-service lifecycle | inbox | Expose only verified event/issue views; not a complete monitoring console |
| CONTRACT_MANAGEMENT | NOT_AVAILABLE: contracts, obligations, renewals and amendments missing | settings | Do not route to general Settings or claim operational |
| PORTFOLIO_REPORTING | NOT_AVAILABLE: portfolio metrics, report definitions and scheduling missing | overview | Do not present as a working reporting module |

The current capability grouping in Console settings is three broad groups: “Customer & commercial operations”, “Assets & field delivery” and “Technical operations”. This differs from the proposed user-facing grouping. A revised grouping should be a presentation taxonomy over the existing stable capability keys, not a new source of capability truth.

A possible initial presentation grouping is Relationships; Sites & Assets; Delivery & Field Operations; Service & Support; Commercial Operations; Monitoring & Reporting. The final names and placement should be validated against real workflows and organisational configuration. The group labels must not suggest unavailable features are complete.

## 6. Connected capability discovery and provider experiences

### 6.1 Existing foundation

`server/src/services/workspaceCapabilityDiscovery.ts` already contains a separate connected-capability projection. This is distinct from the 14-key operational capability registry and should remain distinct.

Current workspace bindings include:

- `google.gmail` → Gmail messages, requires `communication.read` and an accepted Gmail read scope.
- `google.drive` → Drive files, requires `organization.read` and an accepted Drive scope.
- `google.sheets` → Google Sheets records, requires `organization.read` and an accepted Drive scope.
- `whatsapp.inbox` → WhatsApp messages, requires `communication.read` and the WhatsApp messaging scope.

The service checks active connection state, sync health, read access, provider catalogue capability, granted scopes and actor permission before projecting connected capabilities. It also returns connection readiness and missing requirements. This is a valuable foundation; do not replace it with a hard-coded provider sidebar or merge provider entries into the native 14-key catalogue.

The connected renderer currently supports a generic, read-only synchronized-record experience. It does not yet provide full provider-native interaction.

### 6.2 Current UI split

- `ConnectionsCenter.tsx` administers provider catalogue, connection creation, OAuth/Embedded Signup, connection status and sync-related operations. It belongs in Settings.
- `ConnectedWorkspaceTools.tsx` renders discovered connected capabilities as read-only records inside the existing shell.
- `CommunicationHistory.tsx` is a separate communication experience at `/workspace/activity`, with WhatsApp contact selection/message sending and manual interaction recording.
- `server/src/routes/communicationHistory.ts` exposes the tenant-resolved communication API and a WhatsApp outbound send path with provider-specific service-window handling.

Consequently, WhatsApp is split between a read-only connected-record renderer and a separate communication-history component. These surfaces need to be reconciled into one coherent WhatsApp communications capability, but the product must accurately distinguish imported records, verified contact identity, read capability and any permitted outbound action. Do not imply a complete WhatsApp inbox or full Coexistence lifecycle until the relevant provider behaviour is verified.

Google Workspace should similarly expose the exact verified Gmail, Drive and Sheets capabilities in the shared work area. Settings remains responsible for authorisation, scopes, health, reconnect and disconnect. Do not label a provider as fully connected merely because one capability is usable.

Raw internal values such as `WHATSAPP_BUSINESS_PENDING_AUTH` and `GOOGLE_WORKSPACE_PENDING` should be translated into concise user-facing status and remediation text. Detailed provider diagnostics can remain available to authorised administrators.

## 7. Communication and activity placement

The current Activity navigation item opens Communication History, not a general organisation-wide activity timeline. The component supports:

- Recent inbound/outbound communication history.
- WhatsApp contact selection and message composition.
- Manual interaction recording (for example, a phone call note).
- Unmatched contact identity review.

This should not remain a permanent top-level destination. Its content belongs inside the relevant communication capability (initially WhatsApp where the operation and permissions are supported). A broader organisation activity timeline is a different product concept and should not be conflated with message history.

Work history, situation history, evidence and verification history should remain attached to their respective operational records. A business does not need to create a Work item for every interaction.

## 8. Relationships and customer data boundary

Current frontend and backend code has explicit customer concepts:

- `Console.tsx` owns customer list/create state and API calls.
- `CustomerExperience.tsx` provides customer detail.
- `CustomerImport.tsx` provides CSV import.
- `operational-api.ts` defines the Customer contract.
- Existing migrations establish customer, site and asset records and their operational references.
- Communication contact identity can be linked to a customer, but identity resolution must remain evidence-based.

The repository's current Party/Relationship implementation and November 18 audit addendum do **not** support an immediate destructive conversion to a universal Party table. Retain customer IDs, imports, work links, sites/assets and history. The interface may use “Relationships” as a configurable umbrella, but Customer remains a supported role and workflow.

Before an additive schema decision, map actual party roles across business cases: customer, client, supplier, contractor, partner, payer, contracting party, site owner, asset owner and end user. Determine which roles need to coexist, which links are time-bound and which one-off interactions should not create a durable customer record. Do not force every organisation to have customers, and do not assume one party has only one role.

## 9. Ellie and contextual intelligence

Two Ellie surfaces are present:

1. `HomeExperience.tsx` contains the full conversation experience, saved conversation restoration, text interaction, voice capture and spoken response.
2. `EllieWorkspacePresence.tsx` is mounted at the Console shell level and provides an expandable operational briefing, notifications and routine-work summary.

Both are currently present in the authenticated experience; the Home page's conversation panel and the shell-level launcher are separate implementations. Reconcile them into one persistent Ellie presence with a compact default state and an expanded contextual experience. Do not discard the Home conversation capabilities or the global briefing/notification functions.

The shared Ellie context must be derived through the same tenant-scoped, actor-permission-aware data access used by the selected capability. Capability context hand-off is required, but must never become an authorisation bypass. Ellie should learn from demonstrated organisational activity and evidence, not simply declared information.

## 10. Loading state and text encoding

Two loading branches exist in `Console.tsx`:

- While the session is unresolved, the UI renders “Preparing your workspace” without an ellipsis.
- While the organisation list is unresolved and no active organisation is selected, the UI renders a separate “Preparing your workspace…” string. The repository search output exposes this literal with mojibake (`â¦`) rather than a correctly encoded ellipsis.

This matches the screenshot's unexpected trailing glyph. Standardise both states to the exact requested copy, **“Preparing your workspace...”** (three ordinary full stops), and ensure the source file is saved as UTF-8. Verify the rendered text in a browser after the change. Do not change the authentication or organisation-loading control flow merely to fix the copy.

Other mojibake sequences appear in Console text (for example, malformed ellipses and separators). A broader text-encoding scan is warranted so the loading fix does not leave other visible corruption in the same product surface.

## 11. Responsive and accessibility findings

`client/src/index.css` includes a breakpoint at 760px that changes the sidebar to a sticky horizontal navigation bar and collapses some page grids. The screenshot's narrow-screen behaviour still requires an actual viewport test: a CSS breakpoint exists, but source presence alone does not prove that the deployed mobile layout is correct.

Required validation:

- Test real CSS viewport widths (not only device screenshot pixel dimensions) at 360px, 390px, 768px, 1024px and desktop width.
- Verify that the shell does not overflow horizontally and that the active navigation is clear.
- Replace the desktop-like 14-card grid with mobile-first grouped capability disclosure.
- Ensure capability names, statuses and descriptions remain legible without zooming.
- Check keyboard navigation, focus visibility, button names, dialog semantics and screen-reader status announcements.
- Verify that the responsive navigation does not become a second crowded row of tiny icon-only controls.

## 12. Target information architecture

### Primary shell

- **Home** — the operating overview and shared working environment entry point.
- **Settings** — organisation profile, people/teams, permissions and Connections administration.
- **Ellie** — one persistent, contextual assistant launcher, not a separate primary navigation destination.

The organisation switcher and signed-in user controls remain shell utilities. Sign out remains available in the user/account area.

### Home / shared working environment

1. Organisation greeting and global Create / Intake action.
2. Ellie presence and contextual hand-off.
3. Business overview: attention, active operations, activity and relationship signals.
4. Grouped native capabilities, progressively disclosed.
5. Connected capabilities discovered from the server-authoritative projection.
6. Recent operational records and relevant connected activity.

### Capability destinations

A selected capability must resolve to a registered renderer for that exact stable key. The renderer must declare supported operations, permissions, data context and lifecycle states. If no renderer or supported workflow exists, the UI must show a truthful “not available yet” or bounded partial experience—not redirect to Work or imply functionality.

### Settings

- Organisation profile and operating model.
- People, teams, membership and permission administration.
- Connections Centre for provider authorisation, granted scopes, connection health, reconnect and disconnect.
- Other administrative configuration.

## 13. Implementation sequence and acceptance gates

### Gate 0 — Baseline preservation
- Record the source commit and existing route list.
- Preserve tenant, actor, organisation and permission boundaries.
- Preserve legacy deep links and operational records.
- Confirm the production SHA before any deployment.

### Gate 1 — Shell and route decomposition
- Extract shell/navigation/outlet from `Console.tsx` incrementally.
- Keep one authenticated shell and one organisation context.
- Reduce primary navigation to Home and Settings; retain Ellie as a global launcher.
- Re-home Work, Activity and Customers functions only after each URL and workflow has a tested destination.
- Keep compatibility redirects until old links are no longer needed.

### Gate 2 — Native capability renderer contract
- Define a typed native capability descriptor/renderer registry using the existing stable keys and coverage definitions.
- Ensure each capability resolves to its own module only when that module exists and its required operations are supported.
- Separate enabled state, implementation readiness, actor permission and route/render support.
- Remove the generic Work fallback from capability cards.
- Add tests that assert every capability key maps to the intended renderer or an explicit unavailable/partial state.

### Gate 3 — Connected capability experience
- Retain server-side provider discovery and Connections administration.
- Reconcile WhatsApp message history, connected records, contact identity and permitted send behaviour.
- Surface Gmail, Drive and Sheets only at verified operation/scope level.
- Provide human-readable status and remediation messages.
- Keep provider secrets server-side and all reads/writes tenant- and actor-authorised.

### Gate 4 — Relationships
- Preserve existing customer schema and workflows.
- Complete party-role and identity graph analysis before any migration.
- Add only an additive, backward-compatible abstraction if real business scenarios and existing API limitations justify it.
- Keep unidentified/ambiguous contacts unresolved; do not auto-link based on weak matches.

### Gate 5 — Ellie and responsive experience
- Unify the two Ellie surfaces without losing conversation history, voice, notifications or briefing.
- Pass the active capability context through an explicit permission-aware contract.
- Verify mobile/tablet/desktop and accessibility.

### Required verification before merge/release
- TypeScript and client production build.
- Existing unit/contract tests plus new route/capability tests.
- Tenant isolation, actor permissions and organisation-switching tests.
- Legacy route/deep-link tests.
- Real viewport and browser interaction tests.
- Provider tests clearly labelled mocked vs live.
- No production deployment until the relevant release gates pass and deployment SHA is confirmed.

## 14. Explicit non-goals at this audit stage

- No new application shell alongside Console.
- No removal of work, activity, customer or communication data.
- No destructive customer-table rename or universal Party migration.
- No claim that all 14 capabilities are fully implemented.
- No automatic provider exposure based only on provider connection status.
- No assumption that a read-only connected-record view is a complete provider workspace.
- No change to tenant isolation, role/permission policy or governed execution.
- No production deployment as part of this documentation-only audit increment.

---

**Audit conclusion:** The current implementation has a useful shared-shell, operational registry, connected-capability discovery, communication, customer and Ellie foundation. The confirmed mismatch is that the Home interface presents capabilities as if they are direct product destinations while the native card handler mostly redirects to generic Work. The next code increment should establish the typed native capability renderer and route map, then reorganise the shell and Home around it without losing existing operational behaviour.
