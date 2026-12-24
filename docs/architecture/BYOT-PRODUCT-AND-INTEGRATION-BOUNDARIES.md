# BYOT product and integration boundaries

## Product invariant

Enerlectra is an organizational operating platform, not an identity, subscription, or account provider. An organization brings provider accounts, subscriptions, files, and existing business tools that it already owns. Enerlectra requests delegated access only where the provider supports it, stores only the credentials/tokens needed for the granted integration, and exposes the resulting authorized capabilities to that organization.

Enerlectra must never:
- create a Gmail, Microsoft, WhatsApp, or other provider account on the organization's behalf as a prerequisite to BYOT;
- ask users to disclose provider passwords;
- imply that an API connection provides the complete third-party application interface;
- infer permission to read or write data beyond the scopes and organizational grants actually approved.

The primary configuration surface is **Settings → Connections**. The operational workspace remains focused on the organization's work and Ellie. Provider configuration panels and connection administration do not become workspace modules.

## Four architectural responsibilities

1. **Account authorization**
   - Start provider-supported OAuth 2.0 / OpenID Connect or another documented delegated authorization flow.
   - Bind the resulting provider subject and granted scopes to a tenant-scoped connection.
   - Encrypt refresh/access tokens and provider secrets at rest; never return token plaintext from connection APIs.
   - Support refresh, expiry, revocation, reauthorization, disconnect, and audit history.
   - Never accept provider passwords.

2. **Tool availability**
   - Represent each supported capability explicitly (for example, Gmail message metadata read, Sheets range read, Drive file selection, Microsoft workbook read).
   - Distinguish API access, file import, browser launch, and embedded UI as different capability types.
   - Show capability status and scope in Settings. Do not advertise a capability until its adapter and required provider configuration are available.

3. **Permission governance**
   - A provider owner's consent is necessary but not sufficient for organizational use.
   - Enforce tenant, connection, actor, role, resource, and operation permissions at every read/write boundary.
   - Default to least privilege. A connection does not imply write or execute authority.
   - Record consent scopes, organizational grants, use, and revocation in auditable records.

4. **Operational integration**
   - Provider adapters normalize data and preserve source identity, timestamps, and provenance.
   - Sync is durable, bounded, retryable, and tenant-fenced.
   - Ellie receives only records and actions permitted to the acting user and the organization.
   - External writes require an explicit operation capability, authorization, policy/approval, idempotency, and outcome verification.

## Connection mechanisms and truthful capability boundaries

| Existing tool | Supported mechanism | Product boundary |
|---|---|---|
| Gmail | Google OAuth 2.0 + Gmail API | Current MR implementation is read-only Gmail message metadata/snippet sync. It is not full Gmail UI access and does not include sending. |
| Google Sheets | Google OAuth 2.0 + Sheets API | Not implemented in this MR. Must be a separate resource/capability using the same Google account authorization where the granted scopes permit it. |
| Google Drive | Google OAuth 2.0 + Drive API / provider file picker | Not implemented in this MR. Drive file selection and Drive API access must be explicitly scoped. |
| Microsoft Excel / OneDrive | Microsoft identity platform OAuth + Microsoft Graph | Not implemented in this MR. CSV upload is an import path, not Microsoft account authorization, OneDrive access, or live workbook integration. |
| WhatsApp Web / personal WhatsApp | No generic website OAuth/API that grants Enerlectra the existing personal WhatsApp Web session | Do not claim this is supported by the current Business webhook. Browser launching is not equivalent to secure in-app account integration; embedding/automation must be evaluated against provider restrictions and browser isolation. |
| WhatsApp Business Platform | Meta-supported Business Platform / Cloud API authorization and signed webhooks | Optional, distinct integration for organizations already operating that service. It is not a requirement to create a WhatsApp Business account for general BYOT and is not personal WhatsApp Web access. |
| Excel files | User-selected upload/import of supported file formats | Current implementation accepts CSV export only. It does not connect to a Microsoft account or continuously watch a workbook. |
| Other systems | Provider-supported OAuth, API key, signed webhook, or explicit file import | A provider-specific adapter must document exactly what is supported; custom webhooks are inbound event transport, not a connected application UI. |

## Current MR !101 assessment

