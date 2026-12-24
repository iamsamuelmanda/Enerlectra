# Enerlectra Unified Workspace — Application Shell and Capability Runtime Contract

**Date:** 18 November 2026  
**Status:** Product architecture implementation contract for audit and prototyping  
**Target:** Existing `client/src/pages/Console.tsx`, current React Router application and existing provider integration backend  
**Scope:** Application shell, shared workspace runtime, connected capability discovery and rendering, contextual Ellie. This document does not define the organisation's business capabilities, party/customer/relationship model or operating-model taxonomy; those are maintained separately.

---

## 1. Product invariant

**One Enerlectra. One workspace. Multiple capabilities.**

There is one application, one authenticated session, one organisation context, one navigation system, one shared working surface and one contextual Ellie assistant.

Selecting a connected tool changes the capability rendered inside the shared working area. It does not launch a provider application, create a second shell, or move the user into a separate workspace.

The shell owns navigation, identity, organisation context, permissions, responsive behaviour and global interaction states. Capabilities own only their workspace content and capability-specific interactions.

## 2. Target application composition

```text
Enerlectra Application
├── Persistent Shell
│   ├── Brand and active organisation
│   ├── Dynamic navigation
│   ├── Shared top bar / global actions
│   ├── Shared workspace outlet
│   ├── Global notifications / connection status
│   └── Compact Ellie launcher
│
├── Navigation
│   ├── Overview
│   ├── Core operational destinations (from the separate capability model)
│   ├── Connected capabilities (discovered at runtime)
│   └── Settings
│       └── Connections Centre (administration only)
│
└── Shared Workspace Runtime
    ├── Capability resolver
    ├── Permission and availability gate
    ├── Capability renderer / route outlet
    ├── Shared state and context
    ├── Standard lifecycle states
    └── Contextual Ellie hand-off
```

This is a single application composition, not an application-per-provider or iframe-per-provider architecture.

## 3. Navigation rules

### 3.1 Persistent navigation

The top-level navigation is not a hard-coded list of every available provider.

- Overview is always present for an authorised organisation member.
- Core operational destinations are supplied by the organisation capability model maintained separately.
- Connected capability entries are supplied by runtime discovery and are shown only when the capability is available to the current organisation and actor.
- Settings is always present subject to the existing access rules.
- Connections Centre remains inside Settings and is for connection lifecycle administration: authorise, configure scopes, inspect health, reconnect and disconnect.

### 3.2 Work destination retirement

The existing Work item must not simply be relabelled as Workspace or moved unchanged into a new top-level destination.

The old inbox, situation, independent work, verification and action flows are operational functions. They must be mapped to the correct operational capability, overview queue, detail context or contextual action. Their URLs, data, permissions, audit history and workflows must be preserved during migration.

The user must no longer need to navigate to a separate Work application area to use connected tools or to understand the organisation's work.

### 3.3 Connected capability navigation

A provider brand is not automatically a navigation destination. The navigation item represents a usable capability, for example:

- WhatsApp communications
- Gmail
- Drive files
- Sheets workbooks
- Outlook mail
- OneDrive files
- Excel workbooks
- Payment collections or transaction review

The exact list is generated from capability discovery, not a static frontend provider list. Multiple capabilities may be supplied by one provider connection.

A provider connection can exist while some or all of its capabilities remain unavailable due to missing scopes, incomplete onboarding, unsupported provider operations, disabled organisation configuration, expired consent, revoked credentials or user permissions.

## 4. Capability discovery contract

The shared shell consumes a server-authoritative capability descriptor. The current organisation capability registry is a useful foundation for operational capability coverage, but it is not yet a unified provider-capability registry. It must not be treated as one.

A workspace capability descriptor should ultimately contain:

- Stable capability key and version.
- Display name, description and navigation grouping.
- Capability kind: operational or connected.
- Provider and connection reference where applicable.
- Organisation enabled/configured state.
- Actor-level permission decision.
- Provider-scope requirements and granted-scope status.
- Runtime health and support/coverage state.
- Workspace route key and renderer registration key.
- Supported operations, explicitly distinguishing read and write.
- Availability reason and remediation route.
- Context requirements and supported deep-link parameters.

The descriptor must be generated from trusted server-side integration/operating configuration and current actor permissions. The browser must not infer authorisation from a provider name, cached connection object or UI visibility.

### 4.1 Visibility/availability decision

A connected capability is navigable only when all required conditions hold:

