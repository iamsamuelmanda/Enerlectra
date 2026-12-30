# Google tools inside Enerlectra: what Google allows, and the plan

Written 30 Dec 2026 after the OAuth verification recording. Status: plan only. Nothing here is built or deployed yet, and no OAuth scope changes.

## What Google allows inside another company's app

| Google tool | Google's own screen inside Enerlectra? | What does work inside Enerlectra |
| --- | --- | --- |
| Sign-in and permission pages | No. Google always shows these on its own page, so the full-page trip to Google stays. | Enerlectra's own notice before the trip, and a clear return. |
| Gmail | No. Google offers no Gmail screen that another site can show. | Gmail API (what Enerlectra uses now), or a Gmail add-on, which puts an Enerlectra panel inside Gmail beside the open email. |
| Google Sheets | Yes, with limits. The real editor loads in a frame from the file's `/edit` address, using the person's own Google sign-in in that browser. Google decides whether it loads, so a fallback is needed. | Google Picker opens over the Enerlectra page (already used), and the Sheets API reads and writes cells (already used). |
| Google Calendar | View only. The embed shows a calendar; a private calendar shows only to someone signed in to Google who has access. Changes still happen in Google. | Calendar API for creating, changing and deleting events (already used). |

Gmail scope classes, from Google's Gmail scope list: `gmail.readonly` is restricted, `gmail.send` is sensitive, and `gmail.addons.current.message.readonly` (an add-on reading the email that is open) is sensitive. Restricted scopes need a CASA security assessment from an approved assessor, repeated every year. Google's page does not give a price; the assessor charges for it.

## Where Enerlectra sends people to Google today

- Connect, Review Google access, Sign in to Google again, Connect Google Sheets: a full-page trip to Google's permission page. Unavoidable.
- Add spreadsheets: Google Picker opens over the page. No trip.
- Calendar events that repeat, have guests or are private: "Change it in Google". This is Enerlectra's own limit, not Google's.
- Gmail when sending is not turned on: "reply in Gmail".

Everything else (reading mail, replying, editing cells, creating and moving events) already happens inside Enerlectra.

## Plan, cheapest first

1. **Sheets: show the real Google Sheets editor for a chosen file** (free, small). Add a "Show in Google Sheets" view next to the current grid, framed from the file's `/edit` address. No new scope; `docs.google.com` is already allowed in the page's frame rules. Keep the current grid as the fallback. Test in Chrome, Safari and an iPhone before release, because browsers that block third-party sign-in cookies may show Google's sign-in or nothing.
2. **Calendar: remove most "Change it in Google" cases** (free, medium). With the existing `calendar.events.owned` scope, allow changing events with guests after a clear "guests will get an update from Google" confirmation, and allow changing one date of a repeating event. Private events stay as busy time.
3. **Gmail: whole conversations inside Enerlectra** (free, medium). Show the thread, not single messages, and reply in the thread. Labels, archive or delete would need `gmail.modify`, another restricted scope, so leave them out.
4. **Gmail and Calendar add-on: Enerlectra inside Google's own screens** (low cost, larger). A Google Workspace add-on shows an Enerlectra panel in Gmail and Calendar: the customer, open cases, "create quote". This is the way Google offers its full experience together with another app. It needs a Workspace Marketplace listing and its own OAuth review. Build it after the first paying customer, unless the CASA decision below makes it urgent.

## Decision needed before verification goes further

`gmail.readonly` brings a yearly paid CASA assessment. The two choices:

- Keep background inbox import and pay for CASA when Google asks.
- Move Gmail reading to the add-on (sensitive scope, no CASA) and keep `gmail.send`. Mail would then be read when someone opens it in Gmail, not imported in the background.

No scope is changed until this is decided, because a scope change affects the verification under way.

## Sources

- Google Picker for web apps: https://developers.google.com/workspace/drive/picker/guides/web-picker
- Gmail API scopes and their classes: https://developers.google.com/gmail/api/auth/scopes
- CASA security assessment: https://support.google.com/cloud/answer/13465431
- Unverified apps: https://support.google.com/cloud/answer/7454865
- Embed a Google calendar: https://support.google.com/calendar/answer/41207
- Gmail add-ons beside an open message: https://developers.google.com/workspace/add-ons/gmail/extending-message-ui
- Workspace add-ons with HTTP endpoints: https://developers.google.com/workspace/add-ons/quickstart/alternate-runtimes
- Framing the Google editor from an `/edit` address (third-party guide): https://docs.lovable.dev/tips-tricks/google-workspace-editing