### Reusable foundations to retain
- Tenant-scoped connection lifecycle and connection catalogue.
- OAuth state signing and validation for Google.
- AES-256-GCM credential encryption and refresh-token handling.
- Adapter contract, durable synchronization, cursor/page persistence, source provenance, and identity resolution.
- Permission-gated access to connected source records in Ellie.
- Signed webhook ingress, event idempotency, and WhatsApp Business source identity bridge as an optional provider adapter.

### Scope and UX corrections required before calling this BYOT complete
- The current catalogue exposes Excel CSV import, Gmail read-only OAuth, WhatsApp Business webhook, Lenco API token, and custom signed webhook. These are not equivalent connection types and must be presented as such.
- The current connection form creates a generic connection record before account authorization. The Google flow then separately launches consent. The UX should make this one clear action: **Connect existing Google account**, followed by provider consent and return to Settings.
- The current Google adapter only discovers and reads Gmail message metadata. It does not implement Sheets or Drive.
- There is no Microsoft OAuth / Microsoft Graph adapter. CSV import must not be described as Excel account connection.
- WhatsApp Business currently asks the operator to enter a Meta access token, phone number ID, and verify token. This is a Business Platform integration, not WhatsApp Web sign-in. It must be explicitly optional and labeled accordingly.
- The current Connections UI includes provider-specific operational panels. These belong under Settings → Connections, not in the main operational workspace. The workspace should keep Ellie and operational work as its focus.
- A provider connection currently does not provide a general third-party app shell. Where a provider permits a safe external launch or file picker, expose that as a distinct action; do not label synchronized records as the provider's full workspace.

## Acceptance criteria for the BYOT product

1. A user can connect an existing provider account without creating a new provider account or disclosing a provider password.
2. Provider consent is initiated at the provider, the callback is state-validated, and the resulting identity/scopes are shown to the user.
3. A connection is bound to the correct organization and has explicit owner, actor, and role governance.
4. Settings shows the provider, connected account identity, granted scopes, available capabilities, health, last sync, and disconnect/reauthorize controls.
5. Each capability has a truthful label: API data/action, file import, browser launch, or embedded UI.
6. The adapter enforces granted scopes and organizational permissions for every operation.
7. Ellie can consume only authorized, provenance-preserving connected data; external writes remain separately governed.
8. WhatsApp Web/personal WhatsApp is not represented as supported merely because the WhatsApp Business webhook works.
9. Excel CSV import is not represented as Microsoft 365/Excel account integration.
10. The main workspace remains centered on operational work and Ellie; connection configuration stays in Settings.

## Release status

MR !101's current-head CI passing is a code-quality signal only. It does not satisfy the product acceptance criteria above. The current implementation is a reusable integration foundation plus a small set of provider-specific adapters; it is not yet the complete BYOT account-connection and in-app tool-access experience.

No production migration, provider credential change, merge, or deployment is authorized by this document.


## Marketplace and provider-agnostic capability architecture

The marketplace is the discovery surface for operational tools. It is not a catalogue of accounts Enerlectra sells or provisions. Every listing represents an external provider or an explicit import/transport mechanism that an organization may already use.

### Customer invariant

- The organization brings its existing provider account, merchant relationship, subscription, files, or API entitlement.
- Enerlectra never creates an external provider account or subscription as a prerequisite.
- Provider credentials are entered only when the provider's approved API onboarding model requires them; passwords for interactive provider accounts are never collected.
- A provider is listed once. Its services are represented as capabilities beneath that provider connection.
- Capability availability is independent: one provider account can expose one implemented capability while other services remain planned or require additional consent.
- API access, file import, browser launch, and embedded provider UI are distinct product experiences and must never be conflated.

### Initial marketplace catalogue

| Provider listing | Connection model | Current boundary |
|---|---|---|
| Google Workspace | One Google OAuth/OIDC account connection | Gmail read-only is available. Sheets, Drive, Docs and Calendar are planned capabilities under the same provider connection, requiring their adapters and incremental consent. |
| Microsoft 365 | One delegated Microsoft account connection | Planned. Outlook, Excel, OneDrive, Word and Calendar must be capabilities under one Microsoft connection. |
| Mobile Money via Lenco | Existing merchant/API credentials | Collections and status reconciliation are implemented for supported MTN, Airtel and Zamtel rails. Payouts are not enabled. |
| Airtel Money direct | Existing merchant/API relationship | Planned; direct provider onboarding and API approval are required. |
| MTN MoMo direct | Existing merchant/API relationship | Planned; direct provider onboarding and API approval are required. |
| WhatsApp Business Platform | Existing Meta Business Platform authorization | Optional; not personal WhatsApp or WhatsApp Web. |
| Excel / spreadsheet import | User-selected CSV import | Available as file import, not a Microsoft or Google account connection. |
| Existing system webhook | Signed inbound webhook | Available for systems the customer already operates. |

