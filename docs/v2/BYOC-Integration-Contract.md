# BYOC integration contract

## Product boundary

Enerlectra connects systems an organisation already uses. It does not provision accounts, replace the source application, or silently grant Ellie external-action authority. A connection establishes a technical path and data scope only. Actor permissions, action policy, approval and verification remain independent controls.

## First implemented source: Excel inventory\n\nExcel is a supported manual-import source for organisations whose inventory is maintained in workbooks. The first delivery accepts CSV exported from Excel: the client parses the CSV, an organisation administrator maps worksheet headers to canonical fields, and the server accepts batches of up to 500 rows. Every imported ASSET retains its original row, stable SKU/item/product code identity, source URI, payload hash and field-level provenance. Rows without a stable identifier are rejected rather than guessed. This is an import bridge, not a live workbook watcher or a binary `.xlsx` parser; no write-back to the workbook is performed.\n\n## Connector adapter contract

Every provider adapter implements the same provider-neutral lifecycle:

- `key`, `version`, supported resources, authentication mode and declared capabilities.
- `authorize` / `refreshCredentials`: OAuth refresh or provider-specific credential validation. Secrets are stored encrypted by a dedicated secret store; only references and non-secret metadata belong in ordinary connection rows. Expired/revoked credentials transition the connection to `ERROR` or `DEGRADED`, never to an unauthenticated fallback.
- `discover`: enumerate available accounts/resources and the scopes actually granted.
- `healthCheck`: distinguish authentication, permission, rate-limit, provider outage and network errors.
- `readPage`: return records plus opaque next cursor, provider watermark and rate-limit metadata. Cursors are opaque and scoped by connection + resource.
- `subscribe` / webhook verification: provider-specific signature verification and replay protection. Generic HMAC ingress is only the custom-webhook adapter.
- `normalize`: produce canonical envelopes while retaining raw source fields.
- `write`: optional, separately declared capability. It is unavailable unless a provider adapter, actor permission, policy and approval path all authorize the specific operation.
- `verifyOutcome`: independently read back or otherwise verify a provider outcome; a successful HTTP response is not proof of a completed business outcome.

Adapters must be deterministic, bounded, tenant-bound, idempotent and observable. Provider-specific API details stay inside the adapter, not in the sync engine.

## Canonical envelope

Each imported record carries: tenant and connection IDs; provider/adapter key and version; resource and external record ID; source URI; source-created/source-updated timestamps; received/observed timestamps; raw payload hash and raw payload reference; normalized entity type and payload; field-level provenance; transformation version; sync-run and correlation IDs.

Canonical entity types initially cover CUSTOMER, SITE, ASSET, INSTALLATION, TRANSACTION and ACTIVITY. Relationships are explicit references (for example customer → site → installation → asset); unresolved references remain exceptions, not fabricated links.

## Identity and conflict policy

1. Same provider + connection + resource + external ID is the same source record (idempotency key).
2. An existing confirmed identity link is authoritative unless explicitly superseded.
3. Cross-provider exact IDs are not comparable unless the provider namespace is identical.
4. Verified exact email/phone may create a high-confidence candidate, never an irreversible merge. Normalization is country-aware; shared household/business contacts reduce confidence.
5. Name, address, fuzzy text and composite similarity are candidate evidence only. They never auto-merge records.
6. Confidence bands: ≥0.98 may be proposed for confirmation; 0.80–0.979 requires human review; <0.80 remains unmatched. Thresholds are policy defaults, not permission to merge.
7. Conflicting values are retained as separate source observations with timestamps and provenance. No last-write-wins across systems. A reconciliation case records both values and the resolution decision.
8. Only an authorized organisation actor can confirm/reject identity links or resolve conflicts. The system records actor, time, evidence and resolution.

## Synchronisation state machine

Connection lifecycle: `PENDING → CONNECTED → SYNCING → HEALTHY`; operational failures move to `DEGRADED` or `ERROR`; a recoverable connection transitions through `RECOVERING → SYNCING`. `SUSPENDED` and `REVOKED` are administrative states on the connection itself and block work. Webhook receipt is a transport event, not a successful sync.

A sync run persists kind, status, counts, timestamps, bounded error code and retry time. Each resource has an opaque cursor/watermark. Advance a cursor only after all records in its page are durably observed/projected. Retry transient network/429/5xx with bounded exponential backoff and provider Retry-After; pause on credential expiry/401/403; never advance the cursor on a failed page. Recovery resumes from the last committed cursor and performs an overlap-window reconciliation to catch provider-side changes.

## Failure handling

