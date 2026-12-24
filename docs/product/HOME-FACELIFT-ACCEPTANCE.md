# Home: get to the next job

## What the first screen should answer

1. What needs my attention?
2. Where do I start ordinary work?

Keep Home, Ellie and More as the stable navigation. Home is not a report of which capabilities an organisation enabled. A capability is still the place where an employee carries out a job and where its record lives.

## Home and notification responsibilities

| Surface | Purpose | Boundary |
| --- | --- | --- |
| Home: Needs you | Show the current person's actionable responsibilities and permitted exceptions with their source and next action. | Open the original record. Do not create a second queue, approval, assignment or alert record. Do not equate an unavailable or partial source with zero work. |
| Home: Start work | Open two or three daily entry points based on role permissions and enabled capabilities. | Do not assume a warehouse, a connected provider, an operational model or the ability to edit. No generic Record Work prompt. |
| Home: Work areas | Browse permitted operational capabilities in a compact list. | Put configuration and enabled-capability counts in Settings. |
| Header: Notifications | Open the actor's existing in-app feed, show unread updates and allow marking them read. | Read status belongs to the notification alone. It must not acknowledge, close, assign or approve the work. Open the existing source only when the feed has a valid destination. |
| Settings: Notification preferences | Configure which optional notifications appear. | Do not replicate the feed or suppress mandatory notices. |

## Design decisions

- Purpose and simplicity: prioritise a specific job rather than a generic category; use plain labels.
- Agency and responsibility: keep decisions and records in the right capability, preserve authorisation, do not silently act or hide failures.
- Familiarity and flexibility: a conventional Search and notification bell; one column on phone, two working lanes where desktop space permits.
- Craft and delight: preserve the palette and visual identity; use semantic headings, clear focus and generous phone targets, and use quieter list dividers rather than repeated card frames.

## Release checks

- Phone: a support teammate reaches a case or connected Messages without going through Settings; a technician reaches a permitted visit or site. Check the first viewport, long text, small screens, and touch targets.
- Viewer: the same Home shell surfaces useful read links. No action implies permissions the Viewer does not have.
- Business configuration: enabled and permitted work areas only; no stock or warehouse assumption.
- Actionable: a sample Monitoring alert links to the exact alert. Loading, error, no accessible work and no work returned must stay distinguishable. Switching organisation must not leave another organisation's records visible.
- Notifications: unread and previously read items use one feed, exact destinations when present, no acknowledgement side effects, keyboard focus return, loading and failure recovery.
- Browser checks with local fixtures prove interactions; they do not prove hosted event delivery or provider connectivity. Report GitLab CI, signed-in Peekaboo, deployment and actual-device checks separately.


## Assigned Field Service visit

The existing Home assignment link opens the saved visit directly. An assigned technician sees the appointment, saved site and purpose (if recorded), and the next action allowed by native visit status. Each progress action records an explicit technician statement and their note, not independently verified attendance. No generic Work record, configuration or provider is involved. A concurrent assignment or revision change rejects the attestation. If the response is lost, check the exact native record before trying again; a matching actor, status, statement and evidence confirms the saved action. A visit still in progress must be completed through the existing persisted report; no progress action can complete a visit.

A 360 CSS pixel browser fixture follows Home into the real focused component, simulates a lost transition response and checks the saved record, then confirms four native progress transitions and completion from one saved report. Run `VISIT_BROWSER_TOOLS_DIR=/path/to/tools node test/focused-field-visit-browser.mjs` with `playwright-core` and `@sparticuz/chromium` installed in that isolated directory. The fixture uses mock API responses. Live signed-in device, deployment and production evidence are separate.