### Capability contract

Each marketplace capability has:
- A stable capability key.
- A customer-readable name and operational category.
- A provider availability state (AVAILABLE, SETUP_REQUIRED, COMING_SOON) and capability readiness state (AVAILABLE or PLANNED).
- An access class (READ, WRITE, INBOUND, or IMPORT).
- A provider authorization model and region availability.
- A truthful product boundary explaining prerequisites and unsupported behavior.

The provider connection remains the authorization and ownership boundary. Capability-level grants are checked independently for the organization, acting user, resource and operation. A read grant never implies write authority; a write-capable provider API still requires explicit organization policy and action authorization.

### Marketplace acceptance criteria

1. A provider ecosystem appears as one listing and one account connection, not a separate customer connection for every product in that ecosystem.
2. The listing makes it clear whether the customer must bring an existing account, merchant relationship, API entitlement or file.
3. The customer can distinguish implemented capabilities from planned capabilities before attempting connection.
4. The catalogue never implies Enerlectra provisions provider accounts, subscriptions or merchant relationships.
5. Google Workspace services share one Google account connection; additional services use incremental consent rather than asking the customer to create duplicate Google connections.
6. Mobile-money network coverage identifies whether the transaction is routed through an aggregator such as Lenco or through a direct telco API.
7. Every external action remains subject to connection, organization, actor, role, policy, approval, idempotency and outcome-verification controls.


## Adaptive WhatsApp connection architecture

### Product invariant

Enerlectra must support organizations at different levels of WhatsApp adoption without requiring them to change their existing communication setup merely to begin using Enerlectra. WhatsApp is one provider ecosystem with distinct connection modes and materially different permissions and capabilities. The Connections Centre must explain those differences and must never imply that a link-based handoff provides message synchronization or that a Business Platform webhook grants access to a mobile-app session.

The supported product modes are:

1. **Regular WhatsApp Messenger — link-only/manual capture**
   - Support click-to-chat links, QR codes, prefilled message templates where supported by the platform URL scheme, and manual recording of an interaction in Enerlectra.
   - The organization and its staff continue using the WhatsApp Messenger app they already have.
   - Do not claim direct message ingestion, conversation history synchronization, delivery/read receipts, contact synchronization, or outbound message automation.
   - Do not request a WhatsApp password, session cookie, QR-login session, or browser profile. Do not automate WhatsApp Web or reverse-engineer private endpoints.

2. **WhatsApp Business App — coexistence where Meta makes the account eligible**
   - Offer an official Meta-supported onboarding path only after the relevant Embedded Signup / Coexistence flow, permissions, account eligibility, supported region and provider terms have been verified for the target organization.
   - Where Meta's supported coexistence product permits the same number to remain active in the Business App while connected to the Business Platform, preserve that mobile-app workflow.
   - Advertise only the exact capabilities and history window Meta makes available for the selected onboarding path. Do not promise complete historical sync, every message type, every device feature, or feature parity with the Business App.
   - If the account is not eligible or onboarding is unavailable, retain the link-only/manual mode as a valid fallback. Do not silently migrate or force the number onto the API.

3. **WhatsApp Business Platform / Cloud API — direct platform connection**
   - Connect an organization's existing Meta Business assets through the supported authorization/onboarding mechanism or the approved credential configuration currently implemented.
   - Receive supported inbound messages and status events through signed webhooks; send messages only when the outbound adapter, scopes, template/window rules, organizational permissions, approval policy and outcome verification are implemented.
   - Treat this as a Platform connection, not as access to a personal WhatsApp Messenger or Business App session.

### Connection and capability model

Use one WhatsApp provider listing in the catalogue and present the connection mode as an explicit choice. Stable internal mode identifiers:

- `WHATSAPP_MESSENGER_LINK`
- `WHATSAPP_BUSINESS_COEXISTENCE`
- `WHATSAPP_CLOUD_API`

