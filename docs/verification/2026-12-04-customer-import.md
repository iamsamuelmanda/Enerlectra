# Customer import release and visual acceptance

## Verified implementation and deployment

- !286 repaired native customer import, preview, request identity, recovery and current authority. Production migration 202 is version 20261204053036; its four function hashes, grants, forced RLS and ten validated constraints match accepted source. The prior executor guard remains unchanged. Advisor warning categories are unchanged.
- !288 recovers committed Ellie results through the canonical action/attempt/receipt identities. Protected candidate job 18637369823 passed 60 platform checks and nine real domain journeys, including loss of the actual committed completion response and independent verification.
- !289 exposes Find customers and focused native import, fixes browser-generated retry UUIDs, and aligns field validation. Protected candidate job 18637612518 confirmed exact source d7289b28a60b2b6d739e1096e762494ec780814a and passed 60 platform checks plus nine real domain journeys. The import journey uses the browser helper. All 743 combined local regression checks and source CI passed.
- Final combined main revision f3a1caadb68295e3e379bcc822c1e2b5ba222d2e is live on Render dep-dc95lg0c4vds73cjdd5g and Vercel dpl_87VVA1LbYDqLrE6BsSBxH5tUFHLg. The Vercel build log confirms f3a1caa and app.enerlectra.com points to that deployment. Public health, frontend and protected-route smoke pass. Required post-merge acceptance job 18638022374 is running at this checkpoint; it must be reported separately from candidate acceptance.

## Actual live browser checks

On the signed-in organisation, confirmed the original zero selected capabilities. Temporarily enabled only Customer management, saved and reached Relationships from Home. Its new Import customers action opened the import screen at scrollY 0 with focus on the import heading. Unrelated relationship forms were absent from that view.

Selected a synthetic two-row CSV using the real file chooser, reviewed automatic name/email/phone/reference mapping and submitted preview only. It returned one new row and one same-file match, defaulting to skip. No import/save action was submitted. A subsequent production read confirmed zero import receipts.

Inspected rendered views at 375x812, 820x1180 and 1440x1000. The same two rows and mapping survived resizing, with no document horizontal overflow. Full-page screenshots were emitted during inspection. This is browser viewport verification, not physical phone/tablet testing. Restored the original 0/14 selection, verified it after reload, reset the viewport and closed the test tab.

## Visual defects corrected in this increment

The native file input displayed “No file chosen” beside a loaded filename because its value is deliberately cleared to support selecting the same file again. Retain the accessible native chooser, visually conceal its browser chrome, show the actual loaded filename and Change file action, and give keyboard focus a visible outline.

The phone preview squeezed names and contact information into three narrow columns. Use labelled stacked rows on phones, wrap complete contacts on all sizes, show both email and phone, retain the duplicate decision and offer a focusable scroll region for larger files. Keep the existing API, validation and duplicate decisions.

Correct singular duplicate wording, distinguish an existing customer from a match elsewhere in the file, and replace technical import/batch/server language with Import customers, Resume import and plain save/review guidance. These are presentation changes; no migration, backend operation or provider flow changes. They need their own client typecheck/build, GitLab checks and rendered verification after deployment. Earlier screenshots prove the baseline findings, not acceptance of this polish.
