# Reliable maintenance handoff

This change replaces the released maintenance handler's separate Work creation and schedule update with one domain-owned transaction. Previously a lost response could cause a retry to schedule the next planned date, and an overdue task's deadline was replaced with now plus one minute.

The implementation uses the existing maintenance plan, Work kernel, roles, capability checks, operation events and shared Ellie evidence. An occurrence is an attributable link between a plan, its exact planned date and the existing Work item. It is not another task lifecycle or executor.

## Behavior

- The person selects an exact planned date, retaining PostgreSQL microseconds. The database locks the tenant-owned plan and atomically creates Work, records its occurrence and advances one repeat interval. Missed dates remain overdue.
- Retrying the same date returns the current linked task without advancing the plan again, including retries by another currently authorised team member. One-time work retains its planned date and has no invented next date.
- Current membership, enabled maintenance, site and Work access, source coherence, configured owner and assignment authority are independently checked. Read-only setup guidance identifies inactive/missing locations, equipment/customer mismatches, unavailable customer accounts and inactive owners before offering scheduling; the transaction remains authoritative and rechecks mutations. Paused or changed plans cannot create new occurrences; existing receipts remain recoverable with current authority.
- Compatible tasks created with the previous reserved key can be adopted without changing their original deadline. Unrelated work cannot be adopted or overwritten.
- Completing Work records that task's outcome. It does not close the maintenance plan, move materials or claim customer acknowledgement.
- The focused plan shows saved instructions, current task status, planned and actual deadlines, scheduling attribution and paginated history. The exact task for the current date is available independently of the history page. A later out-of-range page returns an empty page and a separately counted total; unrelated database failures remain errors.
- An uncertain scheduling result retains its original date for retry even if reloading history also fails. Failed history reloads hide stale scheduling controls. Organisation changes clear state and suppress late responses.
- The existing record editor offers repeat intervals and explicit one-time work. Unchanged deadline/owner fields are omitted on unrelated edits, preserving timestamp precision. Strict recurrence validation is shared by creation, editing and setup projection and independently checked by SQL.
- Work displays linked location names/addresses and equipment identification from current, tenant-scoped resource records, only with the respective read permission. These current resource details are not a historical service report. Work links back to its maintenance plan.
- Shared Ellie receives a permission-filtered, bounded sample of linked tasks and explicitly keeps task completion separate from plan closure. No parallel assistant or registry is introduced.

## Schema and parallel engineering

Canonical main is through migration 197. Draft migration 198 adds immutable, forced-RLS maintenance occurrences and the service-only scheduling transaction. Its grants allow occurrence SELECT/INSERT only, without UPDATE/DELETE/TRUNCATE. The migration is applied only to the isolated acceptance project. Production remains on 197.

An isolated repair migration tightened recurrence validation after the draft was first applied; its history was preserved. Fresh canonical 198 already contains that correction. Do not apply or renumber the parallel Ellie checkout's conflicting 191–196 drafts without reconciling them with canonical main. Do not change isolated schema while authenticated jobs are running.

## Verification status, 3 December 2026

The isolated rollback SQL acceptance passed, including exact overdue timestamps, owner retention, one-step catch-up, concurrent-safe retry identity, another actor's retry, one-time work, current membership/capability checks, paused receipts, inactive-owner denial, stale dates, legacy adoption/conflicts and an actual post-Work failure rolling back both task and occurrence. Unsupported recurrence keys are rejected. Fixture records were rolled back.

Source CI at 7c443141e23c28e49ec32bad66909bf14f012361 passed. Earlier source CI explicitly recorded 675 passing unit/regression cases plus server/client checks, full client artifacts and security audit. Subsequent route-composition and native creation regressions were corrected before 7c443141: maintenance middleware now authorizes only its two endpoints, and native creation accepts overdue and explicit one-time work without rounding precise dates.

Protected job 18603913672 passed all 60 platform checks. Four of six domain journeys passed; the new maintenance journey exposed the later-history-page failure, and a field-visit fixture encountered a Supabase connection timeout. The pagination correction and explicit fixture lookup diagnostics are committed at remote d8063017f54dce6c108d60d6137bfff1d26dd1b9. Protected retry 18604923736 is running against that exact source. This is not a passing acceptance result yet.

Source pipeline 3147881784 passed for resource-context and recovery revision 4b38b8930a1c7481bf32f6569ce14abcc15dc591, including 682 tests with zero failures or skips. Read-only source-prerequisite guidance added afterward requires fresh source CI and exact-source protected acceptance. Local typechecking/building is separate from running tests. A local regression run was rejected by automatic approval review because of a usage limit and did not execute. The browser fixture under /tmp/enerlectra-maintenance-browser is prepared but has not run while approval review is limited; compilation is not browser evidence. Rendered editing, recurrence changes, lost-response/history-failure recovery, Work navigation, reload, organisation switching and 375/820/1440 CSS layouts remain release requirements.

This branch is a draft and has not been deployed. Completing this handoff does not establish complete preventive/corrective execution, parts accounting, condition-based scheduling or every requirement for the broader 14 workflows.

## Browser findings addressed before release

Exact candidate 1b58b819bb6d6290d83f0157d2116f286c58dd9d passed source pipeline 3147912143 (684 tests) and protected job 18605430837 (60 platform and six domain journeys, zero failures/skips). The browser fixture then ran successfully at measured 375/820/1440 CSS pixels. Screenshot review found that instructions could still push scheduling below the useful portion of a phone screen, and a long history could bury uncertain-result retry. Actions now precede instructions and history with compact, consistent spacing. Plan readers without Work access retain their readable plan instructions while task access stays restricted. The browser fixture now uses long instructions and checks action position and that read-only case. These final interface corrections require fresh exact-source checks before release. No physical-device or complete maintenance-execution claim is implied.
