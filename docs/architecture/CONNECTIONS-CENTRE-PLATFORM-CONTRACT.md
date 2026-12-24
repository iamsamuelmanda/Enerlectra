# Connections Centre: provider-neutral platform contract

## Product objective

Connections Centre is a foundational part of Enerlectra's operating environment. It brings an organisation's existing technology into one governed workspace so people can coordinate and perform permitted work without abandoning their existing providers or creating replacement accounts.

Enerlectra does not provision customer accounts, subscriptions, merchant relationships, phone numbers or provider entitlements. The customer retains ownership of those relationships; the provider controls authentication, eligibility, scopes and API availability; Enerlectra supplies secure integration, synchronization, orchestration and governance.

The customer-facing goal is simple: discover an existing tool, connect it through the provider's supported authorization experience, and use the capabilities that are actually available. Provider-specific developer setup belongs to Enerlectra's engineering and operations teams, not ordinary customer onboarding.

## Three non-negotiable invariants

1. **Provider neutrality.** No provider-specific flow, data model or user interface becomes the architecture of Connections Centre. WhatsApp, Google, Microsoft, payment services and energy systems are adapters to common platform contracts.
2. **Authentication flexibility.** OAuth, API keys, client certificates, service accounts, signed webhooks, file imports and link-only handoffs are distinct strategies behind a shared lifecycle. They are not interchangeable and each adapter must implement only the provider-approved mechanism.
3. **Verified operational capability.** Authorization success proves only that a provider accepted an authorization. It does not prove that a capability can read data, receive events, perform an action or verify an outcome.

## Ownership and responsibility boundary

| Party | Owns / controls |
|---|---|
| Customer organisation | Provider accounts, subscriptions, business assets, consent decisions and internal access policy |
| External provider | Account authentication, eligibility, approved authorization methods, scopes, API behavior, quotas and revocation |
| Enerlectra | Connection lifecycle, secure credential handling, tenant isolation, adapters, synchronization, capability verification, audit and operational experience |

Enerlectra must never ask for an ordinary provider account password. For delegated authorization, the customer authenticates directly with the provider. For provider-issued API credentials or certificates, the customer uses a guided secure credential flow only when the provider requires that method. No secrets are exposed again after submission.

## Platform contract

The shared adapter contract is defined in `server/src/services/integrationConnectorContract.ts`.

### Authentication strategies

The contract explicitly distinguishes:

- `OAUTH2`: delegated authorization and consent at the provider.
- `API_KEY`: provider-issued application or merchant credential.
- `CLIENT_CERTIFICATE`: certificate-based client authentication, including key-pair lifecycle.
- `SERVICE_ACCOUNT`: provider-supported non-human principal and its own delegation model.
- `SIGNED_WEBHOOK`: authenticated inbound event transport; not account authorization or general API access.
- `FILE_IMPORT`: explicit user-selected data transfer; not a live provider account connection.
- `MANUAL_LINK`: external handoff or user-recorded activity without provider API synchronization.
- `CUSTOM`: exceptional adapter strategy that must document its security and lifecycle behavior.

The common lifecycle must support initiation, authorization/credential validation, organization binding, scope recording, health checks, refresh where applicable, reauthorization, revocation, disconnection and audit. A strategy may omit operations that do not apply, but must not pretend that they occurred.

### Connection state and capability state are separate

The connection state describes the provider relationship: pending authorization, connected, reauthorization required, degraded, suspended, revoked or disconnected.

Each capability has its own readiness state: available, consent required, setup required, verification required, degraded, unavailable or planned. It also declares its access class (read, write, inbound, import or link) and a capability-specific verification result.

For example, one Google Workspace connection may be connected while Gmail read is available, Drive requires additional consent, and Sheets remains planned. A green parent connection must never imply that every child capability is operational.

### Capability verification

Verification must be specific to the operation being advertised. Depending on the capability, evidence may include:

- successful provider identity and granted-scope validation;
- a successful bounded resource read;
- authenticated webhook challenge and signed event receipt;
- a successful provider action under an explicit organization grant;
- an independently retrieved or reconciled provider outcome;
- an expired/revoked credential test and a successful reauthorization path.

A successful OAuth callback alone is not an operational capability check. Verification state, timestamp and a safe evidence/error code must be available to the product. Never expose tokens, secrets or sensitive provider payloads in UI diagnostics.

## Customer experience

The customer journey should be deliberately short:

1. Find the provider they already use.
2. See in plain language what Enerlectra can and cannot do with it.
3. Select **Connect existing account** or the appropriate provider-approved alternative.
4. Authenticate directly with the provider or securely supply only the credential type the provider requires.
5. Return to Enerlectra and see the connected identity, requested/granted permissions, and each capability's actual status.
6. Start using available capabilities from the operational workspace; manage consent and disconnection under Settings → Connections.

Do not expose callback URLs, webhook setup, developer app IDs, OAuth scopes, encryption keys or API implementation details to ordinary customers. Where provider policy genuinely requires customer-side configuration, explain why, provide guided steps and keep the advanced path optional where possible.

Connections Centre is a platform capability surfaced under Settings. Provider configuration must not become a maze of unrelated settings or displace operational work and Ellie from the main workspace.

## Accessibility requirements

Accessibility is an architectural acceptance gate, not a later visual polish task:

- semantic headings, labels, controls and status announcements for assistive technology;
- complete keyboard navigation, visible focus and no keyboard traps;
- screen-reader-readable connection and capability states, including actionable error descriptions;
- plain language, progressive disclosure and no unexplained API/developer terminology;
- minimal steps, sensible defaults, clear confirmation and reversible actions;
- sufficient contrast, scalable text, large targets and predictable layouts;
- no status conveyed by colour alone;
- accessible recovery, reconnect and support paths;
- avoid time-limited flows where possible; when a provider imposes a limit, explain it and provide a restart path.