1. The organisation has an active provider connection.
2. The capability is enabled/configured for that organisation.
3. The connection is healthy enough for the requested capability.
4. Required provider scopes are granted and the token is valid.
5. The current actor has the required Enerlectra permission.
6. The capability has a registered, supported workspace renderer.

If a connection is authorised but a capability is missing a required scope, show the connection in Settings with a clear remediation state. Do not show a working destination that fails only after click. Where useful, expose a disabled explanatory entry only if it does not imply the operation is ready.

A connected capability may be read-only. Write actions must be represented individually and gated by both provider scope and Enerlectra permission/policy.

## 5. Shared workspace renderer contract

The workspace outlet resolves a selected capability by stable key and renders its registered module inside the existing application shell.

A capability renderer receives a typed context:

- Current actor and organisation identifiers (non-secret).
- Capability descriptor and granted operation set.
- Current route/deep-link state.
- Shared navigation and notification callbacks.
- Context references explicitly authorised for the actor.
- Ellie context hand-off contract.
- Standard error/retry and connection-remediation callbacks.

Provider credentials, refresh tokens, service-role keys and other secrets must never be passed to the browser renderer.

The renderer must not create its own application shell, authentication lifecycle, organisation switcher, global sidebar or independent Ellie assistant.

Provider APIs remain behind server-side adapters and tenant-resolved routes. The renderer calls Enerlectra APIs, not provider APIs directly with long-lived credentials.

## 6. Common workspace states

Every capability renderer must support the same state contract:

| State | Expected behaviour |
|---|---|
| Loading | Consistent skeleton/progress treatment; do not flash unauthorised content |
| Empty | Explain what is absent and the next permitted action |
| Ready | Render the supported capability experience |
| Partial | Explain which workflows/operations are supported and which are not |
| Disconnected | Remove operational access; provide Settings remediation where authorised |
| Reauthorisation required | Explain expired/revoked consent and offer reconnect |
| Scope missing | Identify the missing permission without exposing secrets |
| Permission denied | Show access-denied state; never rely on client hiding alone |
| Degraded | Preserve safe reads if allowed, show sync/health warning and retry guidance |
| Error | Correlation-aware error state with safe retry |
| Write pending | Show governed execution/approval status |
| Write complete | Show verified receipt/result; do not equate request acceptance with completed external effect |

These states must be shared components or a common state renderer, not reimplemented inconsistently in every provider page.

## 7. Context continuity

Switching capabilities preserves the shell and organisation context. Where useful and authorised, it also preserves the active customer/site/asset/work reference as a contextual link. The capability must not silently carry a reference the actor cannot read.

Examples:

- Opening a customer's authorised record and selecting WhatsApp can show the permitted conversation context for that customer.
- Opening a Drive file from a customer/work context can retain a backlink to the originating record.
- A Gmail message may be associated with a work item only through explicit, evidence-backed identity resolution.
- Switching from a connected capability back to Overview returns to the same organisation and shell context.

Context continuity is not identity matching. A provider contact, email address or phone number must not automatically be treated as a verified customer identity.

## 8. Ellie integration

Ellie remains a single compact, expandable presence attached to the shell.

- The launcher is globally available only where the actor is authorised.
- The panel receives the active capability and authorised workspace context.
- Ellie can explain, summarise and recommend using data retrieved through the same tenant-scoped permission-aware layer.
- Ellie must not query a provider using privileged credentials to bypass actor permissions.
- Any external write is an explicit governed action with approval where required, idempotency, audit evidence and result verification.
- Closing Ellie never changes the current workspace route or loses workspace state.
- There is no separate Ellie navigation destination and no provider-specific Ellie implementation.

## 9. Connections Centre boundary

Connections Centre remains in Settings. It owns:

- Provider discovery and connection initiation.
- OAuth / Embedded Signup consent flows.
- Granted scopes and supported operation display.
- Connection status, health, last sync and provider errors.
- Reauthorisation, credential rotation where applicable, and disconnection.
- Provider-specific limitations and verification status.

It does not become the place users perform day-to-day work with Gmail, Drive, Sheets, WhatsApp or payment capabilities. Once authorised, supported capabilities appear in the shared navigation and workspace.

Disconnecting a provider must immediately invalidate capability availability on the server. Client caches and navigation must be refreshed, but server authorization remains the final control.

## 10. Current implementation mapping

