# Customer import workspace access

## User and outcome

A team member with customer read/write access should activate Customer management, open Relationships from Home, and import a customer file immediately within Enerlectra. Import must replace the current content rather than appear beneath unrelated forms. Read-only members can find customers but cannot import; selecting a capability does not grant permissions.

The live check at revision 93e83d4 confirmed activation and reload persistence, but Relationships exposed only relationship forms and a limited customer list. It offered no import or full-directory entry. The organisation's original zero selected capabilities were restored and verified after reload, with no business records created.

## Correction

The native workspace provides Find customers and Import customers actions near its heading. Find opens the existing native customer search dialog with name/email/phone search and pagination. Selecting a result uses the existing customer-detail route. Import opens the existing CustomerImport component as focused content using a query parameter, with a Back to relationships control and heading focus/scroll reset. The same component, API and import ledger serve both existing and native entry points. There is no new connection, importer or customer store.

The previous browser hash was formatted like a UUID without setting its version/variant bits. Many resulting batches fail the server's UUID validation. Browser batch generation now sets the version-8 and variant bits while retaining deterministic SHA-256-derived identity for identical mapped rows. The format follows [RFC 9562 section 5.8](https://www.rfc-editor.org/rfc/rfc9562.html#section-5.8); it is a custom identifier, not a security credential. The live import journey now uses this actual browser helper rather than an unrelated random UUID.

Browser validation now agrees with the existing server's 200-character name/reference limits, email limit and minimum phone-digit rule. Column and duplicate choices cannot change during a request. Choosing a malformed new file clears old rows, and a response containing invalid rows is not labelled a completed import.

## Design and verification

Purpose and simplicity: expose the existing task directly and replace unrelated content. Agency and familiarity: preserve preview/duplicate review, retry identity and an explicit return path. Responsibility: retain both read/write checks and server/database enforcement. Flexibility and craft: reuse the responsive import controls, keyboard heading focus and shared buttons with labelled SVG icons. Delight: provide a predictable, recoverable path without an external redirect.

Local verification: 729 regression cases pass, including 13 CSV cases that check repeated browser identities against actual server validation and boundary agreement; client typecheck and production build pass. The authenticated import journey is updated to use browser-generated identifiers. Protected acceptance, deployment and rendered phone/tablet/desktop checks remain separate evidence. No production import is performed as a test.


## Customer route correction

The first Find customers link used `/workspace/customers`. A subsequent real browser check exposed that Console deliberately redirects this retired directory route back to the native Relationships workspace, making that link ineffective. The correction preserves the canonical redirect and uses the existing ResourcePicker in a search-only presentation. Its default selection-field presentation is unchanged for every existing form. Search, pagination, errors, organisation-change cleanup, Escape/focus recovery and customer-detail selection share the same implementation. No second directory or search API is introduced. Source checks and live empty/search/cancellation checks are required; a live selected-customer journey cannot be claimed in the empty production organisation.