Provider-hosted authorization screens are outside Enerlectra's direct control, but Enerlectra must choose supported accessible flows and clearly explain the transition.

## Credential vault and key hierarchy

The current `integrationCredentialVault.ts` uses a single environment-provided AES-256-GCM key (`BYOC_CREDENTIAL_ENCRYPTION_KEY`) to encrypt credential JSON directly. That is not envelope encryption and does not satisfy the intended managed key hierarchy.

Do not use the previously configured unverified key for customer credentials. Before enabling customer credential storage on this architecture, implement and verify:

1. A managed KMS key-encryption key (KEK), where feasible, with a documented key policy and service identity.
2. A cryptographically random per-connection data-encryption key (DEK).
3. Authenticated encryption of credential material with the DEK; wrap the DEK with the KMS KEK.
4. Stored ciphertext plus non-secret algorithm/version, KMS key identifier, wrapped DEK and connection-bound metadata. Never store plaintext DEKs or credentials.
5. Decryption only at the point of use, with no plaintext secrets in logs, traces, errors or API responses.
6. Rotation and rewrapping procedures, including staged migration, rollback and key retirement.
7. Revocation/disconnection behavior, audit events, backup/recovery procedures and a documented incident response.
8. A safe migration plan for any ciphertext already present. Do not assume there are no encrypted records; inspect safe metadata without exposing or decrypting customer secrets.

Production environment changes, key rotation and deployment require a separately approved change. Do not change production secrets or trigger a production deploy as part of this architecture increment.

## Authorization and tenant governance

A provider owner's consent is necessary but not sufficient for organizational access. Every operation must bind:

- organization and connection;
- provider identity and granted provider scopes;
- acting user and active organization membership;
- role-derived permission and resource boundary;
- capability access class and operation;
- policy/approval requirements for external writes.

Connections belong to organizations, not merely to the employee who initiated authorization. The initiating actor is retained for audit and consent history. A connection does not confer authority on every employee, and a read grant never implies write or execution authority.

## Initial provider treatment

- **WhatsApp Messenger:** link-only handoff and clearly labelled manual activity capture; no personal session/password/QR-cookie collection or claim of message synchronization.
- **WhatsApp Business App:** coexistence only through an official supported flow after account eligibility, region, scope and capability behavior are verified.
- **WhatsApp Business Platform:** optional adapter for an organisation's existing eligible Meta Business assets; distinct from personal Messenger and the Business App.
- **Google Workspace:** one provider account connection with independently consented capabilities; Gmail read-only is not the whole Google Workspace suite.
- **Microsoft 365:** one future provider connection with Outlook, Excel, OneDrive, Word and Calendar as separate capabilities.
- **Payments and energy systems:** use provider-approved merchant/API credentials, certificates, service accounts or signed event transports as appropriate. Do not force every provider through OAuth.
- **File import and manual link:** remain explicitly different from live account connections and synchronization.

## Current implementation findings and blockers

The current MR !106 foundation is reusable, but this review identifies the following gaps before it can represent the intended customer experience:

1. **Credential encryption is single-key AES-GCM, not envelope encryption.** The current vault directly reads `BYOC_CREDENTIAL_ENCRYPTION_KEY`; the managed KEK/per-connection DEK design is not implemented.
2. **Authentication strategy contract is incomplete.** The existing adapter interface exposes only `OAUTH2 | API_KEY | SIGNED_WEBHOOK | CUSTOM`; it does not yet explicitly model certificates, service accounts, file import or manual link.
3. **Capability lifecycle is incomplete.** Marketplace capabilities have availability and access labels, but there is no shared typed capability verification lifecycle that is independent from the parent connection state.
4. **Google onboarding creates a connection record before consent.** This is acceptable as a pending authorization implementation detail only if the customer sees one guided action, and abandoned/pending records are recoverable.
5. **WhatsApp Business currently exposes manual token setup.** This remains an advanced provider adapter setup, not completed customer Embedded Signup or generic WhatsApp sign-in.
6. **Webhook ingress needs strict observability for unknown/ambiguous tenant asset mappings.** It must not silently acknowledge events that were not durably routed and processed.
7. **Accessibility is not yet demonstrated by the current Connections UI.** It needs an explicit keyboard/screen-reader and recovery review before customer acceptance.

These findings are not claims that all related features are absent from the repository; they identify the gaps evidenced in the reviewed contract, vault, catalogue, route and UI code.

## Delivery sequence and acceptance

1. Define and adopt provider-neutral connection, authentication and capability contracts.
2. Implement managed-KMS envelope encryption and safe credential migration.
3. Enforce tenant/actor/role and capability authorization at every boundary.
4. Standardize adapter registration, lifecycle operations, sync and health.
5. Deliver customer-facing guided onboarding; use Meta as one adapter, not the platform foundation.
6. Verify capabilities independently, including failure, expiry, revocation and recovery.
7. Complete integration isolation, credential security, lifecycle, accessibility and provider contract tests.
8. Run full CI, architecture review and acceptance.

A stage is complete only when its code, tests and operational evidence exist. A passing CI pipeline does not prove live provider authorization, real webhook delivery, production key management, accessibility or production deployment.

## Change boundary for MR !106

Keep MR !106 open and Draft. This document and the shared type-contract increment are architectural groundwork only. Do not merge, alter production credentials, apply production migrations or deploy as part of this work. The next implementation increment must address the credential vault with a managed KMS design and a verified migration strategy before customer credentials are accepted.