| Existing implementation | Target treatment |
|---|---|
| `App.tsx` / `Router` | Preserve the single authenticated application root |
| `Workspace.tsx` | Keep as route/authentication boundary unless audit proves it redundant |
| `Console.tsx` | Decompose progressively into shell, navigation, workspace outlet and feature renderers; do not create a parallel shell |
| Home / overview | Retain as the default overview inside the shared workspace |
| Work inbox / situation / work / verification | Preserve workflows and route compatibility; re-home by operational context, not a renamed Work destination |
| Customers | Retain as a core operational capability in the shared workspace; separate relationship model is out of scope here |
| `ConnectionsCenter.tsx` | Keep in Settings; it is administration, not provider workspace content |
| `EllieWorkspacePresence.tsx` | Preserve compact launcher; add active workspace context through a defined contract |
| `organizationCapabilityRegistry.ts` | Preserve operational workflow coverage; do not overload it as the provider connection registry |
| Provider adapters | Preserve server-side; expose capability descriptors and workspace APIs above them |

## 11. Phased engineering sequence

### Phase 0 — Baseline and evidence
- Freeze the current main SHA and audit the current routes, Console state, feature components and API contracts.
- Map every current route/screen and deep link.
- Trace connection records, provider catalogue, granted scopes, provider health and supported operations.
- Trace the current Ellie launcher mount and authorised data flow.
- Confirm current mobile breakpoints and accessibility issues.

### Phase 1 — Shell decomposition (no provider expansion)
- Extract persistent shell from `Console.tsx` without changing operational behaviour.
- Establish one route outlet for all workspace capabilities.
- Preserve existing deep links and operational state transitions.
- Keep Connections Centre under Settings.
- Keep Ellie as one compact contextual launcher.
- Remove Work as a top-level navigation item only after every old route is mapped and tested.

### Phase 2 — Capability discovery and rendering
- Define a server-side descriptor for operational and connected capabilities.
- Compose organisation configuration, provider connection health/scopes and actor permissions.
- Add a typed workspace renderer registry and route resolution.
- Add shared lifecycle states and context continuity.
- Ensure provider capability visibility updates after connect, disconnect, scope change and organisation switch.

### Phase 3 — Surface already implemented provider capabilities
- Start with provider operations that already exist in backend code.
- For each one, verify real provider read behaviour and the exact scope required.
- Expose only the verified supported capability in the shared workspace.
- Keep unsupported provider features explicitly unavailable.
- Do not expand provider writes until governed execution and live verification are in place.

### Phase 4 — Ellie contextual continuity
- Provide current capability context through an authorised context contract.
- Test tenant switching, permission changes, disconnected providers and stale contexts.
- Verify every recommended or executed action through the existing governed execution path.

## 12. Required tests and acceptance criteria

### Application shell
- Exactly one authenticated shell and one organisation context.
- No separate provider app, second sidebar, or standalone Work destination.
- Every legacy operational route is either supported or intentionally redirected with state/history preserved.
- Navigation is keyboard accessible and responsive.

### Capability discovery
- Newly authorised connection exposes only the capabilities actually supported and scoped.
- A connection with no required scope does not expose a false-ready capability.
- Disabled organisation capability is not exposed as ready.
- Actor lacking permission cannot discover or invoke the protected operation.
- Disconnect/revoke removes access on the server, not merely the client.
- Switching organisation cannot leak prior organisation capabilities or cached data.

### Workspace runtime
- Every renderer supports all common lifecycle states.
- Capability switching does not remount the application shell or lose unrelated shell state.
- Deep links restore the correct capability and context after refresh.
- Unsupported provider features are accurately labelled.

### Ellie
- One launcher across all capabilities.
- Active context changes as the user changes workspace.
- Tenant and actor permissions remain enforced.
- No unauthorised external write is possible.

### Provider verification
- Test against actual provider accounts for each released read operation.
- Record provider, tenant, scope, operation, test time, result and safe evidence.
- Label mocked contract tests separately from live provider verification.
- Verify OAuth revocation, token expiry, partial scope grant and reconnect.

## 13. Explicit non-goals for this workstream

This contract does not define or implement:

- Customer/client/party/relationship/engagement data architecture.
- Solar business model classification or operating-model taxonomy.
- New operational domain capabilities or workflows.
- A replacement for Enerlectra Core, tenant resolver or permission model.
- Separate provider applications or provider-site embedding.
- A new application shell alongside the current Console.

These are either maintained in separate workstreams or explicitly excluded by the product decision.

**Decision:** The existing single application and Console are the starting point. The target is a capability-driven shared workspace rendered inside that shell. Connections Centre authorises and administers; the workspace is where authorised provider capabilities are used.