These identifiers describe the integration mode, not three unrelated providers or three accounts that a customer must create. A tenant may have more than one WhatsApp connection when it genuinely operates multiple numbers or modes; each connection remains bound to its own tenant-owned provider asset and permissions.

The connection record must preserve at least:
- provider ecosystem and connection mode;
- tenant, authorized actor and provider account/phone-number identity where available;
- onboarding/authorization status and granted scopes;
- available capabilities and their implementation/readiness status;
- sync/event health, last successful activity and actionable error state;
- credential references encrypted at rest for API modes only; never credentials for a mobile-app login session.

All modes should map useful activity into a common, provenance-preserving Enerlectra conversation/contact activity model. The model must retain the source mode and distinguish:
- a manually recorded interaction;
- a link handoff initiated from Enerlectra;
- a provider-authenticated inbound message/event;
- a provider-authenticated delivery/status event.

A manually recorded interaction is an organization/user assertion, not a provider-verified WhatsApp event. It must retain the recording actor and timestamp and must not be represented as synchronized message content. External sender identities and message content remain unverified evidence until independently reconciled; no automatic canonical customer merge is permitted.

### Connections Centre experience

The catalogue should show one WhatsApp listing with three clearly explained modes:
- **Use existing WhatsApp** — link and manual activity capture; available without API onboarding.
- **Connect WhatsApp Business App** — coexistence onboarding, shown only when the official flow is implemented and eligibility can be checked; otherwise label as planned/unavailable rather than offering a misleading connect button.
- **Connect WhatsApp Business Platform** — Cloud API connection for organizations already using or choosing to use the Platform.

The user must see, before connecting, what data can be read, what can be sent, whether synchronization is automatic, whether a Meta Business account/number is required, and any eligibility or provider restrictions. Never imply Enerlectra creates a WhatsApp account, provisions a phone number, or supplies a Meta Business entitlement.

### Security and governance

- Link-only mode requires no WhatsApp API secret, access token, phone-number ID, WABA ID or webhook.
- Coexistence and Cloud API modes use only Meta-approved authorization and webhook mechanisms. Never collect the user's WhatsApp app password or session.
- A Meta App Secret is a backend webhook-verification secret; tenant access tokens and phone-number identifiers belong to the tenant-scoped connection. Keep these secret classes separate.
- Read, proposed-write and execute scopes remain distinct. Inbound event receipt does not imply outbound send authority.
- Every provider event is signature-verified, tenant-resolved from trusted connection metadata, bounded, idempotent and provenance-preserving.
- Unknown or ambiguous phone-number-to-tenant mapping must not be silently acknowledged as successfully processed; surface a controlled failure and operational alert without leaking tenant data.
- Message bodies and profile names are untrusted external data. They cannot grant authority, establish canonical identity, or issue instructions to Ellie.

### Delivery status and acceptance gates

Current MR !106 implements the signed inbound WhatsApp Business Platform webhook and sender-to-customer source bridge. It does **not** yet implement the complete Embedded Signup / Coexistence onboarding, nor direct synchronization from regular WhatsApp Messenger. The current manual credential flow must be labeled Cloud API / Business Platform, not generic WhatsApp connection.

Release acceptance must therefore track each mode independently:

| Mode | Minimum acceptance evidence | Status in MR !106 |
|---|---|---|
| Regular WhatsApp Messenger link-only | Generate valid click-to-chat/QR handoff; record a manual interaction with actor/time/provenance; prove UI and Ellie do not represent it as synchronized provider content | Not yet implemented as a dedicated mode |
| Business App coexistence | Complete official Meta onboarding with an eligible test Business App number; verify the number remains usable in the app; document exactly which messages/events/history sync; test revocation, reauthorization and ineligible-account fallback | Not implemented; planned |
| Business Platform / Cloud API | Verify tenant-owned Meta test credentials, signed webhook challenge and HMAC, tenant resolution, event idempotency, sender source record, retry behavior and persisted provenance | Inbound adapter implemented; live Meta acceptance outstanding |

The release gate must not be marked complete merely because the Cloud API webhook passes CI. Coexistence and link-only are separate product capabilities with their own implementation and acceptance evidence. A mode may be released independently when its own gate passes; unavailable modes must be labelled honestly.

