# Google OAuth verification: Enerlectra reviewer walkthrough

**Status: preparation and live evidence collection.** Publishing is not scope verification. Use the existing isolated QA workspace and a dedicated Google test mailbox or a synthetic message whose contents can be safely shown. Never record secrets, real customer correspondence or unrelated data.

## Declared scopes and why

- Main Google OAuth project: `openid`, `userinfo.email`, `userinfo.profile` (business account identity; profile is used by Google sign-in, not requested for the tool specifically).
- `gmail.readonly` (restricted): read business correspondence in the native Gmail reader and link messages to support operations. Headers alone cannot explain a reported fault.
- `gmail.send` (sensitive): user-authorised compose/reply from the same business mailbox; no edit/delete of existing mail. The request is enabled only for the intended workspace.
- `spreadsheets.readonly`: read the administrator-configured range without writing; separate from the picker.
- `calendar.events.owned`: primary-calendar events for user-authorised scheduling; private/confidential events mask titles, and recurring, guest-attended or externally organised events are not editable here.
- Separate Sheets Picker OAuth project: `openid` and `drive.file` only (non-sensitive; user selects files). No whole-Drive or broad spreadsheet write grant.

## Record the real user flow

1. Open the public homepage and privacy notice, then use a test owner in the labelled QA workspace. Verify the Google account and the connection being tested.
2. Open the relevant tool, review the in-product disclosure, affirm consent, and show Google's actual scopes. Never record credentials.
3. In Gmail, locate and open a known, synthetic QA email, then compose or reply to a controlled destination with a clearly labelled test message. Verify the provider confirms sending and the test destination receives the message. Gmail read and send are separate proof points.
4. For read-only Sheets, select the existing QA spreadsheet and a tab/range with a header and stable IDs, read it, and verify values remain unchanged. For the picker separately, select only the QA spreadsheet. Add a labelled synthetic row or edit a test cell and re-read it from Google to prove persistence.
5. In Calendar, create a labelled QA appointment with no guests, verify it at Google and read it back, edit its time, and remove only the specific test appointment when authorised. Show the private-event limitation without revealing private calendar titles.
6. Show disconnect and deletion instructions. Disconnect is not necessarily deletion of historical operational evidence. Do not disconnect the real business connection just to record a demonstration.

## Before submission

- Public branding and privacy must accurately match deployed behavior and be reachable without login. Verify domain ownership and Google’s live URL test.
- Confirm the Google-linked tenant inference boundary is deployed: direct Cloudflare Workers AI only, without Council fan-out or custom proxy. See [Workers AI data use](https://developers.cloudflare.com/workers-ai/platform/data-usage/) for inference retention and training terms. Verify affirmative user consent, no lending/creditworthiness use of Google data, retention and deletion controls. The prompt may include authorized connected email, Sheet context and Calendar context; do not claim Google data never reaches a processor.
- Confirm the relevant API enablement, actual live feature flags, no broadened authorization, and provider receipts. A CI pass, published OAuth configuration or simulated provider result is not live evidence.
- Google's restricted Gmail scope may require CASA security assessment. Do not submit inaccurate attestations or begin paid assessment without approval.

References: [Google Workspace policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy), [Gmail OAuth scopes](https://developers.google.com/workspace/gmail/api/auth/scopes), [Google verification requirements](https://support.google.com/cloud/answer/13464321), [demo requirements](https://support.google.com/cloud/answer/13804565).
