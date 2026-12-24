# Connections Centre: existing-tools and synchronization requirements

**Status:** Product and engineering contract for the BYOT customer experience  
**Applies to:** Connections Centre, provider adapters, synchronization, operational workspace and Ellie  
**Relationship:** Extends `CONNECTIONS-CENTRE-PLATFORM-CONTRACT.md` and `BYOT-PRODUCT-AND-INTEGRATION-BOUNDARIES.md`

## 1. Product promise

Enerlectra connects an organisation's existing tools and provider relationships to its operational work. It must not make the organisation replace those tools, create new provider accounts, buy provider subscriptions through Enerlectra, or migrate all its information before receiving value.

The customer brings the tools and accounts it already uses. The provider remains the authority for account ownership, authentication, eligibility, permissions, API availability and provider-side limits. Enerlectra provides the secure connection, governed synchronization, operational context and coordination layer.

The product outcome is not a collection of isolated integrations. It is a coherent way for an organisation to use information and permitted capabilities from its existing operating environment without repeatedly moving between systems or entering the same facts again.

## 2. What a connection must mean

A connection is a tenant-owned, provider-specific relationship established through a supported method and bound to a verified provider identity.

A connection record alone does **not** mean that data is synchronizing or that every provider feature is available. The platform must represent these separately:

- **Provider connection:** whether authorization or credential validation succeeded and whether the relationship remains usable.
- **Granted access:** the provider scopes, resources, accounts and assets the customer actually authorized.
- **Capability readiness:** whether a particular read, write, inbound event, import or handoff is supported and verified.
- **Synchronization state:** what has been fetched or delivered, when it last succeeded, what is pending, and what failed.
- **Operational availability:** whether the resulting information or action is available to this organisation and this actor under Enerlectra's own permission rules.

Never show a single green “Connected” state as proof that all five are healthy.

## 3. Customer journey

The ordinary customer journey should be:

1. **Discover existing tools.** The organisation sees relevant providers and capabilities, with plain-language descriptions of what each one can do.
2. **Choose an existing account.** The customer selects the account, workspace, merchant relationship or business asset they already operate.
3. **Connect securely.** Enerlectra starts the provider-approved authorization flow. The customer authenticates directly with the provider. Where the provider requires an API credential, certificate or service account, Enerlectra requests only that specific provider-issued material through a secure guided flow.
4. **Choose access.** Explain requested permissions and data use before consent. Ask only for scopes needed for the selected capabilities.
5. **Verify.** Confirm provider identity and test each advertised capability with a bounded, safe operation.
6. **Synchronize.** Show what information will be synchronized, its direction, scope, frequency or trigger, initial backfill limits and any provider restrictions.
7. **Use it in operational work.** Surface authorized information and capabilities in the relevant workflows and Ellie context. Do not require staff to revisit Connections Centre to use every connected tool.
8. **Manage the relationship.** Let authorized administrators inspect health, refresh or reconnect, adjust grants where supported, pause synchronization, export permitted data, and disconnect or revoke access.

The common path should be short. Provider-specific technical setup belongs to Enerlectra's engineering/operations plane. If a provider genuinely requires customer-side configuration, explain why and provide a guided, optional advanced path wherever possible.

## 4. Provider-neutral connection methods

Use a shared lifecycle while preserving the actual security semantics of each provider method:

| Method | Appropriate use | Must not be represented as |
|---|---|---|
| Delegated OAuth / provider authorization | Customer authorizes access to an existing provider account | Enerlectra-owned account creation |
| Provider-issued API or merchant credential | Provider explicitly requires an application/merchant key | A request for the customer's account password |
| Client certificate / service account | Provider supports machine-to-machine or certificate-based access | A human user login |
| Signed webhook | Provider sends authenticated events to Enerlectra | General account authorization or proof of outbound API access |
| File import | Customer deliberately supplies a selected file | A live account connection or continuous synchronization |
| Manual link / handoff | Open the provider or record an activity where no supported API exists | Embedded provider UI or synchronized data |

