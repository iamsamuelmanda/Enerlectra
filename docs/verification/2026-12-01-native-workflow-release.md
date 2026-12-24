# Native workflow release verification, 1 December 2026

## Production evidence

Render service Enerlectra (srv-da12g5dbedkc73bsse80) is live at commit
884e9853b4353f460d0c5ca2b2eca09eb271f7a2. Its tracked branch is main.

Supabase project enerlectra-v2 (mtyhzvkiuibigjximsix) now records the following
migrations, applied in order on 1 December 2026:

- 185_remote_service_attributed_safety_checks
- 186_monitoring_alert_work_handoff
- 187_asset_warranty_coverage_records
- 188_collection_obligation_reminders
- 189_commissioning_retest_outcomes

The four new tables have row-level security enabled. Neither anon nor
authenticated has SELECT privileges. The service_role has SELECT privileges.
The monitoring link table intentionally has no browser policy and is accessible
through the authorised server route. The advisor reports this as informational.
These permission checks establish database access configuration, not complete
tenant workflow verification.

The signed-in Enerlectra Energy workspace showed zero of fourteen work areas
selected and no active work. No business-operation selection was changed during
this read-only inspection.

## Remaining release work

MR !258 contains the workflow changes and its latest checked pipeline passed.
It has conflicts with main. Resolve those conflicts, verify the resulting
revision, and complete the reviewed release before claiming the new screens
are live.

Database migrations alone do not demonstrate application deployment or business
acceptance. Technician-to-reviewer commissioning, provider execution, and all
integrated business journeys still require appropriate runtime verification.
