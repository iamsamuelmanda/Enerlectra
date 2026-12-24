# Agreement operating relationships

The party directory identifies a person or company. This feature records what that party does on a **specific agreement**. Neither assigning a party role nor adding a contact changes any staff permissions. Owner assignment remains on the native operational record.

- On an agreement, an administrator may confirm or remove payer, end user or service contact, using an existing party and a confirmation reference.
- A change appends a revision. An unchanged retry is safe; a stale assignment cannot overwrite a newer one.
- Support and Warranty resolve the current contact only for an active, uniquely matching customer and site. An absent or ambiguous match never falls back to a general account contact. A closed record does not display a newly assigned contact as historical evidence.
- Expected payer is shown separately within the agreement's payment terms. It is not evidence of the person who paid, settlement, a token being delivered or service restoration.
- No generic Work item is written. This change does not message anyone or authorize use of a recipient channel.

## Release evidence

Migration 224 follows the 203–223 candidate in !344. Do not install it out of sequence or change a shared environment merely to see a UI. Use the isolated Peekaboo candidate server. Set `REQUIRE_AGREEMENT_RELATIONSHIP_TESTS=true` and run `node --import tsx --test test/agreement-relationships.live.test.mjs` there only after the migration is authorised and present. The test signs in to two unrelated test workspaces and exercises agreement roles, Support, Warranty, native case access, payer isolation, duplicate and stale writes, and retention of the prior revision. It never triggers an external send.

Not yet covered: binding real reconciliation evidence to its agreement, separate warehouse disposition responsibility, contact history bound to a particular case action, and Ellie consuming verified relationship context in an authorised execution. Review and local tests are not evidence of these behaviours.

The local synthetic browser regression can be run with `node test/agreement-payer-refresh-local-browser.mjs` after installing Playwright Chromium (or set `AGREEMENT_BROWSER_EXECUTABLE` to a local Chromium executable). It does not use a live account or database.
