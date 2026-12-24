# GitHub transition candidate

The source is based on GitLab's public production commit d774df6e47e7041ae2aff6223897afcb0ba941c8 with the exact proposed retirement changes from GitLab !544 (60fc940f69400125632e461b94c37c4296336440). The additional diff removes obsolete IDE exports, expired deployment documentation and unused old test scripts, updates the public introduction, and generates synthetic lease identifiers at runtime without changing the tests' assertions.

The current GitLab source is canonical until migration is approved. No production hosting, database, credentials, branch protections, or existing Git history have been changed. The normal checks on this branch use standard GitHub-hosted Ubuntu runners. Historical-secret scanning remains blocking; findings in the existing GitHub history are not suppressed. Signed-in Peekaboo and provider sandbox verification remain on their current protected GitLab route until a separately reviewed GitHub equivalent is in place. Do not merge or deploy this preparation branch.

## Current repository cleanup

The clean-history candidate removes obsolete launchers, prototype scripts, local authentication/audit state, retired ownership materials and superseded standalone handovers. The application, database migrations and current product and security tests remain. Root and client dependencies are refreshed within their existing version ranges; unused direct dependencies are removed. Express type definitions are explicitly matched to the Express 4 runtime. GitHub Actions are pinned to the official v6 release commits and continue to use standard Ubuntu runners.
