# Cloudflare split runtime — local candidate, not deployed

Baseline canonical db977717ae52ec1b44615932020691ff35ed2de1 (#113). The
restricted Google service files are preserved; no live DB or account changes.
This is not permission to start a Worker or change DNS. All SQL additions
remain unnumbered until migration coordination.

## API and job ownership

API Worker: explicit workerMode guards **13** background start sites,
even when NODE_ENV=production and original enable flags are true. Node
default workerMode=false, existing process startup remains. Workerd proof
covers /api/info and unauthenticated /api/organization/security; it does not
prove all routes or hosted resource limits. API worker cannot be launched
without a working shared rate-limit binding. The current proxy IP policy
requires a trusted frontend proxy/relay binding validation before cutover.

| Existing job | Frequency | Candidate ownership / proof |
|---|---:|---|
| Ellie agent queue + event/schedule materializers | 5s + existing schedules | Dedicated queue + Cron safety sweep; claim/renew/fence/finish proven, real providers/actions still unproven |
| Integration event projection | 5s | Dedicated queue + Cron sweep, 067/068 SQL claim and expiry proven |
| Gmail background sync | adaptive / wake | Durable lease, per-page cursor fencing, actual adapter + mocked Google responses; 301 provisional existing lease work |
| identity resolution | 15s opt-in | Dedicated queue/sweep, 17 DB/actual Workerd checks (canonical exact matcher, proposal-only, duplicate wake). Node direct writers must be drained before fenced job begins |
| Ellie operational learning | 5 min | DB scheduled transaction, legacy RPC serialized, 247 orchestration tested with explicit synthetic lower-layer functions |
| Ellie model probe | 6h | single Node scheduler only (metered model, concurrent check-then-act gap) |
| Market deal feed | 15 min collect/review + post signal | single Node scheduler only (unbounded public-source/AI fan-out; separate collect/review can overlap) |
| Market weekly follow / digest | 1h | single Node scheduler only; approved DB claim, stable provider key, ambiguous SENDING needs explicit reconciliation past provider idempotency lifetime |
| Market sourcing | 10 min, opt-in | single Node scheduler only; preserve distinct verification, send, catalog flags and operator approvals |
| Market demand + portal tenders | 10 min, opt-in | single Node scheduler only; separate watch/send flags, approved introductions only |
| Equipment check | adaptive, opt-in | Fenced DB mutation + credential/cursor, 16 DB/actual Workerd checks (canonical actual Victron adapter against synthetic HTTPS, QA tenant scope, read-only); Deye live provider and real fault creation still unproven |
| PAYGo token watch | 2 min | DB scheduled transaction, actual 252 routine and token-case resolution tested |
| Payment reconciliation watch | adaptive | queue/sweep, actual 293 ledger posting with synthetic pawaPay responses; exactly once |
| Signed raw webhook relay drain | adaptive | dedicated queue/sweep, raw bytes/auth proven, legacy claim/ack isolation; named private SignedRelayIngress entrypoint proven against combined API; hosted routing still unproven |

(Note: the table separately describes both Market source/demand start sites and
both agent/integration jobs; 13 start sites correspond to 13 distinct timer
constructs. Agent queue's underlying materializers are part of its timer.)

## Safe transitional routing

Keep the existing Render service and its scheduler **unchanged** while
the Worker candidate is verified in isolation. Do not put two owners on one
production queue. Then, if approved:
1. Deploy a private QA Worker with synthetic accounts only and keep DNS, public
   webhook URLs, and user traffic unchanged. Add explicit Worker mode
   (never NODE_ENV=test as substitute for production security).
2. Authoritatively validate canonical migration state, apply individually
   coordinated additions in test, run full canonical Node/worker CI.
3. Route an approved canary to Worker API; retain Render for OCR and one
   scheduler for Market/model probe until their bounded workload is proven.
4. For identity/equipment (legacy direct writes), disable old pollers **and
   verify no in-flight jobs** before activating their fenced successors.
   Existing unnumbered SQL is not a cross-version barrier to a legacy
   already-running direct update. Legacy Node worker can switch to fenced mode.
5. Route queue jobs by binding, not caller-chosen type/tenant/URL/SQL. Keep
   durable DB claims and Cron recovery. Rollback must drain new owners
   before legacy is re-enabled.
6. For the eventual Render retirement, move remaining single Node workloads
   to a supported runtime/Container only after measuring actual costs and
   limits, or bound/lease/reconcile each job before Worker migration. No
   paid Container assumed to be affordable. Market approved external sends
   must not be automatically re-issued after ambiguous timeouts.

## Concrete local measurements (not Cloudflare billed CPU)
- Full API production-mode /api/info six requests, wall ms: 208, 16, 16, 23, 42, 22 in combined candidate (concurrent local tests); prior isolated 82,10,7,5,5,5.
  Cold Miniflare startup + first seven requests was ~5.668 seconds in combined candidate; prior isolated 4.085 seconds.
  Protected unauthenticated route: 401. No outbound DB/provider calls for
  these synthetic API requests (DO service local).
- DB scheduled queue: two valid wake messages, one forged; two RPCs per valid
  wake, four total. The due-state transaction ran each job once. Wall elapsed
  including local emulator startup, queue and PGlite: first completions at
  4.325 and 4.361s.
- Gmail queue: 13 outbound requests across two wakes; 12 for one fixture's
  one-message import, plus 1 for empty repeat. Larger page replay/refresh
  needs hosted subrequest budget.
- Payment queue: 5 outbound requests across two wakes, including one provider
  status GET and once-only real ledger post; no payment initiation.
- Relay: 3 claims, 2 finishes, 2 service-bound canonical signature checks
  across valid/altered/empty wakes.
- App bundle approximately 8.05MB raw, 1.74MB gzip; database scheduled Worker
  861KB raw, 166417 bytes gzip. Other split bundles recorded in individual proofs.

Wall time includes waiting and emulator overhead, not billed Worker CPU.
Miniflare is not a hosted resource-meter proof. Actual hosted CPU time,
memory high-water, request fan-out including retries, cron capacity and account
limits must be measured on isolated QA under realistic signed-in, OAuth,
media, AI, equipment and Market traffic before any cutover. Free plan CPU
and subrequest allowances are not assumed sufficient.

## Combined candidate evidence (exact #113 tree)
- Canonical npm scripts pretest/test/posttest: 1,909 passed, zero failed, one existing live tenant-isolation integration check skipped. Bounded Node test concurrency 4. No protected hosted gate or live QA run.
- Server and client typechecks pass. Original installed root and client dependency lockfiles matched #113 byte-for-byte; actual candidate core package used, no dependencies upgraded.
- 80 focused post-adjustment checks also passed; 30 equipment adapter/lifecycle tests passed separately.
- All nine Worker entrypoints bundled. Cross-isolate all-route limiter proof 11/11. Full combined production-mode API startup, auth refusal, no API runtime background polls. Named private relay entrypoint actually accepted canonical valid signature and rejected altered raw body.
- Identity one synthetic customer match: 8 outbound subrequests across two wakes; proposal only, not confirmation. Victron adapter one synthetic site/devices/no faults: 7 requests across two wakes; exact QA org scope, other tenant not read. Existing-alert mutation checked separately against actual SQL.
- No actual provider traffic, no customer records, no money moved, no public deployment, no billing changes.
