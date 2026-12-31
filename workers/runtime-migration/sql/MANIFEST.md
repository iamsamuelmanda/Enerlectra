# Migration order (all local, unnumbered, no deployment authorization)

Canonical code baseline db977717ae52ec1b44615932020691ff35ed2de1 (#113).
This is a sequencing and dependency manifest, not an instruction to apply any
SQL to live/shared QA. Claude owns pending 295–300, Gmail 301 is separately
reserved in planning. No new number assigned.

| Candidate | Required existing schema | Enables |
|---|---|---|
| gmail_durable_schedule.sql | 070,119–124 and existing Gmail sync persistence | per-connection scheduling and fenced cursor pages |
| payment_watch_lease.sql | 126,174,270,293 (provider collection apply and payment reservation) | read-only polling and atomic callback-compatible posting |
| relay_lease.sql | existing webhook relay migration 259 | fenced exact-raw queue delivery and legacy claim/finish compatibility |
| equipment_lease.sql | 291 (and 276 operational alert dependencies) | scoped claim plus device, credential, fault and finish fencing |
| identity_lease.sql | 120,127,130,131 (source records/candidate lookup/trigger) | scoped claim + source/hash/lease mutation checks |
| scheduler.sql | 246,247,252 (learning/pulse/PAYGo) | transactional scheduled DB work and same-RPC legacy serialization |

All scripts target canonical existing function signatures and role policy;
merge full audit with newer migration inventory before assigning numbers.
Apply only to fresh isolated DB and validate all exact procedures,
privileges and hosting signatures. Re-run current schema gate as an actual
test after numbering. No production references or secrets included.
Equipment and identity legacy workers directly write tables. Drain old
in-flight work and flip to fenced Node consumers or disable them before
starting new Worker queue. Relay offers mixed-version safety; other cutovers
must be coordinated. No flags enabled by this manifest.
