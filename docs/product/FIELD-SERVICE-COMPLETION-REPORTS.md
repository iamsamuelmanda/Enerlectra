# Field visit completion reports

Released in !276 at main acf91c98dd90445b1035cc80b2aeb90d47d0903f. Render deployment dep-dc8g11om7kps73fl3kng became live at 2026-12-03T05:40:39.119267Z. This is a bounded Field Service improvement; the full fourteen-capability programme remains unfinished.

## Operational behavior

An assigned technician records what was done, whether materials were used, quantities/units/references, the customer's response and outcome evidence. Confirmation requires a named representative and reference. Declined, unavailable and not-applicable responses require a note and retain their recorded state. Changing response clears old confirmation details. These are attributed human statements, not independently verified results or electronic signatures.

Reports have immutable attributable revisions. Corrections retain the previous version and require a reason. The recording actor comes from authenticated context; the performer comes from the visit's current assignment. A manager recording a technician's report is explicitly distinguished from the performer reporting their own work. Client-supplied actors, execution states and inventory-balance claims are rejected.

A visit must be in progress before saving a new report. The assigned technician or an authorised manager needs current membership, Field Service enabled, site read and work execution permissions. Completing the visit sends the current saved report ID; the transaction rejects stale reports and changed performers, uses stored outcome/evidence and records the accepted report link. Safe retries return the same result without duplicate completion events. The generic status endpoint cannot complete a visit without a report. Existing completed visits without one are labelled as having no saved report.

Materials are recorded in service history. This does not deduct stock, create a purchase receipt or record a financial transaction. Visit completion does not close a support case or approve a warranty claim. Those consequences belong to their existing owning domains.

## Workspace and shared Ellie

Reports load only for the focused or expanded visit. A focused native record now opens directly into its work screen; portfolio reporting keeps its own workspace. Unrelated warranty-coverage and settlement-import panels are omitted in focused claim/check views. Visit reports precede collapsed activity history, with no generic raw record dump above them.

The report dialog uses ordinary field labels. Closing retains a draft and discarding it is explicit. An uncertain save freezes its submitted payload and reuses the same report UUID. Unsaved corrections prevent completing an older report. Completion failures refresh authoritative state while retaining the error. Organisation changes close dialogs, clear report state and suppress old responses; the owning workspace is also keyed by organisation.

The existing shared Field Service evidence carries a bounded report summary, attribution, recorded customer-response state, material sample and accepted completion-report identity. Repeated canonical scoping reapplies tenant, permission and enabled-capability checks. Text remains untrusted business text; reports are not execution receipts, inventory movements or independent verification. No duplicate capability registry, Ellie instance or generic executor was added.

## Schema and workstream coordination

Canonical migration 197 is applied to production. The domain-owned report table has forced RLS, no direct browser reads, service-only report RPCs and immutable history. Service-role table grants are SELECT/INSERT only, including explicit removal of inherited UPDATE/DELETE/TRUNCATE privileges. Latest/completed report references use validated same-organisation, same-visit foreign keys. Production verification found zero synthetic report records.

The first isolated draft exposed inherited service-role mutation grants; canonical 197 was corrected, and the isolated migration history retains an explicit repair rather than rewriting history. Fresh production application used the corrected canonical migration. The schema is compatible with the pre-report app during rollout; no mandatory global trigger broke the running application before deployment.

The separate Ellie checkout is preserved. Its draft migration numbers and generic runtime operations still need reconciliation before integration. Future generic executors must use the report-owned Field Service completion path and must not write a raw COMPLETED status.

## Evidence and limits

- 669 regression tests, server/client typechecks, production build and source pipeline 3146774501 passed.
- Isolated rollback-only SQL acceptance passed current authority, performer/manager attribution, precise quantities, immutable corrections, idempotent retry/completion, stale-report rejection, terminal history and restricted direct access.
- Protected exact-source job 18596993588 passed 60 platform checks and five authenticated domain journeys with no failures or skips, against bfea189e138918c730cd8bf4bf3480f07b8399f8. These exercise report-backed completion, concurrent retry, correction history, tenant boundaries, capability disable/reactivation, shared Ellie state and independent case resolution.
- Actual NativeCapabilityWorkspace browser checks passed at measured 375, 820 and 1440 CSS pixels: direct record focus, report before activity, failed-load retry, closed-draft recovery, uncertain-save retry identity, precise material entry, response changes clearing old confirmation, explicit correction discard, completion, history and Escape dismissal, organisation switching, no horizontal overflow or script errors. Screenshots were inspected. These are browser checks, not physical-device acceptance.
- Live /api/health returned HTTP 200 with Supabase healthy. Production bundle /assets/index-CeXqBRsH.js contains report controls and all fourteen native keys, without CI placeholder values. New report/history and existing scoped endpoints returned 401 without authentication. Post-release Render application-error and request-5xx queries from 05:40:39Z returned none at the initial check. The optional exchange-rate health warning is unchanged.
- Main pipeline 3146808232 passed. Required authenticated job 18597226856 passed 68 platform checks and five domain journeys with zero failures/skips, finished 2026-12-03T05:51:38.622Z. This is separate from the earlier passing exact-source candidate acceptance.

Purpose, Agency, Responsibility, Familiarity, Flexibility, Simplicity, Craft and Delight were applied through focused work views, explicit draft/retry control, attributable permissions, reused native forms, responsive dialogs, plain labels, actual recovery tests and clear authoritative completion feedback.