A provider may expose several methods. Select the method the provider officially supports for the customer's account and region. Do not force all providers through OAuth or build a provider-specific architecture into the shared Connections Centre.

## 5. Synchronization contract

Synchronization is a governed data flow, not a button that merely copies records.

Every synchronized capability must declare:

- **Direction:** inbound to Enerlectra, outbound to the provider, bidirectional, or event-driven.
- **Objects and fields:** the exact resources and fields in scope.
- **Authority:** which system is authoritative for each field or domain.
- **Trigger and cadence:** authorization-time backfill, webhook/event, scheduled polling, user-requested refresh or an approved outbound action.
- **Initial history:** available backfill window, pagination limits, provider quotas and known omissions.
- **Freshness:** last successful sync, last attempted sync and a safe stale/unknown indicator.
- **Conflict policy:** how concurrent changes are detected and resolved; no silent overwrite of authoritative data.
- **Failure behavior:** bounded retries, backoff, dead-letter/attention state, safe replay and operator-visible reason codes.
- **Provenance:** provider, provider account, external object/event ID, source timestamp, ingestion time and adapter/version.
- **Revocation behavior:** stop future reads/writes when authorization is revoked or disconnected; retain or delete already-ingested data according to the organisation's policy and applicable obligations.

The platform must make clear that provider limits, API coverage and historical access vary. Never promise complete history or real-time synchronization unless the provider supports it and the implementation has been tested.

### 5.1 Inbound synchronization

Inbound data must be authenticated, tenant-routed from trusted connection configuration, idempotently ingested, normalized without losing source identity, and persisted durably before it is acknowledged as accepted.

Unknown or ambiguous tenant/account routing must be observable and safely retried or quarantined. It must not be silently discarded or attached to a tenant based on an untrusted payload field.

### 5.2 Outbound synchronization and actions

Outbound writes require a separately declared write capability, an explicit organizational grant, actor/role/resource authorization, provider scope, policy checks and human approval where required.

Use idempotency keys or provider-supported deduplication. Record the request and provider response safely. A successful HTTP response is not always proof of the intended business outcome; independently retrieve or reconcile the result where the capability requires verification.

A read grant never implies write authority. A connected provider account never grants every employee permission to act through it.

### 5.3 Conflict and source-of-truth handling

Do not treat Enerlectra as automatically authoritative for data that originates in an existing provider system. For each synchronized field or object, document whether Enerlectra is:
- observing a provider-owned value;
- maintaining an Enerlectra-owned operational projection;
- proposing a change for human approval; or
- authorized to write the provider-owned value.

Preserve both the provider's external identifier and Enerlectra's internal identity. Do not merge customer, site, asset or contact identities solely because names, phone numbers or email addresses match. Ambiguous identity remains pending human review.

## 6. One workspace, not one giant provider application

Connections Centre is the administration surface under **Settings → Connections**. It is not a requirement that Enerlectra embed or reproduce every provider's user interface.

The operational workspace should bring relevant information and permitted actions into the workflow where they are needed. For example:
- a message or email may become contextual evidence or a follow-up, not automatically a ticket;
- a spreadsheet or accounting record may inform a customer, asset or payment workflow while retaining its source and authority;
- a payment provider event may update a payment state only after the provider evidence and reconciliation rules are satisfied;
- an energy-system event may inform an operational decision without replacing the specialist system that owns the underlying telemetry.

Where the provider does not expose a supported API or authorization method, offer a truthful link/manual capture/import path and label its limitations. Do not imply that opening a provider website is an integration.

## 7. Ellie and organizational intelligence

Ellie may use connected information only when all of the following are true:
- the organization has an active connection or a valid retained source record;
- the relevant capability and data scope permit the requested read;
- the acting user has the required organization, role and resource permissions;
- provenance and freshness are available to the decision;
- uncertainty, conflicts and missing data are represented honestly.

Ellie should distinguish provider-confirmed events from employee statements, customer claims, imported rows, inferred matches and independently verified outcomes. Connected data is evidence, not automatically truth.

