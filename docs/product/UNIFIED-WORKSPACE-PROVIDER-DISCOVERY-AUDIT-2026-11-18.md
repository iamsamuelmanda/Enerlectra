# Unified Workspace Audit — Provider Capability Discovery Findings

**Date:** 18 November 2026  
**Target:** `main` at `80fb8192526253ff0de8028ed431a7b279ad2158`  
**Scope:** Provider catalogue, connector contracts, current workspace discovery and connection administration.

## 1. Confirmed architectural foundations

The repository already has a useful provider abstraction:

- `server/src/services/integrationConnectorContract.ts` defines provider-neutral authentication strategies, connection lifecycle states, capability readiness states, capability access types, verification state, connector health and adapter operations.
- It explicitly states that capability readiness is independent of parent connection state.
- Connector adapters declare supported inbound webhook, incremental read and write operations.
- `server/src/routes/integrationConnections.ts` exposes a marketplace catalogue and organisation-scoped connection administration.
- The connection list is resolved using the active tenant and is restricted to actors with integration-management permission.
- Disconnect updates the connection to REVOKED, clears encrypted credentials and attempts provider-side credential revocation.
- `server/src/services/googleWorkspaceAdapter.ts` currently discovers Gmail messages when Gmail read scope exists and Drive files/Sheets when the relevant Drive scope exists. It performs provider API reads server-side.

These are important foundations. The redesign should extend them, not replace them with a second provider system.

## 2. Confirmed gap: marketplace catalogue and actual adapter readiness have drifted

The current `integrationMarketplaceCatalog.ts` is descriptive and is not a runtime capability discovery result.

It currently says:

- Google Workspace: Gmail read is AVAILABLE, but Sheets and Drive/file picker are PLANNED.
- WhatsApp Business: inbound messages and message statuses are AVAILABLE; message echoes, contact/history sync and outbound messaging are PLANNED.
- Microsoft 365: COMING_SOON and its listed capabilities are PLANNED.
- Lenco: collection and status capabilities are listed as AVAILABLE.
- Excel/CSV import is a file import, not a live Microsoft or Google account integration.

However, current main's Google adapter already contains Drive file discovery and Google Sheets reads, including spreadsheet metadata and a first worksheet/range read. The recent Google Workspace implementation merged in MR !124 is therefore ahead of the static marketplace catalogue in at least these areas.

This is a product correctness defect: a user can have a provider scope and backend adapter operation available while the marketplace metadata still reports the capability as planned. Conversely, catalogue availability alone must never imply that a real connection, consent, permission or live operation is ready.

**Required action:** reconcile the static catalogue with verified adapter support, then introduce a separate per-connection/per-actor runtime capability projection. Do not simply change PLANNED to AVAILABLE without testing the exact operation and consent requirements.

## 3. Confirmed gap: no unified workspace discovery path in the inspected shell

The current Connections Centre loads the provider catalogue and the organisation's connection records. It is an administration UI. The inspected `Console.tsx` sidebar remains fixed to Home, Work, Customers and Settings.

The organisation context endpoint returns `capabilityActivation` based on the operational `organizationCapabilityRegistry`. That registry describes organisation operational workflow coverage. It does not project provider connection capability state.

The connector contract and marketplace catalogue are therefore not yet composed into a server-authoritative list of workspace destinations that accounts for:

- active connection state;
- per-capability readiness and verification;
- granted provider scopes;
- current actor permissions;
- organisation-level enablement;
- renderer registration/support;
- runtime health.

**Required action:** add a workspace capability discovery endpoint or extend the existing organisation context response with a clearly separated, server-computed connected-capability projection. Do not merge provider capabilities into the 14-key operational capability registry.

## 4. Correct separation of three registries / projections

The architecture must keep these concerns separate:

1. **Operational capability definitions and activation** — organisation scope and business-operating responsibilities. This is the existing operating-model/capability system and is maintained separately.
2. **Provider marketplace catalogue** — provider identity, supported connection method, product boundaries and possible capabilities. This is descriptive metadata for Connections Centre.
3. **Workspace capability projection** — actual capabilities available now to this organisation and actor, calculated from active connection, provider scope, verification/readiness, permission and registered renderer.

Only item 3 drives connected-capability navigation.

## 5. Provider exposure status from current source inspection

| Provider | Source-supported state | Workspace exposure implication |
|---|---|---|
| Google Workspace | Gmail metadata read; Drive file discovery; Sheets spreadsheet/first-sheet range read are present in adapter code. | These are candidates for exposure only after exact live-provider verification and catalogue correction. File Picker and flexible worksheet/range selection remain separate product requirements; do not imply they are complete. |
| WhatsApp Business | Embedded Signup, inbound webhook, event projections and sync foundations exist; catalogue still labels several conversation/echo/history/outbound operations planned. | Do not present a full WhatsApp inbox or outbound messaging capability until exact Coexistence/Cloud API support and live verification are complete. |
| Lenco Mobile Money | Catalogue lists collection and status reconciliation capability; separate adapter exists. | Expose only the exact operation supported by the adapter and merchant connection state, behind governed write controls. |
| Microsoft 365 | Catalogue says COMING_SOON; no Microsoft adapter was established in this pass. | Do not show Outlook, OneDrive, Word or Excel account capabilities as available. CSV import is not Microsoft 365. |
| Signed webhook | Catalogue supports inbound signed events. | This is an integration transport and should not automatically create a user-facing navigation destination without a corresponding workspace renderer. |
| Excel/CSV import | Explicit file import capability. | Keep as an import action inside a relevant workspace flow, not as a live Excel provider application. |

## 6. Required implementation boundary

The next implementation should not begin by hard-coding Gmail, Drive, Sheets, WhatsApp and Microsoft into the sidebar.

Instead:

- Define stable workspace capability descriptors and a server-side projection.
- Map verified provider adapter operations to capability descriptors.
- Evaluate each descriptor against the active actor, organisation, connection, scopes, readiness and renderer support.
- Return safe, non-secret availability and remediation information.
- Build navigation from that projection.
- Resolve selected descriptors to renderers inside the single existing Console shell.
- Refresh the projection after OAuth completion, Embedded Signup completion, scope changes, reconnect, disconnect, organisation switch and permission changes.
- Keep provider API credentials entirely server-side.

## 7. Immediate next engineering gates

1. Verify Google Gmail, Drive and Sheets against a real authorised account with the actual granted scopes.
2. Update marketplace catalogue metadata only after those operation-level results are confirmed.
3. Add tests for catalogue/readiness consistency so metadata cannot regress behind adapter functionality.
4. Design the server-side workspace capability projection and test all visibility combinations.
5. Add a read-only discovery endpoint before building the dynamic navigation.
6. Add the shared workspace renderer only after capability discovery contract is stable.
7. Keep WhatsApp and Lenco exposure limited to verified operation-level coverage; Microsoft remains unavailable until a real adapter and live verification exist.

**Conclusion:** Enerlectra already has the provider-neutral connector contract and the beginnings of a marketplace capability catalogue. What is missing is the bridge from provider connection + scope + readiness + actor permission to a server-authoritative workspace capability list consumed by the one existing application shell. That bridge is the central technical task for this workstream.
