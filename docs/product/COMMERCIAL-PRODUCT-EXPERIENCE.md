# Enerlectra Platform: commercial product experience

The product is an operating environment for energy businesses, not a catalogue of technology. A person should complete a real job without being taught how Google, WhatsApp, provider authorization, sync cursors, or data storage work.

## Release acceptance

- **Start:** Home offers work by responsibility. An app appears when its capability is available to the signed-in person. No generic setup clutter, developer controls, status decoration, or links standing in for an application.
- **Do:** Use plain words, accessible targets and one primary next action. Default sensible values from the customer, quotation, payment, site or equipment already in context. Preserve form inputs, search, and reading position during background refresh.
- **Finish:** A success message must represent a confirmed server/provider result. A failure describes what happened and the next action. Never imply a submitted request, provider grant, payment, delivery, or repair is verified when it is not.
- **Administration:** Settings manages the business account, permissions, exceptional recovery and disconnect. Setup or renewal consent is explicit only when necessary. Routine read checks happen while the app is open or through an approved background worker; do not add redundant refresh controls. Keep audit/recovery available under troubleshooting, not on every work surface.
- **Cost and data:** Reuse current provider grants and approved access. Do not broaden scopes, create accounts, add paid integrations, poll unbounded endpoints, or change production records for fixture tests.

## First release: Connected Tools

Google is one account. Gmail and Sheets are two native applications, with distinct evidence and permission requirements. Sheets per-file authorization is offered once when missing. Gmail sending is offered only when not authorized. Normal reading and the next action belong in the application. A foreground Gmail owner check uses the existing bounded sync and respects tenant/role; other readers refresh saved messages. Sheets checks visible data without interrupting editing. The current foreground refresh is not an always-on mailbox service when the app is closed.

## Subsequent phone acceptance

1. A new owner connects an existing business account and reaches a meaningful work action without assistance.
2. A customer message becomes a case, a dispatched visit and a delivered reply. The technician sees only assigned work.
3. A partial payment is recorded, verified from a statement and acknowledged. A reversal and token status remain separate.
4. An accepted quote retains customer, site and equipment through installation, commissioning, warranty and repair.

Use existing synthetic workspaces and real signed-in checks (provider tests only with authorized accounts). Test on phone and desktop; success means the job is complete, not just that each screen renders. No Market changes.

## Live-first improvement cycle

Do not begin with a visual redesign. Walk the current signed-in Platform as the relevant operator, using controlled test records. Record the specific obstacle, change the actual workflow and repeat the job on the candidate; after release, repeat on the live app. Keep safeguards intact and distinguish live observations from fixture acceptance.

The first live owner walkthrough on 24 Dec revealed that finding a customer required a second search action and a focus-triggered directory refresh could reset the search. The inbox also rendered the entire unmatched-contact review with a separate customer selector for each contact. The candidate makes customer search automatic and scoped to the current query; contact linking remains explicit, searchable and available on demand without crowding everyday messages. The existing live deployment has not yet received these changes.
