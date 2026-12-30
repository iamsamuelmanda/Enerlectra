# Microsoft 365 business connections

This is an opt-in, delegated Microsoft Graph v1.0 integration. It is **off by default** until a legitimate Microsoft Entra application is configured and a real work/school account has been verified in an isolated workspace. There is no new database migration, paid plan or provider account in this change.

## Register and verify

1. Register a multitenant **Accounts in any organizational directory** web application in Microsoft Entra. Personal Microsoft accounts are deliberately excluded. Use the business publisher domain and accurate company identity; complete [publisher verification](https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview) when eligible. Consent and tenant admin policies may require approval. Publisher verification is distinct from app registration.
2. Register the exact backend Web redirect URI `https://api.enerlectra.com/api/microsoft/oauth/callback`; never embed the client secret or Graph tokens in client bundles. Use Render's protected environment variables `MICROSOFT365_CLIENT_ID`, `MICROSOFT365_CLIENT_SECRET`, `MICROSOFT365_REDIRECT_URI` and the existing server-only `BYOC_OAUTH_STATE_SECRET`, `BYOC_CREDENTIAL_ENCRYPTION_KEY`. Set `FRONTEND_URL` to the app's HTTPS origin. Rotate secrets before expiry.
3. Register only the delegated Microsoft Graph scopes below, according to the [official permissions reference](https://learn.microsoft.com/en-us/graph/permissions-reference). Do not add application permissions, `.All` tenant-wide permissions or personal-account access.
4. After security review, enable **one existing QA organization only** by setting `PLATFORM_MICROSOFT365_PREVIEW_ORGANIZATION_ID`. Do not set `PLATFORM_MICROSOFT365_ENABLED=true` before explicit commercial evidence and approval. The account owner must consent to sharing the explicitly connected business account with authorized workspace staff. The application's own tenant and role rules still apply.

| Capability | Grant | Implemented operations |
|---|---|---|
| Identity | User.Read | Resolve and pin connected business account |
| Outlook read | Mail.Read | Read inbox/sent and individual plain-text messages |
| Outlook send | Mail.Send + Mail.Read | Compose or reply (user-initiated); accepted vs delivery distinguished |
| OneDrive | Files.Read | Owner browses own drive, selects/unselects files; staff see selected files only |
| Excel | Files.ReadWrite (includes Files.Read) | Read authorized selected .xlsx sheets, edit one bounded cell with validation and readback |
| Calendar | Calendars.ReadWrite | Read owned default calendar; create/edit/remove own non-recurring timed appointments without guests |

`offline_access` is requested for refreshing permitted grants. The OAuth code flow uses PKCE, signed expiring state and same-actor completion. Tokens are encrypted server-side. Prior scopes are retained on incremental consent; a provider's reported grants, not the requested list, determine availability. Disconnect erases the locally stored credential and selection. Users may revoke Microsoft's consent separately in My Apps.

## Product entry points and limits

Home / Tools opens Outlook, Excel, OneDrive or Microsoft Calendar directly. Settings only connects and manages a single Microsoft account. Outlook and Calendar automatically revalidate while visible; OneDrive and Excel load their selected data on entry or user navigation, not by a compulsory refresh button.

This is not a full Office clone: personal Microsoft accounts, shared mailboxes/calendars, tenant-wide/SharePoint browsing, Word editing, recurring invitations, attachment handling, unattended send, unified message projection and autonomous Ellie actions are not exposed. Private calendar events are redacted; other non-normal sensitivities are also redacted. Microsoft Graph [sendMail](https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0) and [reply](https://learn.microsoft.com/en-us/graph/api/message-reply) return HTTP 202, not delivery confirmation. Uncertain sends retain a durable attempt record and are not replayed. Excel's selected cell is checked against its previous value and formula and a write is independently re-read; Graph range updates do not expose an atomic comparison-and-set, so another editor could race during that short window.

## Verification evidence required before enabling

- In local/synthetic fixtures, verify consent expansion, denied and mismatched account, tenant isolation, read/send roles, exact selected file, formula/old-value protection, calendar privacy, optimistic event writes, duplicate-safe email and hostile pagination.
- In the QA organization only, authorize an actual business account, read a synthetic email and send a reply to the account owner's approved test recipient; confirm actual delivery separately. Open one owner-selected test workbook, read/edit/independently confirm a cell and remove its selection. Create/edit/remove a test appointment owned by the business account (no guests). Verify a staff member with a limited role cannot access denied data.
- Repeat on phone and desktop with the real integrations. Record actual scopes and evidence without keys, tokens, third-party personal data or message contents. Confirm reconnect and disconnect behavior.
- Only after these checks and the canonical release gates, request commercial enablement. Provider registration, publisher verification, real provider consent, deployment and live proof are not established by fixture tests.

References: [Microsoft Graph delegated OAuth](https://learn.microsoft.com/en-us/graph/auth-v2-user), [authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow), [Excel Graph overview](https://learn.microsoft.com/en-us/graph/excel-concept-overview), [drive children](https://learn.microsoft.com/en-us/graph/api/driveitem-list-children), [Excel ranges](https://learn.microsoft.com/en-us/graph/api/worksheet-range), [Excel range updates](https://learn.microsoft.com/en-us/graph/api/range-update).
