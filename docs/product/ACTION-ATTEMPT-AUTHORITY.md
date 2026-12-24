# Human execution attempt attribution

The action API rejects completion by a person other than the attempt's recorded executor. The deployed database trigger checked this identity when starting an attempt but omitted it on the transition from EXECUTING to SUCCEEDED, FAILED or EXECUTION_UNKNOWN. A different active person with Work-read and Work-execute access could therefore submit a direct database completion that the API would reject.

Migration 201 corrects the existing `private.enforce_action_attempt_integrity()` trigger function. It adds the missing completion identity check and uses NULL-safe executor comparisons on insert and start. It preserves attempt identity, terminal immutability, tenant policy enforcement, lifecycle transitions and the trusted-system boundary. It introduces no permission, registry, table or second execution mechanism.

Both production and Peekaboo had the same baseline function-body hash, `6684fca15e2be64b54bc779464ea4484`, and a recoverable definition/access baseline was saved before the change. The corrective source contains exactly one function replacement, with expected body hash `b6d554c5cfa53226c6d75d1d0072df7a`. Apply only after inspecting that baseline and the current migration history; do not replay historical migrations.

The existing isolated organisation-action acceptance journey now temporarily grants its ordinary member Work-read and Work-execute permission after completing its restricted-originator and revocation checks. It verifies rejection of a NULL human executor, rejection of another executor through both API and direct database access, no changed attempt/result after rejection, successful completion by the original executor and terminal immutability. Its temporary custom role and membership are cleaned up; it performs no provider call or real business effect.

At this implementation checkpoint migration 201 has not been applied to either environment. The new runtime cases require the isolated database migration and protected acceptance before production application or release. Static/source checks do not establish that the database enforces this correction.
