# Ellie execution receipt recovery

A successful database transaction may lose its response. The shared worker previously threw when finalization returned an error or false, even if the canonical action, attempt and receipt had committed. Its completed-action replay also checked fewer execution identities than the underlying domain RPC.

The worker now recovers a terminal result only when the action status, SYSTEM attempt, exact execution key, run/step metadata and tenant/action/run/step/attempt receipt agree. It uses the saved result, including FAILED and EXECUTION_UNKNOWN, rather than an adapter's unconfirmed claim. Recovery neither dispatches an adapter again nor changes authority, grants, approval, leases, evidence or independent verification. An absent or inconsistent receipt still requires reconciliation. This prepares the existing runtime for native operations that commit their effect and canonical receipt together; it does not introduce new native operations by itself.

The existing authenticated automation journey now loses the finalization response after the real database commit, checks that the worker recovers the receipt, replays the completed handler and confirms that only one attempt, receipt and follow-up item exist. Independent human verification continues separately in the same journey.

The post-import main acceptance job 18637369822 exposed an unrelated fixture-isolation defect: a global claim, capped at 50, selected older expired runs in the shared test database before this fixture. Read-only inspection found 188 expired planned runs. The two remaining scenario claims now use a tenant/run-specific compare-and-set lease, as the preceding scenario steps already did. Actual worker step claims, heartbeats, approval, execution and finalization RPCs remain exercised. This test change neither deletes shared runs nor changes the production queue scheduler.

Local checks: 733 regression cases pass with no failures/skips; 41 focused runtime-store cases pass. Fifteen behavioral recovery cases replace one text-only replay assertion. Server typecheck, live-test syntax and diff checks are required before publication. Protected candidate acceptance and deployment are separate release evidence; local checks do not establish either.

The preserved original Ellie stash has 30 tracked files. Every file matches the previously published recovery manifest; no stash was popped or overwritten. No migration is introduced by this increment, avoiding overlap with the recovered draft migrations and deployed migration 202.