Ellie may propose follow-up work based on connected evidence. Creating or executing consequential work remains subject to the organization's delegation, policy and approval rules. External writes must produce an execution receipt and appropriate independent verification.

## 8. Required customer-facing guarantees

Enerlectra must be able to substantiate these guarantees before advertising them:

1. **Existing-account first:** no forced provider account creation, subscription resale or system replacement.
2. **Customer-controlled consent:** the customer sees what is requested, why it is needed and what data/capabilities it enables.
3. **Least privilege:** only necessary scopes and operations are requested; read and write access are distinct.
4. **Tenant isolation:** one organisation's credentials, provider records, sync jobs and events cannot be accessed by another.
5. **Credential confidentiality:** secrets are encrypted using an approved managed key hierarchy, never returned to clients, and never written to logs or diagnostics.
6. **Truthful status:** connection, capability verification and sync health are separately visible and accurately described.
7. **Traceability:** synchronized records and actions retain provenance, timestamps and external references.
8. **Recoverability:** expired, revoked, failed and disconnected relationships have clear pause, retry, reauthorization and recovery paths.
9. **Reversibility:** administrators can pause or disconnect a provider relationship; future processing stops and retained data is handled under documented policy.
10. **Accessible operation:** the flow works with keyboard and assistive technology, uses plain language, and does not rely on colour alone.
11. **No silent data loss:** failed, delayed, ambiguous and quarantined sync work is observable to authorized operators.
12. **No unsupported promises:** unsupported provider features, history limits and manual-only paths are disclosed before connection.

These are product acceptance requirements, not claims that every guarantee is already implemented or independently verified.

## 9. Acceptance tests

A provider is not customer-ready merely because its OAuth callback or webhook challenge succeeds. For each provider and capability, demonstrate:

- customer can connect an existing eligible account through the official supported flow;
- provider identity and granted scopes are bound to the correct tenant;
- unauthorized actors and cross-tenant access are denied;
- a bounded read or authenticated inbound event is durably ingested with provenance;
- sync direction, freshness, pagination/backfill limits and failure state are visible;
- duplicate delivery/retry is idempotent;
- expired/revoked credentials stop protected operations and offer a recovery path;
- outbound writes, if supported, require the correct grant and approval and have a verified outcome;
- pause, disconnect and revocation stop future processing;
- keyboard and screen-reader operation, error recovery and mobile usability are tested;
- Ellie can use only permitted, attributable evidence and preserves uncertainty.

Maintain a provider-by-provider evidence matrix. Mark each capability **planned**, **setup required**, **consent required**, **verification required**, **available**, **degraded** or **unavailable**. Do not infer one capability's status from another.

## 10. Delivery order

1. Adopt the shared connection, authentication, capability and synchronization contracts.
2. Close credential-vault security and key-management gaps before accepting real customer secrets.
3. Complete the customer-facing connection lifecycle and accessible status/recovery experience.
4. Prove one provider end to end, beginning with the existing WhatsApp Business adapter only as a proving ground—not as the Connections Centre architecture.
5. Add a second materially different provider to prove that the contract is genuinely provider-neutral (for example, Google delegated OAuth or a payment provider's merchant/API credential flow).
6. Prove durable sync, provenance, tenant isolation, revocation, failure recovery and Ellie evidence use for both.
7. Expand the catalogue only where customer workflows justify it.

## 11. Current scope and release boundary

The existing MR !106 is an integration foundation, not a complete customer-facing BYOT experience. Its current Google adapter, manual WhatsApp Business webhook, CSV import and Lenco adapter must each be described according to their actual implemented capability. Microsoft 365 OAuth, Google Sheets/Drive, WhatsApp customer Embedded Signup, full provider UI embedding and broad two-way synchronization must not be presented as complete without implementation and live evidence.

This document does not authorize production credential changes, database migrations, merge or deployment. Keep MR !106 Draft until the implementation and acceptance evidence are reviewed and release is explicitly approved.
