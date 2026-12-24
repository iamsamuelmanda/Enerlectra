# Contract actions and related Work

A contract action previously copied its title, owner and deadline into a generic task through the browser. The contract did not retain a durable source link or show the task's progress. Overdue deadlines also violated the shared Work table's due-date constraint.

The saved action now creates its task through a transaction that locks the agreement, checks current organisation membership, Contract management activation, agreement read access and Work read/execution permissions, then uses the existing Work creation function. Assignment still requires existing assignment authority and an active owner. Repeated and concurrent requests return the same linked task. Compatible tasks created by the previous UI are adopted using their existing key and checked source details. Conflicting legacy sources require review rather than silently attaching a different task.

The contract shows the linked task's current status and opens it directly. The Work page returns to the exact agreed action. Its focused query retrieves the requested task even if it falls outside the latest 200 records. Task outcomes use the existing Work lifecycle, evidence and history. Completing or cancelling a task does not silently fulfil or cancel a commercial obligation; the agreement retains its own review and completion evidence. Editing agreement terms does not rewrite a task that has already been handed off. Ended agreements preserve existing task links but cannot create new ones.

Existing Ellie's native contract evidence now includes up to five tracked actions per sampled agreement, with current linked Work state only when the reader has Work access. It discloses the sample bound and action count. The canonical context boundary reapplies capability, tenant and permission restrictions. These records describe current state and are explicitly not execution receipts. No capability registry, assistant, execution architecture or task ledger is duplicated.

## Schema coordination

Canonical migration 195 follows main's released 194. Parallel uncommitted Ellie drafts numbered 191–196 still need rebasing, reconciliation and renumbering before integration. That checkout has not been edited. The existing Supabase CLI telemetry-path restriction remains; the migration follows this repository's numbered source convention and was applied with the database connector to the designated isolated test project only. Production received this migration and application change after the protected acceptance run passed; the release evidence below records the exact revision.

The migration removes only Work's `due_at >= created_at` check, so an agreed deadline can truthfully be overdue when work is first recorded. Other lifecycle, completion, assignment and tenant constraints remain. The new link table has forced RLS, no anonymous/authenticated direct grants, tenant-composite foreign keys and a service-only invoker function. Current permission checks occur before a saved link is returned.

## Evidence

- Isolated database acceptance ran under service_role and rolled back all fixture changes: persisted source, repeated handoff, overdue deadline, assigned owner, current membership, disabled capability, existing Work start/completion and evidence, independent agreement state, terminal action, legacy task adoption, ended-agreement retention and non-public access.
- Four route cases exercise real nested Express routing, authenticated actor/tenant derivation, independent domain/Work permissions, tenant-filtered reads, unsupported client task terms, assignment recovery, source conflicts and safe errors.
- Eight shared native-evidence cases include the new distinction between an OPEN agreement action and its COMPLETED task, canonical Work redaction and tenant/capability revocation.
- Forty existing lifecycle route cases and 33 workspace cases passed in direct test runs. Final full-suite, type/build and CI outcomes belong in the merge request.
- Local Firefox exercised the real ContractObligations component with controlled API responses: failed link loading, retry, task handoff, return with task completed, action still open, and no duplicate create control. Widths 500, 820 and 1440 had no horizontal overflow or script errors; narrow and desktop screenshots were inspected. This is browser-component viewport evidence, not authenticated browser-to-database acceptance or physical-device testing.
- Isolated project security, performance and health checks completed, with no findings mentioning the new table/function; pre-existing unrelated findings remain.
- The protected authenticated payment journey now also checks concurrent task handoff, reload, focused Work source links, evidence-backed completion, separate agreement approval, cross-tenant/role denial and Ellie's awareness. It must pass for the exact source revision before release.

Broader business capability completion remains in progress. This change does not claim project/service-plan deliverable linkage, provider execution or autonomous Ellie execution.


## Release evidence

Merged as b8d82be61022f3f85f38c21d5010ad38eee461b9 through !274. Candidate job 18589986554 passed all 60 platform checks and all four domain journeys. Main pipeline 3145762838 passed, including required authenticated job 18590503308 with all 68 platform checks and four domain journeys, no failures or skips. Its first attempt ended with a worker-test fetch transport failure; the unchanged rerun passed.

Production migration 195 was applied and verified for forced RLS, no anonymous/authenticated direct table access or RPC execution, and removal of the obsolete Work deadline constraint. No synthetic production links were created. Render deployment dep-dc8aejijnfac73f1homg is live at that merge revision. Live health and database connectivity passed; the new browser controls were present, protected routes required sign-in, and post-deploy error/5xx log queries returned no entries. Optional exchange-rate health remains false as before this release. This proves the contract handoff release, not completion of every broader capability requirement.
