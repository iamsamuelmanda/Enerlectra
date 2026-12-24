# Contract actions and deadline reminders

## Behaviour

An enabled Contract management workspace lets an active assigned owner with customer.read and work.execute start and complete their own agreed action. Completion still requires an outcome and evidence. Agreement edits, reassignment and cancellation remain manager operations. An owner cannot act on another owner’s action, a disabled capability, or a terminal contract.

With CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED and ELLIE_NOTIFICATIONS_ENABLED both true, the existing agent worker materialises in-app reminders for active contracts with an active assigned member, customer.read authority, and an open or in-progress action due within 24 hours (including overdue actions). Unassigned, undated, later, malformed and ambiguous legacy actions do not qualify. No provider connection is required. These are reminders, not claims of agent execution.

The existing organisation notification feed, preferences and read receipts are reused. Reminders are private to the assigned recipient. Recommendation readers do not gain access to another person’s reminder. The API and service-only database reader both enforce current membership, organisation, enabled capability and domain-read permission. Legacy queries exclude the new type even while its flag is off.

A delivery is unique per organisation, contract, action, recipient and deadline. Repeated or concurrent scans do not duplicate it. Reassignment or deadline changes invalidate the former reminder; completion, termination and deactivation stop it being active attention. History is preserved for its original recipient. The direct link opens that exact contract and action through the existing native workspace, without a second creation form or an unrelated record list. Other actions and the full register remain reachable.

## Schema and shared architecture

Migration 193 extends organization_notifications and actor_notification_preferences. Contract JSON obligations remain authoritative. No second capability registry, assistant, operational executor, schedule, work queue or notification outbox is introduced. The existing worker and notification endpoints are extended. Contract management remains PARTIAL: deriving collection obligations from agreed payment terms is still unfinished.

The parallel Ellie checkout contains uncommitted migrations numbered 191–196. Released main already owns 191 and 192; this migration takes canonical 193. That separate work must rebase and renumber before integration. Its files and action runtime were not overwritten.

## Safe release sequence

1. Apply 193; the two delivery flags remain off until the audience-aware reader is live.
2. Deploy this reader and verify authentication boundaries and the exact build.
3. Enable CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED only after the deployment is live. Preserve other environment values. Do not enable an intentionally disabled agent worker merely to deliver reminders.
4. Once native reminders exist, retain the audience-aware reader during rollback. A pre-193 reader is unsafe because its legacy organisation query did not filter recipient-only rows.

No synthetic business workflow is created in production. Live acceptance runs only on the designated isolated test project.

## Verification

Local focused tests: 108 passed, zero failures/skips. Client and server typechecks passed. The live fixture exercises real authenticated onboarding, Settings activation, concurrent materialisation, private reads and receipts, preferences, exact record links, assigned-owner execution with evidence, event attribution, reassignment, rescheduling, deactivation, revoked permissions and tenant isolation. CI and rendered-browser results are recorded in the merge request after execution.

Additional verification before release:

- Initial MR pipeline 3144087147 passed all root, core, client and audit jobs.
- A transaction on the isolated database created temporary actors, memberships, an active contract and due action, then exercised the actual materialiser and reader. Eligible delivery, repeat-scan deduplication, actor and tenant isolation, completion invalidation, deactivation and suspended membership checks passed. The transaction rolled back all fixture changes. This is database evidence, not authenticated API acceptance.
- Actual React notification history and native contract workspace were rendered in local Firefox with controlled API responses. The recipient followed the link, started the action, supplied outcome and evidence, completed it, returned to inactive history and saved a read receipt. Manager edit/cancel controls and unrelated actions were absent. A 500 px browser viewport had no horizontal overflow; this does not claim physical phone testing.
- That browser check caught and fixed an extra details click and raw JSON preceding the action. Direct links now expand the existing details panel immediately and show the action without generic stored fields. Current-actor assignment displays “You”; terminal agreements expose no action execution controls.
- Starting the protected candidate job with a manual flag override returned HTTP 403 because the project disallows manual variable overrides. CI-only !271 moved the test flag into reviewed job configuration without changing project permissions. Candidate job 18577814459 was successfully triggered for revision 99a44e33 and passed its first 60 platform checks.
- The main comparison job 18577814458 was started while the candidate job was active. It failed at the global worker-lease assertion for a resumed fixture run (67/68 checks passed). Both suites use the shared Peekaboo queue. The CI jobs now share resource_group=peekaboo-authenticated-gates to prevent simultaneous acceptance runs. This failed run is not counted as acceptance; the affected check must be rerun sequentially. This CI/doc follow-up changes no application or migration code from candidate revision 99a44e33.
- Candidate 18577814459 passed all 60 platform cases, all fourteen native lifecycles and the party compatibility case. The new contract fixture failed before exercising reminders because a canonical database trigger had already inserted its membership role (23505). The fixture now upserts that existing assignment instead of inserting it twice, and runs before the longer domain fixture for earlier feedback. The reminder API journey still requires a successful rerun; this fixture correction changes no application code.