- OAuth expiry: refresh once under a connection-scoped lock; on invalid_grant mark ERROR and request reconnection.
- 401/403: stop retries, mark credential/scope failure and surface required scopes.
- 429: honor Retry-After, apply per-provider and per-connection throttling.
- 5xx/network: bounded exponential backoff with jitter; retain cursor.
- Malformed records/mapping failures: quarantine the record and open a reconciliation case; continue only if the adapter declares the page safely isolatable.
- Duplicate delivery: idempotent source event and source record keys.
- Disconnection: preserve history/cursors; no destructive deletion. Resume with credential revalidation and overlap reconciliation.
- Dead-letter: retain reason and trace identifiers, redact secrets and payloads from logs, require explicit replay after correction.

## Trust and security invariants

- Organisation ID is derived from an authenticated connection, never from provider payload.
- Every row and query is tenant-scoped; foreign keys bind connection and organisation together.
- OAuth/API secrets are encrypted at rest and never returned after creation.
- Raw payload access is restricted and audited; logs contain hashes/IDs, not personal data or credentials.
- Read, proposed-write and execute are distinct. Execute remains disabled until a provider-specific action adapter is tested and integrated with Enerlectra's actor permission, policy, approval and independent verification gates.
- A connection's scopes do not grant actor permissions.


## Implemented provider increments

- **Excel inventory:** CSV exported from Excel, mapped import, 500-row batches, stable item identity, source row and field provenance retained. Binary workbook parsing and live workbook watch are not included.
- **Google Workspace:** Gmail read-only OAuth adapter, authorization-code exchange, offline refresh token requirement, encrypted token persistence, manual incremental message sync with Gmail page tokens. Gmail send/write and Drive/Calendar adapters are not included.
- **WhatsApp Business:** Meta Cloud API webhook verification challenge, app-secret HMAC signature verification over raw request bytes, phone-number-to-tenant connection resolution, inbound messages and status events in the durable inbox. Outbound messaging is not included.
- **Custom webhook:** signed HMAC-SHA256 inbound event adapter with five-minute timestamp window and idempotent inbox persistence.

## Required deployment configuration

- `BYOC_CREDENTIAL_ENCRYPTION_KEY`: base64-encoded 32-byte key. Keep stable and back it up securely; changing it without re-encrypting stored envelopes makes existing credentials unreadable.
- `BYOC_OAUTH_STATE_SECRET`: at least 32 random characters for signing short-lived Google OAuth state.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`: Google OAuth web client configuration. The redirect URI must exactly match the callback route configured in Google Cloud.
- `BYOC_WHATSAPP_APP_SECRET`: Meta app secret used to validate `X-Hub-Signature-256`. WhatsApp connection credentials additionally include `phone_number_id`, `verify_token` and the system-user access token.

The WhatsApp and Google connections remain unavailable until these deployment settings and provider-side app configuration are present. No provider credentials are committed to source control.


- **Zambia mobile money through Lenco:** tenant-scoped Lenco API token encrypted at rest; ZMW collection initiation for MTN, Airtel and Zamtel; local reference reservation before provider request; signed HMAC-SHA512 webhook verification using Lenco's SHA-256 token-derived webhook key; durable payment state and manual status re-query. Payouts/transfers are deliberately not enabled.


## Release gates and operating boundaries

BYOT is the product strategy; BYOC remains in a few internal code and environment-variable names for compatibility. The customer-facing language is **Bring Your Own Tools, Accounts and Context**.

Provider capabilities are deliberately bounded:
- Google Workspace: Gmail read-only; no sending, Drive or Calendar access.
- Excel: CSV exported from Excel; no binary XLSX parsing or workbook watching.
- WhatsApp Business: inbound signed webhooks; outbound messaging remains disabled.
- Mobile Money: Lenco ZMW collections; payouts and transfers remain disabled.
- Custom webhook: signed inbound events only unless a separately governed write adapter is approved.

Identity resolution is asynchronous, durable and payload-fenced. It covers customers (email and phone), assets (normalized serial number) and sites (exact normalized name plus address). It proposes links; it never merges canonical records automatically. Ambiguous, unmatched and incomplete identities enter human review. Field conflicts require an explicit administrator decision. Ellie receives only active-connection records with explicit read scope and the actor's entity-level read permission.

Migrations 126–130 add the durable identity-resolution queue, restrict trigger and candidate-search function execution, index identity lookups, and fence worker completion against concurrent source updates. These migrations have been applied and checked on the Peekaboo staging project. Keep `ENABLE_INTEGRATION_IDENTITY_WORKER` disabled until migrations 118–126 have been reviewed and applied to the intended database. The worker may then be enabled deliberately.

Deployment prerequisites:
- `BYOC_CREDENTIAL_ENCRYPTION_KEY`: high-entropy secret used for AES-256-GCM credential envelopes.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`: Google OAuth application configuration.
- `BYOC_WHATSAPP_APP_SECRET`: Meta application secret used to validate WhatsApp webhook signatures.
- Tenant-specific provider credentials are stored encrypted through the connection lifecycle; they must never be placed in logs or returned by APIs.

Migrations 118–130 remain review-only in this branch. No production migration, provider credential change or production deployment is authorized by this implementation MR.
