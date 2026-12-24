# Core UI state acceptance

Use these conditions to accept a native workflow, not to infer coverage from a shared layout. The first scope is arranging a Field service visit on a Support or Warranty case.

| State | Acceptance expectation |
| --- | --- |
| Empty | Explain what belongs here and show the next permitted action. |
| Loading | Name what is being loaded and use a status announcement. |
| Error | Distinguish a rejected request from an unconfirmed outcome; give a recovery action. |
| Offline | Say why saving is unavailable and preserve editable input when possible. Do not silently queue a write. |
| Slow connection | Say the save is still being checked; prevent a second submission; bound the waiting time. |
| Zero search results | If a workflow has search, suggest another query or permitted way forward. Not applicable to the first visit form's fixed case location. |
| Permission denied | Explain the access requirement, without exposing restricted records. Recheck on save. |
| Session expiry | Return to the same case after password, Google or email-link sign-in; recover the draft only in the original tab for the same account, organisation and record. |
| Validation | Identify the failing field with an accessible message and move focus to it where possible. |
| Success | Confirm the attributable save, clear its recovery copy and open the saved record. |

The visit recovery copy is optional tab storage, not an organisation record, a persistent offline queue, or a backup. It expires after 30 minutes and is removed on explicit sign-out. No credentials, provider data or attachments are stored. The API still authenticates and authorises every attempt. An unconfirmed write must reuse the original UUID and frozen payload: a time limit or a lost response is not proof that no visit was created. Only a known domain rejection after the exact-ID replay check can unlock a previously unconfirmed request for editing. Never claim the draft is preserved if tab storage was unavailable. Email links can return to the case in a new tab, but there is no cross-tab draft handoff.

Local browser verification (mocked API and Supabase Auth endpoints): install `@sparticuz/chromium@141.0.0` and `playwright-core@1.56.1` in an isolated tools directory. Run `VISIT_BROWSER_TOOLS_DIR=/absolute/path/to/tools node test/service-visit-recovery-local-browser.mjs`. Confirm the same request after reload and renewed sign-in, including when the server processed the first request but its response never arrived. The same journey with real Peekaboo sign-in and a mobile device remains a distinct release check. Verify the project allows the scoped case redirect for this origin and the magic-link template honours the requested redirect; the mocked endpoints do not prove hosted configuration.
